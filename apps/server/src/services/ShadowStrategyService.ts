import type { MarketRegime } from '../config/strategy.js';
import {
  btcFactorStrategyManager,
  ethStrategyManager,
  type StrategyConfig,
} from '../config/strategies.js';
import type { Candle } from '../types/index.js';
import { log } from '../utils/logger.js';
import type { HoldingPeriod } from './ConfigurableStrategyService.js';
import { getMarketService } from './MarketService.js';
import {
  candidateVersionId,
  closedDecisionCandles,
  selectAllowlisted,
  shadowEventId,
} from './ShadowContract.js';
import {
  strategyEngine,
  type Candle as EngineCandle,
} from './StrategyEngine.js';

type Session = 'asia' | 'europe' | 'us' | 'late';
type ShadowDirection = 'CALL' | 'PUT';

export interface ShadowStrategyEvent {
  schema_version: 1;
  event_id: string;
  candidate_version_id: string;
  candidate: Record<string, unknown>;
  strategy_id: string;
  strategy_name: string;
  symbol: string;
  direction: ShadowDirection;
  duration_min: number;
  decision_bar_close_ms: number;
  trigger_ms: number;
  execution_ms: number;
  entry_price: number;
  expiry_ms: number;
  venue: 'OKX_SWAP';
  session: Session;
  regime: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  factors: Record<string, unknown>;
}

interface ShadowParams {
  symbol: string;
  realtimePrice: number;
  holdingPeriod: HoldingPeriod;
  regime: MarketRegime;
}

interface FactorResult {
  id: string;
  value: number;
  result: number;
}

const VERSION = 1 as const;
const VENUE = 'OKX_SWAP' as const;
let lastConfigurationWarning = 0;

function enabled(): boolean {
  return /^(?:1|true|yes)$/i.test(
    process.env.SHADOW_ALL_MATCHES_ENABLED || '',
  );
}

