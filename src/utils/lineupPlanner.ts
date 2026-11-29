// Opstellingsgenerator voor de wedstrijdvoorbereiding: verdeelt 4 kwarten x 8 posities over de
// aanwezige spelers, met eerlijke speeltijd, posities die de speler gewoon is (afgeleid uit de
// vorige wedstrijden), door de trainer vastgezette spelers, en zoveel mogelijk continuïteit
// (zelfde positie als het vorige kwart).
//
// Aanpak: (1) bepaal per kandidaat wie welk kwart op de bank zit (gerandomiseerd, honderden
// kandidaten), (2) wijs per kwart de posities optimaal toe (exact, via DP over 8 posities),
// (3) hou de kandidaat met de beste totaalscore. Bij 12-14 spelers duurt dit enkele ms.

import type { FieldPosition, Game, Player } from '../types';
import { FIELD_POSITIONS } from './positions';

export type PositionCategory = 'keeper' | 'verdediger' | 'middenvelder' | 'aanvaller';
// 'alles' = speelt alle 4 kwarten (bv. de keeper).
export type PlaytimePreference = 'minder' | 'normaal' | 'meer' | 'alles';
export type QuarterLineupMap = Partial<Record<FieldPosition, number>>;

export const POSITIONS: FieldPosition[] = FIELD_POSITIONS.map(p => p.value);
export const QUARTERS = 4;
export const FIELD_SIZE = 8;

export const POSITION_CATEGORY: Record<FieldPosition, PositionCategory> = {
  keeper: 'keeper',
  verdediger_links: 'verdediger',
  verdediger_centraal: 'verdediger',
  verdediger_rechts: 'verdediger',
  middenvelder: 'middenvelder',
  aanvaller_links: 'aanvaller',
  spits: 'aanvaller',
  aanvaller_rechts: 'aanvaller',
};

export const CATEGORY_LABELS: Record<PositionCategory, string> = {
  keeper: 'Keeper',
  verdediger: 'Verdediger',
  middenvelder: 'Middenvelder',
  aanvaller: 'Aanvaller',
};

// Korte codes voor de samenvattingstabel.
export const POSITION_CODES: Record<FieldPosition, string> = {
  keeper: 'K',
  verdediger_links: 'VL',
  verdediger_centraal: 'VC',
  verdediger_rechts: 'VR',
  middenvelder: 'M',
  aanvaller_links: 'AL',
  spits: 'S',
  aanvaller_rechts: 'AR',
};

// ---------------------------------------------------------------------------------------------
// Spelersprofiel uit de historiek
// ---------------------------------------------------------------------------------------------

export interface PlayerProfile {
  playerId: number;
  totalQuarters: number;
  positionCounts: Partial<Record<FieldPosition, number>>;
  categoryCounts: Partial<Record<PositionCategory, number>>;
  // Categorieën die de speler "gewoon" is. Bij te weinig historiek: alle veldposities.
  allowedCategories: PositionCategory[];
  hasHistory: boolean;
}

const HISTORY_GAMES = 12;
const MIN_HISTORY_QUARTERS = 4;

// Leidt per speler af op welke posities hij de laatste wedstrijden stond (opstelling per kwart).
export const buildPlayerProfiles = (games: Game[], players: Player[]): Record<number, PlayerProfile> => {
  const recent = games
    .filter(g => g.status === 'finished')
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    .slice(0, HISTORY_GAMES);

  const profiles: Record<number, PlayerProfile> = {};
  players.forEach(p => {
    profiles[p.id] = { playerId: p.id, totalQuarters: 0, positionCounts: {}, categoryCounts: {}, allowedCategories: [], hasHistory: false };
  });

  recent.forEach(g => g.quarters.forEach(q => {
    (Object.entries(q.lineup || {}) as [FieldPosition, number][]).forEach(([pos, id]) => {
      const prof = profiles[id];
      if (!prof || !POSITION_CATEGORY[pos]) return;
      prof.totalQuarters++;
      prof.positionCounts[pos] = (prof.positionCounts[pos] || 0) + 1;
      const cat = POSITION_CATEGORY[pos];
      prof.categoryCounts[cat] = (prof.categoryCounts[cat] || 0) + 1;
    });
  }));

  players.forEach(p => {
    const prof = profiles[p.id];
    prof.hasHistory = prof.totalQuarters >= MIN_HISTORY_QUARTERS;
    const allowed = new Set<PositionCategory>();
    // Keeper enkel als hij als keeper gemarkeerd staat of er al minstens 2 kwarten stond.
    if (p.isKeeper || (prof.categoryCounts.keeper || 0) >= 2) allowed.add('keeper');
    if (prof.hasHistory) {
      // Een veldcategorie telt als "gewoon" vanaf 2 kwarten én minstens 10% van zijn speeltijd.
      const threshold = Math.max(2, prof.totalQuarters * 0.1);
      (['verdediger', 'middenvelder', 'aanvaller'] as PositionCategory[]).forEach(cat => {
        if ((prof.categoryCounts[cat] || 0) >= threshold) allowed.add(cat);
      });
    } else {
      ['verdediger', 'middenvelder', 'aanvaller'].forEach(c => allowed.add(c as PositionCategory));
    }
    prof.allowedCategories = (['keeper', 'verdediger', 'middenvelder', 'aanvaller'] as PositionCategory[]).filter(c => allowed.has(c));
  });

  return profiles;
};

