jest.mock('./logger', () => ({
  __esModule: true,
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

import { DsoHttpError, DsoPace, DsoThrottledError, paced } from './dsoPace';

const paceOf = (maxPerSecond: number) =>
  new DsoPace({ maxPerSecond, pauseMs: 60_000, retryMs: 5000 });
const refusal = (retryAfter: string | null = null) =>
  new DsoHttpError(429, 'slow down', retryAfter);
let started: number[];

beforeEach(() => {
  jest.useFakeTimers({ now: 0 });
  started = [];
});
afterEach(() => jest.useRealTimers());

/** A call that notes when it started, and fails as long as `failures` has any. */
const call = (failures: Error[] = []) =>
  jest.fn(async () => {
    started.push(Date.now());
    const failure = failures.shift();
    if (failure) throw failure;
    return 'ok';
  });

test('spreads calls made at once, whoever makes them', async () => {
  const pace = paceOf(5);
  const work = pace.use(() => Promise.all([1, 2, 3, 4].map(() => paced(call()))));
  await jest.runAllTimersAsync();
  await work;
  expect(started).toEqual([0, 200, 400, 600]);
});

test('does not make a call wait when the last one was long ago', async () => {
  const pace = paceOf(5);
  await pace.use(() => paced(call()));
  jest.setSystemTime(5000);
  await pace.use(() => paced(call()));
  expect(started).toEqual([0, 5000]);
});

test('leaves calls outside a run alone, a refused one included', async () => {
  await Promise.all([paced(call()), paced(call())]);
  expect(started).toEqual([0, 0]);
  const refused = call([refusal()]);
  await expect(paced(refused)).rejects.toThrow('DSO responded 429: slow down');
  expect(refused).toHaveBeenCalledTimes(1);
});

test('pauses every call after a refusal, then makes the refused one again', async () => {
  const pace = paceOf(5);
  const work = pace.use(() =>
    Promise.all([paced(call([refusal()])), paced(call()), paced(call())])
  );
  await jest.runAllTimersAsync();
  expect(await work).toEqual(['ok', 'ok', 'ok']);
  expect(started[0]).toBe(0);
  expect(started.slice(1).sort((a, b) => a - b)).toEqual([60_000, 60_200, 60_400]);
});

test.each([
  ['90', 90_000],
  ['Thu, 01 Jan 1970 00:01:40 GMT', 100_000],
  ['1', 60_000], // never shorter than our own pause
  ['nonsense', 60_000],
])('waits as long as Retry-After %s asks', async (retryAfter, at) => {
  const pace = paceOf(5);
  const work = pace.use(() => paced(call([refusal(retryAfter)])));
  await jest.runAllTimersAsync();
  await work;
  expect(started).toEqual([0, at]);
});

test('stops for good at the fourth refusal', async () => {
  const pace = paceOf(5);
  const refused = call([refusal(), refusal(), refusal(), refusal()]);
  const work = expect(pace.use(() => paced(refused))).rejects.toThrow(DsoThrottledError);
  await jest.runAllTimersAsync();
  await work;
  expect(started).toEqual([0, 60_000, 120_000, 180_000]);

  const next = call();
  await expect(pace.use(() => paced(next))).rejects.toThrow(DsoThrottledError);
  expect(next).not.toHaveBeenCalled();
  expect(() => pace.assertGoing()).toThrow(DsoThrottledError);
});

test('counts calls refused together as one refusal', async () => {
  const pace = paceOf(1000);
  const slow = () => {
    let first = true;
    return async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (first) {
        first = false;
        throw refusal();
      }
      return 'ok';
    };
  };
  const work = pace.use(() => Promise.all(Array.from({ length: 6 }, () => paced(slow()))));
  await jest.runAllTimersAsync();
  expect(await work).toHaveLength(6);
  expect(() => pace.assertGoing()).not.toThrow();
});

test('stops at once when asked to stay away longer than a run should wait', async () => {
  const pace = paceOf(5);
  await expect(pace.use(() => paced(call([refusal('3600')])))).rejects.toThrow('3600');
});

describe('a call that fails for another reason', () => {
  test.each([
    ['a server error', new DsoHttpError(503, 'Dienst niet beschikbaar')],
    ['no answer', new Error('This operation was aborted')],
  ])('is made once more after %s', async (_label, failure) => {
    const work = paceOf(5).use(() => paced(call([failure])));
    await jest.runAllTimersAsync();
    expect(await work).toBe('ok');
    expect(started).toEqual([0, 5000]);
  });

  test('fails when it fails again', async () => {
    const failing = call([new DsoHttpError(503, 'first'), new DsoHttpError(503, 'second')]);
    const work = expect(paceOf(5).use(() => paced(failing))).rejects.toThrow('503: second');
    await jest.runAllTimersAsync();
    await work;
    expect(failing).toHaveBeenCalledTimes(2);
  });

  test('is not repeated when the answer would be the same', async () => {
    const failing = call([new DsoHttpError(404, 'unknown')]);
    await expect(paceOf(5).use(() => paced(failing))).rejects.toThrow('DSO responded 404: unknown');
    expect(failing).toHaveBeenCalledTimes(1);
  });

  test('does not hold up the other calls', async () => {
    const work = paceOf(5).use(() =>
      Promise.all([paced(call([new DsoHttpError(503, 'x')])), paced(call())])
    );
    await jest.runAllTimersAsync();
    await work;
    expect(started).toEqual([0, 200, 5000]);
  });

  test('is not repeated outside a run', async () => {
    const failing = call([new DsoHttpError(503, 'x')]);
    await expect(paced(failing)).rejects.toThrow('503');
    expect(failing).toHaveBeenCalledTimes(1);
  });
});
