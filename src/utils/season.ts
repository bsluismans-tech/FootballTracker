import type { Game } from '../types';

// Seizoenen per halfjaar: "Lente" = januari t.e.m. juni, "Herfst" = juli t.e.m. december.
// Id-formaat: "lente-2027" / "herfst-2026". Het seizoen van een wedstrijd volgt altijd uit de
// datum (zie getGameSeasonId); het opgeslagen veld seasonId is enkel informatief. (Het vroegere
// id "2026-2027" werd op 4 december 2026 in de data omgezet naar "herfst-2026".)

export type SeasonHalf = 'lente' | 'herfst';
export const ALL_SEASONS = 'all';

// Eerste seizoen in de app: de wedstrijden van vóór 2026 (testdata) horen er ook bij.
const FIRST_SEASON = { half: 'herfst' as SeasonHalf, year: 2026 };
// Een komend seizoen verschijnt al zoveel dagen vóór de start in de seizoenkeuze.
const UPCOMING_VISIBLE_DAYS = 31;

const seasonOf = (d: Date): { half: SeasonHalf; year: number } => ({
  half: d.getMonth() < 6 ? 'lente' : 'herfst',
  year: d.getFullYear(),
});

const toId = (s: { half: SeasonHalf; year: number }) => `${s.half}-${s.year}`;
const fromId = (id: string): { half: SeasonHalf; year: number } | null => {
  const m = /^(lente|herfst)-(\d{4})$/.exec(id);
  return m ? { half: m[1] as SeasonHalf, year: +m[2] } : null;
};
const order = (s: { half: SeasonHalf; year: number }) => s.year * 2 + (s.half === 'herfst' ? 1 : 0);
const fromOrder = (n: number) => ({ half: (n % 2 === 1 ? 'herfst' : 'lente') as SeasonHalf, year: Math.floor(n / 2) });

export const getSeasonId = (date: Date | string = new Date()): string => {
  const d = typeof date === 'string' ? new Date(date) : date;
  const s = seasonOf(d);
  return order(s) < order(FIRST_SEASON) ? toId(FIRST_SEASON) : toId(s);
};

export const getGameSeasonId = (game: Pick<Game, 'date'>): string => getSeasonId(game.date);

// Hoort deze wedstrijd bij het gekozen seizoen (of "alle seizoenen")?
export const isInSeason = (game: Pick<Game, 'date'>, seasonId: string): boolean =>
  seasonId === ALL_SEASONS || getGameSeasonId(game) === seasonId;

// Alle seizoenen om uit te kiezen, nieuwste eerst: van het eerste seizoen tot het huidige, plus
// het volgende zodra dat binnen een maand start, plus elk seizoen waarin al een wedstrijd staat.
export const getSelectableSeasons = (games: Pick<Game, 'date'>[] = [], now: Date = new Date()): string[] => {
  let last = order(seasonOf(now));
  const soon = new Date(now.getTime() + UPCOMING_VISIBLE_DAYS * 86400000);
  last = Math.max(last, order(seasonOf(soon)));
  games.forEach(g => { last = Math.max(last, order(seasonOf(new Date(g.date)))); });
  const ids: string[] = [];
  for (let n = last; n >= order(FIRST_SEASON); n--) ids.push(toId(fromOrder(n)));
  return ids;
};

// Weergavenaam, bv. "Herfst 2026". Met t (i18next) vertaald, anders Nederlands.
export const getSeasonLabel = (id: string, t?: (key: string, opts?: Record<string, unknown>) => string): string => {
  if (id === ALL_SEASONS) return t ? t('season.all') : 'Alle seizoenen';
  const s = fromId(id);
  if (!s) return id;
  if (t) return t(`season.${s.half}`, { year: s.year });
  return `${s.half === 'lente' ? 'Lente' : 'Herfst'} ${s.year}`;
};
