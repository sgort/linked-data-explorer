/** Filled in by Vite from the root package.json: the release of the LDE as a whole. */
declare const __APP_VERSION__: string;

export interface BuildInfo {
  version: string;
  /** "build cf5ba1b · #12", or "local build". */
  label: string;
  /** The full commit SHA, or '' for a local build. */
  sha: string;
}

/**
 * Which build this is. The version alone does not tell: ACC and production can
 * serve different builds of one release. The deploy workflows pass the commit and
 * the run number to the build step. With only one of the two, the build cannot be
 * traced, so it is called a local one, as in the LDE frontend (its buildInfo.ts).
 */
export function getBuildInfo(): BuildInfo {
  const sha = (import.meta.env.VITE_BUILD_SHA ?? '').trim();
  const run = (import.meta.env.VITE_BUILD_RUN ?? '').trim();
  return sha && run
    ? { version: __APP_VERSION__, label: `build ${sha.slice(0, 7)} · #${run}`, sha }
    : { version: __APP_VERSION__, label: 'local build', sha: '' };
}
