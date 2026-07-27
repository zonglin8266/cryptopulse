/**
 * Forward ledger audit for executable binary-option signals.
 *
 * This script is deliberately read-only with respect to production state. It may
 * write versioned reports when FORWARD_AUDIT_REPORT_DIR is set, but it never
 * changes strategy flags, databases, webhook settings, or broker orders.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const TIMEFRAMES = ['3m', '5m', '10m', '15m', '30m'] as const;
const DEFAULT_PAYOUT_PERCENT = 80;
const Z_95 = 1.959963984540054;
const LEDGER_HASH_VERSION = 3 as const;
const AUDIT_SCHEMA_VERSION = 6 as const;
const ANALYSIS_FINGERPRINT_VERSION = 4 as const;
const CONFIG_HASH_VERSION = 2 as const;
const SOURCE_HEALTH_HASH_VERSION = 2 as const;
const FACTOR_CONTEXT_MIN_RECORDS = 25;
const FACTOR_CONTEXT_MIN_COVERAGE = 0.95;
const NEW_RECORD_SUMMARY_LIMIT = 100;
const FACTOR_CANDLE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FACTOR_CANDLE_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
const TIMEFRAME_PATTERN = /^[1-9]\d{0,2}[mhd]$/;
const UNVALIDATED_WATCHLIST_REASON_PATTERN = /观察名单|未过\s*FDR|勿上钱/i;

type Result = 'WIN' | 'LOSS';
type Direction = 'CALL' | 'PUT';
type LedgerHashVersion = 1 | 2 | 3;
type AnalysisChangeReason =
  | 'ANALYSIS_SCHEMA_MIGRATION'
  | 'LEDGER_NEW_RECORDS'
  | 'LEDGER_RECORD_CORRECTION'
  | 'LEDGER_HASH_SCHEMA_MIGRATION'
  | 'PAYOUT_INPUT_CHANGE'
  | 'CONFIG_CHANGE'
  | 'SHADOW_PLAN_CHANGE'
  | 'SOURCE_HEALTH_CHANGE';
type SourceHealthState = 'FRESH' | 'QUIET' | 'STALE' | 'EMPTY';
type MarketSource = 'HIBT_STATUS_FILE' | 'DEFAULT_80';
type ApprovalMode =
  | 'explicit_ai'
  | 'no_instruction_auto_approved'
  | 'decision_error_auto_approved'
  | 'ai_disabled_auto_approved'
  | 'other_auto_approved'
  | 'missing_reason_auto_approved'
  | 'not_approved';

interface ForwardSignal {
  id: string;
  timestamp: number;
  strikeTime?: number;
  triggerPrice?: number;
  entryPrice: number;
  exitPrice: number;
  expireTime?: number;
  symbol: string;
  duration: string;
  direction: Direction;
  result: Result;
  session?: string;
  regime?: string;
  strategyId?: string;
  reasons?: string[];
  aiApproved?: boolean;
  aiDecisionReason?: string;
  webhookPushed?: boolean;
  factorSnapshot?: {
    sourceTimeframe: string;
    candleTime: number;
    rsi: number | null;
  };
  decisionContext?: {
    timeframe: string;
    rsi: number | null;
  };
}

interface NewSettledRecordSummary {
  id: string;
  timestamp: string;
  symbol: string;
  duration: string;
  direction: Direction;
  result: Result;
  session: string | null;
  regime: string | null;
  strategyId: string | null;
  webhookPushed: boolean;
  aiApproved: boolean;
  approvalMode: ApprovalMode;
  unvalidatedWatchlist: boolean;
  payoutPercent: number;
  breakEven: number;
  unitReturn: number;
  execution: {
    delayMs: number | null;
    adverseEntrySlippageBps: number | null;
    triggerVsEntryOutcomeFlip: boolean | null;
  };
  factorContext: {
    sourceTimeframe: string | null;
    decisionTimeframe: string | null;
    timeframeMismatch: boolean | null;
    factorRsi: number | null;
    decisionRsi: number | null;
    rsiAbsoluteDifference: number | null;
  };
}

interface HibtPeriod {
  period: number;
  callPayout: number;
  putPayout: number;
}

interface HibtMarket {
  symbol: string;
  periods: HibtPeriod[];
}

interface PayoutChange {
  symbol: string;
  period: number;
  direction: Direction;
  previousPayoutPercent: number;
  currentPayoutPercent: number;
  payoutDeltaPp: number;
  previousBreakEven: number;
  currentBreakEven: number;
  breakEvenDeltaPp: number;
}

interface TimeframeSourceSnapshot {
  timeframe: typeof TIMEFRAMES[number];
  rawRecords: number;
  settledRecords: number;
  pendingRecords: number;
  overduePendingRecords: number;
  latestRawTimestamp: string | null;
  latestSettledTimestamp: string | null;
}

interface TimeframeSourceHealth extends TimeframeSourceSnapshot {
  state: SourceHealthState;
  latestRawAgeMinutes: number | null;
  latestSettledAgeMinutes: number | null;
}

interface Summary {
  n: number;
  wins: number;
  losses: number;
  winRate: number;
  wilsonLower: number;
  wilsonUpper: number;
  maxLossStreak: number;
  tailLossStreak: number;
  conservativeBreakEven: number;
  realizedUnitReturn: number;
}

interface CandidateResult {
  dimension: string;
  value: string;
  discovery: Summary;
  validation: Summary;
  stressWinRate: number;
  validationDays: number;
  leaveOneDayOutMinWinRate: number;
  pValue: number;
  qValue: number;
  passed: boolean;
  rejectionReasons: string[];
}

interface ApprovalQuality {
  totalExecutable: number;
  explicitAi: number;
  automaticApproved: number;
  decisionErrorAutoApproved: number;
  noInstructionAutoApproved: number;
  aiDisabledAutoApproved: number;
  otherAutoApproved: number;
  missingReasonAutoApproved: number;
  explicitAiSummary: Summary;
  automaticApprovedSummary: Summary;
  decisionErrorAutoApprovedSummary: Summary;
  noInstructionAutoApprovedSummary: Summary;
}

interface StrategyValidationQuality {
  classification: 'EXPLICIT_REASON_TEXT_HEURISTIC';
  totalExecutable: number;
  unvalidatedWatchlistRecords: number;
  unvalidatedWatchlistStrategyIds: string[];
  unvalidatedWatchlistSummary: Summary;
  otherSummary: Summary;
}

interface LossStreakIncident {
  length: number;
  startTimestamp: string;
  endTimestamp: string;
  durationMinutes: number;
  recordIds: string[];
  symbols: string[];
  durations: string[];
  sessions: string[];
  regimes: string[];
}

interface PortfolioControlScenario {
  id: string;
  label: string;
  selectedRecords: number;
  skippedRecords: number;
  skippedWins: number;
  skippedLosses: number;
  summary: Summary;
}

type ShadowField =
  | 'duration'
  | 'symbol'
  | 'session'
  | 'regime'
  | 'direction'
  | 'strategyId'
  | 'approvalMode';
type ShadowOperator = 'equals' | 'not_equals' | 'in' | 'not_in';
type ShadowSelectionPolicy =
  | 'one_open_position'
  | 'daily_two_loss_cap'
  | 'daily_two_consecutive_stop'
  | 'two_loss_30m_cooldown';
const SHADOW_SELECTION_POLICIES: ShadowSelectionPolicy[] = [
  'one_open_position',
  'daily_two_loss_cap',
  'daily_two_consecutive_stop',
  'two_loss_30m_cooldown',
];

interface ShadowClause {
  field: ShadowField;
  operator: ShadowOperator;
  values: string[];
}

interface ShadowCandidate {
  id: string;
  label: string;
  rationale: string;
  clauses?: ShadowClause[];
  selectionPolicy?: ShadowSelectionPolicy;
}

interface ShadowPlan {
  schemaVersion: 1;
  familyId: string;
  frozenAt: string;
  sourceLedgerHash: string;
  sourceLedgerHashVersion?: LedgerHashVersion;
  checkpoints: number[];
  alphaSpending: number[];
  fdrLimit: number;
  safetyMarginPp: number;
  stressBps: number;
  candidates: ShadowCandidate[];
}

interface ShadowCheckpointResult {
  checkpoint: number;
  alphaLimit: number;
  summary: Summary;
  stressWinRate: number;
  validationDays: number;
  leaveOneDayOutMinWinRate: number;
  pValue: number;
  qValue: number;
  passed: boolean;
  futilityRejected: boolean;
  rejectionReasons: string[];
}

interface ShadowCandidateResult {
  id: string;
  label: string;
  rationale: string;
  selectedRecords: number;
  nextCheckpoint: number | null;
  status: 'COLLECTING' | 'CONTINUE_NO_EVIDENCE' | 'PASSED_CHECKPOINT' | 'FUTILITY_REJECTED' | 'QUALIFIED_SHADOW';
  checkpoints: ShadowCheckpointResult[];
}

interface ShadowEvaluation {
  familyId: string;
  planHash: string;
  frozenAt: string;
  sourceLedgerHash: string;
  sourceLedgerHashVersion: LedgerHashVersion;
  postFreezeExecutableRecords: number;
  checkpoints: number[];
  candidates: ShadowCandidateResult[];
}

interface AuditConfig {
  apiBase: string;
  inputDir?: string;
  hibtStatusFile?: string;
  reportDir?: string;
  shadowPlanFile?: string;
  shadowPlanFiles: string[];
  discoveryFraction: number;
  minDiscovery: number;
  minValidation: number;
  minValidationDays: number;
  safetyMargin: number;
  fdrLimit: number;
  gateStressBps: number;
  stressBps: number[];
  signalQuietMinutes: number;
  signalStaleMinutes: number;
  settlementGraceMinutes: number;
  writeUnchanged: boolean;
}

interface PreviousReport {
  schemaVersion?: number;
  ledger?: { recordIds?: string[]; hash?: string; hashVersion?: LedgerHashVersion };
  analysis?: {
    fingerprint?: string;
    fingerprintVersion?: number;
    configHashVersion?: number;
    sourceHealthHashVersion?: number;
    marketHash?: string;
    configHash?: string;
    shadowPlansHash?: string;
    sourceHealthHash?: string;
  };
  marketSnapshot?: {
    source?: MarketSource;
    markets?: HibtMarket[];
  };
}

interface AuditReport {
  schemaVersion: 6;
  generatedAt: string;
  config: Omit<AuditConfig, 'inputDir' | 'hibtStatusFile' | 'reportDir' | 'shadowPlanFile' | 'shadowPlanFiles' | 'writeUnchanged'>;
  ledger: {
    source: string;
    hash: string;
    hashVersion: LedgerHashVersion;
    recordIds: string[];
    totalRaw: number;
    settledUnique: number;
    duplicateIds: string[];
    firstTimestamp: string | null;
    lastTimestamp: string | null;
    previousHash: string | null;
    previousHashVersion: LedgerHashVersion | null;
    changed: boolean;
    changeType: 'INITIAL' | 'UNCHANGED' | 'NEW_RECORDS' | 'RECORD_CORRECTION' | 'HASH_SCHEMA_MIGRATION';
    newSettledRecords: number;
    newRecordIds: string[];
    newRecordSummaries: NewSettledRecordSummary[];
    newRecordSummariesTruncated: number;
  };
  analysis: {
    fingerprint: string;
    fingerprintVersion: 4;
    configHashVersion: 2;
    sourceHealthHashVersion: 2;
    previousFingerprint: string | null;
    changed: boolean;
    changeReasons: AnalysisChangeReason[];
    marketHash: string;
    configHash: string;
    shadowPlansHash: string;
    sourceHealthHash: string;
  };
  marketSnapshot: {
    source: MarketSource;
    previousSource: MarketSource | null;
    sourceChanged: boolean;
    hash: string;
    markets: HibtMarket[];
    changes: PayoutChange[];
    returnBasis: 'CURRENT_PAYOUT_SNAPSHOT_SCENARIO';
  };
  sourceHealth: {
    checkedAt: string;
    state: SourceHealthState;
    hashVersion: 2;
    stateHash: string;
    latestRawTimestamp: string | null;
    latestSettledTimestamp: string | null;
    latestRawAgeMinutes: number | null;
    latestSettledAgeMinutes: number | null;
    pendingRecords: number;
    overduePendingRecords: number;
    timeframes: TimeframeSourceHealth[];
  };
  populations: {
    allSettled: Summary;
    aiApproved: Summary;
    executableProxy: Summary;
  };
  execution: {
    completeRecords: number;
    incompleteRecords: number;
    resultMismatches: string[];
    triggerVsEntryOutcomeFlips: number;
    delayMs: Record<string, number | null>;
    adverseEntrySlippageBps: Record<string, number | null>;
    latencyBuckets: Array<{ bucket: string; summary: Summary }>;
    boundaryShare: Array<{ thresholdBps: number; count: number; share: number }>;
    stressScenarios: Array<{ stressBps: number; summary: Summary }>;
    factorContext: {
      totalExecutableRecords: number;
      factorSnapshotRecords: number;
      decisionContextRecords: number;
      pairedRecords: number;
      contextPairedRecords: number;
      rsiComparableRecords: number;
      eligibleFromTimestamp: string | null;
      eligibleRecords: number;
      eligibleFactorSnapshotRecords: number;
      eligibleDecisionContextRecords: number;
      eligibleContextPairedRecords: number;
      eligibleRsiComparableRecords: number;
      coverage: {
        factorSnapshot: number | null;
        decisionContext: number | null;
        contextPair: number | null;
        rsiComparable: number | null;
      };
      missingFactorSnapshotIds: string[];
      missingDecisionContextIds: string[];
      missingContextPairIds: string[];
      observabilityStatus: 'UNAVAILABLE' | 'COLLECTING' | 'DEGRADED' | 'READY';
      timeframeMismatchRecords: number;
      rsiAbsoluteDifference: Record<string, number | null>;
    };
  };
  approvalQuality: ApprovalQuality;
  strategyValidationQuality: StrategyValidationQuality;
  riskAnalysis: {
    maxLossStreakOccurrences: LossStreakIncident[];
    portfolioControlScenarios: PortfolioControlScenario[];
    dependence: {
      distinctShanghaiDays: number;
      maxSignalsInRollingHour: number;
      maxLossesInRollingHour: number;
      maxConcurrentPositions: number;
      topLossDay: string | null;
      topLossDayLosses: number;
      topLossDayShare: number;
    };
  };
  groups: Record<string, Array<{ value: string; summary: Summary }>>;
  validation: {
    splitTimestamp: string | null;
    discoveryRecords: number;
    validationRecords: number;
    testedCandidates: number;
    passedCandidates: number;
    candidates: CandidateResult[];
  };
  shadow: ShadowEvaluation | null;
  shadows: ShadowEvaluation[];
  riskFlags: string[];
  limitations: string[];
  productionChanges: [];
}

function numberFromEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
}

function readConfig(): AuditConfig {
  const stressBps = (process.env.FORWARD_AUDIT_STRESS_BPS || '0.5,1,1.5,2,3')
    .split(',')
    .map(Number)
    .filter((value) => Number.isFinite(value) && value >= 0);
  const reportDir = process.env.FORWARD_AUDIT_REPORT_DIR;
  const shadowPlanFiles = (process.env.FORWARD_AUDIT_SHADOW_PLAN_FILES || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  return {
    apiBase: process.env.FORWARD_AUDIT_API_BASE || 'http://localhost:3005',
    inputDir: process.env.FORWARD_AUDIT_INPUT_DIR,
    hibtStatusFile: process.env.FORWARD_AUDIT_HIBT_STATUS_FILE,
    reportDir,
    shadowPlanFile: process.env.FORWARD_AUDIT_SHADOW_PLAN_FILE ||
      (reportDir ? path.join(reportDir, 'shadow-plan.json') : undefined),
    shadowPlanFiles,
    discoveryFraction: numberFromEnv('FORWARD_AUDIT_DISCOVERY_FRACTION', 0.6),
    minDiscovery: numberFromEnv('FORWARD_AUDIT_MIN_DISCOVERY', 8),
    minValidation: numberFromEnv('FORWARD_AUDIT_MIN_VALIDATION', 5),
    minValidationDays: numberFromEnv('FORWARD_AUDIT_MIN_VALIDATION_DAYS', 3),
    safetyMargin: numberFromEnv('FORWARD_AUDIT_SAFETY_MARGIN_PP', 2) / 100,
    fdrLimit: numberFromEnv('FORWARD_AUDIT_FDR', 0.1),
    gateStressBps: numberFromEnv('FORWARD_AUDIT_GATE_STRESS_BPS', 1),
    stressBps: stressBps.length ? stressBps : [0.5, 1, 1.5, 2, 3],
    signalQuietMinutes: numberFromEnv('FORWARD_AUDIT_SIGNAL_QUIET_MINUTES', 60),
    signalStaleMinutes: numberFromEnv('FORWARD_AUDIT_SIGNAL_STALE_MINUTES', 180),
    settlementGraceMinutes: numberFromEnv('FORWARD_AUDIT_SETTLEMENT_GRACE_MINUTES', 5),
    writeUnchanged: process.env.FORWARD_AUDIT_WRITE_UNCHANGED === 'true',
  };
}

function clampProbability(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function quantile(values: number[], probability: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * clampProbability(probability);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function wilsonBound(wins: number, total: number, direction: -1 | 1): number {
  if (total <= 0) return 0;
  const p = wins / total;
  const z2 = Z_95 * Z_95;
  const denominator = 1 + z2 / total;
  const center = p + z2 / (2 * total);
  const spread = Z_95 * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total);
  return clampProbability((center + direction * spread) / denominator);
}

function wilsonLower(wins: number, total: number): number {
  return wilsonBound(wins, total, -1);
}

function wilsonUpper(wins: number, total: number): number {
  return total > 0 ? wilsonBound(wins, total, 1) : 1;
}

function maxLossStreak(records: ForwardSignal[]): number {
  let current = 0;
  let maximum = 0;
  for (const record of [...records].sort((a, b) => a.timestamp - b.timestamp)) {
    current = record.result === 'LOSS' ? current + 1 : 0;
    maximum = Math.max(maximum, current);
  }
  return maximum;
}

function tailLossStreak(records: ForwardSignal[]): number {
  let current = 0;
  for (const record of [...records].sort((a, b) => b.timestamp - a.timestamp)) {
    if (record.result !== 'LOSS') break;
    current++;
  }
  return current;
}

function approvalMode(record: ForwardSignal): ApprovalMode {
  if (record.aiApproved !== true) return 'not_approved';
  const reason = (record.aiDecisionReason || '').trim().toLowerCase();
  if (!reason) return 'missing_reason_auto_approved';
  const autoApproved = reason.includes('auto approved') || reason.includes('自动批准');
  if (!autoApproved) return 'explicit_ai';
  if (reason.includes('decision error')) return 'decision_error_auto_approved';
  if (reason.includes('无专属ai指令') || reason.includes('no dedicated ai')) {
    return 'no_instruction_auto_approved';
  }
  if (reason.includes('ai disabled') || reason.includes('verification disabled')) {
    return 'ai_disabled_auto_approved';
  }
  return 'other_auto_approved';
}

function approvalQuality(records: ForwardSignal[], markets: HibtMarket[]): ApprovalQuality {
  const grouped = new Map<ApprovalMode, ForwardSignal[]>();
  for (const record of records) {
    const mode = approvalMode(record);
    grouped.set(mode, [...(grouped.get(mode) || []), record]);
  }
  const explicit = grouped.get('explicit_ai') || [];
  const automatic = records.filter((record) => approvalMode(record) !== 'explicit_ai');
  const decisionError = grouped.get('decision_error_auto_approved') || [];
  const noInstruction = grouped.get('no_instruction_auto_approved') || [];
  return {
    totalExecutable: records.length,
    explicitAi: explicit.length,
    automaticApproved: automatic.length,
    decisionErrorAutoApproved: decisionError.length,
    noInstructionAutoApproved: noInstruction.length,
    aiDisabledAutoApproved: (grouped.get('ai_disabled_auto_approved') || []).length,
    otherAutoApproved: (grouped.get('other_auto_approved') || []).length,
    missingReasonAutoApproved: (grouped.get('missing_reason_auto_approved') || []).length,
    explicitAiSummary: summarize(explicit, markets),
    automaticApprovedSummary: summarize(automatic, markets),
    decisionErrorAutoApprovedSummary: summarize(decisionError, markets),
    noInstructionAutoApprovedSummary: summarize(noInstruction, markets),
  };
}

function isExplicitUnvalidatedWatchlist(record: ForwardSignal): boolean {
  return Boolean(record.reasons?.some((reason) => UNVALIDATED_WATCHLIST_REASON_PATTERN.test(reason)));
}

function strategyValidationQuality(
  records: ForwardSignal[],
  markets: HibtMarket[],
): StrategyValidationQuality {
  const unvalidatedWatchlist = records.filter(isExplicitUnvalidatedWatchlist);
  const other = records.filter((record) => !isExplicitUnvalidatedWatchlist(record));
  return {
    classification: 'EXPLICIT_REASON_TEXT_HEURISTIC',
    totalExecutable: records.length,
    unvalidatedWatchlistRecords: unvalidatedWatchlist.length,
    unvalidatedWatchlistStrategyIds: [...new Set(
      unvalidatedWatchlist.map((record) => record.strategyId).filter((value): value is string => Boolean(value)),
    )].sort(),
    unvalidatedWatchlistSummary: summarize(unvalidatedWatchlist, markets),
    otherSummary: summarize(other, markets),
  };
}

function lossStreaks(records: ForwardSignal[]): ForwardSignal[][] {
  const streaks: ForwardSignal[][] = [];
  let current: ForwardSignal[] = [];
  for (const record of [...records].sort((a, b) => a.timestamp - b.timestamp)) {
    if (record.result === 'LOSS') {
      current.push(record);
    } else if (current.length) {
      streaks.push(current);
      current = [];
    }
  }
  if (current.length) streaks.push(current);
  return streaks;
}

function uniqueValues(records: ForwardSignal[], value: (record: ForwardSignal) => string | undefined): string[] {
  return [...new Set(records.map(value).filter((item): item is string => Boolean(item)))].sort();
}

function maxLossStreakOccurrences(records: ForwardSignal[]): LossStreakIncident[] {
  const streaks = lossStreaks(records);
  const maximum = Math.max(0, ...streaks.map((streak) => streak.length));
  return streaks
    .filter((streak) => maximum > 0 && streak.length === maximum)
    .map((streak) => ({
      length: streak.length,
      startTimestamp: new Date(streak[0].timestamp).toISOString(),
      endTimestamp: new Date(streak.at(-1)!.timestamp).toISOString(),
      durationMinutes: (streak.at(-1)!.timestamp - streak[0].timestamp) / 60_000,
      recordIds: streak.map((record) => record.id),
      symbols: uniqueValues(streak, (record) => record.symbol),
      durations: uniqueValues(streak, (record) => record.duration),
      sessions: uniqueValues(streak, (record) => record.session),
      regimes: uniqueValues(streak, (record) => record.regime),
    }));
}

function settlementTime(record: ForwardSignal): number {
  if (Number.isFinite(record.expireTime)) return record.expireTime as number;
  const minutes = Number.parseInt(record.duration, 10);
  return record.timestamp + (Number.isFinite(minutes) ? minutes : 0) * 60_000;
}

function shanghaiDay(timestamp: number): string {
  return new Date(timestamp + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function distinctShanghaiDays(records: ForwardSignal[]): number {
  return new Set(records.map((record) => shanghaiDay(record.timestamp))).size;
}

function leaveOneDayOutMinWinRate(records: ForwardSignal[], markets: HibtMarket[]): number {
  const days = [...new Set(records.map((record) => shanghaiDay(record.timestamp)))];
  if (days.length < 2) return 0;
  return Math.min(...days.map((day) => summarize(
    records.filter((record) => shanghaiDay(record.timestamp) !== day),
    markets,
  ).winRate));
}

function maxRecordsInRollingWindow(
  records: ForwardSignal[],
  windowMs: number,
  include: (record: ForwardSignal) => boolean,
): number {
  const timestamps = records
    .filter(include)
    .map((record) => record.timestamp)
    .sort((a, b) => a - b);
  let left = 0;
  let maximum = 0;
  for (let right = 0; right < timestamps.length; right++) {
    while (timestamps[right] - timestamps[left] > windowMs) left++;
    maximum = Math.max(maximum, right - left + 1);
  }
  return maximum;
}

function maxConcurrentPositions(records: ForwardSignal[]): number {
  const events = records.flatMap((record) => [
    { timestamp: record.timestamp, delta: 1 },
    { timestamp: settlementTime(record), delta: -1 },
  ]).sort((a, b) => a.timestamp - b.timestamp || a.delta - b.delta);
  let current = 0;
  let maximum = 0;
  for (const event of events) {
    current += event.delta;
    maximum = Math.max(maximum, current);
  }
  return maximum;
}

function dependenceDiagnostics(records: ForwardSignal[]) {
  const lossesByDay = new Map<string, number>();
  for (const record of records) {
    if (record.result !== 'LOSS') continue;
    const day = shanghaiDay(record.timestamp);
    lossesByDay.set(day, (lossesByDay.get(day) || 0) + 1);
  }
  const [topLossDay, topLossDayLosses] = [...lossesByDay.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] || [null, 0];
  const totalLosses = records.filter((record) => record.result === 'LOSS').length;
  return {
    distinctShanghaiDays: distinctShanghaiDays(records),
    maxSignalsInRollingHour: maxRecordsInRollingWindow(records, 60 * 60_000, () => true),
    maxLossesInRollingHour: maxRecordsInRollingWindow(
      records,
      60 * 60_000,
      (record) => record.result === 'LOSS',
    ),
    maxConcurrentPositions: maxConcurrentPositions(records),
    topLossDay,
    topLossDayLosses,
    topLossDayShare: totalLosses ? topLossDayLosses / totalLosses : 0,
  };
}

function settleBefore(
  pending: Array<{ record: ForwardSignal; settledAt: number }>,
  timestamp: number,
  onSettled: (record: ForwardSignal, settledAt: number) => void,
): void {
  const due = pending
    .filter((item) => item.settledAt <= timestamp)
    .sort((a, b) => a.settledAt - b.settledAt || a.record.timestamp - b.record.timestamp);
  for (const item of due) onSettled(item.record, item.settledAt);
  const remaining = pending.filter((item) => item.settledAt > timestamp);
  pending.splice(0, pending.length, ...remaining);
}

function selectDailyLossStop(
  records: ForwardSignal[],
  mode: 'cumulative' | 'consecutive',
  limit: number,
): ForwardSignal[] {
  const selected: ForwardSignal[] = [];
  const pending: Array<{ record: ForwardSignal; settledAt: number }> = [];
  const losses = new Map<string, number>();
  const streaks = new Map<string, number>();
  const stoppedDays = new Set<string>();
  const onSettled = (record: ForwardSignal, settledAt: number): void => {
    const day = shanghaiDay(settledAt);
    if (mode === 'cumulative') {
      if (record.result === 'LOSS') losses.set(day, (losses.get(day) || 0) + 1);
      return;
    }
    const streak = record.result === 'LOSS' ? (streaks.get(day) || 0) + 1 : 0;
    streaks.set(day, streak);
    if (streak >= limit) stoppedDays.add(day);
  };
  for (const record of [...records].sort((a, b) => a.timestamp - b.timestamp)) {
    settleBefore(pending, record.timestamp, onSettled);
    const day = shanghaiDay(record.timestamp);
    const stopped = mode === 'cumulative'
      ? (losses.get(day) || 0) >= limit
      : stoppedDays.has(day);
    if (stopped) continue;
    selected.push(record);
    pending.push({ record, settledAt: settlementTime(record) });
  }
  return selected;
}

function selectCooldownAfterLosses(
  records: ForwardSignal[],
  lossLimit: number,
  cooldownMinutes: number,
): ForwardSignal[] {
  const selected: ForwardSignal[] = [];
  const pending: Array<{ record: ForwardSignal; settledAt: number }> = [];
  let lossStreak = 0;
  let cooldownUntil = 0;
  const onSettled = (record: ForwardSignal, settledAt: number): void => {
    lossStreak = record.result === 'LOSS' ? lossStreak + 1 : 0;
    if (lossStreak >= lossLimit) {
      cooldownUntil = Math.max(cooldownUntil, settledAt + cooldownMinutes * 60_000);
      lossStreak = 0;
    }
  };
  for (const record of [...records].sort((a, b) => a.timestamp - b.timestamp)) {
    settleBefore(pending, record.timestamp, onSettled);
    if (record.timestamp < cooldownUntil) continue;
    selected.push(record);
    pending.push({ record, settledAt: settlementTime(record) });
  }
  return selected;
}

function selectOneOpenPosition(records: ForwardSignal[]): ForwardSignal[] {
  const selected: ForwardSignal[] = [];
  let openUntil = 0;
  for (const record of [...records].sort((a, b) => a.timestamp - b.timestamp)) {
    if (record.timestamp < openUntil) continue;
    selected.push(record);
    openUntil = settlementTime(record);
  }
  return selected;
}

function portfolioControlScenario(
  id: string,
  label: string,
  baseline: ForwardSignal[],
  selected: ForwardSignal[],
  markets: HibtMarket[],
): PortfolioControlScenario {
  const selectedIds = new Set(selected.map((record) => record.id));
  const skipped = baseline.filter((record) => !selectedIds.has(record.id));
  return {
    id,
    label,
    selectedRecords: selected.length,
    skippedRecords: skipped.length,
    skippedWins: skipped.filter((record) => record.result === 'WIN').length,
    skippedLosses: skipped.filter((record) => record.result === 'LOSS').length,
    summary: summarize(selected, markets),
  };
}

function portfolioControlScenarios(records: ForwardSignal[], markets: HibtMarket[]): PortfolioControlScenario[] {
  return [
    portfolioControlScenario(
      'one-open-position',
      '最多一笔未结算仓位',
      records,
      selectOneOpenPosition(records),
      markets,
    ),
    portfolioControlScenario(
      'daily-two-loss-cap',
      '北京时间单日累计两败即停',
      records,
      selectDailyLossStop(records, 'cumulative', 2),
      markets,
    ),
    portfolioControlScenario(
      'daily-two-consecutive-stop',
      '北京时间单日连续两败即停',
      records,
      selectDailyLossStop(records, 'consecutive', 2),
      markets,
    ),
    portfolioControlScenario(
      'two-loss-30m-cooldown',
      '连续两败后冷却 30 分钟',
      records,
      selectCooldownAfterLosses(records, 2, 30),
      markets,
    ),
  ];
}

function directionalMarginBps(record: ForwardSignal, entryPrice = record.entryPrice): number {
  if (!Number.isFinite(entryPrice) || !Number.isFinite(record.exitPrice) || entryPrice <= 0) {
    return Number.NaN;
  }
  const move = record.direction === 'CALL'
    ? record.exitPrice - entryPrice
    : entryPrice - record.exitPrice;
  return (move / entryPrice) * 10_000;
}

function isWinAtEntry(record: ForwardSignal, entryPrice: number): boolean {
  return directionalMarginBps(record, entryPrice) > 0;
}

function normalizedSymbol(symbol: string): string {
  return symbol.toLowerCase().replace('usdt', '_usdt');
}

function payoutFor(record: ForwardSignal, markets: HibtMarket[]): number {
  const market = markets.find((item) => item.symbol === normalizedSymbol(record.symbol));
  const duration = Number.parseInt(record.duration, 10);
  const period = market?.periods.find((item) => item.period === duration);
  const payout = record.direction === 'CALL' ? period?.callPayout : period?.putPayout;
  return Number.isFinite(payout) ? payout as number : DEFAULT_PAYOUT_PERCENT;
}

function breakEvenFor(record: ForwardSignal, markets: HibtMarket[]): number {
  return 1 / (1 + payoutFor(record, markets) / 100);
}

function summarizeNewSettledRecord(
  record: ForwardSignal,
  markets: HibtMarket[],
): NewSettledRecordSummary {
  const payoutPercent = payoutFor(record, markets);
  const hasTrigger = Number.isFinite(record.triggerPrice) && (record.triggerPrice as number) > 0;
  const hasEntry = Number.isFinite(record.entryPrice);
  const hasExit = Number.isFinite(record.exitPrice);
  const factorTimeframe = record.factorSnapshot?.sourceTimeframe || null;
  const decisionTimeframe = record.decisionContext?.timeframe || null;
  const factorRsi = record.factorSnapshot?.rsi ?? null;
  const decisionRsi = record.decisionContext?.rsi ?? null;
  return {
    id: record.id,
    timestamp: new Date(record.timestamp).toISOString(),
    symbol: record.symbol,
    duration: record.duration,
    direction: record.direction,
    result: record.result,
    session: record.session || null,
    regime: record.regime || null,
    strategyId: record.strategyId || null,
    webhookPushed: record.webhookPushed === true,
    aiApproved: record.aiApproved === true,
    approvalMode: approvalMode(record),
    unvalidatedWatchlist: isExplicitUnvalidatedWatchlist(record),
    payoutPercent,
    breakEven: breakEvenFor(record, markets),
    unitReturn: record.result === 'WIN' ? payoutPercent / 100 : -1,
    execution: {
      delayMs: Number.isFinite(record.strikeTime)
        ? (record.strikeTime as number) - record.timestamp
        : null,
      adverseEntrySlippageBps: hasTrigger && hasEntry
        ? (record.direction === 'CALL' ? 1 : -1) *
          (record.entryPrice - (record.triggerPrice as number)) /
          (record.triggerPrice as number) * 10_000
        : null,
      triggerVsEntryOutcomeFlip: hasTrigger && hasEntry && hasExit
        ? isWinAtEntry(record, record.triggerPrice as number) !== isWinAtEntry(record, record.entryPrice)
        : null,
    },
    factorContext: {
      sourceTimeframe: factorTimeframe,
      decisionTimeframe,
      timeframeMismatch: factorTimeframe && decisionTimeframe
        ? factorTimeframe !== decisionTimeframe
        : null,
      factorRsi,
      decisionRsi,
      rsiAbsoluteDifference: factorRsi !== null && decisionRsi !== null
        ? Math.abs(factorRsi - decisionRsi)
        : null,
    },
  };
}

function buildNewRecordDelta(
  records: ForwardSignal[],
  markets: HibtMarket[],
): {
  recordIds: string[];
  summaries: NewSettledRecordSummary[];
  summariesTruncated: number;
} {
  const ordered = [...records].sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
  const summarized = ordered.slice(-NEW_RECORD_SUMMARY_LIMIT);
  return {
    recordIds: ordered.map((record) => record.id),
    summaries: summarized.map((record) => summarizeNewSettledRecord(record, markets)),
    summariesTruncated: Math.max(0, ordered.length - summarized.length),
  };
}

function summarize(records: ForwardSignal[], markets: HibtMarket[]): Summary {
  const wins = records.filter((record) => record.result === 'WIN').length;
  const conservativeBreakEven = records.length
    ? Math.max(...records.map((record) => breakEvenFor(record, markets)))
    : 1 / (1 + DEFAULT_PAYOUT_PERCENT / 100);
  const snapshotScenarioUnitReturn = records.reduce(
    (sum, record) => sum + (record.result === 'WIN' ? payoutFor(record, markets) / 100 : -1),
    0,
  );
  return {
    n: records.length,
    wins,
    losses: records.length - wins,
    winRate: records.length ? wins / records.length : 0,
    wilsonLower: wilsonLower(wins, records.length),
    wilsonUpper: wilsonUpper(wins, records.length),
    maxLossStreak: maxLossStreak(records),
    tailLossStreak: tailLossStreak(records),
    conservativeBreakEven,
    realizedUnitReturn: snapshotScenarioUnitReturn,
  };
}

function logChoose(n: number, k: number): number {
  const effective = Math.min(k, n - k);
  let total = 0;
  for (let index = 1; index <= effective; index++) {
    total += Math.log(n - effective + index) - Math.log(index);
  }
  return total;
}

function logSumExp(values: number[]): number {
  if (!values.length) return Number.NEGATIVE_INFINITY;
  const maximum = Math.max(...values);
  return maximum + Math.log(values.reduce((sum, value) => sum + Math.exp(value - maximum), 0));
}

function oneSidedBinomialPValue(wins: number, total: number, nullProbability: number): number {
  if (total <= 0) return 1;
  const p = Math.min(1 - Number.EPSILON, Math.max(Number.EPSILON, nullProbability));
  const terms: number[] = [];
  for (let count = wins; count <= total; count++) {
    terms.push(logChoose(total, count) + count * Math.log(p) + (total - count) * Math.log1p(-p));
  }
  return clampProbability(Math.exp(logSumExp(terms)));
}

function benjaminiHochberg(pValues: number[]): number[] {
  const indexed = pValues.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
  const adjusted = new Array(pValues.length).fill(1);
  let running = 1;
  for (let rank = indexed.length; rank >= 1; rank--) {
    const item = indexed[rank - 1];
    running = Math.min(running, (item.value * indexed.length) / rank);
    adjusted[item.index] = clampProbability(running);
  }
  return adjusted;
}

function readRsi(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const rsi = Number(value);
  return Number.isFinite(rsi) && rsi >= 0 && rsi <= 100 ? rsi : null;
}

function readFactorSnapshot(
  value: unknown,
  signalTimestamp: number,
): ForwardSignal['factorSnapshot'] {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const candleTime = Number(record.candleTime);
  const sourceTimeframe = String(record.sourceTimeframe || '');
  if (
    sourceTimeframe !== '1m' ||
    !Number.isSafeInteger(candleTime) ||
    !Number.isFinite(signalTimestamp) ||
    candleTime < signalTimestamp - FACTOR_CANDLE_MAX_AGE_MS ||
    candleTime > signalTimestamp + FACTOR_CANDLE_FUTURE_TOLERANCE_MS
  ) return undefined;
  return {
    sourceTimeframe,
    candleTime,
    rsi: readRsi(record.rsi),
  };
}

function readDecisionContext(value: unknown): ForwardSignal['decisionContext'] {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const timeframe = String(record.timeframe || '');
  if (!TIMEFRAME_PATTERN.test(timeframe)) return undefined;
  return {
    timeframe,
    rsi: readRsi(record.rsi),
  };
}

function readReasons(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const reasons = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);
  return reasons.length ? reasons : undefined;
}

async function loadSignals(
  config: AuditConfig,
  checkedAtMs: number,
): Promise<{ records: ForwardSignal[]; totalRaw: number; timeframes: TimeframeSourceSnapshot[] }> {
  const raw: unknown[] = [];
  const timeframes: TimeframeSourceSnapshot[] = [];
  for (const timeframe of TIMEFRAMES) {
    let payload: { signals?: unknown[] };
    if (config.inputDir) {
      const filePath = path.join(config.inputDir, `forward-signals-${timeframe}.json`);
      payload = JSON.parse(await fs.readFile(filePath, 'utf8')) as { signals?: unknown[] };
    } else {
      const response = await fetch(`${config.apiBase}/api/stats/signals?timeframe=${timeframe}&limit=10000`);
      if (!response.ok) throw new Error(`Signal API ${timeframe} returned HTTP ${response.status}`);
      payload = await response.json() as { signals?: unknown[] };
    }
    const signals = (Array.isArray(payload.signals) ? payload.signals : [])
      .filter((value): value is Record<string, unknown> => Boolean(value && typeof value === 'object'));
    raw.push(...signals);
    const settled = signals.filter((value) => value.result === 'WIN' || value.result === 'LOSS');
    const pending = signals.filter((value) => value.result !== 'WIN' && value.result !== 'LOSS');
    const timestamps = signals.map((value) => Number(value.timestamp)).filter(Number.isFinite);
    const settledTimestamps = settled.map((value) => Number(value.timestamp)).filter(Number.isFinite);
    const overduePendingRecords = pending.filter((value) => {
      const timestamp = Number(value.timestamp);
      const explicitExpiry = Number(value.expireTime);
      const durationMinutes = Number.parseInt(String(value.duration || value.timeframe || ''), 10);
      const expectedExpiry = Number.isFinite(explicitExpiry)
        ? explicitExpiry
        : timestamp + (Number.isFinite(durationMinutes) ? durationMinutes : 0) * 60_000;
      return Number.isFinite(timestamp) && checkedAtMs > expectedExpiry + config.settlementGraceMinutes * 60_000;
    }).length;
    timeframes.push({
      timeframe,
      rawRecords: signals.length,
      settledRecords: settled.length,
      pendingRecords: pending.length,
      overduePendingRecords,
      latestRawTimestamp: timestamps.length ? new Date(Math.max(...timestamps)).toISOString() : null,
      latestSettledTimestamp: settledTimestamps.length
        ? new Date(Math.max(...settledTimestamps)).toISOString()
        : null,
    });
  }

  const records = raw
    .filter((value): value is Record<string, unknown> => Boolean(value && typeof value === 'object'))
    .filter((value) => value.result === 'WIN' || value.result === 'LOSS')
    .map((value) => ({
      ...value,
      id: String(value.id || value.tradeId || ''),
      timestamp: Number(value.timestamp),
      strikeTime: value.strikeTime === undefined ? undefined : Number(value.strikeTime),
      triggerPrice: value.triggerPrice === undefined ? undefined : Number(value.triggerPrice),
      entryPrice: Number(value.entryPrice),
      exitPrice: Number(value.exitPrice),
      expireTime: value.expireTime === undefined ? undefined : Number(value.expireTime),
      symbol: String(value.symbol || ''),
      duration: String(value.duration || value.timeframe || ''),
      direction: String(value.direction) as Direction,
      result: value.result as Result,
      session: value.session === undefined ? undefined : String(value.session),
      regime: value.regime === undefined ? undefined : String(value.regime),
      strategyId: value.strategyId === undefined ? undefined : String(value.strategyId),
      reasons: readReasons(value.reasons),
      aiApproved: value.aiApproved === true,
      aiDecisionReason: value.aiDecision && typeof value.aiDecision === 'object' &&
        typeof (value.aiDecision as Record<string, unknown>).reason === 'string'
        ? String((value.aiDecision as Record<string, unknown>).reason)
        : undefined,
      webhookPushed: value.webhookPushed === true,
      factorSnapshot: readFactorSnapshot(value.factorSnapshot, Number(value.timestamp)),
      decisionContext: readDecisionContext(value.decisionContext),
    }))
    .filter((record) => record.id && Number.isFinite(record.timestamp))
    .sort((a, b) => a.timestamp - b.timestamp);
  return { records, totalRaw: raw.length, timeframes };
}

async function loadMarkets(filePath?: string): Promise<HibtMarket[]> {
  if (!filePath) return [];
  const payload = JSON.parse(await fs.readFile(filePath, 'utf8')) as { markets?: HibtMarket[] };
  return Array.isArray(payload.markets) ? payload.markets : [];
}

async function loadShadowPlan(filePath?: string): Promise<ShadowPlan | null> {
  if (!filePath) return null;
  try {
    const plan = JSON.parse(await fs.readFile(filePath, 'utf8')) as ShadowPlan;
    const checkpointsValid = Array.isArray(plan.checkpoints) && plan.checkpoints.length > 0 &&
      plan.checkpoints.every((value, index) => Number.isInteger(value) && value > 0 &&
        (index === 0 || value > plan.checkpoints[index - 1]));
    const spendingValid = Array.isArray(plan.alphaSpending) &&
      plan.alphaSpending.length === plan.checkpoints.length &&
      plan.alphaSpending.every((value) => Number.isFinite(value) && value > 0) &&
      plan.alphaSpending.reduce((sum, value) => sum + value, 0) <= 1 + Number.EPSILON;
    const candidateIds = new Set(plan.candidates?.map((candidate) => candidate.id));
    const hashVersionValid = plan.sourceLedgerHashVersion === undefined ||
      plan.sourceLedgerHashVersion === 1 ||
      plan.sourceLedgerHashVersion === 2 ||
      plan.sourceLedgerHashVersion === 3;
    const candidatesValid = Array.isArray(plan.candidates) && plan.candidates.length > 0 &&
      candidateIds.size === plan.candidates.length &&
      plan.candidates.every((candidate) => {
        const clausesValid = Array.isArray(candidate.clauses) && candidate.clauses.length > 0 &&
          candidate.clauses.every((clause) => clause.values.length > 0);
        const policyValid = candidate.selectionPolicy !== undefined &&
          SHADOW_SELECTION_POLICIES.includes(candidate.selectionPolicy);
        return candidate.id && candidate.label && Number(clausesValid) + Number(policyValid) === 1;
      });
    if (
      plan.schemaVersion !== 1 || !plan.familyId || !Number.isFinite(Date.parse(plan.frozenAt)) ||
      !plan.sourceLedgerHash || !hashVersionValid || !checkpointsValid || !spendingValid || !candidatesValid
    ) {
      throw new Error('invalid shadow plan schema');
    }
    return plan;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`Unable to load shadow plan: ${error instanceof Error ? error.message : error}`);
  }
}

function shadowFieldValue(record: ForwardSignal, field: ShadowField): string {
  if (field === 'approvalMode') return approvalMode(record);
  const value = record[field];
  return value === undefined || value === null || value === '' ? 'UNKNOWN' : String(value);
}

function matchesShadowClause(record: ForwardSignal, clause: ShadowClause): boolean {
  const included = clause.values.includes(shadowFieldValue(record, clause.field));
  switch (clause.operator) {
    case 'equals':
    case 'in':
      return included;
    case 'not_equals':
    case 'not_in':
      return !included;
  }
}

function matchesShadowCandidate(record: ForwardSignal, candidate: ShadowCandidate): boolean {
  return candidate.clauses?.every((clause) => matchesShadowClause(record, clause)) === true;
}

function selectShadowCandidateRecords(
  records: ForwardSignal[],
  candidate: ShadowCandidate,
): ForwardSignal[] {
  switch (candidate.selectionPolicy) {
    case 'one_open_position':
      return selectOneOpenPosition(records);
    case 'daily_two_loss_cap':
      return selectDailyLossStop(records, 'cumulative', 2);
    case 'daily_two_consecutive_stop':
      return selectDailyLossStop(records, 'consecutive', 2);
    case 'two_loss_30m_cooldown':
      return selectCooldownAfterLosses(records, 2, 30);
    default:
      return records.filter((record) => matchesShadowCandidate(record, candidate));
  }
}

function evaluateShadowPlan(
  plan: ShadowPlan,
  allSettled: ForwardSignal[],
  executable: ForwardSignal[],
  markets: HibtMarket[],
  minValidationDays: number,
): ShadowEvaluation {
  const frozenAtMs = Date.parse(plan.frozenAt);
  const frozenLedger = allSettled.filter((record) => record.timestamp <= frozenAtMs);
  const sourceLedgerHashVersion = plan.sourceLedgerHashVersion || 1;
  const frozenHash = stableLedgerHash(frozenLedger, sourceLedgerHashVersion);
  if (frozenHash !== plan.sourceLedgerHash) {
    throw new Error(
      `Shadow plan ${plan.familyId} is invalid: frozen ledger hash changed ` +
      `(${plan.sourceLedgerHash} -> ${frozenHash})`,
    );
  }

  const postFreeze = executable
    .filter((record) => record.timestamp > frozenAtMs)
    .sort((a, b) => a.timestamp - b.timestamp);
  const selectedByCandidate = plan.candidates.map((candidate) =>
    selectShadowCandidateRecords(postFreeze, candidate),
  );
  const resultsByCandidate: ShadowCheckpointResult[][] = plan.candidates.map(() => []);
  const safetyMargin = plan.safetyMarginPp / 100;

  for (const [checkpointIndex, checkpoint] of plan.checkpoints.entries()) {
    const summaries = selectedByCandidate.map((records) => summarize(records.slice(0, checkpoint), markets));
    const pValues = summaries.map((summary, candidateIndex) =>
      selectedByCandidate[candidateIndex].length >= checkpoint
        ? oneSidedBinomialPValue(summary.wins, summary.n, summary.conservativeBreakEven)
        : 1,
    );
    const qValues = benjaminiHochberg(pValues);
    const alphaLimit = plan.fdrLimit * plan.alphaSpending[checkpointIndex];

    for (const [candidateIndex, records] of selectedByCandidate.entries()) {
      if (records.length < checkpoint) continue;
      const checkpointRecords = records.slice(0, checkpoint);
      const summary = summaries[candidateIndex];
      const stressed = summarize(stressedRecords(checkpointRecords, plan.stressBps), markets);
      const validationDays = distinctShanghaiDays(checkpointRecords);
      const dayOutMinWinRate = leaveOneDayOutMinWinRate(checkpointRecords, markets);
      const rejectionReasons: string[] = [];
      if (validationDays < minValidationDays) rejectionReasons.push('validation_days');
      if (summary.wilsonLower < summary.conservativeBreakEven + safetyMargin) {
        rejectionReasons.push('wilson_lower_bound');
      }
      if (dayOutMinWinRate < summary.conservativeBreakEven + safetyMargin) {
        rejectionReasons.push('leave_one_day_out');
      }
      if (qValues[candidateIndex] > alphaLimit) rejectionReasons.push('sequential_fdr');
      if (stressed.winRate < summary.conservativeBreakEven) {
        rejectionReasons.push(`${plan.stressBps}bps_stress`);
      }
      const futilityRejected =
        summary.wilsonUpper < summary.conservativeBreakEven + safetyMargin ||
        stressed.wilsonUpper < summary.conservativeBreakEven;
      resultsByCandidate[candidateIndex].push({
        checkpoint,
        alphaLimit,
        summary,
        stressWinRate: stressed.winRate,
        validationDays,
        leaveOneDayOutMinWinRate: dayOutMinWinRate,
        pValue: pValues[candidateIndex],
        qValue: qValues[candidateIndex],
        passed: rejectionReasons.length === 0,
        futilityRejected,
        rejectionReasons,
      });
    }
  }

  const candidates = plan.candidates.map((candidate, index): ShadowCandidateResult => {
    const records = selectedByCandidate[index];
    const checkpoints = resultsByCandidate[index];
    const latest = checkpoints.at(-1);
    const nextCheckpoint = plan.checkpoints.find((checkpoint) => checkpoint > records.length) ?? null;
    let status: ShadowCandidateResult['status'] = 'COLLECTING';
    if (checkpoints.some((checkpoint) => checkpoint.futilityRejected)) status = 'FUTILITY_REJECTED';
    else if (latest?.passed && latest.checkpoint === plan.checkpoints.at(-1)) status = 'QUALIFIED_SHADOW';
    else if (latest?.passed) status = 'PASSED_CHECKPOINT';
    else if (latest) status = 'CONTINUE_NO_EVIDENCE';
    return {
      id: candidate.id,
      label: candidate.label,
      rationale: candidate.rationale,
      selectedRecords: records.length,
      nextCheckpoint,
      status,
      checkpoints,
    };
  });

  return {
    familyId: plan.familyId,
    planHash: shadowPlanInputHash(plan),
    frozenAt: plan.frozenAt,
    sourceLedgerHash: plan.sourceLedgerHash,
    sourceLedgerHashVersion,
    postFreezeExecutableRecords: postFreeze.length,
    checkpoints: plan.checkpoints,
    candidates,
  };
}

function deduplicate(records: ForwardSignal[]): { unique: ForwardSignal[]; duplicateIds: string[] } {
  const seen = new Set<string>();
  const duplicateIds: string[] = [];
  const unique: ForwardSignal[] = [];
  for (const record of records) {
    if (seen.has(record.id)) {
      duplicateIds.push(record.id);
      continue;
    }
    seen.add(record.id);
    unique.push(record);
  }
  return { unique, duplicateIds };
}

function groupSummaries(
  records: ForwardSignal[],
  markets: HibtMarket[],
  accessor: (record: ForwardSignal) => string,
): Array<{ value: string; summary: Summary }> {
  const groups = new Map<string, ForwardSignal[]>();
  for (const record of records) {
    const key = accessor(record) || 'UNKNOWN';
    groups.set(key, [...(groups.get(key) || []), record]);
  }
  return [...groups.entries()]
    .map(([value, values]) => ({ value, summary: summarize(values, markets) }))
    .sort((a, b) => b.summary.n - a.summary.n || b.summary.winRate - a.summary.winRate);
}

function latencyBucket(delay: number): string {
  if (delay < 0) return '<0ms';
  if (delay < 250) return '0-249ms';
  if (delay < 500) return '250-499ms';
  if (delay < 1_000) return '500-999ms';
  if (delay < 2_000) return '1000-1999ms';
  return '>=2000ms';
}

function stressedRecords(records: ForwardSignal[], stressBps: number): ForwardSignal[] {
  return records.map((record) => ({
    ...record,
    result: directionalMarginBps(record) > stressBps ? 'WIN' : 'LOSS',
  }));
}

function candidateDefinitions(records: ForwardSignal[]) {
  const definitions: Array<{
    dimension: string;
    accessor: (record: ForwardSignal) => string;
  }> = [
    { dimension: 'duration', accessor: (record) => record.duration },
    { dimension: 'symbol', accessor: (record) => record.symbol },
    { dimension: 'session', accessor: (record) => record.session || 'UNKNOWN' },
    { dimension: 'regime', accessor: (record) => record.regime || 'UNKNOWN' },
    { dimension: 'direction', accessor: (record) => record.direction },
    { dimension: 'strategy', accessor: (record) => record.strategyId || 'UNKNOWN' },
    { dimension: 'duration+session', accessor: (record) => `${record.duration}|${record.session || 'UNKNOWN'}` },
    { dimension: 'symbol+duration', accessor: (record) => `${record.symbol}|${record.duration}` },
    { dimension: 'duration+regime', accessor: (record) => `${record.duration}|${record.regime || 'UNKNOWN'}` },
  ];
  return definitions.flatMap((definition) => {
    const values = [...new Set(records.map(definition.accessor))];
    return values.map((value) => ({
      dimension: definition.dimension,
      value,
      matches: (record: ForwardSignal) => definition.accessor(record) === value,
    }));
  });
}

function validateCandidates(
  discovery: ForwardSignal[],
  validation: ForwardSignal[],
  markets: HibtMarket[],
  config: AuditConfig,
): CandidateResult[] {
  const tested = candidateDefinitions(discovery)
    .map((candidate) => {
      const discoveryRecords = discovery.filter(candidate.matches);
      const discoverySummary = summarize(discoveryRecords, markets);
      if (
        discoverySummary.n < config.minDiscovery ||
        discoverySummary.winRate < discoverySummary.conservativeBreakEven + config.safetyMargin
      ) return null;
      const validationRecords = validation.filter(candidate.matches);
      const validationSummary = summarize(validationRecords, markets);
      const stressed = summarize(stressedRecords(validationRecords, config.gateStressBps), markets);
      return {
        dimension: candidate.dimension,
        value: candidate.value,
        discovery: discoverySummary,
        validation: validationSummary,
        stressWinRate: stressed.winRate,
        validationDays: distinctShanghaiDays(validationRecords),
        leaveOneDayOutMinWinRate: leaveOneDayOutMinWinRate(validationRecords, markets),
        pValue: oneSidedBinomialPValue(
          validationSummary.wins,
          validationSummary.n,
          validationSummary.conservativeBreakEven,
        ),
        qValue: 1,
        passed: false,
        rejectionReasons: [] as string[],
      };
    })
    .filter((candidate): candidate is CandidateResult => candidate !== null);

  const qValues = benjaminiHochberg(tested.map((candidate) => candidate.pValue));
  for (const [index, candidate] of tested.entries()) {
    candidate.qValue = qValues[index];
    if (candidate.validation.n < config.minValidation) candidate.rejectionReasons.push('validation_sample');
    if (candidate.validationDays < config.minValidationDays) {
      candidate.rejectionReasons.push('validation_days');
    }
    if (candidate.validation.wilsonLower < candidate.validation.conservativeBreakEven + config.safetyMargin) {
      candidate.rejectionReasons.push('wilson_lower_bound');
    }
    if (
      candidate.leaveOneDayOutMinWinRate <
      candidate.validation.conservativeBreakEven + config.safetyMargin
    ) {
      candidate.rejectionReasons.push('leave_one_day_out');
    }
    if (candidate.qValue > config.fdrLimit) candidate.rejectionReasons.push('fdr');
    if (candidate.stressWinRate < candidate.validation.conservativeBreakEven) {
      candidate.rejectionReasons.push(`${config.gateStressBps}bps_stress`);
    }
    candidate.passed = candidate.rejectionReasons.length === 0;
  }
  return tested.sort(
    (a, b) => Number(b.passed) - Number(a.passed) || b.validation.wilsonLower - a.validation.wilsonLower,
  );
}

function stableLedgerHash(records: ForwardSignal[], version: LedgerHashVersion = LEDGER_HASH_VERSION): string {
  const source = version === 3
    ? [...records].sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id))
    : records;
  const normalized = version === 1
    ? source.map((record) => ({
      id: record.id,
      timestamp: record.timestamp,
      entryPrice: record.entryPrice,
      exitPrice: record.exitPrice,
      result: record.result,
    }))
    : source.map((record) => ({
      id: record.id,
      timestamp: record.timestamp,
      strikeTime: record.strikeTime ?? null,
      triggerPrice: record.triggerPrice ?? null,
      entryPrice: record.entryPrice,
      exitPrice: record.exitPrice,
      expireTime: record.expireTime ?? null,
      symbol: record.symbol,
      duration: record.duration,
      direction: record.direction,
      result: record.result,
      session: record.session ?? null,
      regime: record.regime ?? null,
      strategyId: record.strategyId ?? null,
      aiApproved: record.aiApproved === true,
      aiDecisionReason: record.aiDecisionReason ?? null,
      webhookPushed: record.webhookPushed === true,
      ...(version === 3 && record.factorSnapshot ? { factorSnapshot: record.factorSnapshot } : {}),
      ...(version === 3 && record.decisionContext ? { decisionContext: record.decisionContext } : {}),
    }));
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalize(entry)]),
  );
}

function stableObjectHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

function shadowPlanInputHash(plan: ShadowPlan): string {
  return stableObjectHash({
    ...plan,
    candidates: plan.candidates
      .map((candidate) => ({
        ...candidate,
        ...(candidate.clauses ? {
          clauses: candidate.clauses
            .map((clause) => ({ ...clause, values: [...clause.values].sort() }))
            .sort((left, right) =>
              left.field.localeCompare(right.field) ||
              left.operator.localeCompare(right.operator) ||
              left.values.join('\0').localeCompare(right.values.join('\0')),
            ),
        } : {}),
      }))
      .sort((left, right) => left.id.localeCompare(right.id)),
  });
}

function buildSourceHealth(
  timeframes: TimeframeSourceSnapshot[],
  checkedAtMs: number,
  config: AuditConfig,
): AuditReport['sourceHealth'] {
  const ageMinutes = (timestamp: string | null): number | null => {
    if (!timestamp) return null;
    const parsed = Date.parse(timestamp);
    return Number.isFinite(parsed) ? Math.max(0, (checkedAtMs - parsed) / 60_000) : null;
  };
  const enriched: TimeframeSourceHealth[] = timeframes.map((item) => {
    const latestRawAgeMinutes = ageMinutes(item.latestRawTimestamp);
    const latestSettledAgeMinutes = ageMinutes(item.latestSettledTimestamp);
    const state: SourceHealthState = latestRawAgeMinutes === null
      ? 'EMPTY'
      : item.overduePendingRecords > 0 || latestRawAgeMinutes > config.signalStaleMinutes
        ? 'STALE'
        : latestRawAgeMinutes > config.signalQuietMinutes
          ? 'QUIET'
          : 'FRESH';
    return { ...item, state, latestRawAgeMinutes, latestSettledAgeMinutes };
  });
  const rawTimestamps = enriched
    .map((item) => item.latestRawTimestamp ? Date.parse(item.latestRawTimestamp) : Number.NaN)
    .filter(Number.isFinite);
  const settledTimestamps = enriched
    .map((item) => item.latestSettledTimestamp ? Date.parse(item.latestSettledTimestamp) : Number.NaN)
    .filter(Number.isFinite);
  const latestRawMs = rawTimestamps.length ? Math.max(...rawTimestamps) : null;
  const latestSettledMs = settledTimestamps.length ? Math.max(...settledTimestamps) : null;
  const latestRawAgeMinutes = latestRawMs === null ? null : Math.max(0, (checkedAtMs - latestRawMs) / 60_000);
  const latestSettledAgeMinutes = latestSettledMs === null
    ? null
    : Math.max(0, (checkedAtMs - latestSettledMs) / 60_000);
  const pendingRecords = enriched.reduce((sum, item) => sum + item.pendingRecords, 0);
  const overduePendingRecords = enriched.reduce((sum, item) => sum + item.overduePendingRecords, 0);
  const active = enriched.filter((item) => item.state !== 'EMPTY');
  const state: SourceHealthState = active.length === 0
    ? 'EMPTY'
    : active.some((item) => item.state === 'STALE')
      ? 'STALE'
      : active.some((item) => item.state === 'QUIET')
        ? 'QUIET'
        : 'FRESH';
  const stateHash = stableObjectHash({
    hashVersion: SOURCE_HEALTH_HASH_VERSION,
    state,
    timeframes: enriched.map((item) => ({
      timeframe: item.timeframe,
      state: item.state,
      rawRecords: item.rawRecords,
      settledRecords: item.settledRecords,
      pendingRecords: item.pendingRecords,
      overduePendingRecords: item.overduePendingRecords,
      latestRawTimestamp: item.latestRawTimestamp,
      latestSettledTimestamp: item.latestSettledTimestamp,
    })),
  });
  return {
    checkedAt: new Date(checkedAtMs).toISOString(),
    state,
    hashVersion: SOURCE_HEALTH_HASH_VERSION,
    stateHash,
    latestRawTimestamp: latestRawMs === null ? null : new Date(latestRawMs).toISOString(),
    latestSettledTimestamp: latestSettledMs === null ? null : new Date(latestSettledMs).toISOString(),
    latestRawAgeMinutes,
    latestSettledAgeMinutes,
    pendingRecords,
    overduePendingRecords,
    timeframes: enriched,
  };
}

function normalizedMarkets(markets: HibtMarket[]): HibtMarket[] {
  return markets
    .map((market) => ({
      symbol: market.symbol.toLowerCase(),
      periods: market.periods
        .map((period) => ({
          period: Number(period.period),
          callPayout: Number(period.callPayout),
          putPayout: Number(period.putPayout),
        }))
        .sort((a, b) => a.period - b.period),
    }))
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
}

function breakEvenFromPayout(payoutPercent: number): number {
  return 1 / (1 + payoutPercent / 100);
}

function payoutPointMap(markets: HibtMarket[]): Map<string, {
  symbol: string;
  period: number;
  direction: Direction;
  payoutPercent: number;
}> {
  const points = new Map<string, {
    symbol: string;
    period: number;
    direction: Direction;
    payoutPercent: number;
  }>();
  for (const market of normalizedMarkets(markets)) {
    for (const period of market.periods) {
      for (const direction of ['CALL', 'PUT'] as const) {
        const payoutPercent = direction === 'CALL' ? period.callPayout : period.putPayout;
        points.set(`${market.symbol}|${period.period}|${direction}`, {
          symbol: market.symbol,
          period: period.period,
          direction,
          payoutPercent: Number.isFinite(payoutPercent) ? payoutPercent : DEFAULT_PAYOUT_PERCENT,
        });
      }
    }
  }
  return points;
}

function compareMarketSnapshots(
  previous: PreviousReport['marketSnapshot'],
  currentSource: MarketSource,
  currentMarkets: HibtMarket[],
): { previousSource: MarketSource | null; sourceChanged: boolean; changes: PayoutChange[] } {
  const previousSource = previous?.source || null;
  if (!previousSource) return { previousSource: null, sourceChanged: false, changes: [] };
  const previousPoints = payoutPointMap(previous.markets || []);
  const currentPoints = payoutPointMap(currentMarkets);
  const keys = [...new Set([...previousPoints.keys(), ...currentPoints.keys()])].sort();
  const changes = keys.flatMap((key): PayoutChange[] => {
    const previousPoint = previousPoints.get(key);
    const currentPoint = currentPoints.get(key);
    const identity = currentPoint || previousPoint;
    if (!identity) return [];
    const previousPayoutPercent = previousPoint?.payoutPercent ?? DEFAULT_PAYOUT_PERCENT;
    const currentPayoutPercent = currentPoint?.payoutPercent ?? DEFAULT_PAYOUT_PERCENT;
    if (previousPayoutPercent === currentPayoutPercent) return [];
    const previousBreakEven = breakEvenFromPayout(previousPayoutPercent);
    const currentBreakEven = breakEvenFromPayout(currentPayoutPercent);
    return [{
      symbol: identity.symbol,
      period: identity.period,
      direction: identity.direction,
      previousPayoutPercent,
      currentPayoutPercent,
      payoutDeltaPp: currentPayoutPercent - previousPayoutPercent,
      previousBreakEven,
      currentBreakEven,
      breakEvenDeltaPp: (currentBreakEven - previousBreakEven) * 100,
    }];
  });
  return {
    previousSource,
    sourceChanged: previousSource !== currentSource,
    changes,
  };
}

function marketInputHash(
  source: MarketSource,
  markets: HibtMarket[],
): string {
  return stableObjectHash({ source, defaultPayoutPercent: DEFAULT_PAYOUT_PERCENT, markets });
}

function analysisConfigHash(config: AuditConfig): string {
  return stableObjectHash({
    signalSource: config.inputDir ? 'FILES' : 'API',
    apiBase: config.apiBase,
    discoveryFraction: config.discoveryFraction,
    minDiscovery: config.minDiscovery,
    minValidation: config.minValidation,
    minValidationDays: config.minValidationDays,
    safetyMargin: config.safetyMargin,
    fdrLimit: config.fdrLimit,
    gateStressBps: config.gateStressBps,
    stressBps: config.stressBps,
    signalQuietMinutes: config.signalQuietMinutes,
    signalStaleMinutes: config.signalStaleMinutes,
    settlementGraceMinutes: config.settlementGraceMinutes,
  });
}

function shadowPlansAnalysisHash(shadows: ShadowEvaluation[]): string {
  return stableObjectHash(
    shadows
      .map((shadow) => ({
        familyId: shadow.familyId,
        planHash: shadow.planHash,
        sourceLedgerHash: shadow.sourceLedgerHash,
        sourceLedgerHashVersion: shadow.sourceLedgerHashVersion,
      }))
      .sort((a, b) => a.familyId.localeCompare(b.familyId)),
  );
}

function buildFactorContext(records: ForwardSignal[]): AuditReport['execution']['factorContext'] {
  const factorSnapshotRecords = records.filter((record) => record.factorSnapshot);
  const decisionContextRecords = records.filter((record) => record.decisionContext);
  const contextPairs = records.filter((record) => record.factorSnapshot && record.decisionContext);
  const rsiPairs = contextPairs.filter((record) =>
    Number.isFinite(record.factorSnapshot!.rsi) && Number.isFinite(record.decisionContext!.rsi),
  );
  const observedTimestamps = records
    .filter((record) => record.factorSnapshot || record.decisionContext)
    .map((record) => record.timestamp)
    .filter(Number.isFinite);
  const eligibleFromMs = observedTimestamps.length ? Math.min(...observedTimestamps) : null;
  const eligible = eligibleFromMs === null
    ? []
    : records.filter((record) => record.timestamp >= eligibleFromMs);
  const eligibleFactorSnapshots = eligible.filter((record) => record.factorSnapshot);
  const eligibleDecisionContexts = eligible.filter((record) => record.decisionContext);
  const eligibleContextPairs = eligible.filter((record) => record.factorSnapshot && record.decisionContext);
  const eligibleRsiPairs = eligibleContextPairs.filter((record) =>
    Number.isFinite(record.factorSnapshot!.rsi) && Number.isFinite(record.decisionContext!.rsi),
  );
  const coverage = (count: number): number | null => eligible.length ? count / eligible.length : null;
  const factorCoverage = coverage(eligibleFactorSnapshots.length);
  const decisionCoverage = coverage(eligibleDecisionContexts.length);
  const contextPairCoverage = coverage(eligibleContextPairs.length);
  const rsiCoverage = coverage(eligibleRsiPairs.length);
  const observabilityStatus = eligible.length === 0
    ? 'UNAVAILABLE'
    : eligible.length < FACTOR_CONTEXT_MIN_RECORDS
      ? 'COLLECTING'
      : [factorCoverage, decisionCoverage, contextPairCoverage].some(
        (value) => value === null || value < FACTOR_CONTEXT_MIN_COVERAGE,
      )
        ? 'DEGRADED'
        : 'READY';
  const rsiDifferences = rsiPairs.map((record) =>
    Math.abs((record.factorSnapshot!.rsi as number) - (record.decisionContext!.rsi as number)),
  );
  return {
    totalExecutableRecords: records.length,
    factorSnapshotRecords: factorSnapshotRecords.length,
    decisionContextRecords: decisionContextRecords.length,
    pairedRecords: rsiPairs.length,
    contextPairedRecords: contextPairs.length,
    rsiComparableRecords: rsiPairs.length,
    eligibleFromTimestamp: eligibleFromMs === null ? null : new Date(eligibleFromMs).toISOString(),
    eligibleRecords: eligible.length,
    eligibleFactorSnapshotRecords: eligibleFactorSnapshots.length,
    eligibleDecisionContextRecords: eligibleDecisionContexts.length,
    eligibleContextPairedRecords: eligibleContextPairs.length,
    eligibleRsiComparableRecords: eligibleRsiPairs.length,
    coverage: {
      factorSnapshot: factorCoverage,
      decisionContext: decisionCoverage,
      contextPair: contextPairCoverage,
      rsiComparable: rsiCoverage,
    },
    missingFactorSnapshotIds: eligible.filter((record) => !record.factorSnapshot).map((record) => record.id).slice(0, 50),
    missingDecisionContextIds: eligible.filter((record) => !record.decisionContext).map((record) => record.id).slice(0, 50),
    missingContextPairIds: eligible.filter((record) => !record.factorSnapshot || !record.decisionContext).map((record) => record.id).slice(0, 50),
    observabilityStatus,
    timeframeMismatchRecords: contextPairs.filter((record) =>
      record.factorSnapshot!.sourceTimeframe !== record.decisionContext!.timeframe,
    ).length,
    rsiAbsoluteDifference: {
      p50: quantile(rsiDifferences, 0.5),
      p95: quantile(rsiDifferences, 0.95),
      max: rsiDifferences.length ? Math.max(...rsiDifferences) : null,
    },
  };
}

function collectAnalysisChangeReasons(
  previous: PreviousReport | null,
  ledgerChangeType: AuditReport['ledger']['changeType'],
  newSettledRecords: number,
  current: {
    marketHash: string;
    configHash: string;
    shadowPlansHash: string;
    sourceHealthHash: string;
  },
): AnalysisChangeReason[] {
  const reasons: AnalysisChangeReason[] = [];
  const previousAnalysis = previous?.analysis;
  const schemaMigrated =
    !previousAnalysis?.fingerprint ||
    previous?.schemaVersion !== AUDIT_SCHEMA_VERSION ||
    previousAnalysis.fingerprintVersion !== ANALYSIS_FINGERPRINT_VERSION;
  if (schemaMigrated) {
    reasons.push('ANALYSIS_SCHEMA_MIGRATION');
  }
  if (newSettledRecords > 0 || ledgerChangeType === 'NEW_RECORDS') reasons.push('LEDGER_NEW_RECORDS');
  if (ledgerChangeType === 'RECORD_CORRECTION') reasons.push('LEDGER_RECORD_CORRECTION');
  if (ledgerChangeType === 'HASH_SCHEMA_MIGRATION') reasons.push('LEDGER_HASH_SCHEMA_MIGRATION');
  if (previousAnalysis && !schemaMigrated) {
    if (previousAnalysis.marketHash && previousAnalysis.marketHash !== current.marketHash) {
      reasons.push('PAYOUT_INPUT_CHANGE');
    }
    if (
      previousAnalysis.configHashVersion === CONFIG_HASH_VERSION &&
      previousAnalysis.configHash &&
      previousAnalysis.configHash !== current.configHash
    ) {
      reasons.push('CONFIG_CHANGE');
    }
    if (previousAnalysis.shadowPlansHash && previousAnalysis.shadowPlansHash !== current.shadowPlansHash) {
      reasons.push('SHADOW_PLAN_CHANGE');
    }
    if (previousAnalysis.sourceHealthHash && previousAnalysis.sourceHealthHash !== current.sourceHealthHash) {
      reasons.push('SOURCE_HEALTH_CHANGE');
    }
  }
  return reasons;
}

async function readPreviousReport(reportDir?: string): Promise<PreviousReport | null> {
  if (!reportDir) return null;
  try {
    return JSON.parse(await fs.readFile(path.join(reportDir, 'latest.json'), 'utf8')) as PreviousReport;
  } catch {
    return null;
  }
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function percentOrDash(value: number | null): string {
  return value === null ? '--' : percent(value);
}

function minutesOrDash(value: number | null): string {
  return value === null ? '--' : `${decimal(value)}m`;
}

function markdownCell(value: string | null): string {
  return (value || '--').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
}

function decimal(value: number | null, digits = 1): string {
  return value === null || !Number.isFinite(value) ? '--' : value.toFixed(digits);
}

function shanghaiTimestamp(value: string): string {
  return new Date(Date.parse(value) + 8 * 60 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);
}

function summaryRow(label: string, value: Summary): string {
  return `| ${label} | ${value.n} | ${value.wins}/${value.losses} | ${percent(value.winRate)} | ${percent(value.wilsonLower)} | ${percent(value.conservativeBreakEven)} | ${value.maxLossStreak} | ${value.tailLossStreak} | ${value.realizedUnitReturn.toFixed(2)} |`;
}

function renderMarkdown(report: AuditReport): string {
  const lines: string[] = [
    '# CryptoPulse 前向可成交审计',
    '',
    `- 生成时间：${report.generatedAt}`,
    `- 账本哈希：v${report.ledger.hashVersion} \`${report.ledger.hash}\``,
    `- 新增结算：${report.ledger.newSettledRecords}`,
    `- 账本变化：${report.ledger.changed ? '是' : '否'}`,
    `- 变化类型：${report.ledger.changeType}`,
    `- 分析输入变化：${report.analysis.changed ? '是' : '否'}`,
    `- 分析变化原因：${report.analysis.changeReasons.join(', ') || 'UNCHANGED'}`,
    `- Payout 输入：${report.marketSnapshot.source} \`${report.marketSnapshot.hash}\``,
    '- 收益口径：当前 payout 快照情景重估（非历史已实现收益）',
    `- 信号源状态：${report.sourceHealth.state}`,
    `- 生产变更：无`,
    '',
    '## 结论',
    '',
  ];
  if (report.validation.passedCandidates === 0) {
    lines.push('本轮没有候选规则同时通过时间样本外、跨交易日稳健性、Wilson 下界、FDR 与延迟压力门槛，不应上线新过滤。');
  } else {
    lines.push(`本轮有 ${report.validation.passedCandidates} 个候选通过统计门槛，仍需用户批准后才能进入影子阶段。`);
  }
  if (report.riskFlags.length) lines.push('', ...report.riskFlags.map((flag) => `- 风险：${flag}`));

  if (report.marketSnapshot.sourceChanged || report.marketSnapshot.changes.length) {
    lines.push('', '## Payout 变化', '');
    if (report.marketSnapshot.sourceChanged) {
      lines.push(`- 来源：${report.marketSnapshot.previousSource || '--'} → ${report.marketSnapshot.source}`);
    }
    if (report.marketSnapshot.changes.length) {
      lines.push(
        '',
        '| 标的 | 周期 | 方向 | Payout | 变化 | 盈亏平衡 | 变化 |',
        '|---|---:|---|---:|---:|---:|---:|',
        ...report.marketSnapshot.changes.map((change) =>
          `| ${markdownCell(change.symbol)} | ${change.period}m | ${change.direction} | ${decimal(change.previousPayoutPercent)}% → ${decimal(change.currentPayoutPercent)}% | ${change.payoutDeltaPp >= 0 ? '+' : ''}${decimal(change.payoutDeltaPp, 2)}pp | ${percent(change.previousBreakEven)} → ${percent(change.currentBreakEven)} | ${change.breakEvenDeltaPp >= 0 ? '+' : ''}${decimal(change.breakEvenDeltaPp, 2)}pp |`,
        ),
      );
    } else {
      lines.push('', '来源发生变化，但已知市场方向的有效 payout 数值未变化。');
    }
  }

  if (report.ledger.newRecordSummaries.length) {
    lines.push(
      '',
      '## 本轮新增结算',
      '',
      '| ID | 时间 | 标的/周期/方向 | 结果 | 策略 | Webhook / 审批路径 | Watchlist | Payout | 延迟 / 不利滑点 | 触发→入场翻转 | 因子→决策周期 | RSI 绝对差 |',
      '|---|---|---|---|---|---|---|---:|---:|---|---|---:|',
      ...report.ledger.newRecordSummaries.map((record) =>
        `| ${markdownCell(record.id)} | ${record.timestamp} | ${markdownCell(`${record.symbol}/${record.duration}/${record.direction}`)} | ${record.result} | ${markdownCell(record.strategyId)} | ${record.webhookPushed ? '是' : '否'} / ${record.approvalMode} | ${record.unvalidatedWatchlist ? '是' : '否'} | ${decimal(record.payoutPercent)}% | ${decimal(record.execution.delayMs)}ms / ${decimal(record.execution.adverseEntrySlippageBps, 2)}bps | ${record.execution.triggerVsEntryOutcomeFlip === null ? '--' : record.execution.triggerVsEntryOutcomeFlip ? '是' : '否'} | ${markdownCell(`${record.factorContext.sourceTimeframe || '--'}→${record.factorContext.decisionTimeframe || '--'}`)} | ${decimal(record.factorContext.rsiAbsoluteDifference, 2)} |`,
      ),
    );
    if (report.ledger.newRecordSummariesTruncated > 0) {
      lines.push('', `仅展示最近 ${NEW_RECORD_SUMMARY_LIMIT} 笔新增摘要，另有 ${report.ledger.newRecordSummariesTruncated} 笔仅保留在 newRecordIds。`);
    }
  }

  lines.push(
    '',
    '## 统计口径',
    '',
    '| 口径 | 样本 | 胜/负 | 胜率 | 95% Wilson 下界 | 最保守盈亏平衡 | 最大连败 | 尾部连败 | 当前 payout 情景收益 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    summaryRow('全部结算', report.populations.allSettled),
    summaryRow('AI 批准标记', report.populations.aiApproved),
    summaryRow('可执行代理（Webhook 已推送）', report.populations.executableProxy),
    '',
    '## 执行一致性',
    '',
    `- 完整执行字段：${report.execution.completeRecords}；缺失：${report.execution.incompleteRecords}`,
    `- 结果重算不一致：${report.execution.resultMismatches.length}`,
    `- 触发价与实际入场价导致的胜负翻转：${report.execution.triggerVsEntryOutcomeFlips}`,
    `- 入场延迟 P50/P95/最大：${decimal(report.execution.delayMs.p50)} / ${decimal(report.execution.delayMs.p95)} / ${decimal(report.execution.delayMs.max)} ms`,
    `- 不利入场滑点 P50/P95/最大：${decimal(report.execution.adverseEntrySlippageBps.p50, 2)} / ${decimal(report.execution.adverseEntrySlippageBps.p95, 2)} / ${decimal(report.execution.adverseEntrySlippageBps.max, 2)} bps`,
    `- 因子观测状态：${report.execution.factorContext.observabilityStatus}；历史快照/AI 上下文/上下文配对/RSI 可比：${report.execution.factorContext.factorSnapshotRecords} / ${report.execution.factorContext.decisionContextRecords} / ${report.execution.factorContext.contextPairedRecords} / ${report.execution.factorContext.rsiComparableRecords}`,
    `- 升级后可观测 cohort：${report.execution.factorContext.eligibleRecords} 笔（起点 ${report.execution.factorContext.eligibleFromTimestamp || '--'}）；快照/上下文/配对/RSI 覆盖：${percentOrDash(report.execution.factorContext.coverage.factorSnapshot)} / ${percentOrDash(report.execution.factorContext.coverage.decisionContext)} / ${percentOrDash(report.execution.factorContext.coverage.contextPair)} / ${percentOrDash(report.execution.factorContext.coverage.rsiComparable)}`,
    `- 周期不一致：${report.execution.factorContext.timeframeMismatchRecords}/${report.execution.factorContext.contextPairedRecords}；RSI 绝对差 P50/P95/最大：${decimal(report.execution.factorContext.rsiAbsoluteDifference.p50, 2)} / ${decimal(report.execution.factorContext.rsiAbsoluteDifference.p95, 2)} / ${decimal(report.execution.factorContext.rsiAbsoluteDifference.max, 2)}`,
    '',
    '| 额外不利压力 | 样本 | 胜率 | Wilson 下界 | 最大连败 | 尾部连败 |',
    '|---:|---:|---:|---:|---:|---:|',
    ...report.execution.stressScenarios.map((scenario) =>
      `| ${scenario.stressBps.toFixed(1)} bps | ${scenario.summary.n} | ${percent(scenario.summary.winRate)} | ${percent(scenario.summary.wilsonLower)} | ${scenario.summary.maxLossStreak} | ${scenario.summary.tailLossStreak} |`,
    ),
    '',
    '## 数据源活性',
    '',
    `- 最近原始信号距今：${decimal(report.sourceHealth.latestRawAgeMinutes)} 分钟`,
    `- 最近结算信号距今：${decimal(report.sourceHealth.latestSettledAgeMinutes)} 分钟`,
    `- 待结算：${report.sourceHealth.pendingRecords}；逾期待结算：${report.sourceHealth.overduePendingRecords}`,
    '',
    '| 周期 | 状态 | 原始 | 已结算 | 待结算 | 逾期 | 最近原始距今 | 最近原始 | 最近结算 |',
    '|---|---|---:|---:|---:|---:|---:|---|---|',
    ...report.sourceHealth.timeframes.map((item) =>
      `| ${item.timeframe} | ${item.state} | ${item.rawRecords} | ${item.settledRecords} | ${item.pendingRecords} | ${item.overduePendingRecords} | ${minutesOrDash(item.latestRawAgeMinutes)} | ${item.latestRawTimestamp || '--'} | ${item.latestSettledTimestamp || '--'} |`,
    ),
    '',
    '## AI 审批质量',
    '',
    `- 真正经过 AI 判断：${report.approvalQuality.explicitAi}/${report.approvalQuality.totalExecutable}`,
    `- 自动批准：${report.approvalQuality.automaticApproved}/${report.approvalQuality.totalExecutable}`,
    `- 自动批准拆分：AI 错误 ${report.approvalQuality.decisionErrorAutoApproved}；无专属指令 ${report.approvalQuality.noInstructionAutoApproved}；AI 关闭 ${report.approvalQuality.aiDisabledAutoApproved}；其他/缺失原因 ${report.approvalQuality.otherAutoApproved + report.approvalQuality.missingReasonAutoApproved}`,
    '',
    '| 审批路径 | 样本 | 胜率 | Wilson 下界 | 最大连败 | 尾部连败 |',
    '|---|---:|---:|---:|---:|---:|',
    `| 真正 AI 判断 | ${report.approvalQuality.explicitAiSummary.n} | ${percent(report.approvalQuality.explicitAiSummary.winRate)} | ${percent(report.approvalQuality.explicitAiSummary.wilsonLower)} | ${report.approvalQuality.explicitAiSummary.maxLossStreak} | ${report.approvalQuality.explicitAiSummary.tailLossStreak} |`,
    `| 自动批准 | ${report.approvalQuality.automaticApprovedSummary.n} | ${percent(report.approvalQuality.automaticApprovedSummary.winRate)} | ${percent(report.approvalQuality.automaticApprovedSummary.wilsonLower)} | ${report.approvalQuality.automaticApprovedSummary.maxLossStreak} | ${report.approvalQuality.automaticApprovedSummary.tailLossStreak} |`,
    `| AI 错误后自动批准 | ${report.approvalQuality.decisionErrorAutoApprovedSummary.n} | ${percent(report.approvalQuality.decisionErrorAutoApprovedSummary.winRate)} | ${percent(report.approvalQuality.decisionErrorAutoApprovedSummary.wilsonLower)} | ${report.approvalQuality.decisionErrorAutoApprovedSummary.maxLossStreak} | ${report.approvalQuality.decisionErrorAutoApprovedSummary.tailLossStreak} |`,
    `| 无专属指令自动批准 | ${report.approvalQuality.noInstructionAutoApprovedSummary.n} | ${percent(report.approvalQuality.noInstructionAutoApprovedSummary.winRate)} | ${percent(report.approvalQuality.noInstructionAutoApprovedSummary.wilsonLower)} | ${report.approvalQuality.noInstructionAutoApprovedSummary.maxLossStreak} | ${report.approvalQuality.noInstructionAutoApprovedSummary.tailLossStreak} |`,
    '',
    '## 策略验证生命周期',
    '',
    `- 明确标注为未验证 watchlist 且已执行：${report.strategyValidationQuality.unvalidatedWatchlistRecords}/${report.strategyValidationQuality.totalExecutable}`,
    `- 涉及策略：${report.strategyValidationQuality.unvalidatedWatchlistStrategyIds.join(', ') || '--'}`,
    `- 分类口径：${report.strategyValidationQuality.classification}（仅识别 reasons 中的“观察名单 / 未过 FDR / 勿上钱”明确文本）`,
    '',
    '| 生命周期口径 | 样本 | 胜率 | Wilson 下界 | 最大连败 | 尾部连败 | 当前 payout 情景收益 |',
    '|---|---:|---:|---:|---:|---:|---:|',
    `| 明确标注未验证 watchlist | ${report.strategyValidationQuality.unvalidatedWatchlistSummary.n} | ${percent(report.strategyValidationQuality.unvalidatedWatchlistSummary.winRate)} | ${percent(report.strategyValidationQuality.unvalidatedWatchlistSummary.wilsonLower)} | ${report.strategyValidationQuality.unvalidatedWatchlistSummary.maxLossStreak} | ${report.strategyValidationQuality.unvalidatedWatchlistSummary.tailLossStreak} | ${report.strategyValidationQuality.unvalidatedWatchlistSummary.realizedUnitReturn.toFixed(2)} |`,
    `| 其他可执行代理 | ${report.strategyValidationQuality.otherSummary.n} | ${percent(report.strategyValidationQuality.otherSummary.winRate)} | ${percent(report.strategyValidationQuality.otherSummary.wilsonLower)} | ${report.strategyValidationQuality.otherSummary.maxLossStreak} | ${report.strategyValidationQuality.otherSummary.tailLossStreak} | ${report.strategyValidationQuality.otherSummary.realizedUnitReturn.toFixed(2)} |`,
    '',
    '## 连败与组合风险',
    '',
    `最大连败共有 ${report.riskAnalysis.maxLossStreakOccurrences.length} 段；当前可执行尾部连败 ${report.populations.executableProxy.tailLossStreak}；时间均按北京时间展示。`,
    `可执行样本覆盖 ${report.riskAnalysis.dependence.distinctShanghaiDays} 个交易日；滚动 60 分钟最多 ${report.riskAnalysis.dependence.maxSignalsInRollingHour} 笔信号、${report.riskAnalysis.dependence.maxLossesInRollingHour} 笔亏损；最大同时未结算 ${report.riskAnalysis.dependence.maxConcurrentPositions} 笔。`,
    `亏损最多的交易日为 ${report.riskAnalysis.dependence.topLossDay || '--'}，占全部亏损 ${percent(report.riskAnalysis.dependence.topLossDayShare)}（${report.riskAnalysis.dependence.topLossDayLosses} 笔）。`,
    '',
    '| 段 | 长度 | 开始 | 结束 | 跨度 | 品种 | 周期 | 时段 | 市场状态 |',
    '|---:|---:|---|---|---:|---|---|---|---|',
    ...report.riskAnalysis.maxLossStreakOccurrences.map((incident, index) =>
      `| ${index + 1} | ${incident.length} | ${shanghaiTimestamp(incident.startTimestamp)} | ${shanghaiTimestamp(incident.endTimestamp)} | ${incident.durationMinutes.toFixed(1)}m | ${incident.symbols.join('/')} | ${incident.durations.join('/')} | ${incident.sessions.join('/')} | ${incident.regimes.join('/')} |`,
    ),
    '',
    '以下组合风控结果是同账本反事实回放，只用于预注册下一轮影子方案，不代表样本外通过。',
    '',
    '| 风控场景 | 保留 | 跳过胜/负 | 胜率 | Wilson 下界 | 最大连败 | 尾部连败 | 当前 payout 情景收益 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|',
    ...report.riskAnalysis.portfolioControlScenarios.map((scenario) =>
      `| ${scenario.label} | ${scenario.selectedRecords} | ${scenario.skippedWins}/${scenario.skippedLosses} | ${percent(scenario.summary.winRate)} | ${percent(scenario.summary.wilsonLower)} | ${scenario.summary.maxLossStreak} | ${scenario.summary.tailLossStreak} | ${scenario.summary.realizedUnitReturn.toFixed(2)} |`,
    ),
    '',
    '## 关键分组（可执行代理）',
    '',
  );
  for (const dimension of ['duration', 'symbol', 'session', 'regime']) {
    lines.push(`### ${dimension}`, '', '| 值 | 样本 | 胜率 | Wilson 下界 | 盈亏平衡 | 最大连败 | 尾部连败 |', '|---|---:|---:|---:|---:|---:|---:|');
    for (const group of report.groups[dimension] || []) {
      lines.push(`| ${group.value} | ${group.summary.n} | ${percent(group.summary.winRate)} | ${percent(group.summary.wilsonLower)} | ${percent(group.summary.conservativeBreakEven)} | ${group.summary.maxLossStreak} | ${group.summary.tailLossStreak} |`);
    }
    lines.push('');
  }

  lines.push(
    '## 严格时间样本外候选',
    '',
    `发现集 ${report.validation.discoveryRecords} 笔，验证集 ${report.validation.validationRecords} 笔，测试 ${report.validation.testedCandidates} 个候选，通过 ${report.validation.passedCandidates} 个。`,
    '',
    '| 候选 | 发现 n/胜率 | 验证 n/胜率 | 验证天数 | 删一日最低 | 验证 Wilson | q 值 | 压力胜率 | 结果 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---|',
    ...report.validation.candidates.slice(0, 20).map((candidate) =>
      `| ${candidate.dimension}=${candidate.value} | ${candidate.discovery.n}/${percent(candidate.discovery.winRate)} | ${candidate.validation.n}/${percent(candidate.validation.winRate)} | ${candidate.validationDays} | ${percent(candidate.leaveOneDayOutMinWinRate)} | ${percent(candidate.validation.wilsonLower)} | ${candidate.qValue.toFixed(3)} | ${percent(candidate.stressWinRate)} | ${candidate.passed ? '通过' : `淘汰：${candidate.rejectionReasons.join(', ')}`} |`,
    ),
    '',
  );

  if (report.shadows.length) {
    lines.push('## 冻结前向影子实验', '');
    for (const shadow of report.shadows) {
      lines.push(
        `### ${shadow.familyId}`,
        '',
        `- 冻结时间：${shadow.frozenAt}`,
        `- 冻结账本哈希版本：v${shadow.sourceLedgerHashVersion}`,
        `- 计划哈希：\`${shadow.planHash}\``,
        `- 冻结后可执行记录：${shadow.postFreezeExecutableRecords}`,
        `- 预设检查点：${shadow.checkpoints.join(' / ')}`,
        '',
        '| 候选 | 冻结后样本 | 下一检查点 | 状态 | 最新检查点 |',
        '|---|---:|---:|---|---|',
        ...shadow.candidates.map((candidate) => {
          const latest = candidate.checkpoints.at(-1);
          const checkpoint = latest
            ? `${latest.checkpoint}: WR ${percent(latest.summary.winRate)}, ${latest.validationDays} 日, LODO ${percent(latest.leaveOneDayOutMinWinRate)}, q ${latest.qValue.toFixed(3)}, ${latest.passed ? '通过' : '未通过'}`
            : '未到检查点';
          return `| ${candidate.label} | ${candidate.selectedRecords} | ${candidate.nextCheckpoint ?? '完成'} | ${candidate.status} | ${checkpoint} |`;
        }),
        '',
      );
    }
    lines.push('影子状态不会自动改变生产配置；最终检查点通过后仍需用户明确批准。', '');
  }

  lines.push(
    '## 限制',
    '',
    ...report.limitations.map((limitation) => `- ${limitation}`),
    '',
  );
  return `${lines.join('\n')}\n`;
}

function roundId(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

async function writeReports(report: AuditReport, reportDir: string): Promise<void> {
  await fs.mkdir(reportDir, { recursive: true });
  const id = roundId(new Date(report.generatedAt));
  const json = `${JSON.stringify(report, null, 2)}\n`;
  const markdown = renderMarkdown(report);
  await Promise.all([
    fs.writeFile(path.join(reportDir, `round-${id}.json`), json, 'utf8'),
    fs.writeFile(path.join(reportDir, `round-${id}.md`), markdown, 'utf8'),
    fs.writeFile(path.join(reportDir, 'latest.json'), json, 'utf8'),
    fs.writeFile(path.join(reportDir, 'latest.md'), markdown, 'utf8'),
  ]);
}

async function writeLastRun(report: AuditReport, reportDir: string): Promise<void> {
  await fs.mkdir(reportDir, { recursive: true });
  const json = `${JSON.stringify(report, null, 2)}\n`;
  const markdown = renderMarkdown(report);
  await Promise.all([
    fs.writeFile(path.join(reportDir, 'last-run.json'), json, 'utf8'),
    fs.writeFile(path.join(reportDir, 'last-run.md'), markdown, 'utf8'),
  ]);
}

async function buildReport(config: AuditConfig): Promise<AuditReport> {
  const checkedAtMs = Date.now();
  const shadowPlanPaths = [...new Set(
    [config.shadowPlanFile, ...config.shadowPlanFiles]
      .filter((value): value is string => Boolean(value)),
  )];
  const [{ records, totalRaw, timeframes }, loadedMarkets, previous, shadowPlans] = await Promise.all([
    loadSignals(config, checkedAtMs),
    loadMarkets(config.hibtStatusFile),
    readPreviousReport(config.reportDir),
    Promise.all(shadowPlanPaths.map((filePath) => loadShadowPlan(filePath))),
  ]);
  const markets = normalizedMarkets(loadedMarkets);
  const { unique, duplicateIds } = deduplicate(records);
  const allSettled = unique;
  const aiApproved = unique.filter((record) => record.aiApproved === true);
  const executable = unique.filter((record) => record.aiApproved === true && record.webhookPushed === true);
  const complete = executable.filter((record) =>
    [record.triggerPrice, record.entryPrice, record.exitPrice, record.strikeTime].every(Number.isFinite),
  );
  const resultMismatches = executable
    .filter((record) => isWinAtEntry(record, record.entryPrice) !== (record.result === 'WIN'))
    .map((record) => record.id);
  const triggerVsEntryOutcomeFlips = complete.filter((record) =>
    isWinAtEntry(record, record.triggerPrice as number) !== isWinAtEntry(record, record.entryPrice),
  ).length;
  const delays = complete.map((record) => (record.strikeTime as number) - record.timestamp);
  const adverseSlippage = complete.map((record) => {
    const direction = record.direction === 'CALL' ? 1 : -1;
    return direction * (record.entryPrice - (record.triggerPrice as number)) / (record.triggerPrice as number) * 10_000;
  });

  const latencyGroups = new Map<string, ForwardSignal[]>();
  for (const record of complete) {
    const bucket = latencyBucket((record.strikeTime as number) - record.timestamp);
    latencyGroups.set(bucket, [...(latencyGroups.get(bucket) || []), record]);
  }

  const sortedExecutable = [...executable].sort((a, b) => a.timestamp - b.timestamp);
  const splitIndex = sortedExecutable.length
    ? Math.min(sortedExecutable.length - 1, Math.max(1, Math.floor(sortedExecutable.length * config.discoveryFraction)))
    : 0;
  const discovery = sortedExecutable.slice(0, splitIndex);
  const validation = sortedExecutable.slice(splitIndex);
  const candidates = validateCandidates(discovery, validation, markets, config);
  const hash = stableLedgerHash(allSettled, LEDGER_HASH_VERSION);
  const shadows = shadowPlans
    .filter((plan): plan is ShadowPlan => plan !== null)
    .map((plan) => evaluateShadowPlan(plan, allSettled, executable, markets, config.minValidationDays));
  const shadow = shadows[0] || null;
  const previousIds = new Set(previous?.ledger?.recordIds || []);
  const newRecords = previous
    ? allSettled.filter((record) => !previousIds.has(record.id))
    : allSettled;
  const newRecordDelta = buildNewRecordDelta(newRecords, markets);
  const newSettledRecords = newRecords.length;
  const previousHashVersion = previous?.ledger?.hashVersion || null;
  const changed = previous?.ledger?.hash !== hash || previousHashVersion !== LEDGER_HASH_VERSION;
  const changeType: AuditReport['ledger']['changeType'] = !previous
    ? 'INITIAL'
    : previousHashVersion !== LEDGER_HASH_VERSION
      ? 'HASH_SCHEMA_MIGRATION'
      : newSettledRecords > 0
        ? 'NEW_RECORDS'
        : previous.ledger?.hash !== hash
          ? 'RECORD_CORRECTION'
          : 'UNCHANGED';
  const marketSource: MarketSource = config.hibtStatusFile
    ? 'HIBT_STATUS_FILE'
    : 'DEFAULT_80';
  const marketHash = marketInputHash(marketSource, markets);
  const marketComparison = compareMarketSnapshots(previous?.marketSnapshot, marketSource, markets);
  const configHash = analysisConfigHash(config);
  const shadowPlansHash = shadowPlansAnalysisHash(shadows);
  const sourceHealth = buildSourceHealth(timeframes, checkedAtMs, config);
  const fingerprint = stableObjectHash({
    fingerprintVersion: ANALYSIS_FINGERPRINT_VERSION,
    auditSchemaVersion: AUDIT_SCHEMA_VERSION,
    sourceHealthHashVersion: SOURCE_HEALTH_HASH_VERSION,
    ledgerHashVersion: LEDGER_HASH_VERSION,
    ledgerHash: hash,
    marketHash,
    configHash,
    shadowPlansHash,
    sourceHealthHash: sourceHealth.stateHash,
  });
  const previousFingerprint = previous?.analysis?.fingerprint || null;
  const analysisChanged =
    previous?.analysis?.fingerprintVersion !== ANALYSIS_FINGERPRINT_VERSION ||
    previousFingerprint !== fingerprint;
  const analysisChangeReasons = collectAnalysisChangeReasons(previous, changeType, newSettledRecords, {
    marketHash,
    configHash,
    shadowPlansHash,
    sourceHealthHash: sourceHealth.stateHash,
  });

  const populations = {
    allSettled: summarize(allSettled, markets),
    aiApproved: summarize(aiApproved, markets),
    executableProxy: summarize(executable, markets),
  };
  const stressScenarios = config.stressBps.map((stressBps) => ({
    stressBps,
    summary: summarize(stressedRecords(executable, stressBps), markets),
  }));
  const approval = approvalQuality(executable, markets);
  const strategyValidation = strategyValidationQuality(executable, markets);
  const factorContext = buildFactorContext(executable);
  const streakIncidents = maxLossStreakOccurrences(executable);
  const controlScenarios = portfolioControlScenarios(executable, markets);
  const dependence = dependenceDiagnostics(executable);
  const duration5m = executable.filter((record) => record.duration === '5m');
  const riskFlags: string[] = [];
  const duration5mSummary = summarize(duration5m, markets);
  if (duration5m.length && duration5mSummary.winRate <= duration5mSummary.conservativeBreakEven) {
    riskFlags.push(`5m 可执行代理胜率 ${percent(duration5mSummary.winRate)} 不高于最保守盈亏平衡 ${percent(duration5mSummary.conservativeBreakEven)}，候选措施为暂停 5m 推送，需用户批准。`);
  }
  if (duration5mSummary.tailLossStreak >= 3) {
    riskFlags.push(
      `5m 当前尾部连续 ${duration5mSummary.tailLossStreak} 笔亏损（历史最大 ${duration5mSummary.maxLossStreak}），` +
      '风险仍在延续而非仅为历史事件；任何生产止损或暂停均需用户批准。',
    );
  }
  if (approval.automaticApproved > 0) {
    riskFlags.push(
      `可执行代理 ${approval.automaticApproved}/${approval.totalExecutable} 笔为自动批准，` +
      `其中 ${approval.decisionErrorAutoApproved} 笔在 AI 调用错误后 fail-open；当前 AI 批准字段不是有效风控门槛。`,
    );
  }
  if (strategyValidation.unvalidatedWatchlistRecords > 0) {
    riskFlags.push(
      `可执行代理 ${strategyValidation.unvalidatedWatchlistRecords}/${strategyValidation.totalExecutable} 笔的 reasons 明确标注“观察名单 / 未过 FDR / 勿上钱”却仍已推送，` +
      '说明策略生命周期未隔离；阻断未验证策略进入生产需用户批准。',
    );
  }
  if (populations.executableProxy.maxLossStreak >= 3) {
    riskFlags.push(
      `可执行代理出现 ${streakIncidents.length} 段长度为 ${populations.executableProxy.maxLossStreak} 的最大连败，` +
      `真实下单前应验证组合限仓与两败停手，需用户批准后才能改变生产规则。`,
    );
  }
  if (dependence.maxLossesInRollingHour >= 3) {
    riskFlags.push(
      `任意滚动 60 分钟内最多出现 ${dependence.maxLossesInRollingHour} 笔亏损，` +
      `信号存在明显时间聚集；候选必须通过跨交易日与删一日稳健性门槛。`,
    );
  }
  if (sourceHealth.state === 'STALE') {
    const staleTimeframes = sourceHealth.timeframes
      .filter((item) => item.state === 'STALE')
      .map((item) => `${item.timeframe}(${decimal(item.latestRawAgeMinutes)}m)`)
      .join(', ');
    riskFlags.push(
      `信号源存在分周期断流：${staleTimeframes || '未知周期'}；` +
      `逾期待结算 ${sourceHealth.overduePendingRecords} 笔；应先恢复采集完整性再评价胜率。`,
    );
  }
  const emptyTimeframes = sourceHealth.timeframes.filter((item) => item.state === 'EMPTY');
  if (emptyTimeframes.length > 0) {
    riskFlags.push(
      `${emptyTimeframes.map((item) => item.timeframe).join(', ')} 周期尚无原始记录，不能评价对应周期的胜率或数据新鲜度。`,
    );
  }
  if (factorContext.observabilityStatus !== 'READY') {
    riskFlags.push(
      `因子上下文观测状态为 ${factorContext.observabilityStatus}，升级后仅 ${factorContext.eligibleRecords} 笔；` +
      `在至少 ${FACTOR_CONTEXT_MIN_RECORDS} 笔且上下文覆盖达到 ${percent(FACTOR_CONTEXT_MIN_COVERAGE)} 前，不得把“未发现差异”解释为一致。`,
    );
  }
  if (factorContext.timeframeMismatchRecords > 0) {
    riskFlags.push(
      `${factorContext.timeframeMismatchRecords}/${factorContext.contextPairedRecords} 笔上下文配对的策略因子与 AI 决策使用不同周期，` +
      `AI 复盘不能直接证明触发因子是否满足。`,
    );
  }
  const gateStress = stressScenarios.find((scenario) => scenario.stressBps === config.gateStressBps);
  if (gateStress && gateStress.summary.winRate <= gateStress.summary.conservativeBreakEven) {
    riskFlags.push(`${config.gateStressBps} bps 额外不利压力后胜率 ${percent(gateStress.summary.winRate)} 不高于盈亏平衡，禁止宣称已具备真实可成交优势。`);
  }

  return {
    schemaVersion: AUDIT_SCHEMA_VERSION,
    generatedAt: new Date(checkedAtMs).toISOString(),
    config: {
      apiBase: config.apiBase,
      discoveryFraction: config.discoveryFraction,
      minDiscovery: config.minDiscovery,
      minValidation: config.minValidation,
      minValidationDays: config.minValidationDays,
      safetyMargin: config.safetyMargin,
      fdrLimit: config.fdrLimit,
      gateStressBps: config.gateStressBps,
      stressBps: config.stressBps,
      signalQuietMinutes: config.signalQuietMinutes,
      signalStaleMinutes: config.signalStaleMinutes,
      settlementGraceMinutes: config.settlementGraceMinutes,
    },
    ledger: {
      source: config.inputDir ? `files:${config.inputDir}` : config.apiBase,
      hash,
      hashVersion: LEDGER_HASH_VERSION,
      recordIds: allSettled.map((record) => record.id),
      totalRaw,
      settledUnique: allSettled.length,
      duplicateIds,
      firstTimestamp: allSettled.length ? new Date(allSettled[0].timestamp).toISOString() : null,
      lastTimestamp: allSettled.length ? new Date(allSettled.at(-1)!.timestamp).toISOString() : null,
      previousHash: previous?.ledger?.hash || null,
      previousHashVersion,
      changed,
      changeType,
      newSettledRecords,
      newRecordIds: newRecordDelta.recordIds,
      newRecordSummaries: newRecordDelta.summaries,
      newRecordSummariesTruncated: newRecordDelta.summariesTruncated,
    },
    analysis: {
      fingerprint,
      fingerprintVersion: ANALYSIS_FINGERPRINT_VERSION,
      configHashVersion: CONFIG_HASH_VERSION,
      sourceHealthHashVersion: SOURCE_HEALTH_HASH_VERSION,
      previousFingerprint,
      changed: analysisChanged,
      changeReasons: analysisChangeReasons,
      marketHash,
      configHash,
      shadowPlansHash,
      sourceHealthHash: sourceHealth.stateHash,
    },
    marketSnapshot: {
      source: marketSource,
      previousSource: marketComparison.previousSource,
      sourceChanged: marketComparison.sourceChanged,
      hash: marketHash,
      markets,
      changes: marketComparison.changes,
      returnBasis: 'CURRENT_PAYOUT_SNAPSHOT_SCENARIO',
    },
    sourceHealth,
    populations,
    execution: {
      completeRecords: complete.length,
      incompleteRecords: executable.length - complete.length,
      resultMismatches,
      triggerVsEntryOutcomeFlips,
      delayMs: {
        p50: quantile(delays, 0.5),
        p90: quantile(delays, 0.9),
        p95: quantile(delays, 0.95),
        max: delays.length ? Math.max(...delays) : null,
      },
      adverseEntrySlippageBps: {
        p50: quantile(adverseSlippage, 0.5),
        p90: quantile(adverseSlippage, 0.9),
        p95: quantile(adverseSlippage, 0.95),
        max: adverseSlippage.length ? Math.max(...adverseSlippage) : null,
      },
      latencyBuckets: [...latencyGroups.entries()].map(([bucket, bucketRecords]) => ({
        bucket,
        summary: summarize(bucketRecords, markets),
      })),
      boundaryShare: [0.5, 1, 1.5, 2, 3].map((thresholdBps) => {
        const count = executable.filter((record) => Math.abs(directionalMarginBps(record)) <= thresholdBps).length;
        return { thresholdBps, count, share: executable.length ? count / executable.length : 0 };
      }),
      stressScenarios,
      factorContext,
    },
    approvalQuality: approval,
    strategyValidationQuality: strategyValidation,
    riskAnalysis: {
      maxLossStreakOccurrences: streakIncidents,
      portfolioControlScenarios: controlScenarios,
      dependence,
    },
    groups: {
      duration: groupSummaries(executable, markets, (record) => record.duration),
      symbol: groupSummaries(executable, markets, (record) => record.symbol),
      session: groupSummaries(executable, markets, (record) => record.session || 'UNKNOWN'),
      regime: groupSummaries(executable, markets, (record) => record.regime || 'UNKNOWN'),
      direction: groupSummaries(executable, markets, (record) => record.direction),
      strategy: groupSummaries(executable, markets, (record) => record.strategyId || 'UNKNOWN'),
    },
    validation: {
      splitTimestamp: validation.length ? new Date(validation[0].timestamp).toISOString() : null,
      discoveryRecords: discovery.length,
      validationRecords: validation.length,
      testedCandidates: candidates.length,
      passedCandidates: candidates.filter((candidate) => candidate.passed).length,
      candidates,
    },
    shadow,
    shadows,
    riskFlags,
    limitations: [
      'webhookPushed=true 只是可执行代理，不等于 HIBT 实际成交；尚无 HIBT 开仓价、结算价和订单状态账本。',
      'realizedUnitReturn 为兼容字段名，实际表示把当前 HIBT payout 快照应用到全部历史记录后的情景单位收益；没有逐笔历史 payout，不能解释为已实现收益。',
      '额外 bps 压力是保守敏感性场景，不是已经观测到的 HIBT 基差。',
      `${executable.length - complete.length} 笔可执行代理记录缺少触发价或采样时间，不能进入延迟统计。`,
      '组合风控场景使用同一历史账本做结算时点感知的反事实回放，可能过拟合，只能用于预注册新的前向影子实验。',
      'AI 审批质量按 aiDecision.reason 分类；自动批准和错误后 fail-open 不能视为真正的模型审核。',
      '未验证 watchlist 暴露仅按 reasons 中的明确文本做启发式分类；“其他可执行代理”不等于已经通过统计验证，缺少标记的 watchlist 也可能未被识别。',
      '删一交易日最低胜率是对时间聚集的保守敏感性门槛，不是正式的聚类置信区间；样本继续扩大后仍应做区块自助法复核。',
      '报告账本使用 v3 完整分析字段哈希；v2 语义保持不变，已冻结计划继续按各自记录的旧哈希版本校验。哈希迁移与新增记录分别报告。',
      '版本化报告按账本、payout 输入、审计配置和影子计划的联合分析指纹触发；last-run 始终表示当前轮状态。',
      `信号源按周期判断：任一非空周期超过 ${config.signalQuietMinutes} 分钟会使总体至少为 QUIET，超过 ${config.signalStaleMinutes} 分钟或出现逾期待结算会标记 STALE；空周期单独报告。`,
      '结构化因子快照和 AI 决策上下文只从本次观测升级后的新信号开始采集，旧记录不能回填实际触发时 RSI。',
      '当前样本量仍小，候选必须继续前向影子收集，不能用同一账本反复调参后上线。',
      shadows.length
        ? `影子候选族已分别冻结于 ${shadows.map((item) => item.frozenAt).join(' / ')}，只允许在预设检查点读取各自冻结后的新记录。`
        : '尚未加载冻结影子计划，本轮只有一次性时间切分验证。',
    ],
    productionChanges: [],
  };
}

async function selfTest(): Promise<void> {
  assert(Math.abs(wilsonLower(50, 100) - 0.4038) < 0.001);
  assert(Math.abs(oneSidedBinomialPValue(3, 3, 0.5) - 0.125) < 1e-12);
  assert.deepEqual(benjaminiHochberg([0.01, 0.04, 0.03]), [0.03, 0.04, 0.04]);
  const records = ['LOSS', 'LOSS', 'WIN', 'LOSS', 'LOSS', 'LOSS'].map((result, index) => ({
    id: String(index), timestamp: index, result,
  })) as ForwardSignal[];
  assert.equal(maxLossStreak(records), 3);
  assert.equal(tailLossStreak(records), 3);
  assert.equal(tailLossStreak([...records, { ...records[0], id: '6', timestamp: 6, result: 'WIN' }]), 0);
  assert.equal(tailLossStreak([records[5], records[4], records[3]]), 3);
  assert.equal(maxLossStreakOccurrences(records).length, 1);
  const hashRecord = {
    id: 'hash',
    timestamp: 1,
    entryPrice: 100,
    exitPrice: 101,
    symbol: 'BTCUSDT',
    duration: '5m',
    direction: 'CALL',
    result: 'WIN',
    webhookPushed: false,
  } as ForwardSignal;
  assert.equal(
    stableLedgerHash([hashRecord], 1),
    stableLedgerHash([{ ...hashRecord, webhookPushed: true }], 1),
  );
  assert.notEqual(
    stableLedgerHash([hashRecord], 2),
    stableLedgerHash([{ ...hashRecord, webhookPushed: true }], 2),
  );
  assert.equal(
    stableLedgerHash([hashRecord], 2),
    '622fde6368f977dc3f41284f37d5b972e50acd29bbc17a350d8b63b552b72228',
  );
  assert.equal(
    stableLedgerHash([hashRecord], 2),
    stableLedgerHash([{
      ...hashRecord,
      factorSnapshot: { sourceTimeframe: '1m', candleTime: 1, rsi: 24 },
    }], 2),
  );
  assert.notEqual(
    stableLedgerHash([hashRecord], 3),
    stableLedgerHash([{
      ...hashRecord,
      factorSnapshot: { sourceTimeframe: '1m', candleTime: 1, rsi: 24 },
    }], 3),
  );
  assert.equal(
    stableLedgerHash([hashRecord, { ...hashRecord, id: 'a' }], 3),
    stableLedgerHash([{ ...hashRecord, id: 'a' }, hashRecord], 3),
  );
  const signalTimestamp = 1_700_000_000_000;
  const candleTime = signalTimestamp - 60_000;
  assert.deepEqual(readFactorSnapshot({ sourceTimeframe: '1m', candleTime, rsi: 24 }, signalTimestamp), {
    sourceTimeframe: '1m', candleTime, rsi: 24,
  });
  assert.equal(readFactorSnapshot({ sourceTimeframe: '1m', candleTime: 1, rsi: 24 }, signalTimestamp), undefined);
  assert.equal(readFactorSnapshot({ sourceTimeframe: '5m', candleTime, rsi: 24 }, signalTimestamp), undefined);
  assert.equal(readFactorSnapshot({ sourceTimeframe: '1m', candleTime: signalTimestamp + 600_000, rsi: 24 }, signalTimestamp), undefined);
  assert.deepEqual(readFactorSnapshot({ sourceTimeframe: '1m', candleTime, rsi: 101 }, signalTimestamp), {
    sourceTimeframe: '1m', candleTime, rsi: null,
  });
  assert.deepEqual(readDecisionContext({ timeframe: '10m', rsi: 30 }), { timeframe: '10m', rsi: 30 });
  assert.deepEqual(readDecisionContext({ timeframe: '10m', rsi: -1 }), { timeframe: '10m', rsi: null });
  assert.equal(readDecisionContext({ timeframe: 'invalid', rsi: 30 }), undefined);
  const contextAudit = buildFactorContext([
    {
      ...hashRecord,
      id: 'context-1',
      timestamp: signalTimestamp,
      factorSnapshot: { sourceTimeframe: '1m', candleTime, rsi: null },
      decisionContext: { timeframe: '10m', rsi: 30 },
    },
    { ...hashRecord, id: 'context-2', timestamp: signalTimestamp + 1 },
  ]);
  assert.equal(contextAudit.contextPairedRecords, 1);
  assert.equal(contextAudit.rsiComparableRecords, 0);
  assert.equal(contextAudit.timeframeMismatchRecords, 1);
  assert.equal(contextAudit.eligibleRecords, 2);
  assert.deepEqual(contextAudit.missingContextPairIds, ['context-2']);
  assert.equal(contextAudit.observabilityStatus, 'COLLECTING');
  const marketA = normalizedMarkets([
    { symbol: 'btc_usdt', periods: [{ period: 10, callPayout: 84.5, putPayout: 82.3 }] },
    { symbol: 'eth_usdt', periods: [{ period: 5, callPayout: 80, putPayout: 80 }] },
  ]);
  const marketB = normalizedMarkets([...marketA].reverse());
  assert.equal(
    marketInputHash('HIBT_STATUS_FILE', marketA),
    marketInputHash('HIBT_STATUS_FILE', marketB),
  );
  assert.notEqual(
    marketInputHash('HIBT_STATUS_FILE', marketA),
    marketInputHash('HIBT_STATUS_FILE', [
      { symbol: 'btc_usdt', periods: [{ period: 10, callPayout: 84.4, putPayout: 82.3 }] },
      marketA[1],
    ]),
  );
  const payoutComparison = compareMarketSnapshots({
    source: 'HIBT_STATUS_FILE',
    markets: [{ symbol: 'btc_usdt', periods: [{ period: 5, callPayout: 82.8, putPayout: 82 }] }],
  }, 'HIBT_STATUS_FILE', [
    { symbol: 'btc_usdt', periods: [{ period: 5, callPayout: 82.8, putPayout: 82.8 }] },
  ]);
  assert.equal(payoutComparison.sourceChanged, false);
  assert.equal(payoutComparison.changes.length, 1);
  assert.equal(payoutComparison.changes[0].direction, 'PUT');
  assert(Math.abs(payoutComparison.changes[0].payoutDeltaPp - 0.8) < 1e-12);
  assert(payoutComparison.changes[0].breakEvenDeltaPp < 0);
  const sourceOnlyComparison = compareMarketSnapshots({
    source: 'DEFAULT_80',
    markets: [],
  }, 'HIBT_STATUS_FILE', [
    { symbol: 'eth_usdt', periods: [{ period: 5, callPayout: 80, putPayout: 80 }] },
  ]);
  assert.equal(sourceOnlyComparison.sourceChanged, true);
  assert.deepEqual(sourceOnlyComparison.changes, []);
  assert.deepEqual(compareMarketSnapshots(undefined, 'DEFAULT_80', []), {
    previousSource: null,
    sourceChanged: false,
    changes: [],
  });
  const payoutScenarioRecord = {
    ...hashRecord,
    duration: '5m',
    direction: 'PUT',
    result: 'WIN',
  } as ForwardSignal;
  assert.equal(summarize([payoutScenarioRecord], [{
    symbol: 'btc_usdt', periods: [{ period: 5, callPayout: 82.8, putPayout: 82 }],
  }]).realizedUnitReturn, 0.82);
  assert.equal(summarize([payoutScenarioRecord], [{
    symbol: 'btc_usdt', periods: [{ period: 5, callPayout: 82.8, putPayout: 82.8 }],
  }]).realizedUnitReturn, 0.828);
  const healthConfig = {
    signalQuietMinutes: 60,
    signalStaleMinutes: 180,
    settlementGraceMinutes: 5,
  } as AuditConfig;
  const quietHealth = buildSourceHealth([{
    timeframe: '5m',
    rawRecords: 1,
    settledRecords: 1,
    pendingRecords: 0,
    overduePendingRecords: 0,
    latestRawTimestamp: new Date(0).toISOString(),
    latestSettledTimestamp: new Date(0).toISOString(),
  }], 61 * 60_000, healthConfig);
  assert.equal(quietHealth.state, 'QUIET');
  const staleHealth = buildSourceHealth([{
    ...quietHealth.timeframes[0],
    pendingRecords: 1,
    overduePendingRecords: 1,
  }], 61 * 60_000, healthConfig);
  assert.equal(staleHealth.state, 'STALE');
  assert.notEqual(quietHealth.stateHash, staleHealth.stateHash);
  const mixedHealth = buildSourceHealth([
    {
      timeframe: '3m', rawRecords: 1, settledRecords: 1, pendingRecords: 0, overduePendingRecords: 0,
      latestRawTimestamp: new Date(0).toISOString(), latestSettledTimestamp: new Date(0).toISOString(),
    },
    {
      timeframe: '5m', rawRecords: 1, settledRecords: 1, pendingRecords: 0, overduePendingRecords: 0,
      latestRawTimestamp: new Date(240 * 60_000).toISOString(), latestSettledTimestamp: new Date(240 * 60_000).toISOString(),
    },
  ], 241 * 60_000, healthConfig);
  assert.equal(mixedHealth.state, 'STALE');
  assert.deepEqual(mixedHealth.timeframes.map((item) => item.state), ['STALE', 'FRESH']);
  assert.deepEqual(collectAnalysisChangeReasons({
    analysis: {
      fingerprint: 'old',
      fingerprintVersion: 1,
      marketHash: 'market',
      configHash: 'config',
      shadowPlansHash: 'shadow',
    },
  }, 'NEW_RECORDS', 1, {
    marketHash: 'market',
    configHash: 'config',
    shadowPlansHash: 'shadow',
    sourceHealthHash: 'health',
  }), ['ANALYSIS_SCHEMA_MIGRATION', 'LEDGER_NEW_RECORDS']);
  assert.deepEqual(collectAnalysisChangeReasons({
    schemaVersion: 5,
    analysis: { fingerprint: 'old', fingerprintVersion: 2 },
  }, 'HASH_SCHEMA_MIGRATION', 1, {
    marketHash: 'market', configHash: 'config', shadowPlansHash: 'shadow', sourceHealthHash: 'health',
  }), ['ANALYSIS_SCHEMA_MIGRATION', 'LEDGER_NEW_RECORDS', 'LEDGER_HASH_SCHEMA_MIGRATION']);
  assert.equal(approvalMode({ aiApproved: true, aiDecisionReason: 'Decision error: 404 - auto approved' } as ForwardSignal), 'decision_error_auto_approved');
  assert.equal(approvalMode({ aiApproved: true, aiDecisionReason: '无专属AI指令，自动批准' } as ForwardSignal), 'no_instruction_auto_approved');
  assert.equal(approvalMode({ aiApproved: true, aiDecisionReason: '模型明确批准' } as ForwardSignal), 'explicit_ai');
  assert.deepEqual(readReasons([' 观察名单 ', '', 1, '勿上钱']), ['观察名单', '勿上钱']);
  assert.equal(isExplicitUnvalidatedWatchlist({ reasons: ['观察名单·前向验证'] } as ForwardSignal), true);
  assert.equal(isExplicitUnvalidatedWatchlist({ reasons: ['未过 FDR'] } as ForwardSignal), true);
  assert.equal(isExplicitUnvalidatedWatchlist({ reasons: ['勿上钱'] } as ForwardSignal), true);
  assert.equal(isExplicitUnvalidatedWatchlist({ strategyId: 'ngwatch_unmarked' } as ForwardSignal), false);
  assert.equal(
    stableLedgerHash([hashRecord], 3),
    stableLedgerHash([{ ...hashRecord, reasons: ['观察名单'] }], 3),
  );
  const newRecord = {
    ...hashRecord,
    id: 'new-record',
    timestamp: signalTimestamp,
    strikeTime: signalTimestamp + 250,
    triggerPrice: 100,
    entryPrice: 101,
    exitPrice: 100,
    direction: 'PUT',
    result: 'WIN',
    session: 'us',
    regime: 'SIDEWAYS',
    strategyId: 'ngwatch_test',
    reasons: ['观察名单 (未过 FDR, 勿上钱)'],
    aiApproved: true,
    webhookPushed: true,
    aiDecisionReason: 'Decision error: API error: 404 - auto approved',
    factorSnapshot: { sourceTimeframe: '1m', candleTime, rsi: 70 },
    decisionContext: { timeframe: '5m', rsi: 55 },
  } as ForwardSignal;
  const newSummary = summarizeNewSettledRecord(newRecord, [{
    symbol: 'btc_usdt',
    periods: [{ period: 5, callPayout: 82.8, putPayout: 82 }],
  }]);
  assert.equal(newSummary.approvalMode, 'decision_error_auto_approved');
  assert.equal(newSummary.unvalidatedWatchlist, true);
  assert.equal(newSummary.payoutPercent, 82);
  assert(Math.abs(newSummary.breakEven - 1 / 1.82) < 1e-12);
  assert.equal(newSummary.unitReturn, 0.82);
  assert.equal(newSummary.execution.delayMs, 250);
  assert.equal(newSummary.execution.adverseEntrySlippageBps, -100);
  assert.equal(newSummary.execution.triggerVsEntryOutcomeFlip, true);
  assert.equal(newSummary.factorContext.timeframeMismatch, true);
  assert.equal(newSummary.factorContext.rsiAbsoluteDifference, 15);
  const cappedDelta = buildNewRecordDelta(Array.from({ length: 101 }, (_, index) => ({
    ...newRecord,
    id: `delta-${index}`,
    timestamp: signalTimestamp + index,
  })), []);
  assert.equal(cappedDelta.recordIds.length, 101);
  assert.equal(cappedDelta.summaries.length, NEW_RECORD_SUMMARY_LIMIT);
  assert.equal(cappedDelta.summaries[0].id, 'delta-1');
  assert.equal(cappedDelta.summariesTruncated, 1);
  assert.equal(markdownCell('a|b\nc'), 'a\\|b c');
  const validationQuality = strategyValidationQuality([
    { ...hashRecord, id: 'watch', reasons: ['观察名单 (未过FDR, 勿上钱)'], strategyId: 'ngwatch_test' },
    { ...hashRecord, id: 'other', timestamp: 2 },
  ], []);
  assert.equal(validationQuality.unvalidatedWatchlistRecords, 1);
  assert.deepEqual(validationQuality.unvalidatedWatchlistStrategyIds, ['ngwatch_test']);
  assert.equal(validationQuality.unvalidatedWatchlistSummary.n, 1);
  assert.equal(validationQuality.otherSummary.n, 1);
  assert.equal(matchesShadowClause(
    { aiApproved: true, aiDecisionReason: 'Decision error - auto approved' } as ForwardSignal,
    { field: 'approvalMode', operator: 'not_equals', values: ['decision_error_auto_approved'] },
  ), false);
  const policyRecords = [
    { id: 'p0', timestamp: 1_000, expireTime: 11_000, result: 'LOSS' },
    { id: 'p1', timestamp: 2_000, expireTime: 12_000, result: 'LOSS' },
    { id: 'p2', timestamp: 3_000, expireTime: 13_000, result: 'LOSS' },
    { id: 'p3', timestamp: 14_000, expireTime: 24_000, result: 'WIN' },
  ].map((record) => ({
    ...record,
    entryPrice: 100,
    exitPrice: record.result === 'WIN' ? 101 : 99,
    symbol: 'BTCUSDT',
    duration: '10m',
    direction: 'CALL',
  })) as ForwardSignal[];
  assert.deepEqual(selectDailyLossStop(policyRecords, 'cumulative', 2).map((record) => record.id), ['p0', 'p1', 'p2']);
  assert.deepEqual(selectOneOpenPosition(policyRecords).map((record) => record.id), ['p0', 'p3']);
  assert.equal(maxRecordsInRollingWindow(policyRecords, 60 * 60_000, (record) => record.result === 'LOSS'), 3);
  assert.equal(maxConcurrentPositions(policyRecords), 3);
  assert.equal(latencyBucket(999), '500-999ms');
  const shadowRecords: ForwardSignal[] = Array.from({ length: 25 }, (_, index) => ({
    id: `shadow-${index}`,
    timestamp: Math.floor(index / 9) * 24 * 60 * 60 * 1000 + (index % 9) + 1,
    entryPrice: 100,
    exitPrice: 101,
    symbol: 'ETHUSDT',
    duration: '10m',
    direction: 'CALL',
    result: 'WIN',
    session: 'asia',
    regime: 'BULLISH',
    aiApproved: true,
    webhookPushed: true,
  }));
  const shadowPlan: ShadowPlan = {
    schemaVersion: 1,
    familyId: 'self-test',
    frozenAt: new Date(0).toISOString(),
    sourceLedgerHash: stableLedgerHash([], 1),
    checkpoints: [25],
    alphaSpending: [1],
    fdrLimit: 0.1,
    safetyMarginPp: 2,
    stressBps: 1,
    candidates: [
      {
        id: 'only-10m',
        label: 'Only 10m',
        rationale: 'self-test',
        clauses: [{ field: 'duration', operator: 'equals', values: ['10m'] }],
      },
      {
        id: 'daily-two-consecutive-stop',
        label: 'Daily two-loss stop',
        rationale: 'self-test',
        selectionPolicy: 'daily_two_consecutive_stop',
      },
    ],
  };
  const shadow = evaluateShadowPlan(shadowPlan, shadowRecords, shadowRecords, [], 3);
  assert.equal(
    shadowPlanInputHash(shadowPlan),
    shadowPlanInputHash({ ...shadowPlan, candidates: [...shadowPlan.candidates].reverse() }),
  );
  assert.equal(distinctShanghaiDays(shadowRecords), 3);
  assert.equal(leaveOneDayOutMinWinRate(shadowRecords, []), 1);
  assert.equal(shadow.candidates[0].status, 'QUALIFIED_SHADOW');
  assert.equal(shadow.candidates[0].checkpoints[0].passed, true);
  assert.equal(shadow.candidates[1].status, 'QUALIFIED_SHADOW');
  const tamperedFrozenRecord = { ...shadowRecords[0], timestamp: 0 };
  assert.throws(
    () => evaluateShadowPlan(shadowPlan, [tamperedFrozenRecord], [], [], 3),
    /frozen ledger hash changed/,
  );
  console.log('forward-ledger-audit self-test: PASS');
}

async function main(): Promise<void> {
  if (process.argv.includes('--self-test')) {
    await selfTest();
    return;
  }
  const config = readConfig();
  if (!(config.discoveryFraction > 0 && config.discoveryFraction < 1)) {
    throw new Error('FORWARD_AUDIT_DISCOVERY_FRACTION must be between 0 and 1');
  }
  if (!Number.isInteger(config.minValidationDays) || config.minValidationDays < 2) {
    throw new Error('FORWARD_AUDIT_MIN_VALIDATION_DAYS must be an integer of at least 2');
  }
  if (!(config.signalQuietMinutes >= 0 && config.signalStaleMinutes > config.signalQuietMinutes)) {
    throw new Error('signal freshness thresholds must satisfy 0 <= quiet < stale');
  }
  if (config.settlementGraceMinutes < 0) {
    throw new Error('FORWARD_AUDIT_SETTLEMENT_GRACE_MINUTES must be non-negative');
  }
  const report = await buildReport(config);
  if (config.reportDir) {
    await writeLastRun(report, config.reportDir);
    if (report.analysis.changed || config.writeUnchanged) {
      await writeReports(report, config.reportDir);
    }
  }
  process.stdout.write(renderMarkdown(report));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
