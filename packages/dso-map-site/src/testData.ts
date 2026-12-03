/** Answers as the backend gives them, for the tests. */
import type {
  ActivityMap,
  ApiCell,
  AuthorityDetail,
  AuthorityRow,
  CellSet,
  IdClass,
  Match,
} from './api';
import type { Boundaries } from './model';

export const scored = (num: number, den: number): ApiCell => ({
  state: 'scored',
  num,
  den,
  value: num / den,
});

const cells = (cell: ApiCell): CellSet => {
  const ruleSet = {
    decisionNaming: cell,
    inputNaming: cell,
    labelCoverage: cell,
    refResolvability: cell,
  };
  return {
    legalTraceability: cell,
    ruleSets: { conclusie: ruleSet, indieningsvereisten: ruleSet },
  };
};

/** Lelystad on production, 3 December 2026. */
export const LELYSTAD_CELLS: CellSet = {
  legalTraceability: scored(3, 3),
  ruleSets: {
    conclusie: {
      decisionNaming: scored(3, 7),
      inputNaming: scored(0, 5),
      labelCoverage: scored(5, 5),
      refResolvability: scored(1, 1),
    },
    indieningsvereisten: {
      decisionNaming: scored(1, 21),
      inputNaming: scored(0, 10),
      labelCoverage: scored(7, 10),
      refResolvability: { state: 'none', num: 0, den: 0 },
    },
  },
};

export const row = (code: string, name: string, set: CellSet | ApiCell): AuthorityRow => ({
  code,
  name,
  datum: '2026-12-03',
  ...('state' in set ? cells(set) : set),
});

export const MAP: ActivityMap = {
  key: 'boom kappen of houtopstand vellen',
  name: 'Boom kappen of houtopstand vellen',
  datum: '2026-12-03',
  env: 'prod',
  authorities: [
    row('gm0361', 'Alkmaar', scored(11, 11)),
    row('gm0995', 'Lelystad', LELYSTAD_CELLS),
    row('gm1900', 'Súdwest-Fryslân', { state: 'not_published' }),
    row('gm0014', 'Groningen', { state: 'ambiguous', staleSince: '2026-12-01' }),
    row('gm0034', 'Almere', { state: 'failed' }),
    row('gm0001', 'Gemeente Opgeheven', scored(1, 2)),
  ],
};

export const BOUNDARIES: Boundaries = {
  features: [
    ['GM0361', 'Alkmaar'],
    ['GM0995', 'Lelystad'],
    ['GM1900', 'Súdwest-Fryslân'],
    ['GM0014', 'Groningen'],
    ['GM0034', 'Almere'],
    ['GM1708', 'Steenwijkerland'],
  ].map(([statcode, statnaam]) => ({ properties: { statcode, statnaam } })),
};

const items = (semantic: number, resolvable: number, dangling: number) => ({
  items: [
    ...Array<{ class: IdClass }>(semantic).fill({ class: 'semantic' }),
    ...Array<{ class: IdClass }>(resolvable).fill({ class: 'opaque-resolvable' }),
    ...Array<{ class: IdClass }>(dangling).fill({ class: 'opaque-dangling' }),
  ],
});

export const match = (urn: string, over: Partial<Match> = {}): Match => ({
  urn,
  ruleSets: {
    conclusie: { identifier: 114233, sttrVersie: 2, begindatum: '30-07-2026' },
    indieningsvereisten: { identifier: 114234, sttrVersie: null, begindatum: null },
  },
  qualityProfile: {
    ruleSets: {
      conclusie: { decisionNaming: items(3, 0, 4), inputNaming: items(0, 5, 0) },
      indieningsvereisten: { decisionNaming: items(1, 0, 20), inputNaming: items(0, 7, 3) },
    },
  },
  cells: LELYSTAD_CELLS,
  ...over,
});

export const DETAIL: AuthorityDetail = {
  env: 'prod',
  datum: '2026-12-03',
  staleSince: null,
  matches: [match('nl.imow-gm0995.activiteit.HoutopstandVellen')],
};
