import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import type { Player, Game } from './types';
import { Dashboard } from './components/Dashboard';
import { Navigation } from './components/Navigation';
import { GameHistory } from './components/GameHistory';
import { LiveMatch } from './components/LiveMatch';
import { Settings } from './components/Settings';
import { Insights } from './components/Insights';
import { SplashScreen } from './components/SplashScreen';
import { MatchPrep } from './components/MatchPrep';

// Importeer Firebase config en Firestore functies
import { db } from './firebase'; 
import { collection, onSnapshot, doc, setDoc, deleteDoc, query, orderBy } from 'firebase/firestore';
import { getSeasonId } from './utils/season';
import { useAutoUpdate } from './utils/appUpdate';

export default function App() {
  const [players, setPlayers] = useState<Player[]>([]);
  const [games, setGames] = useState<Game[]>([]);

  const [view, setView] = useState('dashboard');

  // Gekozen seizoen, gedeeld door alle pagina's. Standaard het seizoen van vandaag (vanaf
  // 1 januari dus "Lente", vanaf 1 juli "Herfst").
  const [season, setSeason] = useState<string>(() => getSeasonId());

  // Bij het wisselen van scherm altijd bovenaan beginnen (anders erft het nieuwe scherm de
  // scrollpositie van het vorige). useLayoutEffect: vóór het tekenen, dus zonder zichtbare sprong.
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [view]);

  // Splashscreen: één keer per sessie (niet opnieuw na een herlaad door de auto-update).
  const [showSplash, setShowSplash] = useState(() => {
    try { return sessionStorage.getItem('splashShown') !== '1'; } catch { return true; }
  });
  const hideSplash = useCallback(() => {
    setShowSplash(false);
    try { sessionStorage.setItem('splashShown', '1'); } catch { /* geen opslag: niet erg */ }
  }, []);

  // Nieuwe versie automatisch laden, maar nooit midden in het registreren van een wedstrijd.
  useAutoUpdate(view !== 'game' && view !== 'prep');
  const [currentGame, setCurrentGame] = useState<Game | null>(null);
  const [editBackup, setEditBackup] = useState<Game | null>(null);
  const [editReturnView, setEditReturnView] = useState<'dashboard' | 'history'>('dashboard');
  // Welke wedstrijd er opengeklapt moet staan bij het navigeren naar Wedstrijden vanuit het Dashboard.
  const [expandGameId, setExpandGameId] = useState<number | null>(null);

  const viewGameInHistory = (game: Game) => {
    setExpandGameId(game.id as number);
    setView('history');
  };

  // Tik op een badge van een speler (bv. bij de recente mijlpalen) opent meteen diens spelerspagina.
  // "Terug" op die pagina brengt je dan naar het scherm waar je vandaan kwam.
  const [openPlayerId, setOpenPlayerId] = useState<number | null>(null);
  const [playerReturnView, setPlayerReturnView] = useState<string | null>(null);
  const viewPlayer = (playerId: number) => {
    setOpenPlayerId(playerId);
    setPlayerReturnView(view);
    setView('settings');
  };

  // ADMIN MODE: standaard uit, activeren/deactiveren door 3x op het clublogo te tikken
  const [isAdminMode, setIsAdminMode] = useState(false);
  const logoTapCountRef = useRef(0);
  const logoTapTimerRef = useRef<number | null>(null);

  // Wordt Admin-mode uitgeschakeld terwijl Inzichten (admin-only) open staat, dan terug naar
  // het Dashboard i.p.v. een leeg scherm te tonen.
  useEffect(() => {
    if (!isAdminMode && view === 'insights') {
      setView('dashboard');
    }
    if (!isAdminMode && view === 'prep') {
      setView('history');
    }
  }, [isAdminMode, view]);

  const handleLogoTap = () => {
    logoTapCountRef.current += 1;

    if (logoTapTimerRef.current) {
      window.clearTimeout(logoTapTimerRef.current);
      logoTapTimerRef.current = null;
    }

    if (logoTapCountRef.current >= 3) {
      setIsAdminMode(prev => !prev);
      logoTapCountRef.current = 0;
    } else {
      logoTapTimerRef.current = window.setTimeout(() => {
        logoTapCountRef.current = 0;
      }, 1000);
    }
  };

  // 1. DATA OPHALEN UIT FIRESTORE (Real-time)
  useEffect(() => {
    // Luister naar Spelers
    const unsubPlayers = onSnapshot(collection(db, "players"), (snapshot) => {
      setPlayers(snapshot.docs.map(doc => ({ ...doc.data() } as Player)));
    });

    // Luister naar Wedstrijden (gesorteerd op datum)
    const qGames = query(collection(db, "games"), orderBy("date", "desc"));
    const unsubGames = onSnapshot(qGames, (snapshot) => {
      setGames(snapshot.docs.map(doc => ({ ...doc.data() } as Game)));
    });

    return () => {
      unsubPlayers();
      unsubGames();
    };
  }, []);

  // 3. WEDSTRIJD VERWIJDEREN
  const deleteGame = async (id: number) => {
    try {
      await deleteDoc(doc(db, "games", id.toString()));
    } catch (error) {
      console.error("Fout bij verwijderen:", error);
    }
  };

  const editGame = (game: Game, returnView: 'dashboard' | 'history' = 'history') => {
    setEditBackup(JSON.parse(JSON.stringify(game)));
    setEditReturnView(returnView);
    setCurrentGame(game);
    setView('game');
  };

  const createEmptyGame = (): Game => {
    const newId = Date.now();
    const now = new Date();
    return {
      id: newId,
      date: now.toISOString(),
      seasonId: getSeasonId(now),
      // Status 'setup' zorgt dat hij nog NIET op het live-dashboard verschijnt
      status: 'setup',
      quarters: [1, 2, 3, 4].map(n => ({
        number: n,
        goalEvents: [],
        tackleEvents: [],
        saveEvents: [],
        opponentGoalEvents: [],
        injuryEvents: [],
        substitutes: [],   // Belangrijk voor wissel-logica
        substitutions: [], // Belangrijk voor pijl-logica
        lineup: {}         // Basisopstelling, wordt aan het begin van het kwart ingevuld
      })),
      // Gastspelers niet standaard aanwezig: die worden enkel aangevinkt als ze effectief meespelen.
      playersPresent: players.filter(p => !p.isGuest).map(p => p.id),
      parentsPresent: [],
      opponent: '',
      isAway: false,
      notes: ''
    };
  };

  // 4. START NIEUWE WEDSTRIJD
  const startNewGame = async () => {
    if (players.length === 0) return;
    const game = createEmptyGame();
    const newId = game.id;

    try {
      // We maken het document direct aan in de DB zodat LiveMatch kan syncen
      await setDoc(doc(db, "games", newId.toString()), game);
      setEditBackup(null);
      setEditReturnView('dashboard');
      setCurrentGame(game);
      setView('game');
    } catch (error) {
      console.error("Fout bij aanmaken wedstrijd:", error);
    }
  };

  // WEDSTRIJD VOORBEREIDEN: nieuwe of bestaande voorbereiding (status 'planned') openen.
  const [prepGame, setPrepGame] = useState<Game | null>(null);
  // 'view' = alleen-lezen opstelling om de ploeg te briefen (met knop Aanpassen).
  const [prepMode, setPrepMode] = useState<'view' | 'edit'>('edit');
  const openPrep = (game?: Game, mode: 'view' | 'edit' = 'edit') => {
    setPrepGame(game ? JSON.parse(JSON.stringify(game)) : { ...createEmptyGame(), status: 'planned' });
    setPrepMode(mode);
    setView('prep');
  };
  const savePrep = async (game: Game) => {
    try {
      await setDoc(doc(db, "games", game.id.toString()), game);
      setPrepGame(null);
      setView('history');
    } catch (error) {
      console.error("Fout bij opslaan voorbereiding:", error);
      alert("Kon de voorbereiding niet opslaan.");
    }
  };

  // Echte wedstrijd starten vanuit een voorbereiding: alles (tegenstander, aanwezigen,
  // opstelling per kwart) wordt overgenomen. editBackup = de voorbereiding, zodat Annuleren
  // die terugzet i.p.v. alles te verwijderen.
  const startFromPlan = async (plan: Game) => {
    const game: Game = { ...plan, status: 'setup' };
    try {
      await setDoc(doc(db, "games", game.id.toString()), game);
      setEditBackup(JSON.parse(JSON.stringify(plan)));
      setEditReturnView('history');
      setCurrentGame(game);
      setView('game');
    } catch (error) {
      console.error("Fout bij starten vanuit voorbereiding:", error);
    }
  };

  // 5. WEDSTRIJD DEFINITIEF OPSLAAN
  const saveGame = async () => {
    if (currentGame) {
      try {
        // Eindresultaat vastleggen zodat dit later niet telkens herberekend moet worden
        // uit de kwarten (handig voor rapportages/AI-analyses over het seizoen).
        const finalScoreFor = currentGame.quarters.reduce((sum, q) => sum + (q.goalEvents?.length || 0), 0);
        const finalScoreAgainst = currentGame.quarters.reduce((sum, q) => sum + (q.opponentGoalEvents?.length || 0), 0);
        const result = finalScoreFor > finalScoreAgainst ? 'win' : finalScoreFor < finalScoreAgainst ? 'loss' : 'draw';

        // De status wordt in LiveMatch.tsx al op 'finished' gezet bij de laatste stap,
        // maar voor de zekerheid forceren we het hier nogmaals bij het afsluiten.
        const finalGame: Game = { ...currentGame, status: 'finished', finalScoreFor, finalScoreAgainst, result };
        await setDoc(doc(db, "games", currentGame.id.toString()), finalGame);
        setCurrentGame(null);
        setEditBackup(null);
        setView('dashboard');
      } catch (error) {
        console.error("Fout bij opslaan:", error);
        alert("Kon de wedstrijd niet opslaan.");
      }
    }
  };

  return (
    <div className={`min-h-screen ${view === 'dashboard' ? '' : 'bg-gray-50'} pb-24`}>
      {/* Startscherm: de achtergrond (grasstroken) staat vast, de kaarten scrollen eroverheen,
          zoals in de Weer-app van iPhone. Een vaste laag i.p.v. background-attachment: fixed,
          want dat laatste negeert Safari op iPhone. */}
      {view === 'dashboard' && <div aria-hidden className="dashboard-bg fixed inset-0 -z-10" />}
      {showSplash && <SplashScreen onDone={hideSplash} />}
      {/* Zachte overgang bij het wisselen van scherm: het nieuwe scherm vervaagt kort in beeld.
          Bewust enkel opacity (geen transform): een transform zou vaste elementen zoals de
          sticky knop "Nieuwe wedstrijd" en modals laten verspringen. */}
      <div key={view} className="animate-screen-in">
      {view === 'dashboard' && (
        <Dashboard
          players={players}
          games={games}
          startNewGame={startNewGame}
          canStart={players.length > 0}
          isAdminMode={isAdminMode}
          onLogoTap={handleLogoTap}
          onEditGame={(game) => editGame(game, 'dashboard')}
          onViewGame={viewGameInHistory}
          onViewPlayer={viewPlayer}
          season={season}
          onSeasonChange={setSeason}
        />
      )}

      {view === 'settings' && (
        <Settings
          players={players}
          games={games}
          isAdminMode={isAdminMode}
          initialPlayerId={openPlayerId}
          onPlayerConsumed={() => setOpenPlayerId(null)}
          returnView={playerReturnView}
          onReturn={() => { setView(playerReturnView ?? 'settings'); setPlayerReturnView(null); }}
          season={season}
          onSeasonChange={setSeason}
        />
      )}

      {/* Enkel toegankelijk in Admin-mode; wordt in Navigation.tsx ook alleen dan getoond */}
      {/* Admin-schermen blijven Nederlands, ook als de app in het Arabisch (RTL) staat. */}
      {view === 'insights' && isAdminMode && (
        <div dir="ltr" lang="nl">
          {/* Gastspelers tellen niet mee in de statistieken. Duo's en impact filteren al op
              deze spelerslijst, dus gasten verdwijnen daar ook uit. */}
          <Insights
            games={games}
            players={players.filter(p => !p.isGuest)}
            season={season}
            onSeasonChange={setSeason}
          />
        </div>
      )}

      {view === 'history' && (
        <GameHistory
          games={games}
          players={players}
          onDeleteGame={deleteGame}
          onEditGame={editGame}
          startNewGame={startNewGame}
          onPrepareGame={() => openPrep()}
          onViewPlan={(g) => openPrep(g, 'view')}
          onStartPlan={startFromPlan}
          canStart={players.length > 0}
          isAdminMode={isAdminMode}
          initialExpandedGameId={expandGameId}
          onExpandConsumed={() => setExpandGameId(null)}
          season={season}
          onSeasonChange={setSeason}
        />
      )}

      {view === 'prep' && prepGame && isAdminMode && (
        <div dir="ltr" lang="nl">
          <MatchPrep
            initialGame={prepGame}
            players={players}
            games={games}
            onSave={savePrep}
            initialMode={prepMode}
            onCancel={() => { setPrepGame(null); setView('history'); }}
          />
        </div>
      )}

      {view === 'game' && currentGame && (
        <div dir="ltr" lang="nl">
          <LiveMatch 
            currentGame={currentGame} 
            players={players} 
            onUpdateGame={setCurrentGame} 
            onSave={saveGame}
            // Let op: editBackup wordt ook gezet bij het hervatten van een nog LOPENDE wedstrijd
            // vanuit het Dashboard (niet enkel bij het bewerken van een al afgeronde wedstrijd) —
            // enkel bij status 'finished' gaat het écht om een reeds afgeronde wedstrijd die
            // bewerkt wordt, waarbij Annuleren de wijzigingen ongedaan moet maken i.p.v. verwijderen.
            isEditingCompletedGame={editBackup?.status === 'finished'}
            startedFromPlan={editBackup?.status === 'planned'}
            onCancel={async () => {
              if (currentGame) {
                try {
                  const gameRef = doc(db, "games", currentGame.id.toString());
                  if (editBackup?.status === 'finished' || editBackup?.status === 'planned') {
                    // Bewerken geannuleerd: oorspronkelijke (finished) wedstrijd terugzetten,
                    // exact zoals ze was voor het bewerken. Idem voor een wedstrijd die vanuit
                    // een voorbereiding gestart werd: de voorbereiding blijft bewaard.
                    await setDoc(gameRef, editBackup);
                  } else {
                    // Wedstrijd was (nog) niet afgerond — hetzij nieuw gestart, hetzij een lopende
                    // wedstrijd die hervat werd vanaf het Dashboard: in beide gevallen wordt de
                    // hele wedstrijd verwijderd bij Annuleren.
                    await deleteDoc(gameRef);
                  }
                } catch (error) {
                  console.error("Fout bij annuleren:", error);
                }
              }
              const returnView = editBackup?.status === 'finished' || editBackup?.status === 'planned' ? editReturnView : 'dashboard';
              setCurrentGame(null);
              setEditBackup(null);
              setView(returnView);
            }}
          />
        </div>
      )}

      </div>

      {view !== 'game' && view !== 'prep' && (
        <Navigation
          view={view}
          setView={setView}
          isAdminMode={isAdminMode}
        />
      )}
    </div>
  );
}