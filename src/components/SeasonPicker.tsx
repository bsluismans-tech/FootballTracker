import React from 'react';
import { CalendarDays, ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Game } from '../types';
import { ALL_SEASONS, getSeasonLabel, getSelectableSeasons } from '../utils/season';

// Seizoenkeuze bovenaan elke pagina (zelfde stijl als het taalknopje): een native <select> ligt
// onzichtbaar over het pilletje, zodat iOS/Android hun eigen vertrouwde keuzelijst tonen.
// De keuze is gedeeld over alle pagina's (state in App.tsx).
export const SeasonPicker: React.FC<{ games: Game[]; value: string; onChange: (season: string) => void }> = ({ games, value, onChange }) => {
  const { t } = useTranslation();
  const seasons = getSelectableSeasons(games);

  return (
    <label className="relative flex items-center gap-1 px-2.5 py-1 rounded-md bg-white ring-1 ring-navy/10 text-navy/70 text-xs font-semibold cursor-pointer shrink-0">
      <CalendarDays size={12} />
      <span dir="auto">{getSeasonLabel(value, t)}</span>
      <ChevronDown size={12} className="-me-0.5" />
      <select
        aria-label={t('season.label')}
        value={value}
        onChange={e => onChange(e.target.value)}
        className="absolute inset-0 opacity-0 cursor-pointer"
      >
        {seasons.map(s => (
          <option key={s} value={s}>{getSeasonLabel(s, t)}</option>
        ))}
        <option value={ALL_SEASONS}>{getSeasonLabel(ALL_SEASONS, t)}</option>
      </select>
    </label>
  );
};
