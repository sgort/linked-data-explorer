// packages/backend/src/services/dso.service.ts

import { XMLParser } from 'fast-xml-parser';
import { config } from '../utils/config';
import { DsoHttpError, paced } from '../utils/dsoPace';
import { logger } from '../utils/logger';
import { createTtlCache } from '../utils/ttl-cache';

const DEFAULT_PAGE_SIZE = 20;

/**
 * Activity detail is the hottest DSO read: the DSO Explorer's child-activity
 * fan-out calls it once per child and discards the names on every re-render.
 * Five minutes matches the house default in `sparql.service.ts`.
 *
 * Staleness is accepted deliberately — DSO activity data does change, so
 * `DELETE /v1/cache/clear` is the escape hatch.
 */
const activiteitCache = createTtlCache<unknown>({ name: 'dso-activiteit', ttlMs: 5 * 60 * 1000 });

export type DsoEnv = 'pre' | 'prod';

function getDsoConfig(env: DsoEnv = 'pre') {
  return env === 'prod' ? config.dsoProd : config.dso;
}

/** Reads Retry-After only on a 429, the one status it is used for. */
async function httpError(response: Response): Promise<DsoHttpError> {
  const retryAfter = response.status === 429 ? response.headers.get('Retry-After') : null;
  return new DsoHttpError(response.status, await response.text(), retryAfter);
}

export interface DsoFetchInit {
  method?: 'GET' | 'POST';
  body?: unknown;
  headers?: Record<string, string>;
}

/**
 * Internal fetch helper for all DSO API calls.
 * Attaches the x-api-key header and enforces the configured timeout.
 *
 * Exported so `ozon.service.ts` shares one timeout, key-attachment and error
 * contract with the five original APIs.
 */
export function dsoFetch(
  url: string,
  env: DsoEnv = 'pre',
  init: DsoFetchInit = {}
): Promise<unknown> {
  return paced(() => dsoFetchOnce(url, env, init));
}

async function dsoFetchOnce(url: string, env: DsoEnv, init: DsoFetchInit): Promise<unknown> {
  const dsoConfig = getDsoConfig(env);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.dso.timeout);

  try {
    const response = await fetch(url, {
      method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
      headers: {
        'x-api-key': dsoConfig.apiKey,
        Accept: 'application/hal+json',
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        // Deliberately spread last: ozon.service.ts is the only caller that
        // supplies `init.headers`, and it needs its own `Content-Crs` to come
        // through. Defaults win unless a caller explicitly names the same
        // header — see the pinning test in dso.service.test.ts.
        ...init.headers,
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: controller.signal,
    });

    if (!response.ok) throw await httpError(response);

    return response.json();
  } finally {
    clearTimeout(timeoutId);
  }
}

// ---------------------------------------------------------------------------
// Catalogus API
// ---------------------------------------------------------------------------

export interface BegrippenOptions {
  zoekTerm?: string;
  page?: number;
  pageSize?: number;
  geldigOp?: string; // YYYY-MM-dd
}

/**
 * GET /begrippen — search or list concepts from the Stelselcatalogus.
 * Returns the raw HAL response (items live in _embedded.begrippen).
 */
export async function getBegrippen(
  opts: BegrippenOptions = {},
  env: DsoEnv = 'pre'
): Promise<unknown> {
  const params = new URLSearchParams();
  if (opts.zoekTerm) params.set('zoekTerm', opts.zoekTerm);
  if (opts.geldigOp) params.set('geldigOp', opts.geldigOp);
  params.set('page', String(opts.page ?? 1));
  params.set('pageSize', String(opts.pageSize ?? DEFAULT_PAGE_SIZE));

  const url = `${getDsoConfig(env).catalogueBaseUrl}/begrippen?${params}`;
  logger.info('[DSO] GET begrippen', { env, zoekTerm: opts.zoekTerm, page: opts.page });
  return dsoFetch(url, env);
}

// ---------------------------------------------------------------------------
// RTR API
// ---------------------------------------------------------------------------

export interface ActiviteitenOptions {
  datum?: string; // dd-MM-yyyy — defaults to today
  page?: number;
  pageSize?: number;
}

export interface ZoekOptions {
  datum?: string; // dd-MM-yyyy, defaults to today
  lat?: number; // WGS84
  lon?: number;
  page?: number;
  pageSize?: number;
}

