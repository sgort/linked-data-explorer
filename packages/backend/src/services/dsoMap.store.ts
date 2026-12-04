/**
 * The DSO map's tables (see db/migrate.ts): runs, their items and results, and
 * the view the public endpoints read.
 *
 * Dates are selected as text. `pg` turns a DATE into a local midnight, which is
 * the day before in UTC for a server in Amsterdam.
 */
import type { PoolClient } from 'pg';

import pool from '../db/pool';
import type { MapActivity } from '../utils/dsoMapConfig';
import { getErrorMessage } from '../utils/errors';
import logger from '../utils/logger';
import type {
  ItemStatus,
  MapResult,
  RuleSetKey,
  RuleSetMeta,
  SuccessStatus,
} from './mapCell.service';
import type { QualityProfile } from './quality.service';

export type RunTrigger = 'schedule' | 'manual';

export interface MapItem {
  level: string;
  authorityCode: string;
  activityKey: string;
  activityName: string;
}

export interface StoredResult extends MapResult {
  urn: string;
  omschrijving: string | null;
  /** ISO timestamp. */
  fetchedAt: string;
}

export interface ItemOutcome {
  status: Exclude<ItemStatus, 'pending'>;
  /** `null` when the activity list could not be read. */
  matchCount: number | null;
  error?: string;
  results?: StoredResult[];
}

// The routes answer 503 before they get here when there is no database.
function db() {
  if (!pool) throw new Error('DB not configured');
  return pool;
}

// ─── The run lock ─────────────────────────────────────────────────────────────

/** Any two numbers no other advisory lock in this database uses. */
const LOCK = '20261203, 1';

/** The connection holding the lock is gone, and the lock with it. */
export class LockLostError extends Error {}

export interface MapLock {
  /**
   * Throws LockLostError when the lock is gone. Also keeps the connection from
   * being dropped as idle, since nothing else uses it during a run.
   */
  heartbeat(): Promise<void>;
  /** Never throws. */
  release(): Promise<void>;
}

/**
 * One run at a time, across App Service instances. A session-level advisory
 * lock: it belongs to its connection, so it disappears with a process that is
 * killed. `null` when another run has it.
 */
export async function acquireRunLock(): Promise<MapLock | null> {
  const client = await db().connect();
  try {
    const { rows } = await client.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_lock(${LOCK}) AS locked`
    );
    if (!rows[0].locked) {
      client.release();
      return null;
    }
  } catch (error) {
    client.release(true);
    throw error;
  }

  let lost: Error | null = null;
  // Without a listener, an error on a checked-out connection ends the process.
  const onError = (error: Error) => {
    lost = error;
    logger.error('[DSO map] lost the connection holding the run lock', { error: error.message });
  };
  client.on('error', onError);

  return {
    async heartbeat() {
      if (lost) throw new LockLostError(lost.message);
      try {
        await client.query('SELECT 1');
      } catch (error) {
        throw new LockLostError(getErrorMessage(error));
      }
    },
    async release() {
      // Destroying the connection frees the lock as surely as unlocking does.
      let destroy: true | undefined = lost ? true : undefined;
      if (!lost) {
        try {
          await client.query(`SELECT pg_advisory_unlock(${LOCK})`);
        } catch (error) {
          destroy = true;
          logger.warn('[DSO map] unlock failed, closing the connection instead', {
            error: getErrorMessage(error),
          });
        }
      }
      client.off('error', onError);
      client.release(destroy);
    },
  };
}

// ─── Runs and items ───────────────────────────────────────────────────────────

async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db().connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    client.release();
    return result;
  } catch (error) {
    const rolledBack = await client.query('ROLLBACK').then(
      () => true,
      () => false
    );
    client.release(!rolledBack);
    throw error;
  }
}

export interface NewRun {
  env: string;
  /** YYYY-MM-DD */
  datum: string;
  trigger: RunTrigger;
  activities: MapActivity[];
  items: MapItem[];
}

export async function createRun(run: NewRun): Promise<string> {
  return transaction(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO dso_map_run (env, datum, activities, trigger, status)
       VALUES ($1, $2, $3, $4, 'running') RETURNING id`,
      [run.env, run.datum, JSON.stringify(run.activities), run.trigger]
    );
    const { id } = rows[0];
    await client.query(
      `INSERT INTO dso_map_item (run_id, level, authority_code, activity_key, activity_name)
       SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[])`,
      [
        id,
        run.items.map((i) => i.level),
        run.items.map((i) => i.authorityCode),
        run.items.map((i) => i.activityKey),
        run.items.map((i) => i.activityName),
      ]
    );
    return id;
  });
}

