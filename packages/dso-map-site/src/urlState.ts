/** Pickers and selection live in the query string, so every view can be linked. */
import type { Dimension, RuleSetKey } from './api';
import { DIMENSIONS, RULE_SETS } from './model';

export interface ViewState {
  /** `null`: the first configured activity. */
  activity: string | null;
  ruleSet: RuleSetKey;
  dimension: Dimension;
  gemeente: string | null;
  view: 'kaart' | 'tabel';
}

const oneOf = <K extends string>(options: Record<K, unknown>, value: string | null, or: K): K =>
  value !== null && Object.hasOwn(options, value) ? (value as K) : or;

export function readUrl(query: string): ViewState {
  const params = new URLSearchParams(query);
  const gemeente = params.get('gemeente')?.toLowerCase() ?? '';
  return {
    activity: params.get('activiteit'),
    ruleSet: oneOf(RULE_SETS, params.get('regelset'), 'conclusie'),
    dimension: oneOf(DIMENSIONS, params.get('dimensie'), 'decisionNaming'),
    gemeente: /^gm\d{4}$/.test(gemeente) ? gemeente : null,
    view: params.get('weergave') === 'tabel' ? 'tabel' : 'kaart',
  };
}

export function writeUrl(state: ViewState): string {
  const params = new URLSearchParams();
  if (state.activity) params.set('activiteit', state.activity);
  params.set('regelset', state.ruleSet);
  params.set('dimensie', state.dimension);
  if (state.gemeente) params.set('gemeente', state.gemeente);
  if (state.view === 'tabel') params.set('weergave', 'tabel');
  return `?${params}`;
}