// Safety cap on how many pages getActiviteitenByOin will fetch: 10 pages of
// 200 = 2000 activities. Above that, the response is truncated (page.size
// stays below page.totalElements) rather than fetched without bound.
const MAX_ACTIVITEITEN_OIN_PAGES = 10;

interface DsoPageInfo {
  number: number;
  size: number;
  totalElements: number;
  totalPages: number;
}

export async function getActiviteitenByOin(
  oin: string,
  env: DsoEnv = 'pre',
  datum?: string
): Promise<unknown> {
  const d = new Date();
  const today = `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
  const effectiveDatum = datum ?? today;

  const body = {
    datum: effectiveDatum,
    bestuursorgaan: { oin },
  };

  const fetchPage = async (page: number): Promise<Record<string, unknown>> => {
    const params = new URLSearchParams();
    params.set('page', String(page));
    params.set('pageSize', '200');

    const url = `${getDsoConfig(env).rtrBaseUrl}/activiteiten/_zoek?${params}`;
    logger.info('[DSO] POST activiteiten/_zoek by OIN', {
      env,
      oin,
      datum: effectiveDatum,
      page,
    });

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), config.dso.timeout);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'x-api-key': getDsoConfig(env).apiKey,
          'Content-Type': 'application/json',
          Accept: 'application/hal+json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) throw await httpError(response);
      return (await response.json()) as Record<string, unknown>;
    } finally {
      clearTimeout(timeoutId);
    }
  };

  const first = await paced(() => fetchPage(1));
  const page = first.page as DsoPageInfo | undefined;

  if (!page || page.totalPages <= 1) {
    return first;
  }

  const lastPage = Math.min(page.totalPages, MAX_ACTIVITEITEN_OIN_PAGES);
  const pages = [first];
  // Fetched sequentially, on purpose: kinder to the upstream's rate limits
  // than firing every page at once, at the cost of a worst case around
  // (pages × DSO timeout) rather than one timeout's worth.
  for (let p = 2; p <= lastPage; p++) {
    pages.push(await paced(() => fetchPage(p)));
  }

  // Union of every page's _embedded keys, in first-seen order — not just
  // page 1's — in case a later page introduces a key page 1 didn't have.
  const embeddedKeys: string[] = [];
  for (const p of pages) {
    for (const key of Object.keys((p._embedded as Record<string, unknown[]>) ?? {})) {
      if (!embeddedKeys.includes(key)) embeddedKeys.push(key);
    }
  }
  const mergedEmbedded: Record<string, unknown[]> = {};
  let totalReturned = 0;
  for (const key of embeddedKeys) {
    const items = pages.flatMap(
      (p) => ((p._embedded as Record<string, unknown[]>) ?? {})[key] ?? []
    );
    mergedEmbedded[key] = items;
    totalReturned += items.length;
  }

  if (lastPage < page.totalPages) {
    logger.warn('[DSO] activiteiten/oin: hit the page cap, response is truncated', {
      oin,
      totalElements: page.totalElements,
      fetchedPages: lastPage,
      totalPages: page.totalPages,
    });
  }

  const {
    next: _next,
    prev: _prev,
    first: _first,
    last: _last,
    ...restLinks
  } = (first._links as Record<string, unknown>) ?? {};

  return {
    ...first,
    _embedded: mergedEmbedded,
    page: {
      number: 1,
      size: totalReturned,
      totalElements: page.totalElements,
      totalPages: 1,
    },
    _links: restLinks,
  };
}

export async function zoekActiviteiten(
  opts: ZoekOptions = {},
  env: DsoEnv = 'pre'
): Promise<unknown> {
  const d = new Date();
  const today = `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
  const datum = opts.datum ?? today;

  const params = new URLSearchParams();
  params.set('page', String(opts.page ?? 1));
  params.set('pageSize', String(opts.pageSize ?? 20));

  const body: Record<string, unknown> = { datum };
  if (opts.lat !== undefined && opts.lon !== undefined) {
    body.geometrie = {
      type: 'Point',
      coordinates: [opts.lon, opts.lat],
    };
  }

  if (opts.lat !== undefined && opts.lon !== undefined) {
    params.set('crs', 'epsg:4326');
  }

  const url = `${getDsoConfig(env).rtrBaseUrl}/activiteiten/_zoek?${params}`;
  logger.info('[DSO] POST activiteiten/_zoek request', {
    env,
    url,
    body: JSON.stringify(body),
    lat: opts.lat,
    lon: opts.lon,
  });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.dso.timeout);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'x-api-key': getDsoConfig(env).apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/hal+json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`DSO responded ${response.status}: ${text}`);
    }
    return JSON.parse(text);
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function getActiviteit(
  urn: string,
  datum?: string,
  env: DsoEnv = 'pre'
): Promise<unknown> {
  const d = new Date();
  const today = `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
  const effectiveDatum = datum ?? today;

  const cacheKey = `${env}|${urn}|${effectiveDatum}`;
  const cached = activiteitCache.get(cacheKey);
  if (cached !== undefined) {
    logger.info('[DSO] activiteit detail from cache', { env, urn, datum: effectiveDatum });
    return cached;
  }

  const params = new URLSearchParams();
  params.set('datum', effectiveDatum);

  const url = `${getDsoConfig(env).rtrBaseUrl}/activiteiten/${encodeURIComponent(urn)}?${params}`;
  logger.info('[DSO] GET activiteit detail', { env, urn, datum: effectiveDatum });
  const data = await dsoFetch(url, env);
  // Cached by reference (see the cache comment above), so a caller mutating
  // its own copy would otherwise poison every later read of this key.
  // `dossier.service.ts` never does this today — it builds new objects — but
  // nothing stops the next consumer. A shallow Object.freeze is a cheap
  // top-level guard (O(1), no traversal) on data that is fetched hot; it
  // will not catch a caller mutating a nested object/array, but a full deep
  // clone or deep freeze on every hit was judged not worth the cost here.
  if (data !== null && typeof data === 'object') Object.freeze(data);
  activiteitCache.set(cacheKey, data);
  return data;
}

/**
 * GET /activiteiten — all activities valid on a given date.
 * `datum` is required by DSO; we default to today when omitted.
 */
export async function getActiviteiten(
  opts: ActiviteitenOptions = {},
  env: DsoEnv = 'pre'
): Promise<unknown> {
  const d = new Date();
  const datum =
    opts.datum ??
    `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;

  const params = new URLSearchParams();
  params.set('datum', datum);
  params.set('page', String(opts.page ?? 1));
  params.set('pageSize', String(opts.pageSize ?? DEFAULT_PAGE_SIZE));

  const url = `${getDsoConfig(env).rtrBaseUrl}/activiteiten?${params}`;
  logger.info('[DSO] GET activiteiten', { env, datum, page: opts.page });
  return dsoFetch(url, env);
}

