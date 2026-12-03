/**
 * Keeps the nightly DSO map batch within what DSO allows, and repeats a call that
 * failed. DSO publishes a limit per API (the lowest is 14 calls per second, for the
 * RTR) and withdraws keys that overload it. The batch uses the same key as the rest
 * of the LDE.
 *
 * A pace belongs to one run. Calls find it through their async context, so the code
 * between the batch and DSO (dossier.service, ozon.service) needs no knowledge of
 * it, and a call made for an LDE user is not held up by a run in the same process.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

import { getErrorMessage } from './errors';
import logger from './logger';

/** Pauses in one run. The refusal after the last one ends it. */
const MAX_PAUSES = 3;
/** When DSO asks for a longer wait than this, the run ends instead. */
const MAX_PAUSE_MS = 180_000;

/** DSO answered, and not with success. */
export class DsoHttpError extends Error {
  constructor(
    readonly status: number,
    body: string,
    /** The Retry-After header: seconds or an HTTP date. */
    readonly retryAfter: string | null = null
  ) {
    super(`DSO responded ${status}: ${body}`);
  }
}

/** DSO kept refusing calls, so this run makes no more of them. */
export class DsoThrottledError extends Error {}

export interface PaceOptions {
  maxPerSecond: number;
  /** Wait after a refusal, unless DSO asks for a longer one. */
  pauseMs: number;
  /** Wait before a call that failed for another reason is made once more. */
  retryMs: number;
  onPause?: () => void;
}

const current = new AsyncLocalStorage<DsoPace>();

/** A server error or no answer at all. Any other status would be the same again. */
const mayPass = (error: unknown): boolean =>
  !(error instanceof DsoHttpError) || error.status >= 500;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function retryAfterMs(value: string | null): number {
  if (!value) return 0;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return ms > 0 ? ms : 0;
}

export class DsoPace {
  private nextCallAt = 0;
  private pausedUntil = 0;
  private pauses = 0;
  private stopped: DsoThrottledError | null = null;

  constructor(private readonly options: PaceOptions) {}

  /** Runs `work` with every `paced` call in it at this pace. */
  use<T>(work: () => Promise<T>): Promise<T> {
    return current.run(this, work);
  }

  /** Throws once the run has to end. */
  assertGoing(): void {
    if (this.stopped) throw this.stopped;
  }

  async call<T>(request: () => Promise<T>): Promise<T> {
    let repeated = false;
    for (;;) {
      await this.turn();
      const pausesBefore = this.pauses;
      try {
        return await request();
      } catch (error) {
        if (error instanceof DsoHttpError && error.status === 429) {
          // Calls that were under way together are refused together: one pause.
          if (pausesBefore === this.pauses) this.pause(error);
        } else if (!repeated && mayPass(error)) {
          repeated = true;
          logger.warn('[DSO] a call of the batch failed, trying once more', {
            error: getErrorMessage(error).slice(0, 500),
          });
          await sleep(this.options.retryMs);
        } else {
          throw error;
        }
      }
    }
  }

  private async turn(): Promise<void> {
    do {
      this.assertGoing();
      const at = Math.max(Date.now(), this.nextCallAt, this.pausedUntil);
      this.nextCallAt = at + 1000 / this.options.maxPerSecond;
      if (at > Date.now()) await sleep(at - Date.now());
      // A pause may have begun while this call was waiting for its turn.
    } while (Date.now() < this.pausedUntil);
    this.assertGoing();
  }

  private pause(refusal: DsoHttpError): void {
    const wait = Math.max(this.options.pauseMs, retryAfterMs(refusal.retryAfter));
    if (this.pauses >= MAX_PAUSES || wait > MAX_PAUSE_MS) {
      this.stopped ??= new DsoThrottledError(
        `DSO refuses calls (HTTP 429) after ${this.pauses} pauses; Retry-After: ${refusal.retryAfter ?? 'none'}`
      );
      throw this.stopped;
    }
    this.pauses++;
    this.pausedUntil = Date.now() + wait;
    this.nextCallAt = this.pausedUntil;
    logger.warn('[DSO] too many requests, pausing the batch', { wait, pauses: this.pauses });
    this.options.onPause?.();
  }
}

/** A call to DSO: at the pace of the run it is part of, or at once when there is none. */
export function paced<T>(request: () => Promise<T>): Promise<T> {
  const pace = current.getStore();
  return pace ? pace.call(request) : request();
}
