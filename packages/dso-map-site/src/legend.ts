import { h, sectionTitle } from './dom';
import { type CellState, type Choice, DIMENSIONS, RAMP, STATE_KEYS, STATES } from './model';

/** Draws how a state looks on the map; see map.ts. */
export type Swatch = (state: CellState | 'stale') => HTMLElement;

const line = (swatch: HTMLElement, label: string, count?: number) =>
  h(
    'li',
    { class: 'flex items-center gap-2 text-xs text-slate-700' },
    swatch,
    h('span', {}, label),
    count !== undefined && h('span', { class: 'ml-auto text-[11px] text-slate-500' }, String(count))
  );

export function legend(
  counts: Record<CellState, number>,
  choice: Choice,
  swatch: Swatch
): HTMLElement[] {
  const ramp = h('div', { class: 'h-3 rounded-sm', 'aria-hidden': 'true' });
  ramp.style.backgroundImage = `linear-gradient(90deg, ${RAMP.join(', ')})`;
  const states = STATE_KEYS.filter(
    (state) => state !== 'scored' && (state !== 'unknown' || counts.unknown > 0)
  );
  return [
    h(
      'div',
      {},
      sectionTitle('Waarde'),
      ramp,
      h(
        'div',
        { class: 'mt-1 flex justify-between text-[11px] text-slate-500' },
        h('span', {}, '0%'),
        h('span', {}, '50%'),
        h('span', {}, '100%')
      ),
      h(
        'p',
        { class: 'mt-1 text-[11px] text-slate-500' },
        `Aandeel ${DIMENSIONS[choice.dimension].unit} · ${counts.scored} gemeenten met waarde`
      )
    ),
    h(
      'div',
      {},
      sectionTitle('Geen waarde'),
      h(
        'ul',
        { class: 'flex flex-col gap-1.5' },
        ...states.map((state) => line(swatch(state), STATES[state], counts[state])),
        line(swatch('stale'), 'Verouderd: laatste geslaagde run')
      )
    ),
    h(
      'p',
      { class: 'text-[11px] leading-normal text-slate-500' },
      'Kleur alleen draagt nooit de betekenis: de tabel toont elke waarde als tekst.'
    ),
  ];
}
