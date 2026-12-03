import { expect, it } from 'vitest';

import { FILLS, look } from './mapStyle';
import { rampColor } from './model';

it('gives only a scored cell a colour from the ramp', () => {
  expect(look({ state: 'scored', value: 0.5 }).fill).toBe(rampColor(0.5));
  expect(look({ state: 'failed' }).fill).toBe(FILLS.failed);
});

it('gives every state a fill of its own', () => {
  const fills = Object.values(FILLS).map((f) => JSON.stringify(f));
  expect(new Set(fills).size).toBe(fills.length);
});

it('keeps every score apart from the grey of a gemeente that publishes nothing', () => {
  const grey = [226, 232, 240]; // FILLS.not_published
  expect(FILLS.not_published).toBe('#e2e8f0');
  for (let value = 0; value <= 100; value++) {
    const rgb =
      rampColor(value / 100)
        .match(/\d+/g)
        ?.map(Number) ?? [];
    expect(Math.hypot(...rgb.map((c, i) => c - grey[i])), `${value}%`).toBeGreaterThan(60);
  }
});

it('gives every state on a white background a border that shows on white', () => {
  for (const state of ['absent', 'none', 'unknown'] as const) {
    expect(look({ state }), state).toMatchObject({ stroke: '#94a3b8', width: 1, order: 1 });
  }
  expect(look({ state: 'not_published' }).stroke).toBe('#ffffff');
  expect(look({ state: 'scored', value: 1 }).stroke).toBe('#ffffff');
  expect(look({ state: 'ambiguous' }).stroke).toBe('#ffffff');
});

it('draws a stale cell in its own colour, with a dashed outline on top', () => {
  const stale = look({ state: 'scored', value: 1, staleSince: '2026-12-01' });
  expect(stale.fill).toBe(rampColor(1));
  expect(stale.dash).not.toBeNull();
  expect(stale.order).toBeGreaterThan(look({ state: 'absent' }).order);
});
