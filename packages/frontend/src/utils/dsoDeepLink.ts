// packages/frontend/src/utils/dsoDeepLink.ts
//
// The link that opens the DSO Explorer on one activity. dso.open-regels.nl makes
// it, see packages/dso-map-site/src/panel.ts:
//   /?view=dso&tab=quality&env=prod&datum=02-12-2026&urn=nl.imow-gm0995.activiteit.X

import { DSO_AUTHORITIES, DsoAuthority } from '../data/dsoAuthorities';
import type { DsoEnv } from '../services/dsoService';

export const DSO_TABS = ['begrippen', 'werkzaamheden', 'activiteiten', 'quality'] as const;
export type DsoTab = (typeof DSO_TABS)[number];

export interface DsoDeepLink {
  tab?: DsoTab;
  env?: DsoEnv;
  /** dd-mm-yyyy, as the DSO APIs take it. */
  datum?: string;
  urn?: string;
  /** The authority the URN names, when the register has it. */
  authority?: DsoAuthority;
}

const URN = /^nl\.imow-([a-z]+\d+)\.activiteit\.[\w.-]+$/i;

function isDsoDate(value: string): boolean {
  const [, d, m, y] = /^(\d{2})-(\d{2})-(\d{4})$/.exec(value) ?? [];
  if (!y) return false;
  // Date moves 31 February to March; a real date comes back as it went in.
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d);
}

/** `null` when this is not such a link. Anything in it that is not valid is left out. */
export function parseDsoDeepLink(search: string): DsoDeepLink | null {
  const params = new URLSearchParams(search);
  if (params.get('view') !== 'dso') return null;

  const link: DsoDeepLink = {};
  const tab = DSO_TABS.find((t) => t === params.get('tab'));
  if (tab) link.tab = tab;
  const env = params.get('env');
  if (env === 'pre' || env === 'prod') link.env = env;
  const datum = params.get('datum') ?? '';
  if (isDsoDate(datum)) link.datum = datum;

  const urn = params.get('urn') ?? '';
  const code = URN.exec(urn)?.[1].toLowerCase();
  if (code) {
    link.urn = urn;
    const authority = DSO_AUTHORITIES.find((a) => a.code === code);
    if (authority) link.authority = authority;
  }
  return link;
}
