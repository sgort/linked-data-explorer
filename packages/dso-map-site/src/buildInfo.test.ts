import { afterEach, expect, it, vi } from 'vitest';

import root from '../../../package.json';
import { getBuildInfo } from './buildInfo';

const SHA = 'cf5ba1b0123456789abcdef0123456789abcdef0';
const stub = (sha?: string, run?: string) => {
  vi.stubEnv('VITE_BUILD_SHA', sha);
  vi.stubEnv('VITE_BUILD_RUN', run);
};
afterEach(() => vi.unstubAllEnvs());

it('names the release, the commit and the run that built the site', () => {
  stub(SHA, '12');
  expect(getBuildInfo()).toEqual({
    version: root.version,
    label: 'build cf5ba1b · #12',
    sha: SHA,
  });
});

it.each([
  [undefined, undefined],
  ['', ''],
  [SHA, ''],
  ['', '12'],
  [' ', '12'],
])('calls it a local build when the commit is "%s" and the run "%s"', (sha, run) => {
  stub(sha, run);
  expect(getBuildInfo()).toEqual({ version: root.version, label: 'local build', sha: '' });
});
