import express from 'express';
import request from 'supertest';

jest.mock('../utils/logger', () => ({
  __esModule: true,
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));
const mockPool: { current: unknown } = { current: {} };
jest.mock('../db/pool', () => ({
  __esModule: true,
  get default() {
    return mockPool.current;
  },
}));
jest.mock('../services/dsoMap.store', () => ({
  readActivitySummaries: jest.fn(),
  readAuthorityRows: jest.fn(),
  readAuthorityResults: jest.fn(),
}));

import { versionMiddleware } from '../middleware/version.middleware';
import { expectToMatchOperation } from '../openapi/testing/conformance';
import * as store from '../services/dsoMap.store';
import type { QualityProfile, RuleSetQuality } from '../services/quality.service';
import dsoMapPublicRoutes from './dsoMap.public.routes';

const db = store as jest.Mocked<typeof store>;
const KEY = 'boom kappen of houtopstand vellen';
const NAME = 'Boom kappen of houtopstand vellen';
const BASE = '/v1/dso/map/public';
const ACTIVITY = `${BASE}/activities/${encodeURIComponent(KEY)}`;

const app = express();
app.use(versionMiddleware); // app-wide in index.ts
app.use(BASE, dsoMapPublicRoutes);

const RULE_SET: RuleSetQuality = {
  decisionNaming: {
    total: 7,
    semantic: 3,
    opaque: 4,
    items: [{ name: 'vergunningplicht', class: 'semantic' }],
  },
  inputNaming: {
    total: 5,
    semantic: 0,
    opaque: 5,
    items: [{ name: 'x', class: 'opaque-resolvable', question: 'Hoe dik is de boom?' }],
  },
  labelCoverage: { inputs: 5, withQuestion: 5 },
  refResolvability: { total: 1, resolved: 1, dangling: 0 },
};
const PROFILE: QualityProfile = {
  urn: 'nl.imow-gm0995.activiteit.HoutopstandVellen',
  activityIdentity: 'semantic',
  legalTraceability: { rules: 10, withWId: 10, withArticleText: 10 },
  crossLayerConsistency: { sharedObjects: [] },
  ruleSets: { conclusie: RULE_SET, indieningsvereisten: null },
};
const DONE: store.AuthorityRow = {
  authorityCode: 'gm0995',
  status: 'done',
  env: 'prod',
  datum: '2026-12-03',
  stale: false,
  successStatus: 'done',
  successDatum: '2026-12-03',
  ruleSets: {
    conclusie: { identifier: 114233, sttrVersie: 2, begindatum: '30-07-2026' },
    indieningsvereisten: null,
  },
  profile: PROFILE,
  failures: [],
};
const NOTHING = { ruleSets: null, profile: null, failures: null };
const FAILED: store.AuthorityRow = {
  ...DONE,
  ...NOTHING,
  status: 'failed',
  successStatus: null,
  successDatum: null,
};
const STALE: store.AuthorityRow = {
  ...DONE,
  status: 'failed',
  stale: true,
  successDatum: '2026-12-01',
};

beforeEach(() => {
  jest.resetAllMocks();
  mockPool.current = {};
  db.readActivitySummaries.mockResolvedValue([]);
  db.readAuthorityRows.mockResolvedValue([]);
  db.readAuthorityResults.mockResolvedValue([]);
});

describe('GET /activities', () => {
  test('lists the configured activities with their latest run', async () => {
    const row = { activityKey: KEY, datum: '2026-12-03', stale: 0 };
    db.readActivitySummaries.mockResolvedValue([
      { ...row, status: 'done', count: 300 },
      { ...row, status: 'failed', count: 2, stale: 1, datum: '2026-12-04' },
      { ...row, status: 'not_published', count: 40, datum: '2026-12-02' },
    ]);
    const res = await request(app).get(`${BASE}/activities`);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      {
        key: KEY,
        name: NAME,
        level: 'gemeente',
        datum: '2026-12-04',
        counts: { done: 300, ambiguous: 0, not_published: 40, failed: 2 },
        stale: 1,
      },
    ]);
    expectToMatchOperation(res, 'get', '/dso/map/public/activities');
  });

  test('an activity no run has covered yet has no date, rather than disappearing', async () => {
    const res = await request(app).get(`${BASE}/activities?level=gemeente`);
    expect(res.body.data[0]).toMatchObject({ key: KEY, datum: null, stale: 0 });
    expectToMatchOperation(res, 'get', '/dso/map/public/activities');
  });
});

