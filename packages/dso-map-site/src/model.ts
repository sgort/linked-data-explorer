/**
 * What the page shows, worked out from what the backend answered. The state and
 * value of a cell come from the backend; nothing here calculates a score, and
 * nothing adds the two rule sets or the dimensions together.
 */
import type {
  ActivityMap,
  ApiCell,
  ApiCellState,
  AuthorityRow,
  CellSet,
  Dimension,
  RuleSetKey,
} from './api';

/** `unknown`: no run has covered this gemeente yet, so there is no state to show. */
export type CellState = ApiCellState | 'unknown';
export type Cell = Omit<ApiCell, 'state'> & { state: CellState };

export const RULE_SETS: Record<RuleSetKey, string> = {
  conclusie: 'Conclusie',
  indieningsvereisten: 'Indieningsvereisten',
};

interface DimensionInfo {
  label: string;
  /** Follows "n/N". */
  unit: string;
  description: string;
}

export const DIMENSIONS: Record<Dimension, DimensionInfo> = {
  decisionNaming: {
    label: 'Besluitnaamgeving',
    unit: 'semantisch',
    description:
      'Aandeel besluiten in de DMN met een leesbare (semantische) naam. Ondoorzichtige besluitnamen zijn nooit herleidbaar.',
  },
  inputNaming: {
    label: 'Invoernaamgeving',
    unit: 'semantisch',
    description:
      'Aandeel invoervelden met een leesbare naam. Een ondoorzichtige naam is herleidbaar als het veld een eigen vraagtekst heeft.',
  },
  labelCoverage: {
    label: 'Vraagdekking',
    unit: 'met vraag',
    description: 'Aandeel invoervelden met een eigen vraagtekst.',
  },
  refResolvability: {
    label: 'Herleidbare verwijzingen',
    unit: 'herleid',
    description: 'Aandeel IMOW-verwijzingen in de DMN dat in de annotaties terug te vinden is.',
  },
  legalTraceability: {
    label: 'Juridische herleidbaarheid',
    unit: 'met artikeltekst',
    description:
      'Aandeel juridische regels waarvan de artikeltekst is opgehaald. Geldt per activiteit, dus de keuze voor een regelset doet hier niet mee.',
  },
};

/** In the order of the legend and of sorting on status. */
export const STATES: Record<CellState, string> = {
  scored: 'Met waarde',
  not_published: 'Niet gepubliceerd',
  ambiguous: 'Meerdere activiteiten',
  failed: 'Ophalen mislukt',
  incomplete: 'Onvolledig',
  absent: 'Regelset ontbreekt',
  none: 'Niets te meten',
  unknown: 'Nog geen gegevens',
};

export const STATE_KEYS = Object.keys(STATES) as CellState[];

export interface Choice {
  ruleSet: RuleSetKey;
  dimension: Dimension;
}

export interface Gemeente {
  code: string;
  name: string;
  row: AuthorityRow | null;
}

export interface Boundaries {
  features: { properties: { statcode: string; statnaam: string } }[];
}

/**
 * Every gemeente with a boundary, plus those that only have results: a gemeente
 * that merged keeps its history but has no polygon this year.
 */
export function listGemeenten(boundaries: Boundaries, map: ActivityMap): Gemeente[] {
  const rows = new Map(map.authorities.map((row) => [row.code, row]));
  const drawn = boundaries.features.map(({ properties: { statcode, statnaam } }) => {
    const code = statcode.toLowerCase();
    const row = rows.get(code) ?? null;
    rows.delete(code);
    return { code, name: statnaam, row };
  });
  const others = [...rows.values()].map((row) => ({
    code: row.code,
    name: row.name.replace(/^Gemeente /, ''),
    row,
  }));
  return [...drawn, ...others].sort((a, b) => a.name.localeCompare(b.name, 'nl'));
}

