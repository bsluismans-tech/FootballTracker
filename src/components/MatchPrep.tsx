import React, { useMemo, useState, useEffect, useRef } from 'react';
import { X, Wand2, Pin, PinOff, Lock, Unlock, ArrowUpRight, ArrowLeftRight, Hand, Trash2, Pencil, ArrowRight } from 'lucide-react';
import type { FieldPosition, Game, Player } from '../types';
import { MatchSetup } from './MatchSetup';
import { FORMATION_ROWS, POSITION_LABELS, POSITION_SHORT_LABELS } from '../utils/positions';
import { getSeasonId } from '../utils/season';
import {
  benchFor, buildPlayerProfiles, generatePlan, POSITION_CATEGORY, POSITION_CODES,
  POSITIONS, QUARTERS, summarizePlan, type PlaytimePreference, type QuarterLineupMap,
} from '../utils/lineupPlanner';

// Wedstrijd voorbereiden (enkel admin, dus Nederlandstalig): gegevens + aanwezigen + speeltijd,
// daarna per kwart de opstelling (met vastzetten en automatisch genereren), en een overzicht met
// controle. Wordt bewaard als wedstrijd met status 'planned'.

interface Props {
  initialGame: Game;
  players: Player[];
  games: Game[];
  onSave: (game: Game) => Promise<void> | void;
  onCancel: () => void;
  // 'view' = alleen-lezen "Opstelling" om de ploeg te briefen (met knop Aanpassen);
  // 'edit' = voorbereiden/bewerken.
  initialMode?: 'view' | 'edit';
}

type Step = 'setup' | 'lineup';

const emptyPins = (): QuarterLineupMap[] => Array.from({ length: QUARTERS }, () => ({}));

