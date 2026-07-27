import { createHash } from 'node:crypto';

import type { Candle } from '../types/index.js';
import { log } from '../utils/logger.js';
import { getMarketService } from './MarketService.js';
import {
  canonicalJson,
  computeRuntimeAttestations,
  EXPECTED_SOURCE_FIELDS,
  loadAttestedStrategyEngine,
  loadFrozenFamily,
  type AttestedStrategyEngine,
  type FrozenShadowFamily,
  type FrozenShadowMember,
} from './ResearchShadowContract.js';
import { ResearchShadowRecorderClient } from './ResearchShadowRecorderClient.js';

type SymbolName = 'BTCUSDT' | 'ETHUSDT';
const SYMBOLS: SymbolName[] = ['BTCUSDT', 'ETHUSDT'];

export interface ResearchShadowDependencies {
  now: () => number;
  getBars: (symbol: SymbolName) => Candle[];
  evaluate: (
    member: FrozenShadowMember,
    history: Record<SymbolName, Candle[]>,
    decisionIndex: number,
  ) => boolean | Promise<boolean>;
  prepare?: () => Promise<void>;
  postBar: (payload: Record<string, unknown>) => Promise<void>;
  postEvent: (payload: Record<string, unknown>) => Promise<void>;
}

export interface RuntimeAttestations {
  engineBundleHash: string;
  shadowServiceHash: string;
  engineModuleUrl?: string;
  engineModuleSha256?: string;
}

function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function stablePayload(value: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(canonicalJson(value)) as Record<string, unknown>;
}

function finiteBar(value: Candle): boolean {
  return Number.isInteger(value.time) && value.time >= 0 && value.time % 60 === 0
    && [value.open, value.high, value.low, value.close]
      .every((item) => Number.isFinite(item) && item > 0)
    && Number.isFinite(value.volume) && value.volume >= 0
    && Number.isFinite(value.takerBuy)
    && value.takerBuy! >= 0
    && value.takerBuy! <= value.volume
    && Number.isInteger(value.tradeCount)
    && value.tradeCount! >= 0
    && value.high >= Math.max(value.open, value.close)
    && value.low <= Math.min(value.open, value.close);
}

function defaultEvaluate(
  strategyEngine: AttestedStrategyEngine,
  member: FrozenShadowMember,
  history: Record<SymbolName, Candle[]>,
  decisionIndex: number,
): boolean {
  const symbol = member.candidate.symbol;
  const own = history[symbol];
  const candles = own.map((bar) => ({
    time: bar.time * 1000,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
    takerBuy: bar.takerBuy,
    tradeCount: bar.tradeCount,
  }));
  const context = strategyEngine.buildContext(candles);
  if (member.required_symbols.length === 2) {
    const other: SymbolName = symbol === 'BTCUSDT' ? 'ETHUSDT' : 'BTCUSDT';
    strategyEngine.attachCrossContext(context, history[other].map((bar) => ({
      time: bar.time,
      close: bar.close,
    })));
  }
  const definitions = strategyEngine.getFactorLibrary(context);
  const direction = member.candidate.direction === 'LONG' ? 1 : -1;
  for (const factor of member.factor_instances) {
    const definition = definitions[factor.factor_id];
    if (!definition || !Number.isFinite(factor.parameter)) {
      throw new Error('factor definition is unavailable');
    }
    const result = definition.logic(decisionIndex, context, factor.parameter);
    if (result === 0 || (result !== 2 && result !== direction)) return false;
  }
  return true;
}

function defaultDependencies(
  actual: RuntimeAttestations,
): ResearchShadowDependencies {
  if (!actual.engineModuleUrl || !actual.engineModuleSha256) {
    throw new Error('attested engine module identity is unavailable');
  }
  const client = new ResearchShadowRecorderClient(
    process.env.FULL_REMINE_SHADOW_BAR_URL,
    process.env.FULL_REMINE_SHADOW_EVENT_URL,
  );
  const engine = loadAttestedStrategyEngine(
    new URL(actual.engineModuleUrl),
    actual.engineModuleSha256,
  );
  return {
    now: Date.now,
    getBars: (symbol) => getMarketService(symbol).getFinalizedPriceBuffer('1m'),
    prepare: async () => { await engine; },
    evaluate: async (member, history, decisionIndex) => defaultEvaluate(
      (await engine).engine,
      member,
      history,
      decisionIndex,
    ),
    postBar: (payload) => client.postBar(payload),
    postEvent: (payload) => client.postEvent(payload),
  };
}

