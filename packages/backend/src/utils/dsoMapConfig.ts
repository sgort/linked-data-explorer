/**
 * What the dso.open-regels.nl map covers: the activities profiled every night
 * and the authorities they are looked up for.
 *
 * Both are committed files in <package root>/config (packages/backend/config,
 * deploy/config in the artifact). The activity list changes by pull request:
 * each entry costs a dossier build per gemeente per night.
 */
import fs from 'fs';
import path from 'path';

const CONFIG_DIR = path.resolve(__dirname, '../../config');

/** Levels the map has boundaries for. Provincies and waterschappen come later. */
export type MapLevel = 'gemeente';
export const MAP_LEVELS: readonly MapLevel[] = ['gemeente'];

export const isMapLevel = (value: unknown): value is MapLevel =>
  MAP_LEVELS.includes(value as MapLevel);

export interface MapActivity {
  /** The normalised name: what activities are matched and stored on. */
  key: string;
  name: string;
  level: MapLevel;
}

export interface MapAuthority {
  level: MapLevel;
  /** `gm0995` */
  code: string;
  name: string;
  oin: string;
}

/**
 * The normalisation activities are matched on: Unicode NFKD, diacritics
 * removed, lower-case, whitespace collapsed and trimmed. An activity's URN
 * differs per gemeente and is often a hash, so its name is what makes it the
 * same activity.
 */
export function activityKey(name: string): string {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

function listIn(raw: unknown, member: string, file: string): Record<string, unknown>[] {
  const list = (raw as Record<string, unknown> | null)?.[member];
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error(`${file}: "${member}" must be a non-empty list`);
  }
  if (list.some((entry) => typeof entry !== 'object' || entry === null)) {
    throw new Error(`${file}: every entry of "${member}" must be an object`);
  }
  return list as Record<string, unknown>[];
}

export function parseActivities(raw: unknown): MapActivity[] {
  const file = 'dso-map-activities.json';
  const activities = listIn(raw, 'activities', file).map(({ name, level }) => {
    if (!isText(name)) throw new Error(`${file}: every activity needs a name`);
    if (!isMapLevel(level)) {
      throw new Error(`${file}: "${name}" has level ${JSON.stringify(level)}; use gemeente`);
    }
    return { key: activityKey(name), name: name.trim(), level };
  });
  if (new Set(activities.map((a) => a.key)).size !== activities.length) {
    throw new Error(`${file}: two names are the same after normalisation`);
  }
  return activities;
}

export function parseAuthorities(raw: unknown): MapAuthority[] {
  const file = 'dso-authorities.json';
  return listIn(raw, 'authorities', file).flatMap(({ level, code, name, oin }) => {
    if (!isMapLevel(level)) return [];
    if (!isText(code) || !isText(name) || !isText(oin)) {
      throw new Error(`${file}: every authority needs a code, a name and an OIN`);
    }
    return [{ level, code, name: name.replace(/^Gemeente /, ''), oin }];
  });
}

// CONFIG_DIR is fixed and `file` is one of two literals below.
const read = (file: 'dso-map-activities.json' | 'dso-authorities.json'): unknown =>
  JSON.parse(fs.readFileSync(`${CONFIG_DIR}/${file}`, 'utf8'));

export const DSO_MAP_ACTIVITIES = parseActivities(read('dso-map-activities.json'));
export const DSO_MAP_AUTHORITIES = parseAuthorities(read('dso-authorities.json'));