// ---------------------------------------------------------------------------
// Zoekinterface API
// ---------------------------------------------------------------------------

export interface ZoekWerkzaamhedenOptions {
  zoekterm?: string;
  page?: number;
  pageSize?: number;
}

export async function zoekWerkzaamheden(
  opts: ZoekWerkzaamhedenOptions = {},
  env: DsoEnv = 'pre'
): Promise<unknown> {
  const params = new URLSearchParams();
  params.set('page', String(opts.page ?? 1));
  params.set('pageSize', String(opts.pageSize ?? 20));

  const body: Record<string, unknown> = {};
  if (opts.zoekterm) body.zoekterm = opts.zoekterm;

  const url = `${getDsoConfig(env).zoekinterfaceBaseUrl}/werkzaamheden/_zoek?${params}`;
  logger.info('[DSO] POST zoekinterface/werkzaamheden/_zoek', { env, zoekterm: opts.zoekterm });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.dso.timeout);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'x-api-key': getDsoConfig(env).apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/hal+json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`DSO responded ${response.status}: ${text}`);
    }
    return response.json();
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function suggereerWerkzaamheden(
  zoekterm: string,
  env: DsoEnv = 'pre'
): Promise<unknown> {
  const url = `${getDsoConfig(env).zoekinterfaceBaseUrl}/werkzaamheden/_suggereer`;
  logger.info('[DSO] POST zoekinterface/werkzaamheden/_suggereer', { env, zoekterm });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.dso.timeout);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'x-api-key': getDsoConfig(env).apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ zoekterm }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`DSO responded ${response.status}: ${text}`);
    }
    return response.json();
  } finally {
    clearTimeout(timeoutId);
  }
}

// ---------------------------------------------------------------------------
// Opvragen Werkzaamheden API
// ---------------------------------------------------------------------------

