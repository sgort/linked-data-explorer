jest.mock('../utils/logger', () => ({
  __esModule: true,
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));
jest.mock('./dsoMap.service', () => ({ startRun: jest.fn() }));
jest.mock('./dsoMap.store', () => ({ hasEndedScheduledRun: jest.fn() }));

import { config } from '../utils/config';
import logger from '../utils/logger';
import { startRun } from './dsoMap.service';
import { hasEndedScheduledRun } from './dsoMap.store';
import { startDsoMapTimer } from './dsoMap.timer';

const mockStart = startRun as jest.Mock;
const mockEnded = hasEndedScheduledRun as jest.Mock;
const MINUTE = 60_000;

/** Starts the timer at `iso` and lets `minutes` pass. */
async function pass(iso: string, minutes: number) {
  jest.setSystemTime(new Date(iso));
  startDsoMapTimer();
  await jest.advanceTimersByTimeAsync(minutes * MINUTE);
}

beforeEach(() => {
  jest.resetAllMocks();
  jest.useFakeTimers();
  config.dsoMap.nightlyUtc = '01:17';
  mockEnded.mockResolvedValue(false);
  mockStart.mockResolvedValue({ runId: 'run-1', resumed: false, finished: Promise.resolve() });
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

test('does nothing without a time', () => {
  config.dsoMap.nightlyUtc = '';
  startDsoMapTimer();
  expect(jest.getTimerCount()).toBe(0);
  expect(logger.error).not.toHaveBeenCalled();
});

test.each(['25:00', '1:17', '01:60', 'true'])(
  'reports %s, which is no time, and stays off',
  (v) => {
    config.dsoMap.nightlyUtc = v;
    startDsoMapTimer();
    expect(jest.getTimerCount()).toBe(0);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('DSO_MAP_NIGHTLY_UTC'), {
      value: v,
    });
  }
);

test('starts a full run at the time set, and not before', async () => {
  await pass('2026-12-05T01:10:00Z', 6);
  expect(mockStart).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(MINUTE);
  expect(mockStart).toHaveBeenCalledTimes(1);
  expect(mockStart).toHaveBeenCalledWith({ trigger: 'schedule' });
  expect(mockEnded).toHaveBeenCalledWith(new Date('2026-12-05T01:07:00Z'));
});

test('does not start another one once that night has had its run, failed or not', async () => {
  mockEnded.mockResolvedValue(true);
  await pass('2026-12-05T01:16:00Z', 30);
  expect(mockEnded).toHaveBeenCalled();
  expect(mockStart).not.toHaveBeenCalled();
});

test('a backend that comes up late starts or resumes the run', async () => {
  await pass('2026-12-05T03:00:00Z', 1);
  expect(mockStart).toHaveBeenCalledTimes(1);
});

test('gives up for that night after three hours', async () => {
  await pass('2026-12-05T04:16:30Z', 60);
  expect(mockStart).not.toHaveBeenCalled();
});

test('a window that passes midnight belongs to the evening it began', async () => {
  config.dsoMap.nightlyUtc = '23:30';
  await pass('2026-12-05T00:30:00Z', 1);
  expect(mockEnded).toHaveBeenCalledWith(new Date('2026-12-04T23:20:00Z'));
  expect(mockStart).toHaveBeenCalledTimes(1);
});

test('tries again a minute later while another run is active, or after an error', async () => {
  mockStart.mockResolvedValueOnce(null);
  mockEnded.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('db down'));
  await pass('2026-12-05T01:16:00Z', 3);
  expect(mockStart).toHaveBeenCalledTimes(2);
  expect(logger.error).toHaveBeenCalledWith(expect.any(String), { error: 'db down' });
});
