import fixture from '../__fixtures__/dso-map-expected-cells.json';
import {
  type CellInput,
  DIMENSIONS,
  mapCell,
  mapCells,
  RULE_SET_KEYS,
  type RuleSetKey,
} from './mapCell.service';
import type { QualityProfile, RuleSetQuality } from './quality.service';

interface FixtureCell {
  state: string;
  num: number;
  den: number;
  value?: number;
}
interface FixtureRuleSet {
  identifier: number;
  classSplit: Record<
    'decisions' | 'inputs',
    { semantic: number; opaqueResolvable: number; opaqueDangling: number }
  >;
  cells: Record<string, FixtureCell>;
}

const split = (s: { semantic: number; opaqueResolvable: number; opaqueDangling: number }) => {
  const opaque = s.opaqueResolvable + s.opaqueDangling;
  return { total: s.semantic + opaque, semantic: s.semantic, opaque, items: [] };
};

/** The stored profile LDE production gave, rebuilt from the fixture's own class split. */
function ruleSetQuality(rs: FixtureRuleSet): RuleSetQuality {
  const { labelCoverage, refResolvability } = rs.cells;
  return {
    decisionNaming: split(rs.classSplit.decisions),
    inputNaming: split(rs.classSplit.inputs),
    labelCoverage: { inputs: labelCoverage.den, withQuestion: labelCoverage.num },
    refResolvability: {
      total: refResolvability.den,
      resolved: refResolvability.num,
      dangling: refResolvability.den - refResolvability.num,
    },
  };
}

const municipalities = Object.entries(fixture.cells).map(([code, m]) => {
  const ruleSets = m.ruleSets as unknown as Record<RuleSetKey, FixtureRuleSet>;
  const profile: QualityProfile = {
    urn: m.urn,
    activityIdentity: 'semantic',
    legalTraceability: {
      rules: m.legalTraceability.den,
      withWId: m.legalTraceability.den,
      withArticleText: m.legalTraceability.num,
    },
    crossLayerConsistency: { sharedObjects: [] },
    ruleSets: {
      conclusie: ruleSetQuality(ruleSets.conclusie),
      indieningsvereisten: ruleSetQuality(ruleSets.indieningsvereisten),
    },
  };
  return { code, m, ruleSets, profile };
});

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('missing in the test setup');
  return value;
}

const LELYSTAD = must(municipalities.find((x) => x.code === 'gm0995'));

function input(overrides: Partial<CellInput> = {}): CellInput {
  return {
    status: 'done',
    stale: null,
    result: {
      profile: LELYSTAD.profile,
      ruleSets: {
        conclusie: { identifier: 114233, sttrVersie: 2, begindatum: '30-07-2026' },
        indieningsvereisten: { identifier: 105947, sttrVersie: 1, begindatum: '12-12-2025' },
      },
      failures: [],
    },
    ruleSet: 'conclusie',
    dimension: 'decisionNaming',
    ...overrides,
  };
}

/** Lelystad's result with one rule set missing from the profile, and optionally from RTR too. */
function without(
  rs: RuleSetKey,
  failures: { step: string; detail: string }[] = [],
  inRtr = false
): CellInput['result'] {
  const base = must(input().result);
  return {
    profile: { ...base.profile, ruleSets: { ...base.profile.ruleSets, [rs]: null } },
    ruleSets: { ...base.ruleSets, [rs]: inRtr ? base.ruleSets[rs] : null },
    failures,
  };
}

describe('every cell LDE production shows', () => {
  const cases = municipalities.flatMap(({ code, m, ruleSets, profile }) => [
    {
      label: `${code} legalTraceability`,
      code,
      profile,
      rs: 'conclusie' as RuleSetKey,
      dim: 'legalTraceability',
      expected: m.legalTraceability as FixtureCell,
    },
    ...RULE_SET_KEYS.flatMap((rs) =>
      Object.entries(ruleSets[rs].cells).map(([dim, expected]) => ({
        label: `${code} ${rs} ${dim}`,
        code,
        profile,
        rs,
        dim,
        expected,
      }))
    ),
  ]);

  test('the fixture covers three municipalities and nine cells each', () => {
    expect(cases).toHaveLength(27);
  });

  test.each(cases.map((c) => [c.label, c] as const))('%s', (_label, c) => {
    const cell = mapCell(
      input({
        result: { ...must(input().result), profile: c.profile },
        ruleSet: c.rs,
        dimension: c.dim as CellInput['dimension'],
      })
    );
    expect(cell).toEqual(c.expected);
  });
});