export async function getWerkzaamheidDetail(urn: string, env: DsoEnv = 'pre'): Promise<unknown> {
  // expand=true includes trefwoorden and logischeRelaties

  const params = new URLSearchParams({
    pageSize: '100',
  });

  const url = `${getDsoConfig(env).opvragenWerkzaamhedenBaseUrl}/werkzaamheden/${encodeURIComponent(urn)}?${params}`;
  logger.info('[DSO] GET opvragen werkzaamheid detail request', { env, urn, url });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.dso.timeout);
  try {
    const response = await fetch(url, {
      headers: { 'x-api-key': getDsoConfig(env).apiKey, Accept: 'application/hal+json' },
      signal: controller.signal,
    });
    const text = await response.text();
    logger.info('[DSO] GET opvragen werkzaamheid detail response', {
      status: response.status,
      body: text.substring(0, 500),
    });
    if (!response.ok) throw new Error(`DSO responded ${response.status}: ${text}`);
    return JSON.parse(text);
  } finally {
    clearTimeout(timeoutId);
  }
}

// ---------------------------------------------------------------------------
// Uitvoeren Gegevens API  (toepasbareregelsuitvoerengegevens v1)
// ---------------------------------------------------------------------------

/** Fetch helper that returns raw XML text (used for STTR bestand downloads). */
function dsoFetchXml(url: string, env: DsoEnv = 'pre'): Promise<string> {
  return paced(() => dsoFetchXmlOnce(url, env));
}

