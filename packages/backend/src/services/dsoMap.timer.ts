/**
 * Starts the DSO map's nightly run, at the time in DSO_MAP_NIGHTLY_UTC.
 *
 * The backend does this itself because GitHub starts scheduled workflows hours
 * late, which would put the run in office hours. App Service has to keep the app
 * awake for it ("Always On"). The workflow dso-map-nightly.yml checks afterwards
 * that there are new data.
 */
import { config } from '../utils/config';
import { getErrorMessage } from '../utils/errors';
import logger from '../utils/logger';
import { startRun } from './dsoMap.service';
import { hasEndedScheduledRun } from './dsoMap.store';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** How long after its time a run may still start, or be resumed after a restart. */
const WINDOW = 3 * 60 * MINUTE;
/** The database dates a run by its own clock, which may be behind ours. */
const CLOCK_SLACK = 10 * MINUTE;

/** Milliseconds since midnight, or `null` when it is not a time. */
function parseTime(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  return match && (Number(match[1]) * 60 + Number(match[2])) * MINUTE;
}

async function tick(time: number): Promise<void> {
  const now = Date.now();
  const sinceStart = (((now - time) % DAY) + DAY) % DAY;
  if (sinceStart >= WINDOW) return;
  try {
    // One that failed is not repeated: DSO may have refused its calls.
    if (await hasEndedScheduledRun(new Date(now - sinceStart - CLOCK_SLACK))) return;
    // Resumes the run a restart cut short. Does nothing while a run is active.
    await startRun({ trigger: 'schedule' });
  } catch (error) {
    logger.error('[DSO map] the nightly run could not be started', {
      error: getErrorMessage(error),
    });
  }
}

/** Looks every minute whether the run is due. Off when no time is set. */
export function startDsoMapTimer(): void {
  const value = config.dsoMap.nightlyUtc;
  if (!value) return;
  const time = parseTime(value);
  if (time === null) {
    logger.error('[DSO map] no nightly run: DSO_MAP_NIGHTLY_UTC must be a time like 01:17', {
      value,
    });
    return;
  }
  logger.info('[DSO map] nightly run is on', { utc: value });
  setInterval(() => void tick(time), MINUTE).unref();
}
