/**
 * What dso.open-regels.nl shows, from what the nightly batch stored. Every
 * state and value is worked out here (mapCell.service.ts); the site only paints.
 *
 * An item's `error` is never published: it can quote an upstream response or
 * the database. The state says what a visitor needs to know.
 */
import {
  DSO_MAP_ACTIVITIES,
  DSO_MAP_AUTHORITIES,
  type MapActivity,
  type MapLevel,
} from '../utils/dsoMapConfig';
import {
  type ActivitySummaryRow,
  type AuthorityRow,
  readActivitySummaries,
  readAuthorityResults,
  readAuthorityRows,
} from './dsoMap.store';
import { type CellInput, type CellSet, type MapResult, mapCells } from './mapCell.service';

const AUTHORITY_NAMES = new Map(DSO_MAP_AUTHORITIES.map((a) => [a.code, a.name]));

/** A merged gemeente keeps its results, but is no longer in the list of names. */
const authority = (code: string) => ({ code, name: AUTHORITY_NAMES.get(code) ?? code });

const latest = (rows: { datum: string }[]): string | null =>
  rows.reduce<string | null>((max, { datum }) => (max && max > datum ? max : datum), null);

export const findActivity = (key: string, level: MapLevel): MapActivity | undefined =>
  DSO_MAP_ACTIVITIES.find((a) => a.key === key && a.level === level);

export async function listMapActivities(level: MapLevel) {
  const activities = DSO_MAP_ACTIVITIES.filter((a) => a.level === level);
  const rows = await readActivitySummaries(
    level,
    activities.map((a) => a.key)
  );
  return activities.map((activity) => {
    const own = rows.filter((r) => r.activityKey === activity.key);
    const count = (status: ActivitySummaryRow['status']) =>
      own.find((r) => r.status === status)?.count ?? 0;
    return {
      ...activity,
      datum: latest(own),
      counts: {
        done: count('done'),
        ambiguous: count('ambiguous'),
        not_published: count('not_published'),
        failed: count('failed'),
      },
      stale: own.reduce((sum, r) => sum + r.stale, 0),
    };
  });
}

/** The earlier success a failed gemeente falls back on. */
const staleOf = (row: AuthorityRow): CellInput['stale'] =>
  row.stale && row.successStatus && row.successDatum
    ? { status: row.successStatus, since: row.successDatum }
    : null;

const resultOf = ({ profile, ruleSets, failures }: AuthorityRow): MapResult | null =>
  profile && ruleSets && failures ? { profile, ruleSets, failures } : null;

export async function getMapActivity(activity: MapActivity) {
  const rows = await readAuthorityRows(activity.level, activity.key);
  return {
    ...activity,
    env: rows[0]?.env ?? null,
    datum: latest(rows),
    authorities: rows.map((row) => ({
      ...authority(row.authorityCode),
      datum: row.datum,
      ...mapCells({ status: row.status, stale: staleOf(row), result: resultOf(row) }),
    })),
  };
}

export interface MapMatch extends Omit<MapResult, 'profile'> {
  urn: string;
  omschrijving: string | null;
  fetchedAt: Date;
  qualityProfile: MapResult['profile'];
  cells: CellSet;
}

/** `null` when no completed run covered this gemeente. */
export async function getMapAuthority(activity: MapActivity, code: string) {
  const rows = await readAuthorityResults(activity.level, activity.key, code);
  if (rows.length === 0) return null;
  const [first] = rows;
  const stale = staleOf(first);
  return {
    activity,
    authority: authority(code),
    env: first.env,
    datum: first.datum,
    staleSince: stale?.since ?? null,
    status: stale?.status ?? first.status,
    matchCount: first.matchCount,
    matches: rows.flatMap((row): MapMatch[] => {
      const result = resultOf(row);
      if (!result || !row.urn || !row.fetchedAt) return [];
      const { profile, ...rest } = result;
      return [
        {
          urn: row.urn,
          omschrijving: row.omschrijving,
          fetchedAt: row.fetchedAt,
          ...rest,
          qualityProfile: profile,
          // Each match on its own, also when the gemeente as a whole is ambiguous.
          cells: mapCells({ status: 'done', stale: null, result }),
        },
      ];
    }),
  };
}