// ---------------------------------------------------------------------------------------------
// Speeltijd
// ---------------------------------------------------------------------------------------------

// Eerlijke verdeling van de 32 speelplekken. "Vaste" spelers krijgen een vast aantal kwarten:
// wie op "alles" staat (4), en wie de trainer in meer kwarten vastzette dan zijn eerlijk deel
// (dat aantal). De overige plekken worden verdeeld over de rest, zodat die onderling hoogstens
// 1 kwart verschillen: iedereen base of base+1. Wie "meer" heeft krijgt als eerste een extra
// kwart, wie "minder" heeft als laatste. Zo is een wissel halverwege een kwart nooit nodig om
// de speeltijd eerlijk te houden.
const computeQuotas = (
  playerIds: number[],
  playtime: Record<number, PlaytimePreference>,
  pinnedCount: Record<number, number>,
  rand: () => number
): Record<number, number> => {
  const tier = (id: number) => (playtime[id] === 'meer' ? 0 : playtime[id] === 'minder' ? 2 : 1);
  const pinned = (id: number) => pinnedCount[id] || 0;
  const quotas: Record<number, number> = {};

  const fixed = new Set(playerIds.filter(id => playtime[id] === 'alles'));
  fixed.forEach(id => { quotas[id] = QUARTERS; });

  // Herhaal tot stabiel: spelers die vastgezet staan in meer kwarten dan base+1 worden "vast".
  for (;;) {
    const free = playerIds.filter(id => !fixed.has(id));
    if (free.length === 0) return quotas;
    const total = QUARTERS * FIELD_SIZE - [...fixed].reduce((sum, id) => sum + quotas[id], 0);
    const base = Math.max(0, Math.floor(total / free.length));
    let extra = total - base * free.length;

    const over = free.filter(id => pinned(id) > base + 1);
    // Spelers die precies base+1 keer vaststaan, moeten een extra kwart krijgen; zijn er meer
    // van dan er extra kwarten zijn, dan worden ze ook "vast".
    const mustExtra = free.filter(id => pinned(id) === base + 1);
    if (over.length || mustExtra.length > extra) {
      (over.length ? over : mustExtra).forEach(id => { fixed.add(id); quotas[id] = Math.min(QUARTERS, pinned(id)); });
      continue;
    }

    free.forEach(id => { quotas[id] = Math.min(QUARTERS, base); });
    // Willekeurige volgorde binnen dezelfde voorkeur: zo verkennen de kandidaten verschillende
    // keuzes (bv. welke "normale" speler het lagere aantal kwarten krijgt).
    const order = free
      .map(id => ({ id, r: rand() }))
      .sort((a, b) => Number(pinned(b.id) === base + 1) - Number(pinned(a.id) === base + 1) || tier(a.id) - tier(b.id) || a.r - b.r)
      .map(x => x.id);
    for (const id of order) {
      if (extra <= 0) break;
      if (quotas[id] < QUARTERS) { quotas[id]++; extra--; }
    }
    return quotas;
  }
};

// ---------------------------------------------------------------------------------------------
// Generator
// ---------------------------------------------------------------------------------------------

export interface PlanInput {
  players: Player[];               // aanwezige spelers
  profiles: Record<number, PlayerProfile>;
  playtime: Record<number, PlaytimePreference>;
  pins: QuarterLineupMap[];        // per kwart: vastgezette positie -> speler
  iterations?: number;
  seed?: number;
}

export interface PlanResult {
  ok: true;
  lineups: QuarterLineupMap[];
  // Spelers die (in de soepele modus) op een positie terechtkwamen die ze niet gewoon zijn.
  relaxed: boolean;
}

export interface PlanError {
  ok: false;
  error: string;
}