describe('GET /activities/:key', () => {
  test('gives every gemeente a cell per rule set and dimension', async () => {
    db.readAuthorityRows.mockResolvedValue([DONE]);
    const res = await request(app).get(ACTIVITY);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      key: KEY,
      name: NAME,
      level: 'gemeente',
      env: 'prod',
      datum: '2026-12-03',
      authorities: [
        {
          code: 'gm0995',
          name: 'Lelystad',
          datum: '2026-12-03',
          legalTraceability: { state: 'scored', num: 10, den: 10, value: 1 },
          ruleSets: {
            conclusie: {
              decisionNaming: { state: 'scored', num: 3, den: 7, value: 0.4286 },
              inputNaming: { state: 'scored', num: 0, den: 5, value: 0 },
              labelCoverage: { state: 'scored', num: 5, den: 5, value: 1 },
              refResolvability: { state: 'scored', num: 1, den: 1, value: 1 },
            },
            indieningsvereisten: {
              decisionNaming: { state: 'absent' },
              inputNaming: { state: 'absent' },
              labelCoverage: { state: 'absent' },
              refResolvability: { state: 'absent' },
            },
          },
        },
      ],
    });
    expectToMatchOperation(res, 'get', '/dso/map/public/activities/{key}');
  });

  test('tells a stale gemeente from one that never succeeded', async () => {
    db.readAuthorityRows.mockResolvedValue([
      STALE,
      { ...FAILED, authorityCode: 'gm0361' },
      {
        ...STALE,
        ...NOTHING,
        authorityCode: 'gm1708',
        successStatus: 'not_published',
      },
    ]);
    const res = await request(app).get(ACTIVITY);
    const cells = res.body.data.authorities.map(
      (a: { legalTraceability: unknown }) => a.legalTraceability
    );
    expect(cells).toEqual([
      { state: 'scored', num: 10, den: 10, value: 1, staleSince: '2026-12-01' },
      { state: 'failed' },
      { state: 'not_published', staleSince: '2026-12-01' },
    ]);
    expectToMatchOperation(res, 'get', '/dso/map/public/activities/{key}');
  });

  test('keeps a gemeente that has since merged, under its code', async () => {
    db.readAuthorityRows.mockResolvedValue([{ ...DONE, authorityCode: 'gm9999' }]);
    const res = await request(app).get(ACTIVITY);
    expect(res.body.data.authorities[0]).toMatchObject({ code: 'gm9999', name: 'gm9999' });
  });

  test('is empty before the first run', async () => {
    const res = await request(app).get(ACTIVITY);
    expect(res.body.data).toMatchObject({ env: null, datum: null, authorities: [] });
    expectToMatchOperation(res, 'get', '/dso/map/public/activities/{key}');
  });

  test('answers 404 for an activity that is not configured', async () => {
    const res = await request(app).get(`${BASE}/activities/zwembad`);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
    expectToMatchOperation(res, 'get', '/dso/map/public/activities/{key}');
  });

  test('answers 304 while the data has not changed', async () => {
    db.readAuthorityRows.mockResolvedValue([DONE]);
    const first = await request(app).get(ACTIVITY);
    expect(first.headers.etag).toMatch(/^"[0-9a-f]+"$/);
    expect(first.headers['cache-control']).toBe('public, max-age=300');

    const again = await request(app).get(ACTIVITY).set('If-None-Match', first.headers.etag);
    expect(again.status).toBe(304);

    db.readAuthorityRows.mockResolvedValue([STALE]);
    const changed = await request(app).get(ACTIVITY).set('If-None-Match', first.headers.etag);
    expect(changed.status).toBe(200);
  });
});

