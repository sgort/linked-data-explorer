import type { ApiCell, AuthorityDetail, IdClass, Match, RuleSetDimension, RuleSetKey } from './api';
import { bar, h, sectionTitle, type Segment } from './dom';
import {
  type Cell,
  cellOf,
  type Choice,
  DIMENSIONS,
  dutchDate,
  type Gemeente,
  percent,
  RULE_SETS,
  STATES,
} from './model';

export type Detail =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: AuthorityDetail | null };

const GREEN = '#22c55e';
const BLUE = '#3b82f6';
const CLASSES: Record<IdClass, { label: string; color: string }> = {
  semantic: { label: 'semantisch', color: GREEN },
  'opaque-resolvable': { label: 'ondoorzichtig, via vraag herleidbaar', color: '#fbbf24' },
  'opaque-dangling': { label: 'ondoorzichtig, niet herleidbaar', color: '#f87171' },
};
const CLASS_KEYS = Object.keys(CLASSES) as IdClass[];

const CHIPS: Record<RuleSetKey, string> = {
  conclusie: 'border-purple-200 bg-purple-100 text-purple-700',
  indieningsvereisten: 'border-blue-200 bg-blue-100 text-blue-700',
};

/** Why a gemeente has no value, in a sentence. */
function explain(cell: Cell, choice: Choice, activity: string, matches: number): string | null {
  switch (cell.state) {
    case 'scored':
      return null;
    case 'not_published':
      return `Deze gemeente publiceert geen activiteit met de naam „${activity}”.`;
    case 'ambiguous':
      return `${matches || 'Meerdere'} activiteiten met deze naam gevonden. De kaart kiest er niet zelf één: ze staan hieronder, elk met een eigen profiel.`;
    case 'failed':
      return 'Het ophalen is mislukt en er is nog geen eerdere geslaagde run voor deze gemeente.';
    case 'incomplete':
      return 'Het dossier is opgehaald, maar een onderdeel dat deze dimensie voedt niet.';
    case 'absent':
      return `De activiteit heeft geen regelset ${RULE_SETS[choice.ruleSet]}.`;
    case 'none':
      return 'Er is niets te meten: deze regelset of activiteit bevat geen onderdelen voor deze dimensie.';
    case 'unknown':
      return 'Voor deze gemeente zijn nog geen gegevens opgehaald.';
  }
}

/** "3/7 semantisch", or the state: never a figure that was not measured. */
const cellFigure = (cell: ApiCell, unit: string, empty: string) =>
  cell.state === 'scored'
    ? `${cell.num}/${cell.den} ${unit}`
    : cell.state === 'none'
      ? empty
      : STATES[cell.state].toLowerCase();

const metric = (label: string, segments: Segment[], text: string) =>
  h(
    'div',
    { class: 'grid grid-cols-[7rem_1fr_7rem] items-center gap-2 text-xs' },
    h('dt', { class: 'text-slate-500' }, label),
    h('dd', { class: 'contents' }, bar(segments), h('span', { class: 'text-right' }, text))
  );

const single = (cell: ApiCell, color: string): Segment[] =>
  cell.state === 'scored' ? [{ share: cell.value ?? 0, color }] : [];

function naming(label: string, items: { class: IdClass }[], cell: ApiCell): HTMLElement {
  const split = CLASS_KEYS.map((key) => ({
    ...CLASSES[key],
    count: items.filter((item) => item.class === key).length,
  }));
  const row = metric(
    label,
    split.map(({ count, color }) => ({ share: count / (items.length || 1), color })),
    cellFigure(cell, 'semantisch', 'geen namen')
  );
  // The bar is decoration, so the split is there as text too.
  const text = split.map(({ count, label: name }) => `${count} ${name}`).join('; ');
  row.title = text;
  row.lastElementChild?.append(h('span', { class: 'sr-only' }, ` (${text})`));
  return row;
}

function ruleSetCard(match: Match, key: RuleSetKey): HTMLElement {
  const meta = match.ruleSets[key];
  const profile = match.qualityProfile.ruleSets[key];
  const cells: Record<RuleSetDimension, ApiCell> = match.cells.ruleSets[key];
  const details = meta && [
    `id ${meta.identifier}`,
    meta.sttrVersie !== null && `STTR v${meta.sttrVersie}`,
    meta.begindatum,
  ];
  return h(
    'section',
    {
      class: 'flex flex-col gap-2 rounded-lg border border-slate-200 p-3',
      'aria-label': RULE_SETS[key],
    },
    h(
      'div',
      { class: 'flex flex-wrap items-center gap-2' },
      h(
        'h4',
        { class: `rounded border px-1.5 py-0.5 text-[10px] font-medium ${CHIPS[key]}` },
        RULE_SETS[key]
      ),
      details &&
        h(
          'span',
          { class: 'ml-auto font-mono text-[10px] text-slate-500' },
          details.filter(Boolean).join(' · ')
        )
    ),
    profile
      ? h(
          'dl',
          { class: 'flex flex-col gap-2 text-slate-700' },
          naming('Besluitnamen', profile.decisionNaming.items, cells.decisionNaming),
          naming('Invoernamen', profile.inputNaming.items, cells.inputNaming),
          metric(
            'Vraagdekking',
            single(cells.labelCoverage, BLUE),
            cellFigure(cells.labelCoverage, 'met vraag', 'geen invoer')
          ),
          metric(
            'Verwijzingen',
            single(cells.refResolvability, GREEN),
            cellFigure(cells.refResolvability, 'herleid', 'geen verwijzingen')
          )
        )
      : h(
          'p',
          { class: 'text-xs italic text-slate-500' },
          cells.decisionNaming.state === 'absent'
            ? 'Niet aanwezig voor deze activiteit.'
            : 'Onvolledig: deze regelset kon niet worden opgehaald.'
        )
  );
}

