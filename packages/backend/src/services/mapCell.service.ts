/**
 * The state of one map cell: one (gemeente, activity, rule set, dimension).
 *
 * The map displays and never calculates, so every rule about what a gemeente's
 * colour means lives here. One cell is one dimension of one rule set; nothing
 * is summed or averaged across them, for the reason given in
 * quality.service.ts. A missing measurement gets its own state and never a
 * zero.
 *
 * Pure: no I/O.
 */
import type { Dossier } from './dossier.service';
import type { QualityProfile } from './quality.service';

export const RULE_SET_KEYS = ['conclusie', 'indieningsvereisten'] as const;
export type RuleSetKey = (typeof RULE_SET_KEYS)[number];

export const RULE_SET_DIMENSIONS = [
  'decisionNaming',
  'inputNaming',
  'labelCoverage',
  'refResolvability',
] as const;
export type RuleSetDimension = (typeof RULE_SET_DIMENSIONS)[number];

/** `legalTraceability` belongs to the activity, not to a rule set. */
export const DIMENSIONS = [...RULE_SET_DIMENSIONS, 'legalTraceability'] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export type ItemStatus = 'pending' | 'done' | 'not_published' | 'ambiguous' | 'failed';
export type SuccessStatus = 'done' | 'not_published' | 'ambiguous';

export type CellState =
  /** No activity with this name on the run's date. */
  | 'not_published'
  /** Two or more activities with this name. */
  | 'ambiguous'
  /** Could not be fetched, and never was before. */
  | 'failed'
  /** Fetched, but a step this dimension depends on failed. */
  | 'incomplete'
  /** The activity has no such rule set. */
  | 'absent'
  /** The denominator is 0. */
  | 'none'
  | 'scored';

export interface MapCell {
  state: CellState;
  /** num / den, rounded to 4 decimals. Only when scored. */
  value?: number;
  num?: number;
  den?: number;
  /** ISO date of the earlier run this cell is from, when the latest run failed. */
  staleSince?: string;
}

export interface RuleSetMeta {
  identifier: number;
  sttrVersie: number | null;
  begindatum: string | null;
}

/** What is stored per matched activity. */
export interface MapResult {
  profile: QualityProfile;
  /** The rule sets RTR listed, whether or not their DMN could be read. */
  ruleSets: Record<RuleSetKey, RuleSetMeta | null>;
  failures: Dossier['provenance']['failures'];
}

export interface CellInput {
  /** The gemeente's outcome in the latest run. */
  status: ItemStatus;
  /** The last run that succeeded, used when `status` is `failed`. */
  stale: { status: SuccessStatus; since: string } | null;
  /** The result of the run that is shown: the latest, or the one in `stale`. */
  result: MapResult | null;
  ruleSet: RuleSetKey;
  dimension: Dimension;
}

const LEGAL_STEPS = ['regeling', 'annotaties', 'documentComponent'];

const CONCEPT: Record<RuleSetKey, string> = {
  conclusie: '/id/concept/Conclusie',
  indieningsvereisten: '/id/concept/Indieningsvereisten',
};

/**
 * Why a rule set has no measurements: its DMN or its lookup failed
 * (`incomplete`), or the activity simply has none (`absent`).
 *
 * RTR listing the rule set settles it: it exists, so a missing measurement is a
 * failed one. When RTR did not, only a failed lookup can have hidden it. Such a
 * failure names the rule set it was for; one naming neither cannot prove
 * absence for either.
 */
function missingRuleSet(result: MapResult, ruleSet: RuleSetKey): 'incomplete' | 'absent' {
  if (result.ruleSets[ruleSet]) return 'incomplete';
  const other = RULE_SET_KEYS.find((key) => key !== ruleSet) as RuleSetKey;
  const hidden = result.failures.some(
    (f) => f.step === 'toepasbareRegels' && !f.detail.includes(CONCEPT[other])
  );
  return hidden ? 'incomplete' : 'absent';
}

/** [numerator, denominator]: the share that is readable as it stands. */
function fraction(
  profile: QualityProfile,
  ruleSet: RuleSetKey,
  dimension: Dimension
): [number, number] | null {
  if (dimension === 'legalTraceability') {
    return [profile.legalTraceability.withArticleText, profile.legalTraceability.rules];
  }
  const quality = profile.ruleSets[ruleSet];
  if (!quality) return null;
  switch (dimension) {
    case 'decisionNaming':
    case 'inputNaming':
      return [quality[dimension].semantic, quality[dimension].total];
    case 'labelCoverage':
      return [quality.labelCoverage.withQuestion, quality.labelCoverage.inputs];
    case 'refResolvability':
      return [quality.refResolvability.resolved, quality.refResolvability.total];
  }
}

function resultCell(result: MapResult, ruleSet: RuleSetKey, dimension: Dimension): MapCell {
  // Resolved refs come from the legal source's locaties, so a failed legal step
  // reaches ref resolvability as well.
  if (
    (dimension === 'legalTraceability' || dimension === 'refResolvability') &&
    result.failures.some((f) => LEGAL_STEPS.includes(f.step))
  ) {
    return { state: 'incomplete' };
  }
  const measured = fraction(result.profile, ruleSet, dimension);
  if (!measured) return { state: missingRuleSet(result, ruleSet) };
  const [num, den] = measured;
  if (den === 0) return { state: 'none', num, den };
  return { state: 'scored', num, den, value: Math.round((num / den) * 10_000) / 10_000 };
}

export function mapCell(input: CellInput): MapCell {
  const { status, stale, result, ruleSet, dimension } = input;
  if (status === 'failed' && stale) {
    return {
      ...mapCell({ ...input, status: stale.status, stale: null }),
      staleSince: stale.since,
    };
  }
  if (status === 'not_published' || status === 'ambiguous') return { state: status };
  if (status !== 'done' || !result) return { state: 'failed' };
  return resultCell(result, ruleSet, dimension);
}

export interface CellSet {
  legalTraceability: MapCell;
  ruleSets: Record<RuleSetKey, Record<RuleSetDimension, MapCell>>;
}

/** Every cell of one gemeente, or of one matched activity. */
export function mapCells(input: Pick<CellInput, 'status' | 'stale' | 'result'>): CellSet {
  const row = (ruleSet: RuleSetKey) =>
    Object.fromEntries(
      RULE_SET_DIMENSIONS.map((dimension) => [dimension, mapCell({ ...input, ruleSet, dimension })])
    ) as Record<RuleSetDimension, MapCell>;
  return {
    legalTraceability: mapCell({
      ...input,
      ruleSet: 'conclusie',
      dimension: 'legalTraceability',
    }),
    ruleSets: { conclusie: row('conclusie'), indieningsvereisten: row('indieningsvereisten') },
  };
}