export function cellOf(cells: CellSet | null, { ruleSet, dimension }: Choice): Cell {
  if (!cells) return { state: 'unknown' };
  return dimension === 'legalTraceability'
    ? cells.legalTraceability
    : cells.ruleSets[ruleSet][dimension];
}

export function countStates(gemeenten: Gemeente[], choice: Choice): Record<CellState, number> {
  const counts = Object.fromEntries(STATE_KEYS.map((s) => [s, 0])) as Record<CellState, number>;
  for (const g of gemeenten) counts[cellOf(g.row, choice).state] += 1;
  return counts;
}

/**
 * A percentage that never claims more than was measured: 199/200 is not 100%,
 * and 1/300 is not 0%.
 */
export function percent(value: number): string {
  const rounded = Math.round(value * 100);
  if (rounded === 100 && value < 1) return '99%';
  if (rounded === 0 && value > 0) return '1%';
  return `${rounded}%`;
}

/** 2026-12-03 as 03-12-2026, also the notation DSO and the LDE use. */
export const dutchDate = (iso: string) => iso.split('-').reverse().join('-');

export function cellText(cell: Cell, dimension: Dimension): string {
  const text =
    cell.state === 'scored'
      ? `${cell.num}/${cell.den} ${DIMENSIONS[dimension].unit} (${percent(cell.value ?? 0)})`
      : STATES[cell.state];
  return cell.staleSince ? `${text}, verouderd sinds ${dutchDate(cell.staleSince)}` : text;
}

/**
 * Light yellow through green to dark blue, ever darker. Not from light blue, as in
 * the mockup: 0% was hardly different from the grey of "Niet gepubliceerd". The
 * green keeps the step from yellow to blue from passing through grey as well.
 */
export const RAMP = ['#fef08a', '#86d3a8', '#38a9c4', '#1d5fb4', '#172554'];

export function rampColor(value: number): string {
  const position = Math.max(0, Math.min(1, value)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(position));
  const channel = (hex: string, at: number) => parseInt(hex.slice(at, at + 2), 16);
  const mix = [1, 3, 5].map((at) => {
    const from = channel(RAMP[i], at);
    return Math.round(from + (channel(RAMP[i + 1], at) - from) * (position - i));
  });
  return `rgb(${mix.join(', ')})`;
}

export type SortKey = 'name' | 'state' | 'value';

export interface TableOptions {
  filter: CellState | 'all';
  sort: SortKey;
  descending: boolean;
}

/** `gemeenten` is sorted by name, and sorting is stable, so name breaks every tie. */
export function tableRows(gemeenten: Gemeente[], choice: Choice, options: TableOptions) {
  const rows = gemeenten
    .map((gemeente) => ({ gemeente, cell: cellOf(gemeente.row, choice) }))
    .filter(({ cell }) => options.filter === 'all' || cell.state === options.filter);
  if (options.sort === 'name') return options.descending ? rows.reverse() : rows;
  const direction = options.descending ? -1 : 1;
  if (options.sort === 'state') {
    const order = (c: Cell) => STATE_KEYS.indexOf(c.state);
    return rows.sort((a, b) => direction * (order(a.cell) - order(b.cell)));
  }
  // Gemeenten without a value go last either way: they are not a low score.
  return rows.sort((a, b) => {
    const [x, y] = [a.cell.value, b.cell.value];
    if (x === undefined || y === undefined)
      return Number(x === undefined) - Number(y === undefined);
    return direction * (x - y);
  });
}

const searchable = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/** Names that start with the query first; `Súdwest` is found by `sudwest`. */
export function search(gemeenten: Gemeente[], query: string): Gemeente[] {
  const wanted = searchable(query.trim());
  if (wanted.length < 2) return [];
  const hits = gemeenten.filter((g) => searchable(g.name).includes(wanted) || g.code === wanted);
  const starts = (g: Gemeente) => Number(!searchable(g.name).startsWith(wanted));
  return hits.sort((a, b) => starts(a) - starts(b)).slice(0, 6);
}
