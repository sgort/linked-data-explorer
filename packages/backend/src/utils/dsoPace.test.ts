jest.mock('./logger', () => ({
  __esModule: true,
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

import { DsoHttpError, DsoPace, DsoThrottledError, paced } from './dsoPace';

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
  const pace = new DsoPace({ maxPerSecond: 5, pauseMs: 60_000 });
  const work = pace.use(() => Promise.all([1, 2, 3, 4].map(() => paced(call()))));
  await jest.runAllTimersAsync();
  await work;
  expect(started).toEqual([0, 200, 400, 600]);
});

test('does not make a call wait when the last one was long ago', async () => {
  const pace = new DsoPace({ maxPerSecond: 5, pauseMs: 60_000 });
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
  const pace = new DsoPace({ maxPerSecond: 5, pauseMs: 60_000 });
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
  const pace = new DsoPace({ maxPerSecond: 5, pauseMs: 60_000 });
  const work = pace.use(() => paced(call([refusal(retryAfter)])));
  await jest.runAllTimersAsync();
  await work;
  expect(started).toEqual([0, at]);
});

test('stops for good at the fourth refusal', async () => {
  const pace = new DsoPace({ maxPerSecond: 5, pauseMs: 60_000 });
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
  const pace = new DsoPace({ maxPerSecond: 1000, pauseMs: 60_000 });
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
  const pace = new DsoPace({ maxPerSecond: 5, pauseMs: 60_000 });
  await expect(pace.use(() => paced(call([refusal('3600')])))).rejects.toThrow('3600');
});

test('passes any other failure on', async () => {
  const pace = new DsoPace({ maxPerSecond: 5, pauseMs: 60_000 });
  const failing = call([new DsoHttpError(500, 'boom')]);
  await expect(pace.use(() => paced(failing))).rejects.toThrow('DSO responded 500: boom');
  expect(failing).toHaveBeenCalledTimes(1);
});
