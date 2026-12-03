/** The LDE backend's public map endpoints (packages/backend/openapi/openapi.yaml, /dso/map/public). */

export type RuleSetKey = 'conclusie' | 'indieningsvereisten';
export type RuleSetDimension =
  'decisionNaming' | 'inputNaming' | 'labelCoverage' | 'refResolvability';
export type Dimension = RuleSetDimension | 'legalTraceability';

export type ApiCellState =
  'not_published' | 'ambiguous' | 'failed' | 'incomplete' | 'absent' | 'none' | 'scored';

export interface ApiCell {
  state: ApiCellState;
  value?: number;
  num?: number;
  den?: number;
  staleSince?: string;
}

export interface CellSet {
  legalTraceability: ApiCell;
  ruleSets: Record<RuleSetKey, Record<RuleSetDimension, ApiCell>>;
}

export interface Activity {
  key: string;
  name: string;
  datum: string | null;
}

export interface AuthorityRow extends CellSet {
  code: string;
  name: string;
  datum: string;
}

export interface ActivityMap extends Activity {
  env: string | null;
  authorities: AuthorityRow[];
}

export type IdClass = 'semantic' | 'opaque-resolvable' | 'opaque-dangling';

interface Naming {
  items: { class: IdClass }[];
}

export interface Match {
  urn: string;
  ruleSets: Record<
    RuleSetKey,
    { identifier: number; sttrVersie: number | null; begindatum: string | null } | null
  >;
  qualityProfile: {
    ruleSets: Record<RuleSetKey, { decisionNaming: Naming; inputNaming: Naming } | null>;
  };
  cells: CellSet;
}

export interface AuthorityDetail {
  env: string;
  datum: string;
  staleSince: string | null;
  matches: Match[];
}

const isLocal = (host: string) => host === 'localhost' || host === '127.0.0.1';

/** The same rule as packages/ropa-site: the host the page is served on decides. */
export function backendFor(host: string): string {
  if (isLocal(host)) return 'http://localhost:3001';
  return host.startsWith('acc.')
    ? 'https://acc.backend.linkeddata.open-regels.nl'
    : 'https://backend.linkeddata.open-regels.nl';
}

export function ldeFor(host: string): string {
  if (isLocal(host)) return 'http://localhost:3000';
  return host.startsWith('acc.')
    ? 'https://acc.linkeddata.open-regels.nl'
    : 'https://linkeddata.open-regels.nl';
}

export interface Api {
  activities(): Promise<Activity[]>;
  activity(key: string): Promise<ActivityMap>;
  /** `null` when no completed run covered this gemeente. */
  authority(key: string, code: string): Promise<AuthorityDetail | null>;
}

export function createApi(host: string, get: typeof fetch = (...args) => fetch(...args)): Api {
  const base = `${backendFor(host)}/v1/dso/map/public/activities`;
  const read = async <T>(path: string): Promise<T | null> => {
    const res = await get(base + path);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return ((await res.json()) as { data: T }).data;
  };
  const required = async <T>(path: string): Promise<T> => {
    const data = await read<T>(path);
    if (data === null) throw new Error('HTTP 404');
    return data;
  };
  return {
    activities: () => required(''),
    activity: (key) => required(`/${encodeURIComponent(key)}`),
    authority: (key, code) =>
      read(`/${encodeURIComponent(key)}/authorities/${encodeURIComponent(code)}`),
  };
}
