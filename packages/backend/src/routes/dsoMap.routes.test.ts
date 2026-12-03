import express, { NextFunction, Request, Response } from 'express';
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
// The role check itself is covered by auth.middleware.test.ts, and that these
// routes have one by write-auth.test.ts.
jest.mock('../middleware/auth.middleware', () => ({
  requireBatch: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
jest.mock('../services/dsoMap.service', () => ({ startRun: jest.fn() }));
jest.mock('../services/dsoMap.store', () => ({ getRun: jest.fn() }));

import { versionMiddleware } from '../middleware/version.middleware';
import { expectToMatchOperation } from '../openapi/testing/conformance';
import { startRun } from '../services/dsoMap.service';
import { getRun } from '../services/dsoMap.store';
import dsoMapRoutes from './dsoMap.routes';

const mockStart = startRun as jest.Mock;
const mockGetRun = getRun as jest.Mock;
const RUN_ID = '6f1c2d3e-4a5b-4c6d-8e7f-000000000001';

const app = express();
app.use(express.json());
app.use(versionMiddleware);
app.use('/v1/dso/map', dsoMapRoutes);

beforeEach(() => {
  mockPool.current = {};
  mockGetRun.mockReset();
  mockStart.mockReset().mockResolvedValue({
    runId: RUN_ID,
    resumed: false,
    finished: new Promise(() => undefined),
  });
});

describe('POST /runs', () => {
  const post = (body?: unknown) =>
    request(app)
      .post('/v1/dso/map/runs')
      .send(body as object);

  test('answers 202 with the run id, without waiting for the run to end', async () => {
    const res = await post();
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ success: true, data: { runId: RUN_ID, resumed: false } });
    expect(mockStart).toHaveBeenCalledWith({
      activities: undefined,
      authorities: undefined,
      trigger: 'manual',
    });
    expectToMatchOperation(res, 'post', '/dso/map/runs');
  });

  test('takes activities by name, gemeenten by code, and who started it', async () => {
    await post({
      activities: ['boom kappen of  HOUTOPSTAND vellen'],
      authorities: ['gm0995'],
      trigger: 'schedule',
    });
    expect(mockStart).toHaveBeenCalledWith({
      activities: ['boom kappen of houtopstand vellen'],
      authorities: ['gm0995'],
      trigger: 'schedule',
    });
  });

  test('answers 409 while a run is active', async () => {
    mockStart.mockResolvedValue(null);
    const res = await post({});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('RUN_ACTIVE');
    expectToMatchOperation(res, 'post', '/dso/map/runs');
  });

  test.each([
    ['a list instead of an object', []],
    ['an activity that is not configured', { activities: ['Zwembad aanleggen'] }],
    ['an unknown gemeente', { authorities: ['gm0995', 'gm0000'] }],
    ['an empty list, which would be a run of nothing', { authorities: [] }],
    ['a name that is not text', { activities: [1] }],
    ['a list that is not a list', { authorities: 'gm0995' }],
    ['an unknown trigger', { trigger: 'cron' }],
  ])('refuses %s', async (_label, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_BODY');
    expect(mockStart).not.toHaveBeenCalled();
    expectToMatchOperation(res, 'post', '/dso/map/runs');
  });

  test('answers 500 when the run cannot be created', async () => {
    mockStart.mockRejectedValue(new Error('db down'));
    const res = await post();
    expect(res.status).toBe(500);
    expect(res.body.code).toBe('RUN_START_FAILED');
    expectToMatchOperation(res, 'post', '/dso/map/runs');
  });

  test('answers 503 without a database', async () => {
    mockPool.current = null;
    const res = await post();
    expect(res.status).toBe(503);
    expectToMatchOperation(res, 'post', '/dso/map/runs');
  });
});

describe('GET /runs/:id', () => {
  const get = (id = RUN_ID) => request(app).get(`/v1/dso/map/runs/${id}`);

  test('reports status and counts', async () => {
    mockGetRun.mockResolvedValue({
      runId: RUN_ID,
      env: 'prod',
      datum: '2026-12-03',
      trigger: 'schedule',
      status: 'running',
      active: true,
      counts: { pending: 300, done: 42 },
      error: null,
      startedAt: new Date('2026-12-03T01:17:00.000Z'),
      finishedAt: null,
    });
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'running', active: true, counts: { done: 42 } });
    expectToMatchOperation(res, 'get', '/dso/map/runs/{id}');
  });

  test('answers 404 for an unknown run', async () => {
    mockGetRun.mockResolvedValue(null);
    const res = await get();
    expect(res.status).toBe(404);
    expectToMatchOperation(res, 'get', '/dso/map/runs/{id}');
  });

  test('answers 400 for an id that is not a UUID', async () => {
    const res = await get('latest');
    expect(res.status).toBe(400);
    expect(mockGetRun).not.toHaveBeenCalled();
    expectToMatchOperation(res, 'get', '/dso/map/runs/{id}');
  });

  test('answers 500 when the read fails', async () => {
    mockGetRun.mockRejectedValue(new Error('db down'));
    const res = await get();
    expect(res.status).toBe(500);
    expectToMatchOperation(res, 'get', '/dso/map/runs/{id}');
  });

  test('answers 503 without a database', async () => {
    mockPool.current = null;
    const res = await get();
    expect(res.status).toBe(503);
    expectToMatchOperation(res, 'get', '/dso/map/runs/{id}');
  });
});