export const MatchPrep: React.FC<Props> = ({ initialGame, players, games, onSave, onCancel, initialMode = 'edit' }) => {
  const [game, setGame] = useState<Game>(initialGame);
  const [isViewing, setIsViewing] = useState(initialMode === 'view');
  const [step, setStep] = useState<Step>(initialMode === 'view' ? 'lineup' : 'setup');
  const [quarterIdx, setQuarterIdx] = useState(0);
  const [pins, setPins] = useState<QuarterLineupMap[]>(() =>
    Array.from({ length: QUARTERS }, (_, k) => ({ ...(initialGame.plan?.pins?.[k] || {}) }))
  );
  const [playtime, setPlaytime] = useState<Record<number, PlaytimePreference>>(() => {
    const m: Record<number, PlaytimePreference> = {};
    Object.entries(initialGame.plan?.playtime || {}).forEach(([id, v]) => { m[+id] = v; });
    return m;
  });
  const [pickerPos, setPickerPos] = useState<FieldPosition | null>(null);
  const [message, setMessage] = useState<{ kind: 'error' | 'warning' | 'info'; text: string } | null>(null);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => { window.scrollTo({ top: 0, behavior: 'instant' }); }, [step]);

  const presentPlayers = useMemo(
    () => players.filter(p => game.playersPresent.includes(p.id)).sort((a, b) => a.name.localeCompare(b.name)),
    [players, game.playersPresent]
  );
  const presentIds = presentPlayers.map(p => p.id);
  const profiles = useMemo(() => buildPlayerProfiles(games, players), [games, players]);
  const name = (id?: number) => (id != null ? players.find(p => p.id === id)?.name : undefined);
  const lineups: QuarterLineupMap[] = game.quarters.map(q => q.lineup || {});

  const setLineups = (newLineups: QuarterLineupMap[]) => {
    setGame(g => ({
      ...g,
      quarters: g.quarters.map((q, k) => ({ ...q, lineup: newLineups[k], substitutes: benchFor(newLineups[k], g.playersPresent) })),
    }));
  };

  // Afwezig gemaakte spelers verdwijnen uit de opstellingen en vastgezette plekken.
  const updateSetup = (updated: Game) => {
    const present = new Set(updated.playersPresent);
    const clean = (lu: QuarterLineupMap) => {
      const out: QuarterLineupMap = {};
      (Object.entries(lu) as [FieldPosition, number][]).forEach(([pos, id]) => { if (present.has(id)) out[pos] = id; });
      return out;
    };
    setPins(prev => prev.map(clean));
    setGame({
      ...updated,
      quarters: updated.quarters.map(q => {
        const lu = clean(q.lineup || {});
        return { ...q, lineup: lu, substitutes: benchFor(lu, updated.playersPresent) };
      }),
    });
  };

  const formatDateForInput = (d: string) => new Date(d).toISOString().split('T')[0];
  const handleDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.value) return;
    const newDate = new Date(e.target.value);
    const current = new Date(game.date);
    newDate.setHours(current.getHours(), current.getMinutes());
    setGame(g => ({ ...g, date: newDate.toISOString(), seasonId: getSeasonId(newDate) }));
  };

  // Horizontaal swipen wisselt van kwart: naar links = volgend kwart, naar rechts = vorig.
  // Enkel als de beweging duidelijk horizontaal is, zodat verticaal scrollen niet stoort.
  const SWIPE_THRESHOLD = 50;
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const handleSwipeStart = (e: React.TouchEvent) => {
    touchStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };
  const handleSwipeEnd = (e: React.TouchEvent) => {
    if (!touchStart.current) return;
    const dx = e.changedTouches[0].clientX - touchStart.current.x;
    const dy = e.changedTouches[0].clientY - touchStart.current.y;
    touchStart.current = null;
    if (Math.abs(dx) < SWIPE_THRESHOLD || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    setQuarterIdx(k => (dx < 0 ? Math.min(QUARTERS - 1, k + 1) : Math.max(0, k - 1)));
  };

  // --- Opstelling bewerken ---
  const lineup = lineups[quarterIdx];
  const quarterPins = pins[quarterIdx];
  const prevLineup = quarterIdx > 0 ? lineups[quarterIdx - 1] : null;
  const prevPosOf = (id: number): FieldPosition | undefined =>
    prevLineup ? (Object.entries(prevLineup) as [FieldPosition, number][]).find(([, pid]) => pid === id)?.[0] : undefined;

  const updatePins = (k: number, newPins: QuarterLineupMap) => setPins(prev => prev.map((p, i) => (i === k ? newPins : p)));

  // Speler op een positie zetten (= vastzetten). Stond hij al elders in dit kwart, dan wisselt
  // hij van plaats met wie er nu staat.
  const placePlayer = (pos: FieldPosition, playerId: number) => {
    const newLineup = { ...lineup };
    const newPins = { ...quarterPins };
    const fromPos = (Object.entries(newLineup) as [FieldPosition, number][]).find(([, id]) => id === playerId)?.[0];
    const occupant = newLineup[pos];
    if (fromPos) {
      delete newLineup[fromPos];
      if (newPins[fromPos] === playerId) delete newPins[fromPos];
      if (occupant != null) newLineup[fromPos] = occupant;
    }
    newLineup[pos] = playerId;
    newPins[pos] = playerId;
    setLineups(lineups.map((lu, k) => (k === quarterIdx ? newLineup : lu)));
    updatePins(quarterIdx, newPins);
    setPickerPos(null);
  };

  const clearPosition = (pos: FieldPosition) => {
    const newLineup = { ...lineup };
    const newPins = { ...quarterPins };
    delete newLineup[pos];
    delete newPins[pos];
    setLineups(lineups.map((lu, k) => (k === quarterIdx ? newLineup : lu)));
    updatePins(quarterIdx, newPins);
    setPickerPos(null);
  };

  const togglePin = (pos: FieldPosition) => {
    const newPins = { ...quarterPins };
    if (newPins[pos] != null) delete newPins[pos];
    else if (lineup[pos] != null) newPins[pos] = lineup[pos];
    updatePins(quarterIdx, newPins);
    setPickerPos(null);
  };

  const allPinned = POSITIONS.every(pos => lineup[pos] != null && quarterPins[pos] === lineup[pos]);
  const pinWholeQuarter = () => updatePins(quarterIdx, allPinned ? {} : { ...lineup });

  const handleGenerate = () => {
    const res = generatePlan({ players: presentPlayers, profiles, playtime, pins });
    if (!res.ok) { setMessage({ kind: 'error', text: res.error }); return; }
    setLineups(res.lineups);
    setMessage(res.relaxed
      ? { kind: 'warning', text: 'Niet iedereen kon op een vertrouwde positie: die plekken staan oranje in het overzicht hieronder.' }
      : null);
  };

  const resetAll = () => {
    setPins(emptyPins());
    setLineups(emptyPins());
    setMessage(null);
  };

  // Speler-hint: de posities waar hij de laatste wedstrijden het vaakst stond.
  const usualPositions = (id: number): string => {
    const prof = profiles[id];
    if (!prof?.hasHistory) return 'nog weinig gespeeld';
    return (Object.entries(prof.positionCounts) as [FieldPosition, number][])
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([pos]) => POSITION_CODES[pos])
      .join(', ');
  };

  const { rows } = useMemo(
    () => summarizePlan(lineups, presentPlayers, profiles, playtime),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [game.quarters, presentPlayers, profiles, playtime]
  );

  const handleSave = async () => {
    setIsSaving(true);
    const planPlaytime: Record<string, 'minder' | 'meer' | 'alles'> = {};
    Object.entries(playtime).forEach(([id, v]) => {
      if (v !== 'normaal' && game.playersPresent.includes(+id)) planPlaytime[id] = v;
    });
    try {
      await onSave({ ...game, status: 'planned', plan: { pins, playtime: planPlaytime } });
    } finally {
      setIsSaving(false);
    }
  };

  // --- Render-onderdelen ---
  const matchup = game.isAway ? `${game.opponent || 'Tegenstander'} - Kaulille` : `Kaulille - ${game.opponent || 'Tegenstander'}`;
  const stepTitle = isViewing ? 'Opstelling' : step === 'setup' ? 'Voorbereiding' : 'Opstelling per kwart';

  const renderPitch = () => (
    <div className="bg-green-50 rounded-2xl border-2 border-green-100 p-4 pt-6 pb-5 space-y-6">
      {FORMATION_ROWS.map((row, i) => (
        <div key={i} className="flex justify-center gap-2">
          {row.map(pos => {
            const id = lineup[pos];
            const playerName = name(id);
            const pinned = id != null && quarterPins[pos] === id;
            const prevPos = id != null ? prevPosOf(id) : undefined;
            const comesIn = quarterIdx > 0 && id != null && prevPos == null;
            const moved = quarterIdx > 0 && id != null && prevPos != null && prevPos !== pos;
            const wingOffset =
              pos === 'verdediger_links' || pos === 'verdediger_rechts' ? '-translate-y-8'
              : pos === 'aanvaller_links' || pos === 'aanvaller_rechts' ? 'translate-y-8' : '';
            return (
              <button
                key={pos}
                onClick={() => { if (!isViewing) setPickerPos(pos); }}
                className={`relative w-20 h-12 rounded-xl border-2 flex flex-col items-center justify-center text-center px-1 transition-all active:scale-95 ${wingOffset} ${
                  playerName ? (pinned ? 'border-navy bg-white' : 'border-navy/25 bg-white') : 'border-dashed border-gray-300 bg-white/60'
                }`}
              >
                <span className="text-[11px] font-medium leading-tight text-gray-500">{POSITION_SHORT_LABELS[pos]}</span>
                <span className={`text-xs font-bold truncate max-w-full ${playerName ? 'text-navy' : 'text-gray-400'}`}>{playerName || '—'}</span>
                {pinned && !isViewing && (
                  <span className="absolute -top-2 -start-2 w-5 h-5 rounded-full bg-navy text-white flex items-center justify-center shadow">
                    <Pin size={11} />
                  </span>
                )}
                {comesIn && (
                  <span className="absolute -top-2 -end-2 px-1.5 h-5 rounded-md bg-volt text-navy text-[10px] font-bold flex items-center gap-0.5 shadow">
                    <ArrowUpRight size={10} strokeWidth={3} />IN
                  </span>
                )}
                {moved && (
                  <span title={`Was ${POSITION_LABELS[prevPos!].toLowerCase()}`} className="absolute -top-2 -end-2 w-5 h-5 rounded-full bg-amber-400 text-navy flex items-center justify-center shadow">
                    <ArrowLeftRight size={11} strokeWidth={3} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );

  const renderPicker = () => {
    if (!pickerPos) return null;
    const pos = pickerPos;
    const cat = POSITION_CATEGORY[pos];
    const currentId = lineup[pos];
    const candidates = presentPlayers
      .filter(p => p.id !== currentId)
      .map(p => ({ p, fits: !!profiles[p.id]?.allowedCategories.includes(cat), count: profiles[p.id]?.positionCounts[pos] || 0 }))
      .sort((a, b) => Number(b.fits) - Number(a.fits) || b.count - a.count || a.p.name.localeCompare(b.p.name));
    return (
      <div className="fixed inset-0 bg-black/30 z-[60] flex items-end sm:items-center justify-center" onMouseDown={() => setPickerPos(null)}>
        <div className="bg-white w-full max-w-md rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[80vh] flex flex-col" onMouseDown={e => e.stopPropagation()}>
          <div className="p-4 border-b border-navy/5 flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-gray-500">Kwart {quarterIdx + 1}</p>
              <h3 className="text-base font-semibold text-navy">{POSITION_LABELS[pos]}</h3>
            </div>
            <button onClick={() => setPickerPos(null)} aria-label="Sluiten" className="p-2 text-gray-500"><X size={20} /></button>
          </div>
          {currentId != null && (
            <div className="p-3 flex gap-2 border-b border-navy/5">
              <button onClick={() => togglePin(pos)} className="flex-1 h-10 rounded-lg bg-navy/5 text-navy text-sm font-semibold flex items-center justify-center gap-1.5">
                {quarterPins[pos] === currentId ? <><PinOff size={15} /> {name(currentId)} vrijgeven</> : <><Pin size={15} /> {name(currentId)} vastzetten</>}
              </button>
              <button onClick={() => clearPosition(pos)} className="h-10 px-3 rounded-lg bg-red-50 text-red-600 text-sm font-semibold flex items-center gap-1.5">
                <Trash2 size={15} /> Leeg
              </button>
            </div>
          )}
          <div className="overflow-y-auto p-2">
            {candidates.map(({ p, fits }) => {
              return (
                <button
                  key={p.id}
                  onClick={() => placePlayer(pos, p.id)}
                  className="w-full text-start px-3 py-2.5 rounded-lg flex items-center gap-3 active:bg-navy/5"
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      {p.isKeeper && <Hand size={12} className="text-navy/50" />}
                      <span className={`font-semibold ${fits ? 'text-navy' : 'text-gray-400'}`}>{p.name}</span>
                      {!fits && <span className="text-[11px] font-medium text-amber-600">nieuwe positie</span>}
                    </div>
                    <p className="text-xs text-gray-500 truncate">Meestal: {usualPositions(p.id)}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  };

  const bench = benchFor(lineup, presentIds);
  const canProceedFromSetup = presentIds.length >= 8;
  const lineupComplete = lineups.every(lu => POSITIONS.every(pos => lu[pos] != null));

  return (
    <div className="max-w-2xl mx-auto p-4 pb-28 select-none">
      <div className="flex justify-between items-center mb-4 px-1 gap-2">
        <div className="min-w-0">
          <h1 className="font-display text-3xl font-semibold text-navy leading-none truncate">{stepTitle}</h1>
          {isViewing && (
            <p className="text-sm font-medium text-gray-500 mt-1 truncate">
              {matchup} · {new Date(game.date).toLocaleDateString('nl-BE', { weekday: 'short', day: 'numeric', month: 'short' })}
            </p>
          )}
        </div>
        {isViewing ? (
          <button onClick={onCancel} className="text-navy flex items-center gap-1 font-semibold text-sm shrink-0 min-h-11 px-1">
            <X size={18} /> Sluiten
          </button>
        ) : (
          <button onClick={() => setShowCancelConfirm(true)} className="text-red-600 flex items-center gap-1 font-semibold text-sm shrink-0 min-h-11 px-1">
            <X size={18} /> Annuleren
          </button>
        )}
      </div>

      {step === 'setup' && (
        <div className="space-y-4">
          <MatchSetup
            currentGame={game}
            players={players}
            onUpdateGame={updateSetup}
            formatDateForInput={formatDateForInput}
            handleDateChange={handleDateChange}
          />
          <div className="bg-white p-4 rounded-2xl shadow-sm ring-1 ring-navy/5">
            <h3 className="text-base font-semibold text-navy mb-1">Speeltijd</h3>
            <p className="text-xs text-gray-500 mb-3">
              Standaard krijgt iedereen evenveel speeltijd. Met "meer" en "minder" geef je een speler meer of minder speeltijd; met "alles" speelt hij alle kwarten (bv. de keeper).
            </p>
            <div className="divide-y divide-navy/5">
              {presentPlayers.map(p => {
                const value = playtime[p.id] || 'normaal';
                return (
                  <div key={p.id} className="flex items-center justify-between py-2 gap-2">
                    <span className="font-semibold text-navy text-sm truncate">{p.name}</span>
                    <div className="flex bg-gray-100 rounded-lg p-0.5 shrink-0">
                      {(['minder', 'normaal', 'meer', 'alles'] as PlaytimePreference[]).map(opt => (
                        <button
                          key={opt}
                          onClick={() => setPlaytime(prev => ({ ...prev, [p.id]: opt }))}
                          className={`px-2 h-8 rounded-md text-xs font-semibold capitalize transition-all ${
                            value === opt ? (opt === 'normaal' ? 'bg-white text-navy shadow-sm' : 'bg-navy text-white shadow-sm') : 'text-gray-500'
                          }`}
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {step === 'lineup' && (
        <div className="space-y-4" onTouchStart={handleSwipeStart} onTouchEnd={handleSwipeEnd}>
          <div className="flex gap-1.5 bg-gray-100 p-1 rounded-xl">
            {Array.from({ length: QUARTERS }, (_, k) => {
              const complete = POSITIONS.every(pos => lineups[k][pos] != null);
              return (
                <button
                  key={k}
                  onClick={() => setQuarterIdx(k)}
                  className={`flex-1 h-10 rounded-lg text-sm font-semibold flex items-center justify-center gap-1 transition-all ${
                    quarterIdx === k ? 'bg-navy text-white shadow-sm' : 'text-navy'
                  }`}
                >
                  Q{k + 1}
                  {complete && <span className={`w-1.5 h-1.5 rounded-full ${quarterIdx === k ? 'bg-volt' : 'bg-navy/40'}`} />}
                </button>
              );
            })}
          </div>

          {renderPitch()}

          <div className="bg-white p-4 rounded-2xl shadow-sm ring-1 ring-navy/5">
            <h3 className="text-sm font-semibold text-navy mb-2">Wissels kwart {quarterIdx + 1}</h3>
            {(() => {
              // Wissels t.o.v. het vorige kwart als paren UIT -> IN. Eerst koppelen we wie
              // exact de plaats inneemt van wie eruit gaat, de rest in volgorde.
              const fieldPos = (id: number) => (Object.entries(lineup) as [FieldPosition, number][]).find(([, pid]) => pid === id)?.[0];
              const outgoing = quarterIdx > 0 ? bench.filter(id => prevPosOf(id) != null) : [];
              const incoming = quarterIdx > 0 ? (Object.values(lineup) as number[]).filter(id => prevPosOf(id) == null) : [];
              const pairs: { out?: number; in?: number }[] = [];
              const restIn = [...incoming];
              const restOut: number[] = [];
              outgoing.forEach(out => {
                const idx = restIn.findIndex(inn => fieldPos(inn) === prevPosOf(out));
                if (idx >= 0) pairs.push({ out, in: restIn.splice(idx, 1)[0] });
                else restOut.push(out);
              });
              restOut.forEach((out, n) => pairs.push({ out, in: restIn[n] }));
              restIn.slice(restOut.length).forEach(inn => pairs.push({ in: inn }));
              const stayOnBench = bench.filter(id => !outgoing.includes(id));
              // Spelers die blijven staan maar van positie wisselen.
              const positionChanges = quarterIdx > 0
                ? (Object.entries(lineup) as [FieldPosition, number][])
                    .filter(([pos, id]) => prevPosOf(id) != null && prevPosOf(id) !== pos)
                    .map(([pos, id]) => ({ id, from: prevPosOf(id)!, to: pos }))
                : [];

              const Out = ({ id }: { id: number }) => (
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <span className="px-1.5 py-0.5 rounded bg-red-500 text-white text-[10px] font-bold shrink-0">UIT</span>
                  <span className="text-sm font-semibold text-navy truncate">{name(id)}</span>
                </span>
              );
              const In = ({ id }: { id: number }) => (
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <span className="px-1.5 py-0.5 rounded bg-green-600 text-white text-[10px] font-bold shrink-0">IN</span>
                  <span className="text-sm font-semibold text-navy truncate">{name(id)}</span>
                </span>
              );

              return (
                <>
                  {pairs.length > 0 && (
                    <div className="space-y-1.5 mb-3">
                      {pairs.map((pr, n) => {
                        const pos = pr.in != null ? fieldPos(pr.in) : undefined;
                        return (
                          <div key={n} className="flex items-center gap-2 flex-wrap">
                            {pr.out != null && <Out id={pr.out} />}
                            {pr.out != null && pr.in != null && <ArrowLeftRight size={13} className="text-gray-400 shrink-0" />}
                            {pr.in != null && <In id={pr.in} />}
                            {pos && <span className="text-xs text-gray-400">({POSITION_LABELS[pos].toLowerCase()})</span>}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {positionChanges.length > 0 && (
                    <div className="space-y-1.5 mb-3">
                      <p className="text-xs font-semibold text-gray-500">Positiewissel</p>
                      {positionChanges.map(c => (
                        <div key={c.id} className="flex items-center gap-2 flex-wrap text-sm">
                          <span className="font-semibold text-navy">{name(c.id)}</span>
                          <span className="text-gray-500">{POSITION_LABELS[c.from].toLowerCase()}</span>
                          <ArrowRight size={13} className="text-amber-500 shrink-0" />
                          <span className="text-navy font-medium">{POSITION_LABELS[c.to].toLowerCase()}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {quarterIdx > 0 && pairs.length === 0 && positionChanges.length === 0 && <p className="text-xs text-gray-500 mb-2">Geen wissels t.o.v. kwart {quarterIdx}.</p>}
                  {stayOnBench.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs text-gray-500">{quarterIdx > 0 ? 'Blijft op de bank:' : 'Op de bank:'}</span>
                      {stayOnBench.map(id => (
                        <span key={id} className="px-2.5 py-1 rounded-md text-xs font-semibold bg-gray-100 text-gray-600">{name(id)}</span>
                      ))}
                    </div>
                  )}
                  {bench.length === 0 && pairs.length === 0 && <p className="text-xs text-gray-500">Geen wisselspelers.</p>}
                </>
              );
            })()}
          </div>

          {!isViewing && message && (
            <div className={`p-3 rounded-xl text-sm font-medium ${
              message.kind === 'error' ? 'bg-red-50 text-red-700' : message.kind === 'warning' ? 'bg-amber-50 text-amber-800' : 'bg-volt-soft text-volt-ink'
            }`}>
              {message.text}
            </div>
          )}

          {!isViewing && <>
          <div className="grid grid-cols-2 gap-2">
            <button onClick={pinWholeQuarter} className="h-11 rounded-xl bg-white ring-1 ring-navy/10 text-navy text-sm font-semibold flex items-center justify-center gap-1.5 active:scale-[0.98]">
              {allPinned ? <><Unlock size={15} /> Kwart vrijgeven</> : <><Lock size={15} /> Kwart vastzetten</>}
            </button>
            <button onClick={resetAll} className="h-11 rounded-xl bg-white ring-1 ring-navy/10 text-gray-600 text-sm font-semibold flex items-center justify-center gap-1.5 active:scale-[0.98]">
              <Trash2 size={15} /> Alles wissen
            </button>
          </div>
          <button onClick={handleGenerate} className="w-full h-12 rounded-xl bg-navy text-white font-semibold flex items-center justify-center gap-2 shadow-md active:scale-[0.98]">
            <Wand2 size={18} className="text-volt" /> Genereer opstelling
          </button>
          <p className="text-xs text-gray-500 text-center px-4">
            Vastgezette spelers (<Pin size={11} className="inline -mt-0.5" />) blijven staan; de rest wordt verdeeld op basis van speeltijd en de posities waar ze de laatste wedstrijden speelden.
          </p>
          </>}

          {/* Overzicht per speler: altijd zichtbaar onder de opstelling */}
          <h3 className="text-base font-semibold text-navy px-1 pt-2">Overzicht spelers</h3>
          <div className="bg-white rounded-2xl shadow-sm ring-1 ring-navy/5 overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-gray-500 border-b border-navy/5">
                  <th className="text-start font-semibold px-3 py-2">Speler</th>
                  {Array.from({ length: QUARTERS }, (_, k) => (
                    <th key={k} className={`font-semibold px-1 py-2 w-11 ${k === quarterIdx ? 'text-navy bg-navy/5' : ''}`}>Q{k + 1}</th>
                  ))}
                  <th className="font-semibold px-2 py-2 w-10">Tot.</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.playerId} className="border-b border-navy/5 last:border-0">
                    <td className="px-3 py-2 font-semibold text-navy truncate max-w-[7rem]">
                      {name(r.playerId)}
                      {playtime[r.playerId] && playtime[r.playerId] !== 'normaal' && (
                        <span className="ms-1 text-[10px] font-semibold text-gray-400">{playtime[r.playerId]}</span>
                      )}
                    </td>
                    {r.quarters.map((pos, k) => {
                      const unusual = r.unusual.some(u => u.quarter === k + 1);
                      return (
                        <td key={k} className={`px-1 py-2 text-center ${k === quarterIdx ? 'bg-navy/5' : ''}`}>
                          {pos ? (
                            <span className={`inline-block min-w-8 px-1 py-0.5 rounded text-xs font-bold ${
                              unusual ? 'bg-amber-100 text-amber-800' : pos === 'keeper' ? 'bg-volt-soft text-volt-ink' : 'bg-navy/5 text-navy'
                            }`}>
                              {POSITION_CODES[pos]}
                            </span>
                          ) : <span className="text-gray-300 text-xs">bank</span>}
                        </td>
                      );
                    })}
                    <td className="px-2 py-2 text-center font-display text-lg font-bold text-navy tabular-nums">{r.total}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {renderPicker()}

      {/* STICKY NAVIGATIE ONDERAAN */}
      <div className="fixed bottom-0 left-0 right-0 p-4 bg-gradient-to-t from-white via-white to-transparent z-50">
        <div className="max-w-2xl mx-auto flex gap-3">
          {isViewing && (
            <button
              onClick={() => setIsViewing(false)}
              className="flex-1 bg-white ring-1 ring-navy/15 text-navy py-3.5 rounded-xl text-base font-semibold leading-none shadow-sm active:scale-95 transition-all flex items-center justify-center gap-2"
            >
              <Pencil size={16} /> Aanpassen
            </button>
          )}
          {!isViewing && step !== 'setup' && (
            <button
              onClick={() => setStep('setup')}
              className="flex-none w-20 bg-white ring-1 ring-navy/15 text-navy py-3.5 rounded-xl font-bold active:scale-95 transition-all flex items-center justify-center shadow-sm"
              title="Terug"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6"/></svg>
            </button>
          )}
          {step === 'setup' && (
            <button
              onClick={() => setStep('lineup')}
              disabled={!canProceedFromSetup}
              className="flex-1 bg-volt text-navy py-3.5 rounded-xl text-base font-semibold leading-none shadow-lg shadow-navy/20 active:scale-95 transition-all disabled:bg-gray-200 disabled:text-gray-500 disabled:shadow-none"
            >
              {canProceedFromSetup ? 'Opstelling maken' : `Minstens 8 spelers nodig (${presentIds.length})`}
            </button>
          )}
          {!isViewing && step === 'lineup' && (
            <button
              onClick={handleSave}
              disabled={isSaving}
              className="flex-1 bg-volt text-navy py-3.5 rounded-xl text-base font-semibold leading-none shadow-lg shadow-navy/20 active:scale-95 transition-all disabled:opacity-60"
            >
              {lineupComplete ? 'Voorbereiding opslaan' : 'Opslaan (nog niet volledig)'}
            </button>
          )}
        </div>
      </div>

      {showCancelConfirm && (
        <div className="fixed inset-0 bg-black/30 z-[60] flex items-center justify-center px-4" onMouseDown={() => setShowCancelConfirm(false)}>
          <div className="bg-white p-6 rounded-2xl shadow-2xl max-w-xs w-full select-none" onMouseDown={e => e.stopPropagation()}>
            <div className="mb-6 text-lg font-bold text-navy">
              Voorbereiding annuleren?
              <span className="text-sm font-normal block mt-1 text-gray-500">Wijzigingen die je nog niet opsloeg, gaan verloren.</span>
            </div>
            <div className="flex justify-end gap-3">
              <button className="px-5 py-3 rounded-lg font-semibold text-navy bg-gray-100" onClick={() => setShowCancelConfirm(false)}>Nee</button>
              <button className="px-5 py-3 rounded-lg font-semibold bg-red-600 text-white" onClick={onCancel}>Ja</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
