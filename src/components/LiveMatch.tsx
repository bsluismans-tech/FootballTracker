import React, { useRef, useState, useEffect } from 'react';
import { X, List, LayoutGrid } from 'lucide-react';
import { doc, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import type { Player, Game, Quarter } from '../types';
import { FIELD_POSITIONS } from '../utils/positions';

// Importeer de sub-componenten
import { MatchSetup } from './MatchSetup';
import { QuarterLineup } from './QuarterLineup';
import { MatchPlay } from './MatchPlay';
import { MatchReview } from './MatchReview';

interface Props {
  currentGame: Game;
  players: Player[];
  onUpdateGame: (game: Game) => void;
  onSave: () => void;
  onCancel: () => void;
  // True als dit een reeds afgeronde wedstrijd is die momenteel bewerkt wordt (dan maakt
  // Annuleren enkel de wijzigingen ongedaan); false bij een volledig nieuwe, nog lopende
  // wedstrijd (dan verwijdert Annuleren de hele wedstrijd). Bepaalt zowel het gedrag in App.tsx
  // (onCancel) als de tekst van de bevestigingspop-up hieronder.
  isEditingCompletedGame: boolean;
  // Gestart vanuit een wedstrijdvoorbereiding: Annuleren zet de voorbereiding terug.
  startedFromPlan?: boolean;
}

type Step = 'setup' | 'play' | 'review';

// Zijn alle 8 posities van dit kwart al ingevuld? Zo ja, hoeft de opstelling-wizard niet
// getoond te worden (bv. bij het bewerken van een al afgeronde wedstrijd) — je komt dan
// meteen op het actiescherm, en kan de opstelling nog altijd aanpassen via "Opstelling wijzigen".
const isLineupComplete = (quarter?: Quarter) =>
  !!quarter && FIELD_POSITIONS.every(({ value }) => quarter.lineup?.[value] != null);

export const LiveMatch: React.FC<Props> = ({ currentGame, players, onUpdateGame, onSave, onCancel, isEditingCompletedGame, startedFromPlan }) => {
  // Bij het (verder) invullen van een live wedstrijd (vanuit het Dashboard) starten we
  // meteen in het juiste kwart in plaats van opnieuw bij de opstelling.
  // Bij het bewerken van een afgeronde wedstrijd slaan we het setup-scherm over en tonen we
  // meteen de registratie van kwart 1 (via Terug kan je de setup nog altijd aanpassen).
  const [currentStep, setCurrentStep] = useState<Step>(() =>
    currentGame.status === 'active' || isEditingCompletedGame ? 'play' : 'setup'
  );
  const initialQuarterIdx = currentGame.status === 'active' && currentGame.currentQuarter
    ? Math.min(Math.max(currentGame.currentQuarter - 1, 0), 3)
    : 0;
  const [activeQuarterIdx, setActiveQuarterIdx] = useState(initialQuarterIdx);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [playViewMode, setPlayViewMode] = useState<'list' | 'quick'>('quick');

  // Aan het begin van elk kwart moet de basisopstelling bevestigd zijn voor er doelpunten/
  // tackles/... geregistreerd kunnen worden — maar staat die al volledig (bv. bij het bewerken
  // van een afgeronde wedstrijd), dan gaan we meteen naar het actiescherm.
  // Een kwart dat nog niet gestart is (geen startedAt), toont altijd eerst de opstelling ter
  // bevestiging — ook als die al volledig ingevuld is vanuit een voorbereiding. Pas bij
  // Bevestigen start de klok. Uitzondering: bij het bewerken van een afgeronde wedstrijd.
  const needsLineupStep = (quarter?: Quarter) =>
    !isLineupComplete(quarter) || (!quarter?.startedAt && !isEditingCompletedGame);
  const [quarterPhase, setQuarterPhase] = useState<'lineup' | 'actions'>(() =>
    needsLineupStep(currentGame.quarters[initialQuarterIdx]) ? 'lineup' : 'actions'
  );
  // Onderscheid tussen de allereerste, nog lege opstelling-ingave van een kwart (Terug-knop
  // moet er staan, net als bij elke andere stap) en het nadien wijzigen van een al bevestigde
  // opstelling via "Opstelling wijzigen" tijdens het lopende kwart (dan geen Terug-knop, enkel
  // Bevestigen — het kwart is al bezig, er is niets om "terug" naartoe te gaan).
  const [isEditingLineup, setIsEditingLineup] = useState(false);
  const isFirstQuarterPhaseSync = useRef(true);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isLongPress = useRef(false);
  const touchStartX = useRef<number | null>(null);

  // Horizontaal swipen om te wisselen tussen Event ingave (links) en Event list (rechts).
  const SWIPE_THRESHOLD = 50;
  const handleSwipeStart = (e: React.TouchEvent) => {
    touchStartX.current = e.touches[0].clientX;
  };
  const handleSwipeEnd = (e: React.TouchEvent) => {
    if (touchStartX.current == null) return;
    const deltaX = e.changedTouches[0].clientX - touchStartX.current;
    touchStartX.current = null;
    if (deltaX <= -SWIPE_THRESHOLD) setPlayViewMode('list');   // naar links geswipet -> rechtse view
    else if (deltaX >= SWIPE_THRESHOLD) setPlayViewMode('quick'); // naar rechts geswipet -> linkse view
  };

  // Scroll instant naar boven bij navigatie
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [currentStep, activeQuarterIdx]);

  // Telkens als we van kwart wisselen (voor- of achteruit): enkel de opstelling-wizard tonen
  // als die voor dát kwart nog niet volledig is, anders meteen naar het actiescherm.
  useEffect(() => {
    if (isFirstQuarterPhaseSync.current) {
      isFirstQuarterPhaseSync.current = false;
      return;
    }
    setQuarterPhase(needsLineupStep(currentGame.quarters[activeQuarterIdx]) ? 'lineup' : 'actions');
    setIsEditingLineup(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeQuarterIdx]);

  // Zodra het kwart écht start (opstelling bevestigd via de Bevestigen-knop hieronder), leggen
  // we het startuur vast — alle minuten van events in dit kwart worden berekend t.o.v. dit
  // tijdstip (zie MatchPlay). Bewust GEEN generiek effect op quarterPhase/activeQuarterIdx: bij
  // het overstappen naar een volgend kwart wisselen quarterPhase en activeQuarterIdx niet in
  // dezelfde render-cyclus, waardoor zo'n effect de klok al liet starten tijdens de drinkpauze,
  // vóórdat de opstelling van dat kwart bevestigd was. Zie startQuarterActions hieronder.
  const startQuarterActions = () => {
    const q = currentGame.quarters[activeQuarterIdx];
    if (q && !q.startedAt) {
      updateQuarter(activeQuarterIdx, { startedAt: new Date().toISOString() });
    }
    setQuarterPhase('actions');
  };

  // --- REAL-TIME FIREBASE SYNC ---
  // Telkens als currentGame wijzigt, sturen we de data naar de database.
  // Hierdoor verspringen de scores op de telefoons van alle andere gebruikers (LiveScoreboard).
  useEffect(() => {
    const syncToFirebase = async () => {
      // We syncen alleen als de match daadwerkelijk gestart is (niet in setup)
      if (currentStep !== 'setup' && currentGame.id) {
        const gameRef = doc(db, "games", currentGame.id.toString());
        try {
          await updateDoc(gameRef, {
            ...currentGame,
            // We houden de status op 'active' zolang we in 'play' of 'review' zitten
            status: 'active',
            // Zodat het live dashboard weet welk kwart momenteel bezig is
            currentQuarter: activeQuarterIdx + 1,
            lastUpdate: new Date().toISOString()
          });
        } catch (err) {
          console.error("Fout bij synchroniseren naar dashboard:", err);
        }
      }
    };

    syncToFirebase();
  }, [currentGame, currentStep, activeQuarterIdx]);

  // --- STATISTIEK BEREKENINGEN ---
  const totalGoals = currentGame.quarters.reduce((sum, q) => sum + q.goalEvents.length, 0);
  const totalOpponentGoals = currentGame.quarters.reduce((sum, q) => sum + q.opponentGoalEvents.length, 0);

  // --- NAVIGATIE LOGICA ---
  const handleNext = async () => {
    if (currentStep === 'setup') {
      // Match gaat van start: zet status in DB op active
      if (currentGame.id) {
        const gameRef = doc(db, "games", currentGame.id.toString());
        await updateDoc(gameRef, { status: 'active' });
      }
      // Voorbereide opstellingen opschonen: wie intussen afwezig is, verdwijnt uit de nog niet
      // gestarte kwarten; wisselspelers opnieuw afleiden (bv. een speler die toch meekwam).
      const present = new Set(currentGame.playersPresent);
      const cleanedQuarters = currentGame.quarters.map(q => {
        if (q.startedAt) return q;
        const lineup: Quarter['lineup'] = {};
        (Object.entries(q.lineup || {}) as [keyof Quarter['lineup'], number][]).forEach(([pos, id]) => {
          if (present.has(id)) lineup[pos] = id;
        });
        const onField = new Set(Object.values(lineup));
        return { ...q, lineup, substitutes: currentGame.playersPresent.filter(id => !onField.has(id)) };
      });
      // Ook lokaal op 'active' zetten (niet enkel in de database): o.a. het aantal meekijkers
      // op het registratiescherm wordt enkel opgevraagd voor een lopende wedstrijd.
      onUpdateGame({ ...currentGame, status: 'active', quarters: cleanedQuarters });
      setCurrentStep('play');
      setActiveQuarterIdx(0);
      setQuarterPhase(needsLineupStep(cleanedQuarters[0]) ? 'lineup' : 'actions');
    } else if (currentStep === 'play') {
      // Bij 'lineup' gebeurt de voortgang automatisch zodra de opstelling compleet is
      // (zie QuarterLineup's onConfirm-call), dus deze knop is dan niet zichtbaar.
      // Kwart is nu écht afgelopen: klok bevriezen op dit moment (zie getQuarterMinute), zodat
      // later bewerken/toevoegen geen onmogelijke tijd zoals "15+60'" oplevert.
      const endingQuarter = currentGame.quarters[activeQuarterIdx];
      if (endingQuarter && !endingQuarter.endedAt) {
        updateQuarter(activeQuarterIdx, { endedAt: new Date().toISOString() });
      }
      if (activeQuarterIdx < 3) {
        setActiveQuarterIdx(activeQuarterIdx + 1);
      } else {
        setCurrentStep('review');
      }
    } else {
      // MATCH OPSLAAN: Zet status op finished zodat het LiveScoreboard naar 'Laatste uitslag' verspringt
      if (currentGame.id) {
        const gameRef = doc(db, "games", currentGame.id.toString());
        await updateDoc(gameRef, { 
          status: 'finished',
          endTime: new Date().toISOString()
        });
      }
      onSave();
    }
  };

  // Rechtstreeks naar een kwart springen via de bolletjes bovenaan. Tijdens een live wedstrijd
  // enkel naar kwarten die al bezig/gespeeld zijn — vooruitspringen naar een nog niet gestart
  // kwart zou het "Einde kwart"-moment (endedAt) van de tussenliggende kwarten overslaan.
  const canJumpToQuarter = (idx: number) =>
    isEditingCompletedGame || currentStep === 'review' || idx <= activeQuarterIdx || !!currentGame.quarters[idx]?.startedAt;

  const jumpToQuarter = (idx: number) => {
    if (!canJumpToQuarter(idx)) return;
    setCurrentStep('play');
    setActiveQuarterIdx(idx);
  };

  const handleBack = () => {
    if (currentStep === 'review') {
      setCurrentStep('play');
      setActiveQuarterIdx(3);
    } else if (currentStep === 'play') {
      if (activeQuarterIdx > 0) {
        setActiveQuarterIdx(activeQuarterIdx - 1);
      } else {
        setCurrentStep('setup');
      }
    }
  };

  // --- HELPERS VOOR LONG PRESS ---
  const handlePressStart = (action: () => void) => {
    isLongPress.current = false;
    timerRef.current = setTimeout(() => {
      action();
      isLongPress.current = true;
      timerRef.current = null;
      if (window.navigator.vibrate) window.navigator.vibrate(50);
    }, 600);
  };

  const handlePressEnd = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const handleButtonClick = (action: () => void) => {
    if (isLongPress.current) {
      isLongPress.current = false;
      return;
    }
    action();
  };

  const formatDateForInput = (dateString: string) => new Date(dateString).toISOString().split('T')[0];

  const handleDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newDate = new Date(e.target.value);
    const currentTime = new Date(currentGame.date);
    newDate.setHours(currentTime.getHours(), currentTime.getMinutes());
    onUpdateGame({ ...currentGame, date: newDate.toISOString() });
  };

  const updateQuarter = (index: number, updates: any) => {
    const newQuarters = [...currentGame.quarters];
    newQuarters[index] = { ...newQuarters[index], ...updates };
    onUpdateGame({ ...currentGame, quarters: newQuarters });
  };

  const presentPlayers = players.filter(p => currentGame.playersPresent.includes(p.id));

  return (
    <div className="max-w-2xl mx-auto p-4 pb-24 select-none">
      
      {/* PROGRESS TRACKER BOVENAAN */}
      <div className="flex justify-between items-center mb-4 px-1">
        {/* Enkel het huidige kwart voluit tonen, de rest als klein bolletje — anders past dit
            samen met "Opstelling wijzigen" en "Annuleren" niet naast elkaar op een telefoonscherm. */}
        <div className="flex items-center gap-1.5 shrink-0">
          {[0, 1, 2, 3].map((idx) => {
            const isCurrent = currentStep === 'play' && activeQuarterIdx === idx;
            const isPast = (currentStep === 'play' && activeQuarterIdx > idx) || currentStep === 'review';
            if (isCurrent) {
              return (
                <div
                  key={idx}
                  className="h-7 px-2.5 rounded-lg flex items-center justify-center text-xs font-semibold bg-navy text-white shadow-sm whitespace-nowrap"
                >
                  Kwart {idx + 1}
                </div>
              );
            }
            const canJump = currentStep !== 'setup' && canJumpToQuarter(idx);
            return (
              <button
                key={idx}
                type="button"
                onClick={() => jumpToQuarter(idx)}
                disabled={!canJump}
                aria-label={`Naar kwart ${idx + 1}`}
                title={`Kwart ${idx + 1}`}
                // Ruime, onzichtbare tikzone rond het kleine bolletje (vinger-vriendelijk).
                className="-mx-1.5 w-6 h-11 flex items-center justify-center disabled:cursor-default"
              >
                <span className={`w-2.5 h-2.5 rounded-full transition-all duration-300 ${isPast ? 'bg-navy' : canJump ? 'bg-navy/30' : 'bg-gray-200'}`} />
              </button>
            );
          })}
        </div>
        <button onClick={() => setShowCancelConfirm(true)} className="text-red-600 flex items-center gap-1 font-semibold text-sm shrink-0 min-h-11 px-1">
          <X size={18} /> Annuleren
        </button>
      </div>

      {/* RENDER DE JUISTE STAP GEBASEERD OP DE STATE */}
      {currentStep === 'setup' && (
        <MatchSetup 
          currentGame={currentGame} 
          players={players} 
          onUpdateGame={onUpdateGame} 
          formatDateForInput={formatDateForInput} 
          handleDateChange={handleDateChange} 
        />
      )}

      {currentStep === 'play' && quarterPhase === 'lineup' && (
        <QuarterLineup
          quarter={currentGame.quarters[activeQuarterIdx]}
          presentPlayers={presentPlayers}
          currentGame={currentGame}
          onUpdateQuarter={(updates) => updateQuarter(activeQuarterIdx, updates)}
          onCancel={() => { setQuarterPhase('actions'); setIsEditingLineup(false); }}
          isEditing={isEditingLineup}
        />
      )}

      {currentStep === 'play' && quarterPhase === 'actions' && (
        <div onTouchStart={handleSwipeStart} onTouchEnd={handleSwipeEnd}>
          <MatchPlay
            currentGame={currentGame}
            quarter={currentGame.quarters[activeQuarterIdx]}
            activeQuarterIdx={activeQuarterIdx}
            presentPlayers={presentPlayers}
            onUpdateQuarter={(updates) => updateQuarter(activeQuarterIdx, updates)}
            handleButtonClick={handleButtonClick}
            handlePressStart={handlePressStart}
            handlePressEnd={handlePressEnd}
            onEditLineup={() => { setQuarterPhase('lineup'); setIsEditingLineup(true); }}
            viewMode={playViewMode}
          />
        </div>
      )}

      {/* VIEW-SWITCH: Event ingave (links) / Event list (rechts) — ook te wisselen door te swipen */}
      {currentStep === 'play' && quarterPhase === 'actions' && (
        <div className="flex gap-2 bg-gray-100 p-1 rounded-xl mt-4">
          <button
            onClick={() => setPlayViewMode('quick')}
            title="Event ingave"
            aria-label="Event ingave"
            className={`flex-1 py-3 rounded-lg flex items-center justify-center transition-all ${
              playViewMode === 'quick' ? 'bg-navy text-white shadow-sm' : 'text-gray-500'
            }`}
          >
            <LayoutGrid size={18} />
          </button>
          <button
            onClick={() => setPlayViewMode('list')}
            title="Event list"
            aria-label="Event list"
            className={`flex-1 py-3 rounded-lg flex items-center justify-center transition-all ${
              playViewMode === 'list' ? 'bg-navy text-white shadow-sm' : 'text-gray-500'
            }`}
          >
            <List size={18} />
          </button>
        </div>
      )}

      {currentStep === 'review' && (
        <MatchReview
          currentGame={currentGame}
          players={players}
          totalGoals={totalGoals}
          totalOpponentGoals={totalOpponentGoals}
          onUpdateGame={onUpdateGame}
        />
      )}


{/* STICKY NAVIGATIE ONDERAAN */}
<div className="fixed bottom-0 left-0 right-0 p-4 bg-gradient-to-t from-white via-white to-transparent z-50">
  <div className="max-w-2xl mx-auto flex gap-3">

    {/* TERUG KNOP (Alleen tonen als we niet in setup zitten, en niet tijdens het wijzigen van
        een al bevestigde opstelling tijdens een lopend kwart — daar hoort enkel Bevestigen) */}
    {currentStep !== 'setup' && !(quarterPhase === 'lineup' && isEditingLineup) && (
      <button
        onClick={handleBack}
        className="flex-none w-20 bg-white ring-1 ring-navy/15 text-navy py-3.5 rounded-xl font-bold active:scale-95 transition-all flex items-center justify-center shadow-sm"
        title="Terug"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
          <path d="m15 18-6-6 6-6"/>
        </svg>
      </button>
    )}

    {/* BEVESTIGEN-KNOP tijdens de opstelling-wizard: pas actief zodra alle 8 posities ingevuld zijn */}
    {currentStep === 'play' && quarterPhase === 'lineup' ? (
      <button
        onClick={() => { startQuarterActions(); setIsEditingLineup(false); }}
        disabled={!isLineupComplete(currentGame.quarters[activeQuarterIdx])}
        className={`flex-1 py-3.5 rounded-xl text-base font-semibold leading-none active:scale-95 transition-all ${
          isLineupComplete(currentGame.quarters[activeQuarterIdx])
            ? 'bg-volt text-navy shadow-lg shadow-navy/20'
            : 'bg-gray-200 text-gray-500 cursor-not-allowed'
        }`}
      >
        Bevestigen
      </button>
    ) : (
      /* START / VOLGENDE / OPSLAAN KNOP */
      <button
        onClick={handleNext}
        className="flex-1 bg-volt text-navy py-3.5 rounded-xl text-base font-semibold leading-none shadow-lg shadow-navy/20 active:scale-95 transition-all"
      >
        {currentStep === 'setup' && 'Opstelling ingeven'}
        {currentStep === 'play' && (activeQuarterIdx < 3 ? `Einde kwart ${activeQuarterIdx + 1}` : 'Einde wedstrijd')}
        {currentStep === 'review' && 'Match opslaan'}
      </button>
    )}
  </div>
</div>




      {/* ANNULEER CONFIRMATION POP-UP */}
      {showCancelConfirm && (
        <div className="fixed inset-0 bg-black/30 z-[60] flex items-center justify-center px-4" onMouseDown={() => setShowCancelConfirm(false)}>
          <div className="bg-white p-6 rounded-2xl shadow-2xl max-w-xs w-full select-none" onMouseDown={e => e.stopPropagation()}>
            <div className="mb-6 text-lg font-bold text-navy">
              {isEditingCompletedGame ? (
                <>
                  Bewerken annuleren?{' '}
                  <span className="text-sm font-normal block mt-1 text-gray-500">
                    De wijzigingen die je maakte worden ongedaan gemaakt. De wedstrijd blijft bestaan zoals ze was.
                  </span>
                </>
              ) : startedFromPlan ? (
                <>
                  Wedstrijd annuleren?{' '}
                  <span className="text-sm font-normal block mt-1 text-gray-500">
                    Wat je registreerde wordt gewist. De voorbereiding blijft bewaard.
                  </span>
                </>
              ) : (
                <>
                  Wil je de wedstrijd annuleren?{' '}
                  <span className="text-sm font-normal block mt-1 text-gray-500">
                    De hele wedstrijd wordt verwijderd.
                  </span>
                </>
              )}
            </div>
            <div className="flex justify-end gap-3">
              <button className="px-5 py-3 rounded-lg font-semibold text-navy bg-gray-100 hover:bg-gray-200 transition" onClick={() => setShowCancelConfirm(false)}>Nee</button>
              <button className="px-5 py-3 rounded-lg font-semibold bg-red-600 text-white hover:bg-red-700 transition" onClick={async () => { 
                await onCancel();
                setShowCancelConfirm(false); 
              }}>Ja</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};