const NEG = -1e9;

// Kleine, zaaibare random-generator zodat een test reproduceerbaar is.
const mulberry32 = (seed: number) => () => {
  let t = (seed += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export const generatePlan = (input: PlanInput): PlanResult | PlanError => {
  const { players, profiles, playtime } = input;
  const ids = players.map(p => p.id);
  const n = ids.length;
  const pins = Array.from({ length: QUARTERS }, (_, k) => input.pins[k] || {});

  if (n < FIELD_SIZE) return { ok: false, error: `Er zijn minstens ${FIELD_SIZE} aanwezige spelers nodig (nu ${n}).` };

  // Vastgezette spelers die niet (meer) aanwezig zijn, negeren we.
  const present = new Set(ids);
  const pinnedAt: Record<number, FieldPosition>[] = pins.map(pin => {
    const m: Record<number, FieldPosition> = {};
    (Object.entries(pin) as [FieldPosition, number][]).forEach(([pos, id]) => { if (present.has(id)) m[id] = pos; });
    return m;
  });
  const pinnedCount: Record<number, number> = {};
  pinnedAt.forEach(m => Object.keys(m).forEach(id => { pinnedCount[+id] = (pinnedCount[+id] || 0) + 1; }));

  const allInCount = ids.filter(id => playtime[id] === 'alles').length;
  if (allInCount > FIELD_SIZE) {
    return { ok: false, error: `Er staan ${allInCount} spelers op "alles", maar er zijn maar ${FIELD_SIZE} plaatsen op het veld.` };
  }

  const keeperCapable = ids.filter(id => profiles[id]?.allowedCategories.includes('keeper'));
  const keeperPinnedEverywhere = pins.every(pin => pin.keeper != null && present.has(pin.keeper));
  if (keeperCapable.length === 0 && !keeperPinnedEverywhere) {
    return { ok: false, error: 'Geen enkele aanwezige speler stond de laatste wedstrijden in doel. Zet zelf een keeper vast per kwart, of duid een keeper aan bij Ploeg.' };
  }

  const affinity = (id: number, pos: FieldPosition, relaxed: boolean): number => {
    const prof = profiles[id];
    const cat = POSITION_CATEGORY[pos];
    const allowed = prof?.allowedCategories.includes(cat);
    if (!allowed) {
      // Keeper nooit "soepel" toewijzen; veldposities in de soepele modus met een flinke straf.
      if (cat === 'keeper' || !relaxed) return NEG;
      return -60;
    }
    if (!prof || prof.totalQuarters === 0) return 0;
    const posShare = (prof.positionCounts[pos] || 0) / prof.totalQuarters;
    const catShare = (prof.categoryCounts[cat] || 0) / prof.totalQuarters;
    // Binnen een gekende categorie toch een exacte positie die hij nog nooit speelde (bv. wel
    // links/rechts verdedigen maar nooit centraal): sterk ontmoedigen, zwaarder dan de
    // continuïteitsbonus, maar niet verbieden.
    const neverPlayed = prof.hasHistory && !prof.positionCounts[pos] ? -45 : 0;
    return 12 * posShare + 6 * catShare + neverPlayed;
  };

  // Exacte positie-toewijzing voor één kwart (8 spelers, 8 posities) via DP over de bitmask
  // van gebruikte posities. Houdt rekening met vastzetten en continuïteit t.o.v. vorige kwarten.
  const assignQuarter = (
    k: number,
    onField: number[],
    history: QuarterLineupMap[],
    relaxed: boolean
  ): { lineup: QuarterLineupMap; score: number } | null => {
    const prevPos: Record<number, FieldPosition> = {};
    if (k > 0) (Object.entries(history[k - 1]) as [FieldPosition, number][]).forEach(([pos, id]) => { prevPos[id] = pos; });
    const firstPos: Record<number, FieldPosition> = {};
    const earlierPos: Record<number, FieldPosition> = {};
    history.slice(0, k).forEach((lu, qi) => (Object.entries(lu) as [FieldPosition, number][]).forEach(([pos, id]) => {
      if (qi === 0) firstPos[id] = pos;
      earlierPos[id] = pos; // laatste eerdere positie
    }));

    const score = (id: number, pos: FieldPosition): number => {
      const pinned = pinnedAt[k][id];
      if (pinned) return pinned === pos ? 1000 : NEG;
      let s = affinity(id, pos, relaxed);
      if (s <= NEG / 2) return NEG;
      if (prevPos[id] === pos) s += 40;            // continuïteit: blijft op dezelfde plek
      else if (prevPos[id] == null) {              // valt opnieuw in na een kwart rust
        if (firstPos[id] === pos) s += 25;
        else if (earlierPos[id] === pos) s += 18;
      }
      return s;
    };

    const m = onField.length; // = 8
    const S = 1 << FIELD_SIZE;
    const dp = new Float64Array((m + 1) * S).fill(NEG);
    const choice = new Int8Array((m + 1) * S).fill(-1);
    dp[0] = 0;
    const scores = onField.map(id => POSITIONS.map(pos => score(id, pos)));
    for (let i = 0; i < m; i++) {
      for (let mask = 0; mask < S; mask++) {
        const cur = dp[i * S + mask];
        if (cur <= NEG / 2) continue;
        for (let p = 0; p < FIELD_SIZE; p++) {
          if (mask & (1 << p)) continue;
          const sc = scores[i][p];
          if (sc <= NEG / 2) continue;
          const nm = mask | (1 << p);
          const val = cur + sc;
          if (val > dp[(i + 1) * S + nm]) { dp[(i + 1) * S + nm] = val; choice[(i + 1) * S + nm] = p; }
        }
      }
    }
    const best = dp[m * S + (S - 1)];
    if (best <= NEG / 2) return null;
    const lineup: QuarterLineupMap = {};
    let mask = S - 1;
    for (let i = m; i > 0; i--) {
      const p = choice[i * S + mask];
      lineup[POSITIONS[p]] = onField[i - 1];
      mask &= ~(1 << p);
    }
    return { lineup, score: best };
  };

  // Kies per speler in welke kwarten hij op de bank zit. Nooit in een kwart waar hij vaststaat.
  const pickBench = (quotas: Record<number, number>, rand: () => number): number[][] | null => {
    const benchPerQuarter = n - FIELD_SIZE;
    const cap = Array(QUARTERS).fill(benchPerQuarter);
    const bench: number[][] = Array.from({ length: QUARTERS }, () => []);
    const order = [...ids]
      .map(id => ({ id, r: rand(), need: QUARTERS - quotas[id] }))
      .sort((a, b) => b.need - a.need || a.r - b.r);
    for (const { id, need } of order) {
      if (need <= 0) continue;
      const options = [0, 1, 2, 3].filter(k => cap[k] > 0 && pinnedAt[k][id] == null);
      if (options.length < need) return null;
      // Liefst niet twee kwarten na elkaar op de bank: kies willekeurig, met voorkeur voor
      // niet-aansluitende kwarten en voor kwarten met nog veel bankplaats.
      const chosen: number[] = [];
      for (let c = 0; c < need; c++) {
        const ranked = options
          .filter(k => !chosen.includes(k))
          .map(k => ({ k, w: rand() + cap[k] * 0.3 - (chosen.some(x => Math.abs(x - k) === 1) ? 2 : 0) }))
          .sort((a, b) => b.w - a.w);
        if (!ranked.length) return null;
        chosen.push(ranked[0].k);
      }
      chosen.forEach(k => { bench[k].push(id); cap[k]--; });
    }
    if (cap.some(c => c !== 0)) return null;
    return bench;
  };

  const run = (relaxed: boolean) => {
    const rand = mulberry32(input.seed ?? Date.now());
    const iterations = input.iterations ?? 400;
    let best: { lineups: QuarterLineupMap[]; score: number } | null = null;
    for (let it = 0; it < iterations; it++) {
      const quotas = computeQuotas(ids, playtime, pinnedCount, rand);
      if (Object.values(quotas).reduce((a, b) => a + b, 0) !== QUARTERS * FIELD_SIZE) continue;
      const bench = pickBench(quotas, rand);
      if (!bench) continue;
      const lineups: QuarterLineupMap[] = [];
      let total = 0;
      let failed = false;
      for (let k = 0; k < QUARTERS; k++) {
        const onField = ids.filter(id => !bench[k].includes(id));
        const res = assignQuarter(k, onField, lineups, relaxed);
        if (!res) { failed = true; break; }
        lineups.push(res.lineup);
        total += res.score;
      }
      if (failed) continue;
      // Bank-spreiding: twee kwarten na elkaar op de bank is minder leuk voor een kind.
      ids.forEach(id => {
        for (let k = 0; k < QUARTERS - 1; k++) if (bench[k].includes(id) && bench[k + 1].includes(id)) total -= 15;
      });
      if (!best || total > best.score) best = { lineups, score: total };
    }
    return best;
  };

  const strict = run(false);
  if (strict) return { ok: true, lineups: strict.lineups, relaxed: false };
  const relaxed = run(true);
  if (relaxed) return { ok: true, lineups: relaxed.lineups, relaxed: true };
  return {
    ok: false,
    error: 'Geen geldige opstelling mogelijk met deze vastgezette spelers en speeltijden. Zet minder spelers vast, of controleer of er elk kwart een keeper beschikbaar is.',
  };
};

// ---------------------------------------------------------------------------------------------
// Samenvatting & validatie
// ---------------------------------------------------------------------------------------------

export interface PlayerSummary {
  playerId: number;
  quarters: (FieldPosition | null)[]; // per kwart de positie, of null = bank
  total: number;
  unusual: { quarter: number; position: FieldPosition }[]; // positie die hij niet gewoon is
}

export interface ValidationCheck {
  ok: boolean;
  label: string;
  detail?: string;
}

export const summarizePlan = (
  lineups: QuarterLineupMap[],
  players: Player[],
  profiles: Record<number, PlayerProfile>,
  playtime: Record<number, PlaytimePreference>
): { rows: PlayerSummary[]; checks: ValidationCheck[] } => {
  const name = (id: number) => players.find(p => p.id === id)?.name || '?';
  const rows: PlayerSummary[] = players.map(p => {
    const quarters = Array.from({ length: QUARTERS }, (_, k) => {
      const entry = (Object.entries(lineups[k] || {}) as [FieldPosition, number][]).find(([, id]) => id === p.id);
      return entry ? entry[0] : null;
    });
    const unusual = quarters
      .map((pos, k) => ({ quarter: k + 1, position: pos }))
      .filter((x): x is { quarter: number; position: FieldPosition } =>
        x.position != null && !profiles[p.id]?.allowedCategories.includes(POSITION_CATEGORY[x.position]));
    return { playerId: p.id, quarters, total: quarters.filter(Boolean).length, unusual };
  });

  const checks: ValidationCheck[] = [];

  const incomplete = lineups
    .map((lu, k) => ({ k, missing: POSITIONS.filter(pos => lu?.[pos] == null).length }))
    .filter(x => x.missing > 0);
  checks.push({
    ok: incomplete.length === 0,
    label: 'Elk kwart alle 8 posities bezet',
    detail: incomplete.length ? incomplete.map(x => `kwart ${x.k + 1}: ${x.missing} open`).join(', ') : undefined,
  });

  const doubles: string[] = [];
  lineups.forEach((lu, k) => {
    const seen = new Set<number>();
    Object.values(lu || {}).forEach(id => {
      if (id == null) return;
      if (seen.has(id)) doubles.push(`${name(id)} (kwart ${k + 1})`);
      seen.add(id);
    });
  });
  checks.push({ ok: doubles.length === 0, label: 'Niemand staat twee keer op het veld', detail: doubles.join(', ') || undefined });

  const fairRows = rows.filter(r => playtime[r.playerId] !== 'alles');
  const totals = (fairRows.length ? fairRows : rows).map(r => r.total);
  const max = Math.max(...totals);
  const min = Math.min(...totals);
  const tier = (id: number) => (playtime[id] === 'meer' ? 2 : playtime[id] === 'minder' ? 0 : 1);
  // "Minder" mag nooit meer spelen dan een "normale" speler, "meer" nooit minder.
  const prefViolations = fairRows.filter(r =>
    fairRows.some(o => tier(o.playerId) > tier(r.playerId) && o.total < r.total)
  ).map(r => name(r.playerId));
  checks.push({
    ok: max - min <= 1 && prefViolations.length === 0,
    label: 'Speeltijd eerlijk verdeeld',
    detail: max - min > 1
      ? `verschil van ${max - min} kwarten (${min} tot ${max})`
      : prefViolations.length ? `speeltijdvoorkeur niet gevolgd voor ${prefViolations.join(', ')}` : `iedereen speelt ${min === max ? min : `${min} of ${max}`} kwarten`,
  });

  const unusual = rows.flatMap(r => r.unusual.map(u => `${name(r.playerId)} (kwart ${u.quarter})`));
  checks.push({
    ok: unusual.length === 0,
    label: 'Iedereen op een positie die hij gewoon is',
    detail: unusual.length ? `nieuwe positie voor ${unusual.join(', ')}` : undefined,
  });

  return { rows, checks };
};

// Wisselspelers per kwart = aanwezigen die niet in de opstelling staan.
export const benchFor = (lineup: QuarterLineupMap, presentIds: number[]): number[] => {
  const onField = new Set(Object.values(lineup));
  return presentIds.filter(id => !onField.has(id));
};
