/** The page: loads the data, keeps the state in the URL, and redraws what changed. */
import type { Activity, ActivityMap, Api } from './api';
import type { BuildInfo } from './buildInfo';
import { fill, h } from './dom';
import { legend, type Swatch } from './legend';
import {
  type Boundaries,
  type Cell,
  cellOf,
  type CellState,
  cellText,
  countStates,
  DIMENSIONS,
  dutchDate,
  type Gemeente,
  listGemeenten,
  RULE_SETS,
  search,
  type SortKey,
  STATE_KEYS,
  STATES,
  type TableOptions,
  tableRows,
} from './model';
import { type Detail, panel } from './panel';
import { table } from './table';
import { readUrl, type ViewState, writeUrl } from './urlState';

export interface MapView {
  update(cells: Map<string, Cell>, selected: string | null): void;
  /** The map became visible, possibly for the first time. */
  shown(): void;
}

export interface MapEvents {
  select: (code: string) => void;
  hover: (code: string | null, at: number[]) => void;
}

export interface Dependencies {
  api: Api;
  lde: string;
  /** Where this page is served, with the port if there is one. */
  host: string;
  build: BuildInfo;
  boundaryYear: number;
  loadBoundaries: () => Promise<Boundaries>;
  createMap: (target: HTMLElement, boundaries: Boundaries, on: MapEvents) => MapView;
  swatch: Swatch;
}

const CONTROL = 'rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700';
const LABEL = 'text-[11px] text-slate-500';

const option = (value: string, label: string, selected: boolean) =>
  h('option', { value, selected }, label);

const field = (id: string, label: string, control: HTMLElement) =>
  h('div', { class: 'flex flex-col gap-1' }, h('label', { for: id, class: LABEL }, label), control);

/** A row of buttons of which one is pressed. */
function toggle<K extends string>(
  name: string,
  options: Record<K, string>,
  current: K,
  disabled: boolean,
  pick: (key: K) => void
): HTMLElement {
  const buttons = (Object.keys(options) as K[]).map((key) =>
    h(
      'button',
      {
        type: 'button',
        id: `keuze-${key}`,
        disabled,
        'aria-pressed': String(key === current),
        class: `min-h-[34px] px-3.5 text-sm ${
          key === current ? 'bg-blue-600 font-medium text-white' : 'bg-white text-slate-700'
        }`,
        onclick: () => pick(key),
      },
      options[key]
    )
  );
  const group = h(
    'div',
    {
      role: 'group',
      'aria-label': name,
      class:
        'flex divide-x divide-slate-300 overflow-hidden rounded-md border border-slate-300' +
        (disabled ? ' opacity-45' : ''),
    },
    ...buttons
  );
  return h(
    'div',
    { class: 'flex flex-col gap-1' },
    h('span', { class: LABEL, 'aria-hidden': 'true' }, name),
    group
  );
}

