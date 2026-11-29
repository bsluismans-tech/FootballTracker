import type { FieldPosition } from '../types';

export const FIELD_POSITIONS: { value: FieldPosition; label: string }[] = [
  { value: 'keeper', label: 'Keeper' },
  { value: 'verdediger_links', label: 'Verdediger links' },
  { value: 'verdediger_centraal', label: 'Verdediger centraal' },
  { value: 'verdediger_rechts', label: 'Verdediger rechts' },
  { value: 'middenvelder', label: 'Middenvelder' },
  { value: 'aanvaller_links', label: 'Aanvaller links' },
  { value: 'spits', label: 'Spits' },
  { value: 'aanvaller_rechts', label: 'Aanvaller rechts' },
];

export const POSITION_LABELS: Record<FieldPosition, string> = FIELD_POSITIONS.reduce(
  (acc, { value, label }) => ({ ...acc, [value]: label }),
  {} as Record<FieldPosition, string>
);

// Korte labels voor in de compacte vakjes op het veld (rij geeft al context: verdediging/aanval).
export const POSITION_SHORT_LABELS: Record<FieldPosition, string> = {
  keeper: 'Keeper',
  verdediger_links: 'Links',
  verdediger_centraal: 'Centraal',
  verdediger_rechts: 'Rechts',
  middenvelder: 'Midden',
  aanvaller_links: 'Links',
  spits: 'Spits',
  aanvaller_rechts: 'Rechts',
};

// Visuele opstelling (dubbele ruit): aanval bovenaan (richting tegenstander), keeper onderaan.
export const FORMATION_ROWS: FieldPosition[][] = [
  ['aanvaller_links', 'spits', 'aanvaller_rechts'],
  ['middenvelder'],
  ['verdediger_links', 'verdediger_centraal', 'verdediger_rechts'],
  ['keeper'],
];