describe('GET /activities/:key/authorities/:code', () => {
  const PATH = '/dso/map/public/activities/{key}/authorities/{code}';
  const result = {
    matchCount: 1,
    urn: PROFILE.urn,
    omschrijving: NAME,
    fetchedAt: new Date('2026-12-03T01:20:00.000Z'),
  };

  test('gives the stored profile in full, with its cells', async () => {
    db.readAuthorityResults.mockResolvedValue([{ ...DONE, ...result }]);
    const res = await request(app).get(`${ACTIVITY}/authorities/gm0995`);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      activity: { key: KEY, name: NAME, level: 'gemeente' },
      authority: { code: 'gm0995', name: 'Lelystad' },
      env: 'prod',
      datum: '2026-12-03',
      staleSince: null,
      status: 'done',
      matchCount: 1,
      matches: [
        {
          urn: PROFILE.urn,
          omschrijving: NAME,
          ruleSets: DONE.ruleSets,
          qualityProfile: PROFILE,
          failures: [],
          fetchedAt: '2026-12-03T01:20:00.000Z',
          cells: { ruleSets: { conclusie: { decisionNaming: { num: 3, den: 7 } } } },
        },
      ],
    });
    expectToMatchOperation(res, 'get', PATH);
  });

  test('lists every match of an ambiguous gemeente, each with its own cells', async () => {
    const row = {
      ...DONE,
      ...result,
      status: 'ambiguous' as const,
      successStatus: 'ambiguous' as const,
      matchCount: 2,
    };
    db.readAuthorityResults.mockResolvedValue([row, { ...row, urn: 'b' }]);
    const res = await request(app).get(`${ACTIVITY}/authorities/gm0995`);

    expect(res.body.data).toMatchObject({ status: 'ambiguous', matchCount: 2 });
    expect(res.body.data.matches).toHaveLength(2);
    expect(res.body.data.matches[1].cells.legalTraceability.state).toBe('scored');
    expectToMatchOperation(res, 'get', PATH);
  });

  test('a stale gemeente shows the earlier outcome and its date', async () => {
    db.readAuthorityResults.mockResolvedValue([{ ...STALE, ...result }]);
    const res = await request(app).get(`${ACTIVITY}/authorities/gm0995`);
    expect(res.body.data).toMatchObject({
      datum: '2026-12-03',
      staleSince: '2026-12-01',
      status: 'done',
    });
    // The marker is about the gemeente; the match itself is what was measured then.
    expect(res.body.data.matches[0].cells.legalTraceability).not.toHaveProperty('staleSince');
    expectToMatchOperation(res, 'get', PATH);
  });

  test('a gemeente without a result has no matches', async () => {
    db.readAuthorityResults.mockResolvedValue([
      { ...FAILED, matchCount: null, urn: null, omschrijving: null, fetchedAt: null },
    ]);
    const res = await request(app).get(`${ACTIVITY}/authorities/gm0995`);
    expect(res.body.data).toMatchObject({ status: 'failed', matchCount: null, matches: [] });
    expectToMatchOperation(res, 'get', PATH);
  });

  test.each(['zwembad/authorities/gm0995', `${encodeURIComponent(KEY)}/authorities/gm0000`])(
    'answers 404 for %s',
    async (path) => {
      const res = await request(app).get(`${BASE}/activities/${path}`);
      expect(res.status).toBe(404);
      expectToMatchOperation(res, 'get', PATH);
    }
  );
});

describe.each([
  ['/activities', `${BASE}/activities`],
  ['/activities/{key}', ACTIVITY],
  ['/activities/{key}/authorities/{code}', `${ACTIVITY}/authorities/gm0995`],
])('every public read: %s', (path, url) => {
  const operation = `/dso/map/public${path}`;

  test('is readable from any origin, without credentials', async () => {
    const res = await request(app).get(url).set('Origin', 'https://dso.open-regels.nl');
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
  });

  test('refuses a level the map does not cover', async () => {
    const res = await request(app).get(`${url}?level=provincie`);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_PARAM');
    expectToMatchOperation(res, 'get', operation);
  });

  test('answers 503 without a database', async () => {
    mockPool.current = null;
    const res = await request(app).get(url);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('DB_NOT_CONFIGURED');
    expectToMatchOperation(res, 'get', operation);
  });

  test('answers 500 when the read fails, without the database message', async () => {
    const error = new Error('password authentication failed for user "lde"');
    db.readActivitySummaries.mockRejectedValue(error);
    db.readAuthorityRows.mockRejectedValue(error);
    db.readAuthorityResults.mockRejectedValue(error);
    const res = await request(app).get(url);
    expect(res.status).toBe(500);
    expect(res.body.code).toBe('LOOKUP_FAILED');
    expect(res.text).not.toContain('password');
    expectToMatchOperation(res, 'get', operation);
  });
});
