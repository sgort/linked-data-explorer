import { expect, it, vi } from 'vitest';

import { backendFor, createApi, ldeFor } from './api';

it.each([
  ['localhost', 'http://localhost:3001', 'http://localhost:3000'],
  ['127.0.0.1', 'http://localhost:3001', 'http://localhost:3000'],
  [
    'acc.dso.open-regels.nl',
    'https://acc.backend.linkeddata.open-regels.nl',
    'https://acc.linkeddata.open-regels.nl',
  ],
  [
    'dso.open-regels.nl',
    'https://backend.linkeddata.open-regels.nl',
    'https://linkeddata.open-regels.nl',
  ],
])('%s talks to %s and links to %s', (host, backend, lde) => {
  expect(backendFor(host)).toBe(backend);
  expect(ldeFor(host)).toBe(lde);
});

const answer = (status: number, data: unknown = null) =>
  vi.fn(async () => new Response(JSON.stringify({ success: true, data }), { status }));

it('asks for one gemeente of one activity', async () => {
  const get = answer(200, { datum: '2026-12-03' });
  const api = createApi('localhost', get);
  expect(await api.authority('boom kappen', 'gm0995')).toEqual({ datum: '2026-12-03' });
  expect(get).toHaveBeenCalledWith(
    'http://localhost:3001/v1/dso/map/public/activities/boom%20kappen/authorities/gm0995'
  );
});

it('reads 404 as "no data" for a gemeente, and as an error elsewhere', async () => {
  const api = createApi('localhost', answer(404));
  expect(await api.authority('a', 'gm0995')).toBeNull();
  await expect(api.activity('a')).rejects.toThrow('HTTP 404');
});

it('throws on any other error', async () => {
  await expect(createApi('localhost', answer(503)).activities()).rejects.toThrow('HTTP 503');
});