const ITEM_COLUMNS = `level, authority_code AS "authorityCode",
  activity_key AS "activityKey", activity_name AS "activityName"`;

export interface UnfinishedRun {
  id: string;
  env: string;
  datum: string;
  items: MapItem[];
}

/** A run still marked `running`. Only meaningful while holding the run lock. */
export async function findUnfinishedRun(): Promise<UnfinishedRun | null> {
  const { rows } = await db().query<Omit<UnfinishedRun, 'items'>>(
    `SELECT id, env, datum::text AS datum FROM dso_map_run
     WHERE status = 'running' ORDER BY started_at DESC LIMIT 1`
  );
  if (rows.length === 0) return null;
  const items = await db().query<MapItem>(
    `SELECT ${ITEM_COLUMNS} FROM dso_map_item WHERE run_id = $1`,
    [rows[0].id]
  );
  return { ...rows[0], items: items.rows };
}

/** Whether a scheduled run that started after `since` has ended, completed or failed. */
export async function hasEndedScheduledRun(since: Date): Promise<boolean> {
  const { rows } = await db().query(
    `SELECT 1 FROM dso_map_run
     WHERE trigger = 'schedule' AND status <> 'running' AND started_at >= $1 LIMIT 1`,
    [since]
  );
  return rows.length > 0;
}

export async function listPendingItems(runId: string): Promise<MapItem[]> {
  const { rows } = await db().query<MapItem>(
    `SELECT ${ITEM_COLUMNS} FROM dso_map_item WHERE run_id = $1 AND status = 'pending'`,
    [runId]
  );
  return rows;
}

/**
 * The results and the status in one transaction, and only while the item is
 * still pending, so a resumed run can never store an item's results twice.
 */