async function dsoFetchXmlOnce(url: string, env: DsoEnv): Promise<string> {
  const dsoConfig = getDsoConfig(env);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.dso.timeout);
  try {
    const response = await fetch(url, {
      headers: { 'x-api-key': dsoConfig.apiKey, Accept: 'application/xml' },
      signal: controller.signal,
    });
    if (!response.ok) throw await httpError(response);
    return response.text();
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * GET /toepasbareRegels?functioneleStructuurRef=...&datum=dd-MM-yyyy
 * Returns the metadata list for a given functioneleStructuurRef.
 *
 * `datum` is optional and, like every other RTR-side call in this file, in
 * dd-MM-yyyy — the upstream's own self-href on this endpoint comes back with
 * exactly that format (`…?…&datum=22-09-2026&…`). Left out, the upstream
 * presumably defaults to "today", same as the sibling RTR calls; omitting it
 * keeps every existing caller (which never passed a date) unaffected.
 */
export async function getToepasbareRegels(
  functioneleStructuurRef: string,
  env: DsoEnv = 'pre',
  datum?: string
): Promise<unknown> {
  const params = new URLSearchParams({ functioneleStructuurRef });
  if (datum) params.set('datum', datum);
  const url = `${getDsoConfig(env).uitvoerenGegevensBaseUrl}/toepasbareRegels?${params}`;
  logger.info('[DSO] GET toepasbareRegels', { env, functioneleStructuurRef, datum });
  return dsoFetch(url, env);
}

/**
 * GET /toepasbareRegels/:id/sttr
 * Returns the raw STTR XML for a toepasbare regel by its generated id.
 */
export async function getSttrBestand(id: string, env: DsoEnv = 'pre'): Promise<string> {
  const url = `${getDsoConfig(env).uitvoerenGegevensBaseUrl}/toepasbareRegels/${encodeURIComponent(id)}/sttrBestand`;
  logger.info('[DSO] GET STTR bestand', { env, id });
  return dsoFetchXml(url, env);
}

// ---------------------------------------------------------------------------
// STTR parsing helpers
// ---------------------------------------------------------------------------

/**
 * Convert an arbitrary STTR variable name into a FEEL-safe identifier.
 * FEEL treats `-` as subtraction and whitespace as token separators, so the
 * STTR's hyphenated GUID names (`uitv__<guid>`) and spaced names
 * (`Boom kappen … _cross`) are not resolvable as variable references. Mapping
 * every non-`[A-Za-z0-9_]` char to `_` yields a usable identifier.
 */
function toFeelName(name: string): string {
  const safe = name.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(safe) ? `_${safe}` : safe;
}

/**
 * Rename every declared `<variable name="…">` to a FEEL-safe identifier and
 * rewrite the `<inputExpression>` references that point at those names, so the
 * DMN actually *evaluates* on Camunda/Operaton (not just deploys). References
 * are matched on exact, full name equality — output value literals and the `?`
 * rule expressions never reference names, so they are left untouched. Decision
 * and inputData display names (`name=` on `<decision>`/`<inputData>`) are also
 * left as-is; only `<variable>` names drive FEEL resolution.
 */
function sanitizeFeelNames(xml: string): string {
  const names = new Set<string>();
  for (const m of xml.matchAll(/<(?:\w+:)?variable\b[^>]*\bname="([^"]*)"/g)) names.add(m[1]);

  // Build name → FEEL-safe map, disambiguating any collisions.
  const map = new Map<string, string>();
  const used = new Set<string>();
  for (const name of names) {
    let safe = toFeelName(name);
    if (safe !== name) {
      let candidate = safe;
      let i = 1;
      while (used.has(candidate) || (candidate !== name && names.has(candidate)))
        candidate = `${safe}_${i++}`;
      safe = candidate;
    }
    used.add(safe);
    map.set(name, safe);
  }

  // Rename the variable declarations.
  let out = xml.replace(
    /(<(?:\w+:)?variable\b[^>]*\bname=")([^"]*)(")/g,
    (full, pre: string, nm: string, post: string) => {
      const safe = map.get(nm);
      return safe ? `${pre}${safe}${post}` : full;
    }
  );

  // Rewrite inputExpression bodies that reference a known variable name
  // (handles both plain and CDATA-wrapped text).
  out = out.replace(
    /(<(?:\w+:)?inputExpression\b[^>]*>\s*<(?:\w+:)?text>)(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?(<\/(?:\w+:)?text>)/g,
    (full, open: string, content: string, close: string) => {
      const safe = map.get(content.trim());
      return safe ? `${open}${safe}${close}` : full;
    }
  );

  return out;
}

// Default Camunda history TTL (days) stamped on extracted DMN decisions, matching
// the LDE BPMN templates' `historyTimeToLive="180"` convention. This Operaton
// instance enforces HTTL at deploy, so without it the deploy fails.
const DSO_DMN_HISTORY_TTL = 180;

/**
 * Ensure the `camunda` namespace is declared and every `<decision>` carries a
 * `camunda:historyTimeToLive`, so the DMN is deployable on an Operaton instance
 * that enforces HTTL — making the extracted DMN handoff-ready without the
 * deployer having to patch it. Decisions that already declare HTTL are left as-is.
 */
function ensureHistoryTimeToLive(xml: string): string {
  let out = xml;
  if (!/\bxmlns:camunda=/.test(out)) {
    out = out.replace(
      /<((?:\w+:)?definitions)\b/,
      (full, tag: string) => `<${tag} xmlns:camunda="http://camunda.org/schema/1.0/dmn"`
    );
  }
  return out.replace(/<((?:\w+:)?decision)((?:\s[^>]*)?)>/g, (full, tag: string, attrs: string) => {
    if (/\bcamunda:historyTimeToLive\s*=/.test(attrs)) return full;
    return `<${tag} camunda:historyTimeToLive="${DSO_DMN_HISTORY_TTL}"${attrs}>`;
  });
}

/**
 * Give every `<output>` that lacks a `typeRef` the type of its owning decision's
 * result `<variable>` (defaulting to `string`). Clears the BIZ-004 validator
 * warning and lets Camunda type-coerce output values correctly.
 */
function ensureOutputTypeRefs(xml: string): string {
  return xml.replace(
    /<(?:\w+:)?decision\b[^>]*>[\s\S]*?<\/(?:\w+:)?decision>/g,
    (decBlock: string) => {
      const tref = decBlock.match(/<(?:\w+:)?variable\b[^>]*\btypeRef="([^"]*)"/);
      const type = tref ? tref[1] : 'string';
      return decBlock.replace(
        /<((?:\w+:)?output)\b((?:\s[^>]*?)?)(\/?)>/g,
        (full, tag: string, attrs: string, selfClose: string) => {
          if (/\btypeRef\s*=/.test(attrs)) return full;
          return `<${tag}${attrs} typeRef="${type}"${selfClose}>`;
        }
      );
    }
  );
}

/**
 * Name the `<output>` of a single-output decision table after its decision's
 * result `<variable>`, when it has no name. Operaton keys a decision result by
 * output name: an unnamed column evaluates to a result keyed `null`, which the
 * REST API answers with an empty list or a 400 ("Null key for a Map"). A table
 * with several outputs is left alone; nothing says which one is the result.
 * Runs after `sanitizeFeelNames`, so the name is the FEEL-safe one.
 */
function ensureOutputNames(xml: string): string {
  return xml.replace(
    /<(?:\w+:)?decision\b[^>]*>[\s\S]*?<\/(?:\w+:)?decision>/g,
    (decBlock: string) => {
      const variable = decBlock.match(/<(?:\w+:)?variable\b[^>]*\sname="([^"]*)"/);
      const outputs = decBlock.match(/<(?:\w+:)?output\b[^>]*>/g) ?? [];
      if (!variable || outputs.length !== 1) return decBlock;
      return decBlock.replace(
        /<((?:\w+:)?output)\b((?:\s[^>]*?)?)(\s*\/?)>/,
        (full, tag: string, attrs: string, close: string) => {
          if (/\sname\s*=/.test(attrs)) return full;
          return `<${tag}${attrs} name="${variable[1]}"${close}>`;
        }
      );
    }
  );
}