export class ResearchShadowService {
  private state = 'INITIALIZING';
  private reason: string | null = null;
  private initialized = false;
  private polling = false;
  private watermark = new Map<SymbolName, number>();
  private firstObserved = new Map<string, number>();
  private emittedEvents = new Set<string>();
  private decisionWatermark = new Map<string, number>();
  private pendingBars = new Map<string, Record<string, unknown>>();
  private pendingEvents = new Map<string, {
    payload: Record<string, unknown>;
    signalClose: number | null;
    candidateVersionHash: string;
    advanceDecisionWatermark: boolean;
    invalidateReason?: string;
  }>();
  private barCount = 0;
  private eventCount = 0;

  constructor(
    private readonly family: FrozenShadowFamily,
    private readonly actual: RuntimeAttestations,
    private readonly dependencies: ResearchShadowDependencies,
  ) {}

  async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    if (this.actual.engineBundleHash !== this.family.engine_bundle_hash
        || this.actual.shadowServiceHash !== this.family.shadow_service_hash) {
      this.state = 'ATTESTATION_MISMATCH';
      this.reason = 'actual executable hashes differ from frozen family';
      return;
    }
    const vwapMember = this.family.members.find((member) =>
      member.factor_instances.some((factor) => factor.factor_id.startsWith('VWAP_')));
    if (vwapMember) {
      const errorCode = 'CUMULATIVE_VWAP_SEED_UNAVAILABLE';
      this.state = 'INVALIDATION_PENDING';
      this.reason = errorCode;
      this.queueInvalidationError(
        vwapMember, null, this.dependencies.now(), errorCode,
      );
      try {
        await this.flushPendingEvents();
      } catch {
        log.warn('[ResearchShadow] startup invalidation POST is pending');
      }
      return;
    }
    try {
      await this.dependencies.prepare?.();
    } catch {
      const errorCode = 'ENGINE_INITIALIZATION_FAILED';
      this.state = 'INVALIDATION_PENDING';
      this.reason = errorCode;
      this.queueInvalidationError(
        this.family.members[0], null, this.dependencies.now(), errorCode,
      );
      try {
        await this.flushPendingEvents();
      } catch {
        log.warn('[ResearchShadow] startup invalidation POST is pending');
      }
      return;
    }
    for (const symbol of SYMBOLS) {
      const finalized = this.validFinalBars(symbol);
      this.watermark.set(symbol, finalized.at(-1)?.time ?? -1);
    }
    for (const member of this.family.members) {
      const bars = this.validFinalBars(member.candidate.symbol);
      this.decisionWatermark.set(
        member.candidate_version_hash,
        bars.at(-1)?.time ? (bars.at(-1)!.time + 60) * 1000 : -1,
      );
    }
    this.state = 'COLLECTING';
  }

  health() {
    return {
      enabled: true,
      state: this.state,
      reason: this.reason,
      generation_id: this.family.generation_id,
      family_hash: this.family.family_hash,
      generation_manifest_hash: this.family.generation_manifest_hash,
      required_source_symbols: [...new Set(
        this.family.members.flatMap((member) => member.required_symbols),
      )].sort(),
      expected_source_fields: [...EXPECTED_SOURCE_FIELDS],
      expected_engine_bundle_hash: this.family.engine_bundle_hash,
      engine_bundle_hash: this.actual.engineBundleHash,
      expected_shadow_service_hash: this.family.shadow_service_hash,
      shadow_service_hash: this.actual.shadowServiceHash,
      emitted_bars: this.barCount,
      emitted_events: this.eventCount,
    };
  }

  async poll(): Promise<void> {
    if (!this.initialized) await this.initialize();
    if (!['COLLECTING', 'INVALIDATION_PENDING'].includes(this.state)
        || this.polling) return;
    this.polling = true;
    try {
      if (this.state === 'INVALIDATION_PENDING') {
        await this.flushPendingEvents();
        return;
      }
      await this.flushPendingBars();
      await this.flushPendingEvents();
      if (this.state !== 'COLLECTING') return;
      const observedAt = this.dependencies.now();
      const snapshots = Object.fromEntries(SYMBOLS.map((symbol) => [
        symbol, this.validAllBars(symbol),
      ])) as Record<SymbolName, Candle[]>;
      for (const symbol of SYMBOLS) await this.emitNewBars(symbol, snapshots[symbol], observedAt);
      for (const member of this.family.members) {
        if (this.state !== 'COLLECTING') break;
        await this.emitMatches(member, snapshots, observedAt);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (this.state !== 'INVALIDATION_PENDING') this.reason = message;
      log.warn('[ResearchShadow] poll failed: ' + message);
    } finally {
      this.polling = false;
    }
  }

  private async flushPendingBars(): Promise<void> {
    const pending = [...this.pendingBars.entries()].sort(
      ([, left], [, right]) =>
        Number(left.close_ms) - Number(right.close_ms),
    );
    for (const [barId, payload] of pending) {
      await this.dependencies.postBar(payload);
      this.pendingBars.delete(barId);
      this.watermark.set(
        payload.symbol as SymbolName,
        Number(payload.open_ms) / 1000,
      );
      this.barCount += 1;
    }
  }

  private async flushPendingEvents(): Promise<void> {
    for (const [eventId, pending] of this.pendingEvents) {
      await this.dependencies.postEvent(pending.payload);
      this.pendingEvents.delete(eventId);
      this.emittedEvents.add(eventId);
      this.eventCount += 1;
      if (pending.invalidateReason) {
        this.state = 'INVALIDATED';
        this.reason = pending.invalidateReason;
        return;
      }
      if (pending.advanceDecisionWatermark && pending.signalClose !== null) {
        this.decisionWatermark.set(
          pending.candidateVersionHash,
          pending.signalClose,
        );
      }
    }
  }

  private queueInvalidationError(
    member: FrozenShadowMember,
    signalClose: number | null,
    observedAt: number,
    errorCode: string,
  ): string {
    const errorId = digest({
      generation_id: this.family.generation_id,
      candidate_version_hash: member.candidate_version_hash,
      signal_bar_close_ms: signalClose,
      event_type: 'ERROR',
      error_code: errorCode,
    });
    if (!this.pendingEvents.has(errorId)) {
      const payload = stablePayload({
        ...this.binding(),
        event_type: 'ERROR',
        event_id: errorId,
        candidate_id: member.candidate_id,
        candidate_version_hash: member.candidate_version_hash,
        signal_bar_close_ms: signalClose,
        first_observed_at_ms: observedAt,
        error_code: errorCode,
      });
      this.pendingEvents.set(errorId, {
        payload,
        signalClose,
        candidateVersionHash: member.candidate_version_hash,
        advanceDecisionWatermark: false,
        invalidateReason: errorCode,
      });
    }
    return errorId;
  }

  private validAllBars(symbol: SymbolName): Candle[] {
    const values = this.dependencies.getBars(symbol);
    if (!Array.isArray(values)) throw new Error(symbol + ' bars are malformed');
    const sorted = [...values].sort((left, right) => left.time - right.time);
    if (sorted.some((bar) => !finiteBar(bar))) throw new Error(symbol + ' bar is malformed');
    if (new Set(sorted.map((bar) => bar.time)).size !== sorted.length) {
      throw new Error(symbol + ' bars are duplicated');
    }
    return sorted;
  }

  private validFinalBars(symbol: SymbolName): Candle[] {
    return this.validAllBars(symbol);
  }

  private binding() {
    return {
      schema_version: 1,
      generation_id: this.family.generation_id,
      family_hash: this.family.family_hash,
      engine_bundle_hash: this.actual.engineBundleHash,
      shadow_service_hash: this.actual.shadowServiceHash,
    };
  }

  private async emitNewBars(symbol: SymbolName, bars: Candle[], observedAt: number): Promise<void> {
    const last = this.watermark.get(symbol) ?? -1;
    const start = Date.parse(this.family.shadow_start_utc);
    const cutoff = Date.parse(this.family.assessment_cutoff_utc);
    const finalized = bars.filter((bar) => bar.time > last);
    for (const bar of finalized) {
      const closeMs = (bar.time + 60) * 1000;
      if (closeMs < start) {
        this.watermark.set(symbol, bar.time);
        continue;
      }
      if (closeMs > cutoff) {
        this.watermark.set(symbol, bar.time);
        continue;
      }
      const identity = { generation_id: this.family.generation_id, symbol, close_ms: closeMs };
      const barId = digest(identity);
      let payload = this.pendingBars.get(barId);
      if (!payload) {
        const firstObserved = this.firstObserved.get(barId) ?? observedAt;
        this.firstObserved.set(barId, firstObserved);
        payload = stablePayload({
          ...this.binding(),
          bar_id: barId,
          symbol,
          open_ms: bar.time * 1000,
          close_ms: closeMs,
          first_observed_at_ms: firstObserved,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
          taker_buy: bar.takerBuy,
          trade_count: bar.tradeCount,
        });
        this.pendingBars.set(barId, payload);
      }
      await this.dependencies.postBar(payload);
      this.pendingBars.delete(barId);
      this.watermark.set(symbol, bar.time);
      this.barCount += 1;
    }
  }

  private async emitMatches(
    member: FrozenShadowMember,
    snapshots: Record<SymbolName, Candle[]>,
    observedAt: number,
  ): Promise<void> {
    const symbol = member.candidate.symbol;
    const all = snapshots[symbol];
    const start = Date.parse(this.family.shadow_start_utc);
    const cutoff = Date.parse(this.family.assessment_cutoff_utc);
    for (let nextIndex = 1; nextIndex < all.length; nextIndex += 1) {
      const next = all[nextIndex];
      const decision = all[nextIndex - 1];
      const signalClose = (decision.time + 60) * 1000;
      if (next.time !== decision.time + 60 || signalClose < start || signalClose >= cutoff) continue;
      if (signalClose <= (this.decisionWatermark.get(member.candidate_version_hash) ?? -1)) continue;
      const eventId = digest({
        generation_id: this.family.generation_id,
        candidate_version_hash: member.candidate_version_hash,
        signal_bar_close_ms: signalClose,
      });
      if (this.emittedEvents.has(eventId)) continue;
      const pending = this.pendingEvents.get(eventId);
      if (pending) {
        if (!pending.advanceDecisionWatermark || pending.signalClose === null) {
          throw new Error('pending match event contract is invalid');
        }
        await this.dependencies.postEvent(pending.payload);
        this.pendingEvents.delete(eventId);
        this.emittedEvents.add(eventId);
        this.decisionWatermark.set(
          member.candidate_version_hash,
          pending.signalClose,
        );
        this.eventCount += 1;
        continue;
      }
      const history = {} as Record<SymbolName, Candle[]>;
      let contextValid = true;
      const lookback = Math.max(
        ...member.factor_instances.map((factor) => factor.lookback_bars),
      );
      for (const required of member.required_symbols) {
        const requiredBars = snapshots[required];
        const decisionPosition = requiredBars.findIndex((bar) => bar.time === decision.time);
        const firstPosition = decisionPosition - lookback + 1;
        if (decisionPosition < 0
            || firstPosition < 0) {
          contextValid = false;
          break;
        }
        const window = requiredBars.slice(firstPosition, decisionPosition + 1);
        if (window.length !== lookback
            || window.some((bar, position) =>
              bar.time !== decision.time - (lookback - 1 - position) * 60)) {
          contextValid = false;
          break;
        }
        history[required] = window;
      }
      if (!contextValid) continue;
      for (const other of SYMBOLS) {
        history[other] ??= snapshots[other].filter((bar) => bar.time <= decision.time);
      }
      const decisionIndex = lookback - 1;
      let matched = false;
      try {
        matched = await this.dependencies.evaluate(
          member,
          history,
          decisionIndex,
        );
      } catch {
        const errorCode = 'FACTOR_EVALUATION_FAILED';
        this.queueInvalidationError(
          member, signalClose, observedAt, errorCode,
        );
        await this.flushPendingEvents();
        return;
      }
      if (!matched) {
        this.decisionWatermark.set(
          member.candidate_version_hash,
          signalClose,
        );
        continue;
      }
      const payload = stablePayload({
        ...this.binding(),
        event_id: eventId,
        candidate_id: member.candidate_id,
        candidate_version_hash: member.candidate_version_hash,
        symbol,
        direction: member.candidate.direction,
        horizon_min: member.candidate.horizon,
        required_symbols: member.required_symbols,
        execution_contract: member.execution_contract,
        signal_bar_open_ms: decision.time * 1000,
        signal_bar_close_ms: signalClose,
        entry_bar_open_ms: next.time * 1000,
        entry_price: next.open,
        settlement_bar_close_ms: next.time * 1000 + member.candidate.horizon * 60_000,
        first_observed_at_ms: observedAt,
      });
      this.pendingEvents.set(eventId, {
        payload,
        signalClose,
        candidateVersionHash: member.candidate_version_hash,
        advanceDecisionWatermark: true,
      });
      await this.dependencies.postEvent(payload);
      this.pendingEvents.delete(eventId);
      this.emittedEvents.add(eventId);
      this.decisionWatermark.set(member.candidate_version_hash, signalClose);
      this.eventCount += 1;
    }
  }
}

