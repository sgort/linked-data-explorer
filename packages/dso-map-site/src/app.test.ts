import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Api } from './api';
import { type Dependencies, type MapEvents, startApp } from './app';
import type { Cell } from './model';
import { BOUNDARIES, DETAIL, MAP, match } from './testData';

const other = { key: 'tweede', name: 'Tweede', datum: null };
let root: HTMLElement;
let api: { [K in keyof Api]: ReturnType<typeof vi.fn<Api[K]>> };
let drawn: { cells: Map<string, Cell>; selected: string | null };
let on: MapEvents;
let createMap: ReturnType<typeof vi.fn<Dependencies['createMap']>>;

beforeEach(() => {
  root = document.body.appendChild(document.createElement('div'));
  api = {
    activities: vi.fn<Api['activities']>(async () => [MAP, other]),
    activity: vi.fn<Api['activity']>(async (key) =>
      key === MAP.key ? MAP : { ...other, env: null, authorities: [] }
    ),
    authority: vi.fn<Api['authority']>(async () => DETAIL),
  };
  createMap = vi.fn<Dependencies['createMap']>((_target, _boundaries, events) => {
    on = events;
    return {
      update: (cells, selected) => {
        drawn = { cells, selected };
      },
      shown: () => {},
    };
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  root.remove();
  vi.restoreAllMocks();
});

const start = (url = '/') => {
  history.replaceState(null, '', url);
  return startApp(root, {
    api,
    lde: 'https://lde.example',
    host: 'acc.dso.example',
    build: { version: '2026.11.4', label: 'build cf5ba1b · #12', sha: 'cf5ba1b0' },
    boundaryYear: 2026,
    loadBoundaries: async () => BOUNDARIES,
    createMap,
    swatch: () => document.createElement('i'),
  });
};
const settle = () => new Promise((resolve) => setTimeout(resolve));
const find = <T extends Element>(selector: string) => root.querySelector(selector) as T;
const button = (name: string) =>
  [...root.querySelectorAll('button')].find((b) =>
    b.textContent?.startsWith(name)
  ) as HTMLButtonElement;
const choose = (id: string, value: string) => {
  const select = find<HTMLSelectElement>(`select#${id}`);
  select.value = value;
  select.dispatchEvent(new Event('change'));
};
const panel = () => find('#paneel').textContent;
const param = (name: string) => new URLSearchParams(location.search).get(name);
const rows = () =>
  [...root.querySelectorAll('tbody tr')].map((r) => r.querySelector('button')?.textContent);

it('opens on the map of the first activity, with the run date and the source', async () => {
  await start();
  expect(drawn.cells.get('gm0995')).toMatchObject({ num: 3, den: 7 });
  expect(drawn.cells.get('gm1708')).toEqual({ state: 'unknown' });
  expect(root.textContent).toContain('Gegevens van 03-12-2026');
  expect(root.textContent).toContain('DSO productie · geldig op 03-12-2026');
  expect(root.textContent).toContain('CBS / PDOK — Gebiedsindelingen 2026');
  expect(root.textContent).toContain('3 gemeenten met waarde');
  expect(panel()).toContain('Geen gemeente gekozen');
});

it('says at the top which build this is, also when there are no data', async () => {
  api.activities.mockRejectedValue(new Error('HTTP 503'));
  await start();
  const build = find<HTMLElement>('#build');
  expect(find('header').contains(build)).toBe(true);
  expect(build.textContent).toBe('acc.dso.example · v2026.11.4 · build cf5ba1b · #12');
  expect(build.querySelector('a')?.getAttribute('href')).toBe('/');
  expect(build.querySelector('[title]')?.getAttribute('title')).toBe('cf5ba1b0');
});

it('gives a contact address in the header, also when there are no data', async () => {
  api.activities.mockRejectedValue(new Error('HTTP 503'));
  await start();
  const link = find<HTMLAnchorElement>('header a[href^="mailto:"]');
  expect(link.getAttribute('href')).toBe('mailto:info@open-regels.nl');
  expect(link.textContent).toBe('info@open-regels.nl');
  expect(find('header').textContent).toContain(
    'Hoe leesbaar zijn de toepasbare regels per gemeente? Vragen of opmerkingen? info@open-regels.nl'
  );
});

it('repaints for another rule set and dimension, and keeps both in the URL', async () => {
  await start();
  button('Indieningsvereisten').click();
  expect(drawn.cells.get('gm0995')).toMatchObject({ num: 1, den: 21 });
  choose('dimensie', 'refResolvability');
  expect(drawn.cells.get('gm0995')).toMatchObject({ state: 'none' });
  expect([param('regelset'), param('dimensie')]).toEqual([
    'indieningsvereisten',
    'refResolvability',
  ]);
});

it('switches the rule set off for legal traceability', async () => {
  await start('/?dimensie=legalTraceability');
  expect(button('Conclusie').disabled).toBe(true);
  choose('dimensie', 'inputNaming');
  expect(button('Conclusie').disabled).toBe(false);
});

it('shows the profile of the gemeente clicked on the map', async () => {
  await start();
  on.select('gm0995');
  await settle();
  expect(drawn.selected).toBe('gm0995');
  expect(param('gemeente')).toBe('gm0995');
  expect(api.authority).toHaveBeenCalledWith(MAP.key, 'gm0995');
  expect(panel()).toContain('43% semantisch');
  expect(panel()).toContain(
    '3 semantisch; 0 ondoorzichtig, via vraag herleidbaar; 4 ondoorzichtig, niet herleidbaar'
  );
  expect(panel()).toContain('id 114233 · STTR v2 · 30-07-2026');
  expect(panel()).toContain('geen verwijzingen');
  expect(find('#paneel a').getAttribute('href')).toBe(
    'https://lde.example/?view=dso&tab=quality&env=prod&datum=03-12-2026&urn=nl.imow-gm0995.activiteit.HoutopstandVellen'
  );
});

it('shows every match of an ambiguous gemeente, and links to the date of the stale run', async () => {
  api.authority.mockResolvedValue({
    ...DETAIL,
    staleSince: '2026-12-01',
    matches: [match('urn:a'), match('urn:b')],
  });
  await start('/?gemeente=gm0014');
  await settle();
  expect(panel()).toContain('2 activiteiten met deze naam');
  expect(panel()).toContain('laatste geslaagde run, van 01-12-2026');
  const links = [...root.querySelectorAll('#paneel a')].map((a) => a.getAttribute('href'));
  expect(links).toHaveLength(2);
  expect(links[1]).toContain('datum=01-12-2026&urn=urn%3Ab');
});

it('tells a rule set that is absent from one that could not be fetched', async () => {
  const all = (state: 'absent' | 'incomplete') => ({
    decisionNaming: { state },
    inputNaming: { state },
    labelCoverage: { state },
    refResolvability: { state },
  });
  api.authority.mockResolvedValue({
    ...DETAIL,
    matches: [
      match('urn:a', {
        ruleSets: { conclusie: null, indieningsvereisten: null },
        qualityProfile: { ruleSets: { conclusie: null, indieningsvereisten: null } },
        cells: {
          legalTraceability: { state: 'incomplete' },
          ruleSets: { conclusie: all('absent'), indieningsvereisten: all('incomplete') },
        },
      }),
    ],
  });
  await start('/?gemeente=gm0995');
  await settle();
  const cards = [...root.querySelectorAll('article section')].map((s) => s.textContent);
  expect(cards[0]).toContain('Niet aanwezig');
  expect(cards[1]).toContain('kon niet worden opgehaald');
  expect(find('article').textContent).toContain('onvolledig');
});

it.each([
  ['gm1900', 'publiceert geen activiteit met de naam „Boom kappen'],
  ['gm0034', 'nog geen eerdere geslaagde run'],
  ['gm1708', 'nog geen gegevens opgehaald'],
])('explains why %s has no value', async (code, text) => {
  api.authority.mockResolvedValue(null);
  await start(`/?gemeente=${code}`);
  await settle();
  expect(panel()).toContain(text);
  expect(panel()).toContain('—');
});

it('says so when a profile cannot be loaded, and ignores an answer that came too late', async () => {
  let late: (value: typeof DETAIL) => void = () => {};
  await start();
  api.authority.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
  on.select('gm0995');
  expect(panel()).toContain('Profiel laden');
  api.authority.mockRejectedValueOnce(new Error('HTTP 500'));
  on.select('gm0361');
  late(DETAIL);
  await settle();
  expect(panel()).toContain('Alkmaar');
  expect(panel()).toContain('kon niet worden geladen');
  expect(root.querySelector('article')).toBeNull();
});

it('shows the table, sorts and filters it, and keeps the focus on the sort button', async () => {
  await start('/?weergave=tabel');
  expect(createMap).not.toHaveBeenCalled();
  expect(rows().slice(0, 2)).toEqual(['Alkmaar', 'Almere']);
  button('Waarde').focus();
  button('Waarde').click();
  expect(rows().slice(0, 2)).toEqual(['Lelystad', 'Opgeheven']);
  expect(document.activeElement).toBe(button('Waarde'));
  button('Waarde').click();
  expect(rows().slice(0, 2)).toEqual(['Alkmaar', 'Opgeheven']);
  expect(button('Waarde').closest('th')?.getAttribute('aria-sort')).toBe('descending');
  choose('status', 'ambiguous');
  expect(rows()).toEqual(['Groningen']);
  expect(find('tbody').textContent).toContain('verouderd sinds 01-12-2026');
});

it('goes from a table row to the map, with the focus on the gemeente', async () => {
  await start('/?weergave=tabel');
  button('Lelystad').click();
  expect(drawn.selected).toBe('gm0995');
  expect(param('weergave')).toBeNull();
  expect(document.activeElement?.id).toBe('gemeente');
});

it('finds a gemeente by typing, with the mouse or with Enter', async () => {
  await start();
  const box = find<HTMLInputElement>('#zoek');
  const list = find<HTMLElement>('#zoekresultaten');
  const type = (text: string) => {
    box.value = text;
    box.dispatchEvent(new Event('input'));
  };
  const press = (key: string) => box.dispatchEvent(new KeyboardEvent('keydown', { key }));
  type('lely');
  button('Lelystad').click();
  expect(param('gemeente')).toBe('gm0995');
  expect([box.value, list.hidden]).toEqual(['', true]);
  type('alk');
  press('Enter');
  expect(param('gemeente')).toBe('gm0361');
  type('alk');
  expect(list.hidden).toBe(false);
  press('Escape');
  expect(list.hidden).toBe(true);
});

it('names the gemeente under the pointer', async () => {
  await start();
  const tooltip = find<HTMLElement>('#tooltip');
  on.hover('gm0995', [10, 10]);
  expect(tooltip.textContent).toBe('Lelystad: 3/7 semantisch (43%)');
  expect(tooltip.hidden).toBe(false);
  on.hover(null, [0, 0]);
  expect(tooltip.hidden).toBe(true);
});

it('opens another activity, and says when it has no data yet', async () => {
  // gm0001 merged: the first activity has results for it, but it has no boundary.
  await start('/?activiteit=onbekend&gemeente=gm0001');
  expect([param('activiteit'), param('gemeente')]).toEqual([MAP.key, 'gm0001']);
  choose('activiteit', 'tweede');
  await settle();
  expect([param('activiteit'), param('gemeente')]).toEqual(['tweede', null]);
  expect(root.textContent).toContain('nog geen gegevens');
  expect(drawn.cells.get('gm0995')).toEqual({ state: 'unknown' });
});

it('keeps the activity it shows when another one cannot be loaded', async () => {
  await start();
  api.activity.mockRejectedValueOnce(new Error('HTTP 503'));
  choose('activiteit', 'tweede');
  await settle();
  expect(root.textContent).toContain('konden niet worden geladen');
  expect(find<HTMLSelectElement>('select#activiteit').value).toBe(MAP.key);
});

it.each(['activities', 'activity'] as const)('says so when %s cannot be loaded', async (call) => {
  api[call].mockRejectedValue(new Error('HTTP 503'));
  await start();
  expect(root.textContent).toContain('konden niet worden geladen');
});

it('says so when no activity is configured', async () => {
  api.activities.mockResolvedValue([]);
  await start();
  expect(root.textContent).toContain('geen activiteiten ingesteld');
});
