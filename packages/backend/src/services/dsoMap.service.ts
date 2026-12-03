/**
 * The nightly batch behind dso.open-regels.nl: for every gemeente, find the
 * configured activities by name, build their dossiers and store their quality
 * profiles.
 *
 * It calls buildDossier and profileDossier as the Quality Profile tab does, so
 * the map and the LDE show the same numbers for one environment and date.
 *
 * Its calls to DSO are paced (utils/dsoPace.ts). When DSO keeps refusing them, the
 * run ends as failed, and the site keeps showing the last completed one.
 *
 * A run works through its `pending` items. A run cut short by a restart keeps
 * them, and starting the same run again the same day goes on where it stopped.
 */
import { todayInAmsterdam } from '../utils/amsterdamDate';
import { config } from '../utils/config';
import {
  activityKey,
  DSO_MAP_ACTIVITIES,
  DSO_MAP_AUTHORITIES,
  type MapAuthority,
} from '../utils/dsoMapConfig';
import { DsoPace, DsoThrottledError } from '../utils/dsoPace';
import { getErrorMessage } from '../utils/errors';
import logger from '../utils/logger';
import { buildDossier, type RuleSet } from './dossier.service';
import { getActiviteitenByOin } from './dso.service';
import * as store from './dsoMap.store';
import type { ItemOutcome, MapItem, MapLock, StoredResult } from './dsoMap.store';
import type { RuleSetMeta } from './mapCell.service';
import { profileDossier } from './quality.service';

const ENV = 'prod';
/** An upstream error can carry a whole HTML page. */
const MAX_ERROR_LENGTH = 500;

export interface RunRequest {
  /** Keys of configured activities; all of them when omitted. */
  activities?: string[];
  /** Gemeente codes; all of them when omitted. */
  authorities?: string[];
  trigger: store.RunTrigger;
}

export interface StartedRun {
  runId: string;
  /** True when this continues a run that was cut short. */
  resumed: boolean;
  /** Settles when the run has ended, however it ended. Never rejects. */
  finished: Promise<void>;
}

interface ActivityRef {
  urn: string;
  omschrijving?: string;
}

/** The authority's list was cut off at the page cap. Asking again changes nothing. */
class TruncatedListError extends Error {}

const errorText = (error: unknown): string => getErrorMessage(error).slice(0, MAX_ERROR_LENGTH);

/** 2026-12-03 -> 03-12-2026, the form the DSO APIs take. */
const toDsoDate = (iso: string): string => iso.split('-').reverse().join('-');

async function withRetry<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof TruncatedListError || error instanceof DsoThrottledError) throw error;
    logger.warn('[DSO map] retrying after a failure', { error: errorText(error) });
    await new Promise((resolve) => setTimeout(resolve, config.dsoMap.retryDelayMs));
    return work();
  }
}

async function listActivities(authority: MapAuthority, datum: string): Promise<ActivityRef[]> {
  const response = (await getActiviteitenByOin(authority.oin, ENV, toDsoDate(datum))) as {
    _embedded?: { activiteiten?: ActivityRef[] };
    page?: { totalElements?: number };
  };
  const activities = response._embedded?.activiteiten ?? [];
  const total = response.page?.totalElements;
  // An absent name may only be called "not published" on a complete list.
  if (total === undefined) throw new Error('The activity list came without a total');
  if (activities.length < total) {
    throw new TruncatedListError(
      `Only ${activities.length} of ${total} activities were read, so a name cannot be proven absent`
    );
  }
  return activities;
}

const ruleSetMeta = (ruleSet: RuleSet | null): RuleSetMeta | null =>
  ruleSet && {
    identifier: ruleSet.identifier,
    sttrVersie: ruleSet.sttrVersie,
    begindatum: ruleSet.begindatum,
  };

async function profileActivity(urn: string, datum: string): Promise<StoredResult> {
  const dossier = await buildDossier({ urn, env: ENV, datum: toDsoDate(datum) });
  return {
    urn,
    omschrijving: dossier.omschrijving,
    ruleSets: {
      conclusie: ruleSetMeta(dossier.decisionCriteria),
      indieningsvereisten: ruleSetMeta(dossier.submissionRequirements),
    },
    profile: profileDossier(dossier),
    failures: dossier.provenance.failures,
    fetchedAt: dossier.provenance.fetchedAt,
  };
}

async function resolveItem(
  item: MapItem,
  activities: ActivityRef[],
  datum: string
): Promise<ItemOutcome> {
  const urns = [
    ...new Set(
      activities
        .filter((a) => activityKey(a.omschrijving ?? '') === item.activityKey)
        .map((a) => a.urn)
    ),
  ];
  if (urns.length === 0) return { status: 'not_published', matchCount: 0 };
  try {
    const results: StoredResult[] = [];
    for (const urn of urns) results.push(await withRetry(() => profileActivity(urn, datum)));
    return { status: urns.length === 1 ? 'done' : 'ambiguous', matchCount: urns.length, results };
  } catch (error) {
    return { status: 'failed', matchCount: urns.length, error: errorText(error) };
  }
}