class InertResearchShadowService {
  health() { return { enabled: false, state: 'DISABLED' }; }
  async initialize() {}
  async poll() {}
}

class FailedResearchShadowService {
  constructor(private readonly error: string) {}
  health() {
    return {
      enabled: true,
      state: 'CONFIGURATION_ERROR',
      reason: this.error,
      generation_id: null,
      family_hash: null,
      engine_bundle_hash: null,
      shadow_service_hash: null,
    };
  }
  async initialize() {}
  async poll() {}
}

export type ResearchShadowRuntime =
  ResearchShadowService | InertResearchShadowService | FailedResearchShadowService;

export function createResearchShadowServiceFromEnvironment(): ResearchShadowRuntime {
  const filename = process.env.FULL_REMINE_SHADOW_FAMILY;
  if (!filename) return new InertResearchShadowService();
  try {
    const family = loadFrozenFamily(filename);
    const actual = computeRuntimeAttestations(filename);
    return new ResearchShadowService(
      family,
      actual,
      defaultDependencies(actual),
    );
  } catch (error) {
    log.error('[ResearchShadow] configuration rejected', { error });
    return new FailedResearchShadowService(
      error instanceof Error ? error.message : String(error),
    );
  }
}

export const researchShadowService = createResearchShadowServiceFromEnvironment();