/**
 * Normalises an STTR-extracted DMN so it both transforms AND evaluates on
 * Operaton/Camunda. The Sogelink STTR Builder emits DMN the engine rejects
 * (`ENGINE-22004`) and that, once deployable, still fails to evaluate. Fixes,
 * verified against operaton.open-regels.nl:
 *
 *   1. DMN version: rewrite the four spec namespaces `…/20180521/…` (DMN 1.2)
 *      → `…/20191111/…` (DMN 1.3); the engine does not transform 1.2. DMN 1.1
 *      (`…/20151101/dmn.xsd`, the RuleArts exports) is left as it is: Operaton
 *      2.1.5 deploys and evaluates it (#388).
 *   2. Missing ids: inject `id` on `<input>` / `<inputExpression>` (engine rejects
 *      inputs without one).
 *   3. FEEL-safe names: rename `<variable>` names and their `<inputExpression>`
 *      references to valid FEEL identifiers — without this the DMN deploys but
 *      fails to evaluate (hyphens parse as subtraction, spaces as separators).
 *   4. Output types: give untyped `<output>` columns a `typeRef` (BIZ-004).
 *      Output names: name the column of a single-output table after the
 *      decision's result variable, so the decision evaluates to a usable result.
 *   5. History TTL: declare the `camunda` namespace and stamp
 *      `camunda:historyTimeToLive` on each `<decision>`; this Operaton enforces
 *      HTTL at deploy. With this the extracted DMN is deploy-ready as handed off
 *      (the CPSV Editor deploys it as-is — no patching required).
 */
export function normalizeDmnForOperaton(dmn: string): string {
  // 1. DMN 1.2 → 1.3 (covers MODEL / DI / DMNDI / DC; no-op if already 1.3).
  let out = dmn.replace(
    /http:\/\/www\.omg\.org\/spec\/DMN\/20180521\//g,
    'https://www.omg.org/spec/DMN/20191111/'
  );

  // 2a. Add an id to every <input> opening tag that lacks one. Matching `input`
  // followed by whitespace-or-`>` keeps this off <inputExpression>/<inputEntry>.
  let inputCount = 0;
  out = out.replace(/<((?:\w+:)?input)((?:\s[^>]*)?)>/g, (full, tag: string, attrs: string) => {
    if (/\bid\s*=/.test(attrs)) return full;
    inputCount += 1;
    return `<${tag} id="dsoInput_${inputCount}"${attrs}>`;
  });

  // 2b. Same for <inputExpression>.
  let exprCount = 0;
  out = out.replace(
    /<((?:\w+:)?inputExpression)((?:\s[^>]*)?)>/g,
    (full, tag: string, attrs: string) => {
      if (/\bid\s*=/.test(attrs)) return full;
      exprCount += 1;
      return `<${tag} id="dsoInputExpr_${exprCount}"${attrs}>`;
    }
  );

  // 3. FEEL-safe variable names + reference rewrite (makes the DMN evaluatable).
  out = sanitizeFeelNames(out);

  // 4. Ensure output columns are typed (BIZ-004).
  out = ensureOutputTypeRefs(out);
  out = ensureOutputNames(out);

  // 5. Stamp camunda:historyTimeToLive so the DMN deploys as handed off.
  out = ensureHistoryTimeToLive(out);

  return out;
}

