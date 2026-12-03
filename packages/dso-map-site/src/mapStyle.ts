/** How a cell looks on the map, apart from OpenLayers so it can be tested. */
import { type Cell, type CellState, rampColor } from './model';

/** A tile that repeats: a background with lines or dots on it. */
export interface Tile {
  size: number;
  background: string;
  color: string;
  width: number;
  lines: [x1: number, y1: number, x2: number, y2: number][];
  dots: [x: number, y: number][];
}

const tile = (over: Partial<Tile>): Tile => ({
  size: 8,
  background: '#ffffff',
  color: '#64748b',
  width: 1,
  lines: [],
  dots: [],
  ...over,
});

/** One solid or pattern per state, so colour is never the only difference. */
export const FILLS: Record<Exclude<CellState, 'scored'>, string | Tile> = {
  not_published: '#e2e8f0',
  // Diagonal hatch; the corner strokes make the tiles join.
  ambiguous: tile({
    background: '#f1f5f9',
    width: 2,
    lines: [
      [-2, 2, 2, -2],
      [-2, 10, 10, -2],
      [6, 10, 10, 6],
    ],
  }),
  failed: '#64748b',
  incomplete: tile({
    background: '#fff7ed',
    color: '#ea580c',
    lines: [
      [0, 0, 8, 8],
      [8, 0, 0, 8],
    ],
  }),
  absent: '#ffffff',
  none: tile({ size: 6, color: '#94a3b8', dots: [[3, 3]] }),
  unknown: tile({ color: '#cbd5e1', lines: [[0, 4, 8, 4]] }),
};

export interface Look {
  fill: string | Tile;
  stroke: string;
  width: number;
  dash: number[] | null;
  /** Outlines that must not disappear under a neighbour are drawn later. */
  order: number;
}

export const STALE: Pick<Look, 'stroke' | 'width' | 'dash' | 'order'> = {
  stroke: '#d97706',
  width: 2,
  dash: [4, 3],
  order: 2,
};

export function look(cell: Cell): Look {
  const fill = cell.state === 'scored' ? rampColor(cell.value ?? 0) : FILLS[cell.state];
  // A white border does not show between two gemeenten that are white themselves.
  const white = (typeof fill === 'string' ? fill : fill.background) === '#ffffff';
  return {
    fill,
    stroke: white ? '#94a3b8' : '#ffffff',
    width: white ? 1 : 0.7,
    dash: null,
    order: white ? 1 : 0,
    ...(cell.staleSince ? STALE : {}),
  };
}
