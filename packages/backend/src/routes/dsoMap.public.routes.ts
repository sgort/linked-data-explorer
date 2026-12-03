// packages/backend/src/routes/dsoMap.public.routes.ts
//
// The read-only data behind dso.open-regels.nl. It changes once a night, and
// reading it never calls DSO.

import cors from 'cors';
import { NextFunction, Request, Response, Router } from 'express';

import pool from '../db/pool';
import {
  findActivity,
  getMapActivity,
  getMapAuthority,
  listMapActivities,
} from '../services/dsoMap.public.service';
import { isMapLevel, MAP_LEVELS, type MapLevel } from '../utils/dsoMapConfig';
import { getErrorMessage } from '../utils/errors';
import { computeContentEtag } from '../utils/etag';
import logger from '../utils/logger';
import { sendProblem } from '../utils/problem';

const router = Router();

// Kept although index.ts already applies it, so the router is correct when mounted on
// its own -- as its tests do. Public, read-only, no credentials; see utils/publicPaths.ts.
// nosemgrep: javascript.express.web.cors-permissive-express.cors-permissive-express
router.use(cors({ origin: '*', methods: ['GET', 'OPTIONS'] }));

router.use((req: Request, res: Response, next: NextFunction) => {
  const level = req.query.level ?? 'gemeente';
  if (!isMapLevel(level)) {
    sendProblem(res, req, {
      status: 400,
      code: 'INVALID_PARAM',
      detail: `Invalid level: use one of ${MAP_LEVELS.join(', ')}`,
    });
    return;
  }
  if (!pool) {
    sendProblem(res, req, {
      status: 503,
      code: 'DB_NOT_CONFIGURED',
      detail: 'DSO map storage not configured',
    });
    return;
  }
  res.locals.level = level;
  next();
});

/** Answers with what `read` gives, or 404 when that is null. */
const answer =
  (read: (req: Request, level: MapLevel) => Promise<object | null>, missing: string) =>
  async (req: Request, res: Response): Promise<void> => {
    try {
      const data = await read(req, res.locals.level as MapLevel);
      if (!data) {
        sendProblem(res, req, { status: 404, code: 'NOT_FOUND', detail: missing });
        return;
      }
      // res.json answers 304 itself when If-None-Match names this ETag.
      res.set('ETag', computeContentEtag(data));
      res.set('Cache-Control', 'public, max-age=300');
      res.json({ success: true, data });
    } catch (error) {
      logger.error('[DSO map] public read failed', {
        path: req.path,
        error: getErrorMessage(error),
      });
      sendProblem(res, req, {
        status: 500,
        code: 'LOOKUP_FAILED',
        detail: 'The map data could not be read',
      });
    }
  };

router.get(
  '/activities',
  answer((_req, level) => listMapActivities(level), 'No activities')
);

router.get(
  '/activities/:key',
  answer(async (req, level) => {
    const activity = findActivity(req.params.key, level);
    return activity ? getMapActivity(activity) : null;
  }, 'No such activity on the map')
);

router.get(
  '/activities/:key/authorities/:code',
  answer(async (req, level) => {
    const activity = findActivity(req.params.key, level);
    return activity ? getMapAuthority(activity, req.params.code) : null;
  }, 'No such activity on the map, or no completed run covered this authority')
);

export default router;