describe('the non-score states', () => {
  test('not published: no activity with this name', () => {
    expect(mapCell(input({ status: 'not_published', result: null }))).toEqual({
      state: 'not_published',
    });
  });

  test('ambiguous: two or more matches carry no score, whatever was profiled', () => {
    expect(mapCell(input({ status: 'ambiguous' }))).toEqual({ state: 'ambiguous' });
  });

  test('failed: this run failed and no earlier run succeeded', () => {
    expect(mapCell(input({ status: 'failed', result: null }))).toEqual({ state: 'failed' });
  });

  test('a municipality the run has not reached yet is failed, never a fabricated zero', () => {
    expect(mapCell(input({ status: 'pending', result: null }))).toEqual({ state: 'failed' });
  });

  test('a done item without a stored result is failed, never a fabricated zero', () => {
    expect(mapCell(input({ result: null }))).toEqual({ state: 'failed' });
  });

  test('absent: the rule set is null and nothing failed to explain it', () => {
    expect(mapCell(input({ result: without('conclusie') }))).toEqual({ state: 'absent' });
  });

  test('none: there is nothing to measure', () => {
    expect(
      mapCell(input({ ruleSet: 'indieningsvereisten', dimension: 'refResolvability' }))
    ).toEqual({ state: 'none', num: 0, den: 0 });
  });
});

describe('incomplete: a failed step that feeds the selected dimension', () => {
  const failed = (step: string, detail = 'timeout') => [{ step, detail }];

  test.each(['regeling', 'annotaties', 'documentComponent'])(
    'a failed %s affects legal traceability and ref resolvability only',
    (step) => {
      const result = { ...must(input().result), failures: failed(step) };
      const states = Object.fromEntries(
        DIMENSIONS.map((dimension) => [dimension, mapCell(input({ result, dimension })).state])
      );
      expect(states).toEqual({
        decisionNaming: 'scored',
        inputNaming: 'scored',
        labelCoverage: 'scored',
        refResolvability: 'incomplete',
        legalTraceability: 'incomplete',
      });
    }
  );

  test('a DMN that could not be fetched makes its own rule set incomplete, not absent', () => {
    const result = without('conclusie', failed('dmn', 'DSO responded 500 (114233)'), true);
    for (const dimension of DIMENSIONS) {
      expect(mapCell(input({ result, dimension })).state).toBe(
        dimension === 'legalTraceability' ? 'scored' : 'incomplete'
      );
    }
  });

  test('a failed DMN leaves the other, measured rule set alone', () => {
    const result = without('conclusie', failed('dmn', 'DSO responded 500 (114233)'), true);
    expect(mapCell(input({ result, ruleSet: 'indieningsvereisten' })).state).toBe('scored');
  });

  test('a failed DMN does not turn a rule set RTR never listed into incomplete', () => {
    const base = without('conclusie');
    const result = {
      ...must(base),
      profile: { ...must(base).profile, ruleSets: { conclusie: null, indieningsvereisten: null } },
      failures: failed('dmn', 'DSO responded 500 (105947)'),
    };
    expect(mapCell(input({ result })).state).toBe('absent');
    expect(mapCell(input({ result, ruleSet: 'indieningsvereisten' })).state).toBe('incomplete');
  });

  const ref = (concept: string) =>
    `DSO responded 503 (http://toepasbare-regels.omgevingswet.overheid.nl/nl.imow-gm0995.X/id/concept/${concept})`;

  test('a failed rule lookup makes the rule set it names incomplete', () => {
    const result = without('conclusie', failed('toepasbareRegels', ref('Conclusie')));
    expect(mapCell(input({ result })).state).toBe('incomplete');
  });

  test('a failed lookup of the other rule set does not explain this one being null', () => {
    const result = without(
      'conclusie',
      failed('toepasbareRegels', ref('IndieningsvereistenVergunning'))
    );
    expect(mapCell(input({ result })).state).toBe('absent');
  });

  test('a lookup failure naming neither rule set cannot prove absence', () => {
    const result = without('conclusie', failed('toepasbareRegels', 'timeout'));
    expect(mapCell(input({ result })).state).toBe('incomplete');
  });
});

describe('stale: this run failed, an earlier one succeeded', () => {
  test('shows the earlier cell with the date it is from', () => {
    expect(
      mapCell(input({ status: 'failed', stale: { status: 'done', since: '2026-12-01' } }))
    ).toEqual({ state: 'scored', num: 3, den: 7, value: 0.4286, staleSince: '2026-12-01' });
  });

  test('also when the earlier outcome was a non-score state', () => {
    expect(
      mapCell(
        input({
          status: 'failed',
          stale: { status: 'not_published', since: '2026-12-01' },
          result: null,
        })
      )
    ).toEqual({ state: 'not_published', staleSince: '2026-12-01' });
  });

  test('a successful run is never stale', () => {
    expect(mapCell(input({ stale: { status: 'done', since: '2026-12-01' } }))).not.toHaveProperty(
      'staleSince'
    );
  });
});

describe('mapCells', () => {
  test('gives every rule set and dimension its own cell, and no overall one', () => {
    const { status, stale, result } = input();
    const cells = mapCells({ status, stale, result });

    expect(Object.keys(cells).sort()).toEqual(['legalTraceability', 'ruleSets']);
    expect(cells.legalTraceability).toEqual(LELYSTAD.m.legalTraceability);
    for (const rs of RULE_SET_KEYS) {
      expect(cells.ruleSets[rs]).toEqual(LELYSTAD.ruleSets[rs].cells);
    }
  });
});