/** One activity list serves every configured name. */
async function processAuthority(
  runId: string,
  datum: string,
  pace: DsoPace,
  authority: MapAuthority,
  items: MapItem[]
): Promise<void> {
  // An outcome reached while DSO refused calls says nothing about the gemeente.
  const save = async (item: MapItem, outcome: ItemOutcome) => {
    pace.assertGoing();
    await store.saveItem(runId, item, outcome);
  };
  let activities: ActivityRef[];
  try {
    activities = await withRetry(() => listActivities(authority, datum));
  } catch (error) {
    for (const item of items) {
      await save(item, { status: 'failed', matchCount: null, error: errorText(error) });
    }
    return;
  }
  for (const item of items) {
    await save(item, await resolveItem(item, activities, datum));
  }
}

async function processPending(runId: string, datum: string, lock: MapLock): Promise<void> {
  const pending = await store.listPendingItems(runId);
  const queue = DSO_MAP_AUTHORITIES.map((authority) => ({
    authority,
    items: pending.filter((i) => i.authorityCode === authority.code),
  })).filter(({ items }) => items.length > 0);

  const pace = new DsoPace({
    maxPerSecond: config.dsoMap.maxPerSecond,
    pauseMs: config.dsoMap.throttlePauseMs,
    // Pauses can outlast the time an idle connection is kept. A lock that turns out
    // to be lost is noticed by the heartbeat before the next gemeente.
    onPause: () => void lock.heartbeat().catch(() => {}),
  });
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      try {
        await lock.heartbeat();
        await processAuthority(runId, datum, pace, next.authority, next.items);
      } catch (error) {
        // The database is in trouble, or DSO refuses calls: stop the others too.
        queue.length = 0;
        throw error;
      }
    }
  };
  const workers = await Promise.allSettled(
    Array.from({ length: config.dsoMap.concurrency }, () => pace.use(worker))
  );
  // A lost lock outranks the write error that usually comes with it.
  const errors = workers.flatMap((w) => (w.status === 'rejected' ? [w.reason as unknown] : []));
  if (errors.length > 0) {
    throw errors.find((e) => e instanceof store.LockLostError) ?? errors[0];
  }
}

async function execute(runId: string, datum: string, lock: MapLock): Promise<void> {
  try {
    await processPending(runId, datum, lock);
    await store.finishRun(runId, 'completed');
    logger.info('[DSO map] run completed', { runId });
  } catch (error) {
    logger.error('[DSO map] run stopped', { runId, error: errorText(error) });
    // Without the lock another instance may be at work on this run already, so
    // it is left as it is: resumable.
    if (!(error instanceof store.LockLostError)) {
      await store.finishRun(runId, 'failed', errorText(error)).catch((e: unknown) => {
        logger.error('[DSO map] run could not be closed', { runId, error: errorText(e) });
      });
    }
  } finally {
    await lock.release();
  }
}

const itemId = (i: MapItem) => `${i.level}|${i.authorityCode}|${i.activityKey}`;

function samePlan(a: MapItem[], b: MapItem[]): boolean {
  const ids = new Set(a.map(itemId));
  return ids.size === b.length && b.every((i) => ids.has(itemId(i)));
}

/** Starts or resumes a run; `null` when one is active, in this process or another. */
export async function startRun(request: RunRequest): Promise<StartedRun | null> {
  const lock = await store.acquireRunLock();
  if (!lock) return null;
  try {
    const datum = todayInAmsterdam();
    const activities = DSO_MAP_ACTIVITIES.filter(
      (a) => !request.activities || request.activities.includes(a.key)
    );
    const items: MapItem[] = activities.flatMap((activity) =>
      DSO_MAP_AUTHORITIES.filter(
        (a) =>
          a.level === activity.level &&
          (!request.authorities || request.authorities.includes(a.code))
      ).map((a) => ({
        level: a.level,
        authorityCode: a.code,
        activityKey: activity.key,
        activityName: activity.name,
      }))
    );

    // Holding the lock means a run still marked `running` was cut short.
    const unfinished = await store.findUnfinishedRun();
    const resumed =
      unfinished !== null && unfinished.datum === datum && samePlan(unfinished.items, items);
    if (unfinished && !resumed) {
      await store.finishRun(unfinished.id, 'failed', 'Interrupted, and not resumed the same day');
    }
    const runId = resumed
      ? unfinished.id
      : await store.createRun({ env: ENV, datum, activities, trigger: request.trigger, items });
    logger.info('[DSO map] run started', { runId, resumed, datum, items: items.length });
    return { runId, resumed, finished: execute(runId, datum, lock) };
  } catch (error) {
    await lock.release();
    throw error;
  }
}