export async function startApp(root: HTMLElement, deps: Dependencies): Promise<void> {
  const { api, lde } = deps;
  let state: ViewState = readUrl(location.search);
  let activities: Activity[] = [];
  let data: ActivityMap | null = null;
  let boundaries: Boundaries | null = null;
  let gemeenten: Gemeente[] = [];
  let detail: Detail = { status: 'loading' };
  let options: TableOptions = { filter: 'all', sort: 'name', descending: false };
  let map: MapView | null = null;

  // ── The fixed parts ──
  const environment = h('span', {
    class: 'rounded bg-green-100 px-2 py-0.5 text-[11px] font-medium text-green-700',
    hidden: true,
  });
  const runDate = h('span');
  const build = h(
    'span',
    { id: 'build', class: 'font-mono text-[11px]' },
    h('a', { href: '/', class: 'text-blue-700 underline' }, deps.host),
    ` · v${deps.build.version} · `,
    h('span', { title: deps.build.sha || null }, deps.build.label)
  );
  const pickers = h('div', { class: 'flex flex-wrap items-end gap-4' });
  const results = h('ul', {
    id: 'zoekresultaten',
    class:
      'absolute inset-x-0 top-full z-20 mt-1 rounded-lg border border-slate-200 bg-white p-1 shadow-lg',
    hidden: true,
  });
  const searchBox = h('input', {
    id: 'zoek',
    type: 'search',
    autocomplete: 'off',
    placeholder: 'Bijv. Lelystad',
    class: `${CONTROL} w-56`,
    oninput: () => showResults(),
    onkeydown: (event) => {
      const { key } = event as KeyboardEvent;
      const [first] = search(gemeenten, searchBox.value);
      if (key === 'Enter' && first) found(first.code);
      if (key === 'Escape') clearSearch();
    },
  });
  const description = h('p', { class: 'px-6 pt-2.5 text-xs italic text-slate-500' });
  const message = h('p', { role: 'status', class: 'px-6 pt-2.5 text-sm text-slate-700' });
  const tooltip = h('div', {
    id: 'tooltip',
    class:
      'pointer-events-none absolute left-0 top-0 z-10 max-w-64 rounded bg-slate-800 px-2 py-1 text-xs text-white',
    'aria-hidden': 'true',
    hidden: true,
  });
  const mapTarget = h('div', {
    class: 'h-[min(720px,75vh)] w-full',
    tabindex: 0,
    role: 'group',
    'aria-label':
      'Kaart van Nederland, gemeenten gekleurd naar de gekozen dimensie. De weergave Tabel toont dezelfde gegevens als tekst.',
  });
  const legendBox = h('aside', { class: 'flex w-56 flex-col gap-3.5', 'aria-label': 'Legenda' });
  const mapView = h(
    'div',
    { class: 'flex flex-wrap items-start gap-6' },
    h('div', { class: 'relative min-w-0 flex-[1_1_420px]' }, mapTarget, tooltip),
    legendBox
  );
  const tableBox = h('div', {
    class: 'max-h-[680px] overflow-auto rounded-lg border border-slate-200',
    tabindex: 0,
    role: 'region',
    'aria-label': 'Tabel van gemeenten',
  });
  const filterBox = h('div', { class: 'flex items-center gap-3 text-xs text-slate-500' });
  const tableView = h('div', { class: 'flex flex-col gap-3' }, filterBox, tableBox);
  const side = h('aside', {
    id: 'paneel',
    class:
      'flex max-w-[420px] flex-[1_1_340px] flex-col gap-3.5 rounded-lg border border-slate-200 bg-white p-4',
    'aria-label': 'Gekozen gemeente',
  });
  const footerRun = h('span');

  root.replaceChildren(
    h(
      'header',
      { class: 'flex flex-wrap items-center gap-3 border-b border-slate-200 bg-white px-6 py-3.5' },
      h('h1', { class: 'text-lg font-bold text-slate-900' }, 'DSO Kwaliteitskaart'),
      environment,
      h(
        'span',
        { class: 'text-xs text-slate-500' },
        'Hoe leesbaar zijn de toepasbare regels per gemeente? Vragen of opmerkingen? ',
        h(
          'a',
          { href: 'mailto:info@open-regels.nl', class: 'text-blue-700 underline' },
          'info@open-regels.nl'
        )
      ),
      h(
        'div',
        {
          class: 'ml-auto flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs text-slate-500',
        },
        runDate,
        build
      )
    ),
    h(
      'div',
      { class: 'flex flex-wrap items-end gap-4 border-b border-slate-200 bg-white px-6 py-3' },
      pickers,
      h(
        'div',
        { class: 'relative ml-auto flex flex-col gap-1' },
        h('label', { for: 'zoek', class: LABEL }, 'Gemeente zoeken'),
        searchBox,
        results
      )
    ),
    description,
    message,
    h(
      'main',
      { class: 'flex flex-1 flex-wrap items-start gap-4 px-6 pb-4 pt-3' },
      h(
        'section',
        {
          class: 'min-w-0 flex-[999_1_560px] rounded-lg border border-slate-200 bg-white p-4',
          'aria-label': 'Kaart en tabel',
        },
        mapView,
        tableView
      ),
      side
    ),
    h(
      'footer',
      {
        class:
          'flex flex-wrap gap-x-6 gap-y-2 border-t border-slate-200 bg-white px-6 py-3 text-[11px] text-slate-500',
      },
      footerRun,
      h('span', {}, `Bron grenzen: CBS / PDOK — Gebiedsindelingen ${deps.boundaryYear}`),
      h('span', { class: 'ml-auto' }, 'Automatisch gegenereerd door RONL Linked Data Explorer')
    )
  );

  // ── What changes ──
  const current = () => gemeenten.find((g) => g.code === state.gemeente) ?? null;

  function set(change: Partial<ViewState>): void {
    state = { ...state, ...change };
    history.replaceState(null, '', writeUrl(state));
    render();
  }

  function renderPickers(): void {
    const activity = h(
      'select',
      {
        id: 'activiteit',
        class: `${CONTROL} min-w-[280px]`,
        onchange: (event) => void openActivity((event.target as HTMLSelectElement).value),
      },
      ...activities.map((a) => option(a.key, a.name, a.key === state.activity))
    );
    const dimension = h(
      'select',
      {
        id: 'dimensie',
        class: `${CONTROL} min-w-[230px]`,
        onchange: (event) =>
          set({ dimension: (event.target as HTMLSelectElement).value as ViewState['dimension'] }),
      },
      ...Object.entries(DIMENSIONS).map(([key, { label }]) =>
        option(key, label, key === state.dimension)
      )
    );
    // Legal traceability belongs to the activity, not to one of its rule sets.
    const noRuleSet = state.dimension === 'legalTraceability';
    fill(
      pickers,
      field('activiteit', 'Activiteit', activity),
      toggle('Regelset', RULE_SETS, state.ruleSet, noRuleSet, (ruleSet) => set({ ruleSet })),
      field('dimensie', 'Dimensie', dimension),
      toggle('Weergave', { kaart: 'Kaart', tabel: 'Tabel' }, state.view, false, (view) =>
        set({ view })
      )
    );
    const { label, description: text } = DIMENSIONS[state.dimension];
    description.textContent = `${label}: ${text}`;
  }

  function renderTable(): void {
    const rows = tableRows(gemeenten, state, options);
    const change = (next: Partial<TableOptions>) => {
      options = { ...options, ...next };
      renderTable();
    };
    const filter = h(
      'select',
      {
        id: 'status',
        class: 'rounded-md border border-slate-300 bg-white px-2 py-1 text-xs',
        onchange: (event) =>
          change({ filter: (event.target as HTMLSelectElement).value as CellState | 'all' }),
      },
      option('all', 'Alle gemeenten', options.filter === 'all'),
      ...STATE_KEYS.map((key) => option(key, STATES[key], options.filter === key))
    );
    fill(
      filterBox,
      h('label', { for: 'status' }, 'Status'),
      filter,
      h('span', { role: 'status' }, `${rows.length} gemeenten`)
    );
    fill(
      tableBox,
      table(rows, state, options, state.gemeente, {
        sort: (sort: SortKey) =>
          change({ sort, descending: options.sort === sort && !options.descending }),
        select: (code) => {
          select(code, 'kaart');
          focusPanel();
        },
      })
    );
  }

  function renderPanel(): void {
    fill(side, ...panel(current(), state, data?.name ?? '', detail, lde));
  }

  function render(): void {
    renderPickers();
    if (!data || !boundaries) return;
    const onMap = state.view === 'kaart';
    mapView.hidden = !onMap;
    tableView.hidden = onMap;
    if (onMap) {
      map ??= deps.createMap(mapTarget, boundaries, { select, hover });
      map.shown();
      map.update(new Map(gemeenten.map((g) => [g.code, cellOf(g.row, state)])), state.gemeente);
      fill(legendBox, ...legend(countStates(gemeenten, state), state, deps.swatch));
    } else {
      renderTable();
    }
    renderPanel();
  }

  // ── Choosing a gemeente ──
  function hover(code: string | null, [x, y]: number[]): void {
    const gemeente = gemeenten.find((g) => g.code === code);
    tooltip.hidden = !gemeente;
    if (!gemeente) return;
    const text = cellText(cellOf(gemeente.row, state), state.dimension);
    tooltip.textContent = `${gemeente.name}: ${text}`;
    // Left of the pointer in the right half, so it stays inside the map.
    const flip = x > mapTarget.clientWidth / 2;
    tooltip.style.transform = flip
      ? `translate(${x - 12}px, ${y + 12}px) translateX(-100%)`
      : `translate(${x + 12}px, ${y + 12}px)`;
  }

  function select(code: string, view: ViewState['view'] = state.view): void {
    detail = { status: 'loading' };
    set({ gemeente: code, view });
    void loadDetail();
  }

  async function loadDetail(): Promise<void> {
    const { activity, gemeente } = state;
    if (!activity || !gemeente) return;
    let loaded: Detail;
    try {
      loaded = { status: 'ready', data: await api.authority(activity, gemeente) };
    } catch (error) {
      console.error(error);
      loaded = { status: 'error' };
    }
    // The visitor may have moved on while this was loading.
    if (state.activity !== activity || state.gemeente !== gemeente) return;
    detail = loaded;
    renderPanel();
  }

  const focusPanel = () => document.getElementById('gemeente')?.focus();

  function clearSearch(): void {
    searchBox.value = '';
    showResults();
  }

  function found(code: string): void {
    clearSearch();
    select(code);
    focusPanel();
  }

  function showResults(): void {
    const hits = search(gemeenten, searchBox.value);
    results.hidden = hits.length === 0;
    const result = (g: Gemeente) =>
      h(
        'button',
        {
          type: 'button',
          class:
            'w-full rounded-md px-2.5 py-2 text-left text-sm text-slate-700 hover:bg-slate-100',
          onclick: () => found(g.code),
        },
        g.name,
        ' ',
        h('span', { class: 'font-mono text-[10px] text-slate-500' }, g.code)
      );
    fill(results, ...hits.map((g) => h('li', {}, result(g))));
  }

  // ── Loading ──
  function fail(error: unknown): void {
    console.error(error);
    message.textContent = 'De gegevens konden niet worden geladen. Probeer het later opnieuw.';
  }

  async function openActivity(key: string): Promise<void> {
    const previous = data?.key ?? key;
    state = { ...state, activity: key };
    message.textContent = 'Gegevens laden…';
    try {
      const [loaded, shapes] = await Promise.all([
        api.activity(key),
        boundaries ?? deps.loadBoundaries(),
      ]);
      if (state.activity !== key) return;
      data = loaded;
      boundaries = shapes;
    } catch (error) {
      if (state.activity !== key) return;
      // The page still shows the previous activity, so the picker must too.
      state = { ...state, activity: previous };
      renderPickers();
      fail(error);
      return;
    }
    gemeenten = listGemeenten(boundaries, data);
    message.textContent = data.datum
      ? ''
      : 'Er zijn nog geen gegevens: de nachtelijke run is voor deze activiteit nog niet voltooid.';
    environment.hidden = !data.env;
    environment.textContent = data.env === 'prod' ? 'productie' : data.env;
    const date = data.datum && dutchDate(data.datum);
    runDate.textContent = date ? `Gegevens van ${date} · nachtelijke run` : '';
    footerRun.textContent = date ? `DSO ${environment.textContent} · geldig op ${date}` : '';
    detail = { status: 'loading' };
    set({ gemeente: current()?.code ?? null });
    void loadDetail();
  }

  mapView.hidden = tableView.hidden = true;
  message.textContent = 'Gegevens laden…';
  render();
  renderPanel();
  try {
    activities = await api.activities();
  } catch (error) {
    fail(error);
    return;
  }
  const chosen = activities.find((a) => a.key === state.activity) ?? activities[0];
  if (chosen) await openActivity(chosen.key);
  else message.textContent = 'Er zijn nog geen activiteiten ingesteld.';
}
