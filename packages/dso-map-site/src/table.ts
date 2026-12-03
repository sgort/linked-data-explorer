import { bar, h } from './dom';
import {
  type Cell,
  cellText,
  type Choice,
  dutchDate,
  type Gemeente,
  percent,
  rampColor,
  type SortKey,
  STATES,
  type TableOptions,
} from './model';

const HEAD =
  'border-b border-slate-200 px-3 py-2 text-[10px] font-semibold uppercase tracking-wider';
const CELL = 'border-b border-slate-100 px-3 py-1.5';

export function table(
  rows: { gemeente: Gemeente; cell: Cell }[],
  choice: Choice,
  options: TableOptions,
  selected: string | null,
  on: { sort: (key: SortKey) => void; select: (code: string) => void }
): HTMLElement {
  const column = (key: SortKey, label: string, align = 'text-left') => {
    const active = options.sort === key;
    const arrow = active ? (options.descending ? ' ↓' : ' ↑') : '';
    return h(
      'th',
      {
        scope: 'col',
        class: `${HEAD} ${align} text-slate-500`,
        'aria-sort': active ? (options.descending ? 'descending' : 'ascending') : 'none',
      },
      h(
        'button',
        {
          type: 'button',
          id: `sorteer-${key}`,
          class: 'uppercase tracking-wider hover:text-slate-800',
          onclick: () => on.sort(key),
        },
        label,
        h('span', { 'aria-hidden': 'true' }, arrow)
      )
    );
  };

  return h(
    'table',
    { class: 'w-full border-collapse text-xs' },
    h('caption', { class: 'sr-only' }, 'Waarde of status per gemeente voor de gekozen dimensie'),
    h(
      'thead',
      { class: 'sticky top-0 bg-slate-50' },
      h(
        'tr',
        {},
        column('name', 'Gemeente'),
        column('state', 'Status'),
        column('value', 'Waarde', 'text-right'),
        h('th', { scope: 'col', class: `${HEAD} text-left text-slate-500` }, 'Aandeel')
      )
    ),
    h(
      'tbody',
      {},
      ...rows.map(({ gemeente, cell }) => {
        const value = cell.state === 'scored' ? (cell.value ?? 0) : null;
        return h(
          'tr',
          { class: gemeente.code === selected ? 'bg-blue-50' : 'hover:bg-slate-50' },
          h(
            'td',
            { class: CELL },
            h(
              'button',
              {
                type: 'button',
                id: `rij-${gemeente.code}`,
                class: 'text-left text-slate-800 underline-offset-2 hover:underline',
                title: cellText(cell, choice.dimension),
                'aria-pressed': String(gemeente.code === selected),
                onclick: () => on.select(gemeente.code),
              },
              gemeente.name
            ),
            ' ',
            h('span', { class: 'font-mono text-[10px] text-slate-500' }, gemeente.code)
          ),
          h(
            'td',
            { class: `${CELL} text-slate-600` },
            STATES[cell.state],
            cell.staleSince
              ? h(
                  'span',
                  { class: 'text-amber-700' },
                  ` · verouderd sinds ${dutchDate(cell.staleSince)}`
                )
              : null
          ),
          h(
            'td',
            { class: `${CELL} text-right tabular-nums` },
            value === null ? '—' : `${cell.num}/${cell.den} · ${percent(value)}`
          ),
          h(
            'td',
            { class: `${CELL} w-40` },
            value === null ? null : bar([{ share: value, color: rampColor(value) }])
          )
        );
      })
    )
  );
}