/** Opens the same activity, environment and date in the LDE's Quality Profile. */
export function ldeLink(lde: string, env: string, isoDate: string, urn: string): string {
  const query = new URLSearchParams({
    view: 'dso',
    tab: 'quality',
    env,
    datum: dutchDate(isoDate),
    urn,
  });
  return `${lde}/?${query}`;
}

function matchProfile(match: Match, detail: AuthorityDetail, lde: string): HTMLElement {
  const legal = match.cells.legalTraceability;
  return h(
    'article',
    { class: 'flex flex-col gap-3', 'aria-label': match.urn },
    h('p', { class: 'break-all font-mono text-[10px] text-slate-500' }, match.urn),
    h(
      'div',
      {},
      sectionTitle(DIMENSIONS.legalTraceability.label),
      h(
        'div',
        { class: 'grid grid-cols-[1fr_auto] items-center gap-2.5 text-xs' },
        bar(single(legal, GREEN)),
        h('span', {}, cellFigure(legal, 'regels met artikeltekst', 'geen regels'))
      )
    ),
    ruleSetCard(match, 'conclusie'),
    ruleSetCard(match, 'indieningsvereisten'),
    h(
      'a',
      {
        href: ldeLink(lde, detail.env, detail.staleSince ?? detail.datum, match.urn),
        target: '_blank',
        rel: 'noopener',
        class:
          'flex min-h-11 items-center justify-center rounded-lg bg-slate-700 px-3.5 py-2.5 text-sm font-medium text-white hover:bg-slate-800',
      },
      'Openen in Linked Data Explorer',
      h('span', { 'aria-hidden': 'true', class: 'ml-1.5' }, '↗'),
      h('span', { class: 'sr-only' }, ' (nieuw tabblad)')
    )
  );
}

const classKey = () =>
  h(
    'ul',
    { class: 'flex flex-wrap gap-2.5 text-[11px] text-slate-500' },
    ...CLASS_KEYS.map((key) => {
      const dot = h('span', { class: 'h-2 w-2 rounded-sm', 'aria-hidden': 'true' });
      dot.style.backgroundColor = CLASSES[key].color;
      return h('li', { class: 'flex items-center gap-1' }, dot, CLASSES[key].label);
    })
  );

export function panel(
  gemeente: Gemeente | null,
  choice: Choice,
  activity: string,
  detail: Detail,
  lde: string
): HTMLElement[] {
  if (!gemeente) {
    return [
      h('h2', { class: 'text-base font-semibold text-slate-900' }, 'Geen gemeente gekozen'),
      h(
        'p',
        { class: 'text-sm text-slate-600' },
        'Kies een gemeente op de kaart, in de tabel of via het zoekveld.'
      ),
    ];
  }
  const cell = cellOf(gemeente.row, choice);
  const data = detail.status === 'ready' ? detail.data : null;
  const matches = data?.matches ?? [];
  const note = explain(cell, choice, activity, matches.length);
  const { label, unit } = DIMENSIONS[choice.dimension];
  const ruleSet = choice.dimension === 'legalTraceability' ? '' : ` · ${RULE_SETS[choice.ruleSet]}`;
  const has = cell.state === 'scored';

  return [
    h(
      'div',
      {},
      sectionTitle('Gemeente'),
      h(
        'div',
        { class: 'flex flex-wrap items-center gap-2' },
        h(
          'h2',
          { id: 'gemeente', tabindex: -1, class: 'text-base font-semibold text-slate-900' },
          gemeente.name
        ),
        h(
          'span',
          {
            class:
              'rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600',
          },
          gemeente.code
        )
      )
    ),
    h(
      'div',
      { class: 'rounded-lg border border-slate-200 bg-slate-50 p-3' },
      sectionTitle(label + ruleSet),
      h(
        'p',
        { class: 'flex items-baseline gap-2.5' },
        h(
          'span',
          { class: 'text-2xl font-bold text-slate-900' },
          has ? `${cell.num}/${cell.den}` : '—'
        ),
        h(
          'span',
          { class: 'text-xs text-slate-600' },
          has ? `${percent(cell.value ?? 0)} ${unit}` : STATES[cell.state]
        )
      ),
      note && h('p', { class: 'mt-2 rounded-md bg-slate-100 p-2 text-xs text-slate-600' }, note),
      cell.staleSince && gemeente.row
        ? h(
            'p',
            {
              class:
                'mt-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800',
            },
            `Verouderd: de run van ${dutchDate(gemeente.row.datum)} is mislukt voor deze gemeente. Getoond wordt de laatste geslaagde run, van ${dutchDate(cell.staleSince)}.`
          )
        : null
    ),
    ...(detail.status === 'loading'
      ? [h('p', { class: 'text-xs text-slate-500' }, 'Profiel laden…')]
      : []),
    ...(detail.status === 'error'
      ? [
          h(
            'p',
            { role: 'alert', class: 'text-xs text-red-700' },
            'Het profiel kon niet worden geladen. Probeer het later opnieuw.'
          ),
        ]
      : []),
    ...(data ? matches.map((match) => matchProfile(match, data, lde)) : []),
    ...(matches.length > 0 ? [classKey()] : []),
  ];
}