function allowedStrategyIds(): Set<string> {
  return new Set(
    (process.env.SHADOW_ALL_MATCHES_STRATEGY_IDS || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  );
}

function sessionAt(decisionBarCloseMs: number): Session {
  const hour = new Date(decisionBarCloseMs).getUTCHours();
  if (hour >= 14 && hour < 21) return 'us';
  if (hour >= 8 && hour < 14) return 'europe';
  if (hour >= 0 && hour < 8) return 'asia';
  return 'late';
}

function filterSettings(): {
  enableRegimeFilter: boolean;
  enableSessionFilter: boolean;
} {
  return (global as any).filterSettings || {
    enableRegimeFilter: true,
    enableSessionFilter: true,
  };
}

function normalizedRegime(value: MarketRegime):
  'BULLISH' | 'BEARISH' | 'SIDEWAYS' | null {
  return value === 'BULLISH' || value === 'BEARISH' || value === 'SIDEWAYS'
    ? value
    : null;
}

function warnConfiguration(message: string): void {
  const now = Date.now();
  if (now - lastConfigurationWarning < 60_000) return;
  lastConfigurationWarning = now;
  log.warn(`[ShadowStrategy] ${message}`);
}

function matchStructuredFactors(
  strategy: StrategyConfig,
  factorLibrary: Record<string, { logic: (
    index: number,
    context: any,
    value: number,
  ) => number }>,
  engineContext: any,
  index: number,
): FactorResult[] | null {
  const factors = (strategy as any).structuredFactors as
    Array<{ id: string; value: number }> | undefined;
  if (!Array.isArray(factors) || factors.length === 0) return null;

  const results: FactorResult[] = [];
  let inferredDirection = 0;
  for (const factor of factors) {
    const definition = factorLibrary[factor.id];
    if (!definition) return null;
    const result = definition.logic(index, engineContext, factor.value);
    results.push({ id: factor.id, value: factor.value, result });
    if (result === 0) return null;
    if (result === 1 || result === -1) inferredDirection = result;
  }
  if (inferredDirection === 0) return null;
  const expectedDirection = inferredDirection > 0 ? 'long' : 'short';
  return strategy.direction === expectedDirection ? results : null;
}

export class ShadowStrategyService {
  private static analysisCalls = 0;
  private static rawMatches = 0;
  private static emittedEventIds = new Set<string>();
  private static lastAnalysisMs: number | null = null;
  private static lastDecisionBarCloseMs: number | null = null;
  private static lastMatchCount = 0;

  static status() {
    const ids = allowedStrategyIds();
    const loaded = [
      ...btcFactorStrategyManager.getAllStrategies(),
      ...ethStrategyManager.getAllStrategies(),
    ].filter((strategy) => ids.has(strategy.id)).length;
    return {
      enabled: enabled(),
      configured_candidates: ids.size,
      loaded_candidates: loaded,
      venue: process.env.SHADOW_VENUE || VENUE,
      payout: Number(process.env.SHADOW_PAYOUT || '0.8'),
      generation_configured: Boolean(process.env.SHADOW_GENERATION_ID),
      dataset_fingerprints_configured: {
        BTCUSDT: /^[0-9a-f]{64}$/.test(
          process.env.SHADOW_DATASET_FINGERPRINT_BTCUSDT || ''),
        ETHUSDT: /^[0-9a-f]{64}$/.test(
          process.env.SHADOW_DATASET_FINGERPRINT_ETHUSDT || ''),
      },
      runtime: {
        analysis_calls: this.analysisCalls,
        raw_matches: this.rawMatches,
        unique_event_ids: this.emittedEventIds.size,
        last_analysis_ms: this.lastAnalysisMs,
        last_decision_bar_close_ms: this.lastDecisionBarCloseMs,
        last_match_count: this.lastMatchCount,
      },
    };
  }

  static analyze(params: ShadowParams): ShadowStrategyEvent[] {
    if (!enabled()) return [];
    this.analysisCalls += 1;
    this.lastAnalysisMs = Date.now();
    this.lastMatchCount = 0;
    if (!Number.isFinite(params.realtimePrice) || params.realtimePrice <= 0) {
      return [];
    }

    const ids = allowedStrategyIds();
    if (ids.size === 0) {
      warnConfiguration('enabled without SHADOW_ALL_MATCHES_STRATEGY_IDS');
      return [];
    }
    const regime = normalizedRegime(params.regime);
    if (!regime) return [];

    const allStrategies = params.symbol === 'ETHUSDT'
      ? ethStrategyManager.getAllStrategies()
      : btcFactorStrategyManager.getAllStrategies();
    const strategies = selectAllowlisted(allStrategies, ids)
      .filter((strategy) => strategy.holdingPeriod === params.holdingPeriod);
    if (strategies.length === 0) return [];

    const market = getMarketService(params.symbol);
    const buffer = market.getPriceBuffer('1m' as any) as Candle[];
    const triggerMs = Date.now();
    const closed = closedDecisionCandles(buffer, triggerMs);
    if (closed.length < 50) return [];
    const lastClosed = closed[closed.length - 1];
    const decisionBarCloseMs = lastClosed.time * 1000 + 60_000;
    this.lastDecisionBarCloseMs = decisionBarCloseMs;
    const session = sessionAt(decisionBarCloseMs);
    const filters = filterSettings();

    const engineCandles: EngineCandle[] = closed.map((candle) => ({
      time: candle.time * 1000,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
      // v3 流字段透传 (丢掉的话 FLOW 因子永远不触发)
      takerBuy: candle.takerBuy,
      tradeCount: candle.tradeCount,
    }));
    const engineContext = strategyEngine.buildContext(engineCandles);
    // v4 跨资产: 挂对手币已收线序列 (不可用则 CROSS 因子不触发)
    try {
      const xSymbol = params.symbol === 'ETHUSDT' ? 'BTCUSDT' : 'ETHUSDT';
      const xClosed = closedDecisionCandles(
        getMarketService(xSymbol).getPriceBuffer('1m') as Candle[], triggerMs);
      if (xClosed.length > 0) {
        strategyEngine.attachCrossContext(
          engineContext,
          xClosed.map((c) => ({ time: c.time, close: c.close })));
      }
    } catch { /* 对手币行情服务未就绪 */ }
    const factorLibrary = strategyEngine.getFactorLibrary(engineContext) as any;
    const decisionIndex = engineCandles.length - 1;

    const datasetFingerprint = process.env[
      `SHADOW_DATASET_FINGERPRINT_${params.symbol}`
    ] || '';
    const generationId = process.env.SHADOW_GENERATION_ID || '';
    const payout = Number(process.env.SHADOW_PAYOUT || '0.8');
    const configuredVenue = process.env.SHADOW_VENUE || VENUE;
    if (!/^[0-9a-f]{64}$/.test(datasetFingerprint)
        || !generationId
        || !Number.isFinite(payout)
        || payout <= 0
        || configuredVenue !== VENUE) {
      warnConfiguration('invalid dataset/generation/payout/venue contract');
      return [];
    }

    const executionMs = triggerMs;
    const output: ShadowStrategyEvent[] = [];
    for (const strategy of strategies) {
      if (filters.enableSessionFilter && !strategy.sessions.includes(session)) {
        continue;
      }
      const strategyRegimes = Array.isArray(strategy.regimes)
        ? strategy.regimes
        : [];
      if (filters.enableRegimeFilter
          && strategyRegimes.length > 0
          && !strategyRegimes.includes(regime)) {
        continue;
      }

      let factorResults: FactorResult[] | null;
      try {
        factorResults = matchStructuredFactors(
          strategy, factorLibrary, engineContext, decisionIndex);
      } catch {
        factorResults = null;
      }
      if (!factorResults) continue;

      const durationMin = Number.parseInt(strategy.holdingPeriod, 10);
      if (!Number.isInteger(durationMin) || durationMin <= 0) continue;
      const direction: ShadowDirection = strategy.direction === 'long'
        ? 'CALL'
        : 'PUT';
      const structuredFactors = (strategy as any).structuredFactors as
        Array<{ id: string; value: number }>;
      const candidate: Record<string, unknown> = {
        schema_version: VERSION,
        strategy: {
          id: strategy.id,
          name: strategy.name,
          symbol: params.symbol,
          direction: strategy.direction,
          holding_period: strategy.holdingPeriod,
          sessions: [...strategy.sessions],
          regimes: [...strategyRegimes],
          structured_factors: structuredFactors.map((factor) => ({ ...factor })),
          historical_win_rate: strategy.historicalWinRate,
          historical_trades: strategy.historicalTrades,
        },
        filter_settings: {
          enable_regime_filter: filters.enableRegimeFilter,
          enable_session_filter: filters.enableSessionFilter,
        },
        execution_contract: {
          decision_timeframe: '1m',
          decision_bar: 'closed',
          factor_engine: 'StrategyEngine@closed-bar-v1',
          entry_rule: 'OKX_SWAP_REALTIME',
          expiry_rule: 'EXECUTION_PLUS_DURATION',
          tie_rule: 'LOSS',
          venue: VENUE,
          payout,
        },
        dataset_fingerprint: datasetFingerprint,
        generation_id: generationId,
      };
      const versionId = candidateVersionId(candidate);
      const eventId = shadowEventId(
        versionId,
        params.symbol,
        direction,
        durationMin,
        decisionBarCloseMs,
      );
      output.push({
        schema_version: VERSION,
        event_id: eventId,
        candidate_version_id: versionId,
        candidate,
        strategy_id: strategy.id,
        strategy_name: strategy.name,
        symbol: params.symbol,
        direction,
        duration_min: durationMin,
        decision_bar_close_ms: decisionBarCloseMs,
        trigger_ms: triggerMs,
        execution_ms: executionMs,
        entry_price: params.realtimePrice,
        expiry_ms: executionMs + durationMin * 60_000,
        venue: VENUE,
        session,
        regime,
        factors: {
          mode: 'STRUCTURED_AND',
          structured_factors: structuredFactors.map((factor) => ({ ...factor })),
          results: factorResults,
        },
      });
    }
    this.lastMatchCount = output.length;
    this.rawMatches += output.length;
    for (const event of output) this.emittedEventIds.add(event.event_id);
    return output;
  }
}