export async function saveItem(runId: string, item: MapItem, outcome: ItemOutcome): Promise<void> {
  const key = [runId, item.level, item.authorityCode, item.activityKey];
  await transaction(async (client) => {
    const { rowCount } = await client.query(
      `UPDATE dso_map_item
       SET status = $5, match_count = $6, error = $7, updated_at = NOW()
       WHERE run_id = $1 AND level = $2 AND authority_code = $3 AND activity_key = $4
         AND status = 'pending'`,
      [...key, outcome.status, outcome.matchCount, outcome.error ?? null]
    );
    if (rowCount !== 1) {
      throw new Error(
        `${item.authorityCode} "${item.activityKey}" was already handled in this run`
      );
    }
    for (const result of outcome.results ?? []) {
      await client.query(
        `INSERT INTO dso_map_result (run_id, level, authority_code, activity_key, urn,
           omschrijving, rule_sets, quality_profile, failures, fetched_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          ...key,
          result.urn,
          result.omschrijving,
          JSON.stringify(result.ruleSets),
          JSON.stringify(result.profile),
          JSON.stringify(result.failures),
          result.fetchedAt,
        ]
      );
    }
  });
}

/** Items per status, as one JSON object. `$1` is the run. */
const RUN_COUNTS = `(
  SELECT jsonb_object_agg(status, n)
  FROM (SELECT status, count(*) AS n FROM dso_map_item WHERE run_id = $1 GROUP BY status) c
)`;

export async function finishRun(
  runId: string,
  status: 'completed' | 'failed',
  error?: string
): Promise<void> {
  await db().query(
    `UPDATE dso_map_run
     SET status = $2, error = $3, finished_at = NOW(), counts = ${RUN_COUNTS}
     WHERE id = $1`,
    [runId, status, error ?? null]
  );
}

export interface RunReport {
  runId: string;
  env: string;
  datum: string;
  trigger: RunTrigger;
  status: 'running' | 'completed' | 'failed';
  /**
   * Whether a process is working on it. False on a `running` run means it was
   * cut short; the same POST resumes it.
   */
  active: boolean;
  /** Items per status. */
  counts: Partial<Record<ItemStatus, number>>;
  error: string | null;
  startedAt: Date;
  finishedAt: Date | null;
}

export async function getRun(runId: string): Promise<RunReport | null> {
  const { rows } = await db().query<RunReport>(
    `SELECT id AS "runId", env, datum::text AS datum, trigger, status,
            status = 'running' AND EXISTS (
              SELECT 1 FROM pg_locks
              WHERE locktype = 'advisory' AND granted AND objsubid = 2
                AND (classid::bigint, objid::bigint) = (${LOCK})
                AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
            ) AS active,
            COALESCE(${RUN_COUNTS}, '{}') AS counts,
            error, started_at AS "startedAt", finished_at AS "finishedAt"
     FROM dso_map_run WHERE id = $1`,
    [runId]
  );
  return rows[0] ?? null;
}

// ─── What the public endpoints read ───────────────────────────────────────────

export interface ActivitySummaryRow {
  activityKey: string;
  status: Exclude<ItemStatus, 'pending'>;
  count: number;
  stale: number;
  datum: string;
}

export async function readActivitySummaries(
  level: string,
  activityKeys: string[]
): Promise<ActivitySummaryRow[]> {
  const { rows } = await db().query<ActivitySummaryRow>(
    `SELECT activity_key AS "activityKey", status, count(*)::int AS count,
            (count(*) FILTER (WHERE stale))::int AS stale, max(datum)::text AS datum
     FROM dso_map_latest
     WHERE level = $1 AND activity_key = ANY($2)
     GROUP BY activity_key, status`,
    [level, activityKeys]
  );
  return rows;
}

/** The outcome of one gemeente, and where its results come from. */
interface LatestRow {
  authorityCode: string;
  status: ItemStatus;
  env: string;
  datum: string;
  stale: boolean;
  successStatus: SuccessStatus | null;
  successDatum: string | null;
}

/** The result columns are `null` when there is no result to show. */
interface ResultColumns {
  ruleSets: Record<RuleSetKey, RuleSetMeta | null> | null;
  profile: QualityProfile | null;
  failures: MapResult['failures'] | null;
}

export type AuthorityRow = LatestRow & ResultColumns;

const LATEST_COLUMNS = `v.authority_code AS "authorityCode", v.status, v.env,
  v.datum::text AS datum, v.stale,
  v.success_status AS "successStatus", v.success_datum::text AS "successDatum"`;

const RESULT_JOIN = `r.run_id = COALESCE(v.success_run_id, v.run_id)
  AND r.level = v.level AND r.activity_key = v.activity_key
  AND r.authority_code = v.authority_code`;

/**
 * One row per gemeente. The evidence items are left out: the cells need only
 * the counts, and the items are most of a profile's size.
 */
export async function readAuthorityRows(
  level: string,
  activityKey: string
): Promise<AuthorityRow[]> {
  const { rows } = await db().query<AuthorityRow>(
    `SELECT ${LATEST_COLUMNS}, r.rule_sets AS "ruleSets", r.failures,
            r.quality_profile
              #- '{ruleSets,conclusie,decisionNaming,items}'
              #- '{ruleSets,conclusie,inputNaming,items}'
              #- '{ruleSets,indieningsvereisten,decisionNaming,items}'
              #- '{ruleSets,indieningsvereisten,inputNaming,items}' AS profile
     FROM dso_map_latest v
     LEFT JOIN dso_map_result r ON v.success_status = 'done' AND ${RESULT_JOIN}
     WHERE v.level = $1 AND v.activity_key = $2
     ORDER BY v.authority_code`,
    [level, activityKey]
  );
  return rows;
}

export type AuthorityResultRow = AuthorityRow & {
  matchCount: number | null;
  urn: string | null;
  omschrijving: string | null;
  fetchedAt: Date | null;
};

/** One row per matched activity; a single row without a result when there is none. */
export async function readAuthorityResults(
  level: string,
  activityKey: string,
  authorityCode: string
): Promise<AuthorityResultRow[]> {
  const { rows } = await db().query<AuthorityResultRow>(
    `SELECT ${LATEST_COLUMNS},
            CASE WHEN v.stale THEN v.success_match_count ELSE v.match_count END AS "matchCount",
            r.urn, r.omschrijving, r.rule_sets AS "ruleSets", r.quality_profile AS profile,
            r.failures, r.fetched_at AS "fetchedAt"
     FROM dso_map_latest v
     LEFT JOIN dso_map_result r ON ${RESULT_JOIN}
     WHERE v.level = $1 AND v.activity_key = $2 AND v.authority_code = $3
     ORDER BY r.urn`,
    [level, activityKey, authorityCode]
  );
  return rows;
}
