// packages/backend/src/routes/dsoMap.routes.ts
//
// Starts and follows a run of the DSO map's batch by hand. Called by
// .github/workflows/dso-map-nightly.yml. The nightly run is started by the
// backend itself, in services/dsoMap.timer.ts.

import { Request, Response, Router } from 'express';

import pool from '../db/pool';
import { requireBatch } from '../middleware/auth.middleware';
import { type RunRequest, startRun } from '../services/dsoMap.service';
import { getRun } from '../services/dsoMap.store';
import { activityKey, DSO_MAP_ACTIVITIES, DSO_MAP_AUTHORITIES } from '../utils/dsoMapConfig';
import { getErrorMessage } from '../utils/errors';
import logger from '../utils/logger';
import { sendProblem } from '../utils/problem';
import { isUuid } from '../utils/validation';

const router = Router();

function databaseReady(req: Request, res: Response): boolean {
  if (pool) return true;
  sendProblem(res, req, {
    status: 503,
    code: 'DB_NOT_CONFIGURED',
    detail: 'DSO map storage not configured',
  });
  return false;
}

/**
 * `undefined` when omitted. Every entry must be known: a mistyped gemeente must
 * not become a run that quietly skips it.
 */
function parseSelection(
  value: unknown,
  member: string,
  known: string[],
  normalise: (entry: string) => string
): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.some((v) => typeof v !== 'string')) {
    throw new Error(`${member} must be a non-empty list of strings`);
  }
  const names = value as string[];
  const unknown = names.filter((name) => !known.includes(normalise(name)));
  if (unknown.length > 0) throw new Error(`${member} not on the map: ${unknown.join(', ')}`);
  return names.map(normalise);
}

function parseRunRequest(body: unknown): RunRequest {
  if (Array.isArray(body)) throw new Error('The body must be an object');
  const { activities, authorities, trigger = 'manual' } = (body ?? {}) as Record<string, unknown>;
  if (trigger !== 'manual' && trigger !== 'schedule') {
    throw new Error('trigger must be manual or schedule');
  }
  return {
    activities: parseSelection(
      activities,
      'activities',
      DSO_MAP_ACTIVITIES.map((a) => a.key),
      activityKey
    ),
    authorities: parseSelection(
      authorities,
      'authorities',
      DSO_MAP_AUTHORITIES.map((a) => a.code),
      (code) => code
    ),
    trigger,
  };
}

/**
 * POST /v1/dso/map/runs
 * Starts a run, or resumes one a restart cut short. Answers at once: a run
 * takes far longer than App Service keeps an idle request open.
 */
router.post('/runs', requireBatch, async (req: Request, res: Response) => {
  if (!databaseReady(req, res)) return;
  let request: RunRequest;
  try {
    request = parseRunRequest(req.body);
  } catch (error) {
    sendProblem(res, req, { status: 400, code: 'INVALID_BODY', detail: getErrorMessage(error) });
    return;
  }
  try {
    const run = await startRun(request);
    if (!run) {
      sendProblem(res, req, {
        status: 409,
        code: 'RUN_ACTIVE',
        detail: 'A run is active. Wait for it to end.',
      });
      return;
    }
    res.status(202).json({ success: true, data: { runId: run.runId, resumed: run.resumed } });
  } catch (error) {
    logger.error('[DSO map] run could not be started', { error: getErrorMessage(error) });
    sendProblem(res, req, {
      status: 500,
      code: 'RUN_START_FAILED',
      detail: getErrorMessage(error),
    });
  }
});

/** GET /v1/dso/map/runs/:id — status and counts, for polling. */
router.get('/runs/:id', requireBatch, async (req: Request, res: Response) => {
  if (!isUuid(req.params.id)) {
    sendProblem(res, req, { status: 400, code: 'INVALID_PARAM', detail: 'id must be a UUID' });
    return;
  }
  if (!databaseReady(req, res)) return;
  try {
    const run = await getRun(req.params.id);
    if (!run) {
      sendProblem(res, req, { status: 404, code: 'NOT_FOUND', detail: 'No such run' });
      return;
    }
    res.json({ success: true, data: run });
  } catch (error) {
    logger.error('[DSO map] run could not be read', { error: getErrorMessage(error) });
    sendProblem(res, req, { status: 500, code: 'LOOKUP_FAILED', detail: getErrorMessage(error) });
  }
});

export default router;