/**
 * Extracts the embedded DMN <definitions> element from a conclusie STTR envelope
 * and returns it as a standalone, Operaton-deployable DMN XML string.
 */
export function extractDmnFromSttr(sttrXml: string): string {
  // The STTR wraps a complete DMN <definitions> element. Match including any
  // namespace declarations and closing tag, with any prefix or none: DSO has files
  // with `dmn:` and with `semantic:`.
  const match = sttrXml.match(/<((?:\w+:)?definitions)\b[\s\S]*?<\/\1>/);
  if (!match) throw new Error('No DMN <definitions> element found in STTR XML');
  return `<?xml version="1.0" encoding="UTF-8"?>\n${normalizeDmnForOperaton(match[0])}`;
}

export interface FormScaffoldField {
  id: string;
  type: string;
  label: string;
  key: string;
  values?: { label: string; value: string }[];
  validate?: { required: boolean };
}

export interface FormScaffold {
  schemaVersion: number;
  id: string;
  components: FormScaffoldField[];
  type: 'default';
}

/** A child of a parsed XML element, whatever its namespace prefix. */
function childByLocalName(
  parent: Record<string, unknown> | undefined,
  name: string
): Record<string, unknown> | undefined {
  const key = Object.keys(parent ?? {}).find((k) => k === name || k.endsWith(`:${name}`));
  return key ? (parent?.[key] as Record<string, unknown>) : undefined;
}

/**
 * Parses an indieningsvereisten STTR and generates a best-effort form-js field
 * scaffold from the uitv:uitvoeringsregels questionnaire in the DMN's extensionElements.
 */
export function extractFormScaffoldFromSttr(sttrXml: string, formId: string): FormScaffold {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    isArray: (name) => ['uitv:uitvoeringsregel', 'uitv:optie'].includes(name),
  });

  const parsed = parser.parse(sttrXml);

  const ext = childByLocalName(childByLocalName(parsed, 'definitions'), 'extensionElements');
  const uitvoeringsregels = ext?.['uitv:uitvoeringsregels'] as Record<string, unknown> | undefined;
  const regels = (uitvoeringsregels?.['uitv:uitvoeringsregel'] as unknown[] | undefined) ?? [];

  const components: FormScaffoldField[] = [];

  for (const r of regels) {
    const regel = r as Record<string, unknown>;
    const id = (regel['@_id'] as string) ?? '';
    const key = id.replace(/^uitv__/, '').replace(/[^a-zA-Z0-9_]/g, '_');

    if (regel['uitv:vraag']) {
      const vraag = regel['uitv:vraag'] as Record<string, unknown>;
      const gegevensType = (vraag['uitv:gegevensType'] as string) ?? 'string';
      const vraagTekst = (vraag['uitv:vraagTekst'] as string) ?? '';
      const inputType = vraag['inter:inputType'] as string | undefined;

      let fieldType: string;
      let values: { label: string; value: string }[] | undefined;

      if (gegevensType === 'boolean') {
        fieldType = 'checkbox';
      } else if (gegevensType === 'list') {
        fieldType = 'select';
        const opties = (vraag['uitv:opties'] as Record<string, unknown>)?.['uitv:optie'];
        if (Array.isArray(opties)) {
          values = opties.map((o: unknown) => {
            const text = ((o as Record<string, unknown>)['uitv:optieText'] as string) ?? '';
            return { label: text, value: text };
          });
        }
      } else if (gegevensType === 'number') {
        fieldType = 'number';
      } else if (inputType === 'textarea') {
        fieldType = 'textarea';
      } else {
        fieldType = 'textfield';
      }

      components.push({
        id,
        type: fieldType,
        label: vraagTekst,
        key,
        ...(values ? { values } : {}),
        validate: { required: false },
      });
    } else if (regel['uitv:bijlage']) {
      // Attachment requirement — emit as a labelled textfield placeholder
      const bijlageType =
        ((regel['uitv:bijlage'] as Record<string, unknown>)['uitv:bijlageType'] as string) ?? '';
      components.push({
        id,
        type: 'textfield',
        label: `[Bijlage] ${bijlageType}`,
        key,
        validate: { required: false },
      });
    }
    // uitv:geoVerwijzing — geo fields not representable in form-js, skip
  }

  return { schemaVersion: 17, id: formId, components, type: 'default' };
}
