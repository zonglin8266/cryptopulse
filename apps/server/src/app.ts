/**
 * CryptoPulse V3 - 服务器应用
 * 
 * Task 4: WebSocket API Exposure - 双周期实时推送
 * Task 5: LLM Verification Service - AI 信号验证
 * Task 6: Performance Tracker - 胜率统计
 * Task 7: SmartTrader (LangChain + LanceDB) - RAG 交易记忆
 * Tasks 8, 10, 11: Advanced Intelligence & Strategy Layer
 *   - AI 宏观定调 (RegimeService)
 *   - 变色龙策略引擎 (analyzeMarket)
 *   - 三种风险偏好 (CONSERVATIVE/BALANCED/AGGRESSIVE)
 * 
 * ❗ 重要: 本项目必须使用 Binance 真实数据，禁止使用模拟数据
 */

import Fastify from 'fastify';
import cors from '@fastify/cors';
import { Server } from 'socket.io';
import { config, SUPPORTED_TIMEFRAMES, SUPPORTED_SYMBOLS, type Timeframe } from './config/index.js';
import { MARKET_REGIMES, type MarketRegime } from './config/strategy.js';
import { log } from './utils/logger.js';
import { getMarketService, marketServiceManager } from './services/MarketService.js';
import { IndicatorService } from './services/IndicatorService.js';
import { StrategyService } from './services/StrategyService.js';
import { ConfigurableStrategyService, type HoldingPeriod } from './services/ConfigurableStrategyService.js';
import { redisService } from './services/RedisService.js';
import { klineStorage } from './services/KlineStorageService.js';
import { llmService, type VerifiedSignal } from './services/LLMService.js';
import { performanceService, type PerformanceStats } from './services/PerformanceService.js';
import { smartTraderService, type AIConsultResponse } from './services/SmartTraderService.js';
import { regimeService } from './services/RegimeService.js';
import { tradeDecisionService, type TradeDuration, type MarketContext as TradeMarketContext } from './services/TradeDecisionService.js';
import { webhookService } from './services/WebhookService.js';
import { strategiesRoutes } from './routes/strategies.js';
import type { 
  ServerToClientEvents, 
  ClientToServerEvents,
  WebSocketPayload,
  Signal,
  HealthResponse,
  TimeframeData,
  MultiTimeframeData,
  StrategiesOutput,
  EnhancedWebSocketPayload,
  TradeDuration as TypeTradeDuration,
  Candle,
  CVDBar,
} from './types/index.js';

// 默认到期时长
const DEFAULT_DURATION: TradeDuration = '10m';

// 创建 Fastify 实例
const fastify = Fastify({ logger: false });

// 定时器引用 (用于优雅退出)
let heartbeatInterval: NodeJS.Timeout | null = null;
let statsUpdateInterval: NodeJS.Timeout | null = null;
let tickCount = 0;

// 多币种状态管理 - 每个币种独立维护
type SymbolSignalState = {
  lastSignals: Map<Timeframe, Signal | null>;
  lastKlineTimes: Map<Timeframe, number>;
  lastSignalTime: number;
};
const symbolStates: Map<string, SymbolSignalState> = new Map();

// 初始化每个币种的状态
for (const symbol of SUPPORTED_SYMBOLS) {
  const state: SymbolSignalState = {
    lastSignals: new Map(),
    lastKlineTimes: new Map(),
    lastSignalTime: 0,
  };
  for (const tf of SUPPORTED_TIMEFRAMES) {
    state.lastSignals.set(tf, null);
    state.lastKlineTimes.set(tf, 0);
  }
  symbolStates.set(symbol, state);
}

// 信号冷却时间 (5分钟) - 每个币种独立
const SIGNAL_COOLDOWN_MS = 5 * 60 * 1000;

// 缓存的胜率统计 (每秒更新一次)
let cachedStats: PerformanceStats = {};
// 缓存的策略分析结果 (每秒更新一次)
let cachedStrategies: StrategiesOutput = {
  CONSERVATIVE: { signal: 'NEUTRAL', confidence: 0 },
  BALANCED: { signal: 'NEUTRAL', confidence: 0 },
  AGGRESSIVE: { signal: 'NEUTRAL', confidence: 0 },
};
let lastStrategiesUpdate = 0;

// Socket.IO 实例
let io: Server<ClientToServerEvents, ServerToClientEvents>;

// ============================================================
// Task 4.2: 250ms 心跳推送机制
// ============================================================

/**
 * 启动 WebSocket 心跳推送 (双周期 + AI 验证 + 胜率统计 + 变色龙策略)
 * 每 250ms 推送一次最新数据
 * 
 * Tasks 8, 10, 11: 新增字段:
 * - marketRegime: 市场状态 (BULLISH/BEARISH/SIDEWAYS/VOLATILE)
 * - strategies: 三种风险偏好的信号
 */
function startHeartbeatBroadcast(): void {
  const BROADCAST_INTERVAL = 1000; // 1秒广播一次

  // 每秒更新一次统计数据 (带 500ms 超时)
  let statsUpdatePending = false;
  statsUpdateInterval = setInterval(() => {
    if (statsUpdatePending) return; // 跳过如果上次还在进行
    statsUpdatePending = true;
    
    const timeout = setTimeout(() => {
      statsUpdatePending = false;
    }, 500);
    
    performanceService.getStats()
      .then(stats => {
        cachedStats = stats;
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(timeout);
        statsUpdatePending = false;
      });
  }, 1000);

  heartbeatInterval = setInterval(() => {
    try {
    // === Tasks 8, 10, 11: 获取当前市场状态 ===
    const marketRegime = regimeService.getCurrentRegime();
    const now = Date.now();

    // === Tasks 8, 10, 11: 变色龙策略结果 (使用缓存，每秒更新一次) ===
    let strategies = cachedStrategies;
    const shouldUpdateStrategies = now - lastStrategiesUpdate > 1000;

    // ========================================
    // 多币种循环 - 为每个币种生成信号
    // ========================================
    for (const symbol of SUPPORTED_SYMBOLS) {
      const symbolMarketService = getMarketService(symbol);
      const symbolState = symbolStates.get(symbol)!;
      
      // 获取连接状态
      const connection = symbolMarketService.getConnectionStatus();

      // 构建多时间帧数据
      const multiData: MultiTimeframeData = {};

      for (const tf of SUPPORTED_TIMEFRAMES) {
        // 获取当前 K 线
        const kline = symbolMarketService.getCurrentKline(tf);
        if (!kline) continue;

        // === Tasks 8, 10, 11: 熔断检测 (只检测 BTCUSDT) ===
        if (symbol === 'BTCUSDT') {
          regimeService.checkCircuitBreaker(kline);
        }

        // 获取当前 CVD
        const cvd = symbolMarketService.getCurrentCVD(tf);

        // 获取技术指标
        const closes = symbolMarketService.getCloses(tf);
        const indicators = IndicatorService.getLatestIndicators(closes);

        // === Tasks 8, 10, 11: 变色龙策略分析 (每秒更新一次减少计算，只用 BTCUSDT) ===
        if (symbol === 'BTCUSDT' && tf === '5m' && shouldUpdateStrategies) {
          const analysis = IndicatorService.analyzeMarket({
            closes,
            currentPrice: kline.close,
            cvdValue: cvd.cumulative,
            regime: marketRegime,
          });

          // 转换为简化输出格式
          strategies = {
            CONSERVATIVE: {
              signal: analysis.CONSERVATIVE.signal,
              confidence: analysis.CONSERVATIVE.confidence,
            },
            BALANCED: {
              signal: analysis.BALANCED.signal,
              confidence: analysis.BALANCED.confidence,
            },
            AGGRESSIVE: {
              signal: analysis.AGGRESSIVE.signal,
              confidence: analysis.AGGRESSIVE.confidence,
            },
          };
          cachedStrategies = strategies;
          lastStrategiesUpdate = now;
        }

        // ========================================
        // 实时价格触发 - 支持 10m 和 30m 持仓周期
        // 10m K线由我们从 1m 聚合生成
        // ========================================
        let signal = null as any;
        
        // 只对 10m 和 30m K线生成信号
        if (tf === '10m' || tf === '30m') {
          // 10m 和 30m 直接使用对应的持仓周期
          const holdingPeriod = tf as HoldingPeriod;
          
          // 使用 1m K线的实时价格 (每秒更新，最灵敏)
          const m1Kline = symbolMarketService.getCurrentKline('1m');
          const realtimePrice = m1Kline?.close || kline.close;
          
          // 使用实时价格触发策略检测
          const strategySignal = ConfigurableStrategyService.analyzeRealtime({
            symbol,
            realtimePrice,  // 1m 实时价格
            holdingPeriod: holdingPeriod,  // 10m 或 30m
            regime: marketRegime,
          });
          
          if (strategySignal) {
            signal = strategySignal;
          } else {
            // 无策略匹配时，不发信号
            signal = {
              type: 'NEUTRAL',
              price: kline.close,
              time: Date.now(),
              reasons: ['No strategy matched'],
              confidence: 0,
              symbol,
              timeframe: tf,
            } as any;
          }
        } else {
          // 其他周期 (1m, 5m, 15m) - 不生成信号，只展示数据
          signal = {
            type: 'NEUTRAL',
            price: kline.close,
            time: Date.now(),
            reasons: ['Only 10m/30m signals'],
            confidence: 0,
            symbol,
            timeframe: tf,
          } as any;
        }

        // 构建时间帧数据
        const tfData: TimeframeData = {
          kline,
          cvd: {
            value: cvd.value,
            cumulative: cvd.cumulative,
            time: cvd.time,
          },
          indicators,
          signal: StrategyService.isSignificant(signal) ? signal : null,
        };

        multiData[tf] = tfData;

        // 检查是否有新信号 - 异步处理 AI 决策
        if (StrategyService.isSignificant(signal)) {
          const lastSignal = symbolState.lastSignals.get(tf);
          const lastKlineTime = symbolState.lastKlineTimes.get(tf) || 0;
          
          // 去重逻辑: 同一根 K 线 + 同一方向 = 不重复追踪
          const isDuplicate = lastSignal && 
            lastKlineTime === kline.time && 
            lastSignal.type === signal.type;
          
          // 冷却时间检查: 5分钟内不重复发送信号 (每个币种独立)
          const isInCooldown = (now - symbolState.lastSignalTime) < SIGNAL_COOLDOWN_MS;
          
          if (!isDuplicate && !isInCooldown) {
            // 更新去重状态
            symbolState.lastSignals.set(tf, signal);
            symbolState.lastKlineTimes.set(tf, kline.time);
            symbolState.lastSignalTime = now; // 更新最后信号时间
            // 异步处理信号 (AI 决策 + 追踪)
            // 10m/30m K线直接对应持仓时间
            const holdingDuration = tf as TradeDuration;
            processSignalAsync(signal, cvd.cumulative, indicators.bollinger?.pb, holdingDuration).catch(() => {});
          } else if (isInCooldown && !isDuplicate) {
            // 记录冷却中跳过的信号
            const remainingCooldown = Math.ceil((SIGNAL_COOLDOWN_MS - (now - symbolState.lastSignalTime)) / 1000);
            log.debug(`⏳ [${symbol}] Signal skipped (cooldown: ${remainingCooldown}s remaining) | ${tf} ${signal.type}`);
          }
        }
      }

      // === Tasks 8, 10, 11: 构建增强版 WebSocket 负载 ===
      const payload: EnhancedWebSocketPayload = {
        type: 'UPDATE',
        timestamp: Date.now(),
        symbol,  // 添加币种标识
        data: multiData,
        connection,
        // 新增字段
        marketRegime,
        strategies,
      };

      // 添加胜率统计
      if (Object.keys(cachedStats).length > 0) {
        payload.stats = cachedStats;
      }

      // 广播给所有客户端
      io.emit('update', payload);

      // 兼容旧版 tick 事件 (使用 5m 数据)
      const data5m = multiData['5m'];
      if (data5m) {
        io.emit('tick', {
          symbol,
          timeframe: '5m',
          kline: data5m.kline,
          cvd: { value: data5m.cvd.value, cumulative: data5m.cvd.cumulative },
          indicators: data5m.indicators,
          signal: data5m.signal,
        });
      }
    }

    tickCount++;

    // 每 40 次 (10秒) 输出一次状态日志 (只输出 BTCUSDT)
    if (tickCount % 40 === 0) {
      const btcMarket = getMarketService('BTCUSDT');
      const kline5m = btcMarket.getCurrentKline('5m');
      const stats5m = cachedStats['5m'];
      const balancedSignal = strategies.BALANCED.signal;
      log.debug(
        `📊 🟢 LIVE | ` +
        `Symbols: ${SUPPORTED_SYMBOLS.join(', ')} | ` +
        `Regime: ${marketRegime} | ` +
        `Strategy: ${balancedSignal} | ` +
        `BTC 5m: $${kline5m?.close.toLocaleString() || 'N/A'} | ` +
        `WR: ${stats5m?.winRate24h || 0}% | ` +
        `Clients: ${io?.engine?.clientsCount || 0}`
      );
    }
    } catch (err: any) {
      log.error('Heartbeat error:', { error: err?.message || err });
    }
  }, BROADCAST_INTERVAL);

  log.info(`┌─────────────────────────────────────────`);
  log.info(`│ 💓 Heartbeat Broadcast Started`);
  log.info(`│ Mode: 🟢 Live (Real Binance Data)`);
  log.info(`│ Features: Multi-TF | AI Regime | Chameleon Strategy`);
  log.info(`│ Risk Profiles: CONSERVATIVE | BALANCED | AGGRESSIVE`);
  log.info(`│ Timeframes: ${SUPPORTED_TIMEFRAMES.join(', ')}`);
  log.info(`│ Interval: ${BROADCAST_INTERVAL}ms`);
  log.info(`└─────────────────────────────────────────`);
}

/**
 * 异步处理信号: DeepSeek 交易决策 + 追踪
 * 
 * 新流程:
 * 1. 调用 TradeDecisionService.makeDecision() 判断是否执行
 * 2. 记录到 PerformanceService 追踪
 * 3. 到期后自动调用 reviewTrade() 复盘
 */
async function processSignalAsync(
  signal: Signal,
  cvdValue: number,
  bollingerPb?: number,
  duration: TradeDuration = DEFAULT_DURATION
): Promise<void> {
  const tf = signal.timeframe as Timeframe;
  const signalSymbol = signal.symbol;
  const symbolMarketService = getMarketService(signalSymbol);
  const closes = symbolMarketService.getCloses(tf);
  const highs = symbolMarketService.getHighs(tf);
  const lows = symbolMarketService.getLows(tf);
  const volumes = symbolMarketService.getVolumes(tf);
  
  // 获取完整技术指标 (包含 MACD, EMA, ATR, 动量等)
  const detailedIndicators = IndicatorService.getDetailedIndicators({
    closes,
    highs,
    lows,
    volumes,
  });

  try {
    // Step 1: 构建增强版市场上下文 - 包含所有技术指标
    const marketContext: TradeMarketContext = {
      regime: regimeService.getCurrentRegime(),
      rsi: detailedIndicators.rsi,
      cvd: cvdValue,
      bollingerPosition: detailedIndicators.bollinger 
        ? (detailedIndicators.bollinger.pb < 0 ? 'below_lower' 
          : detailedIndicators.bollinger.pb > 1 ? 'above_upper' 
          : 'middle')
        : null,
      price: signal.price,
      // 新增完整技术指标
      bbUpper: detailedIndicators.bollinger?.upper,
      bbLower: detailedIndicators.bollinger?.lower,
      bbWidth: detailedIndicators.bbWidth ?? undefined,
      macd: detailedIndicators.macd.macd ?? undefined,
      macdHist: detailedIndicators.macd.histogram ?? undefined,
      ema9: detailedIndicators.ema.ema9 ?? undefined,
      ema20: detailedIndicators.ema.ema20 ?? undefined,
      atr: detailedIndicators.atr ?? undefined,
      atrPercent: detailedIndicators.atr && signal.price > 0 
        ? (detailedIndicators.atr / signal.price) * 100 
        : undefined,
      mom5: detailedIndicators.momentum.mom5 ?? undefined,
      mom10: detailedIndicators.momentum.mom10 ?? undefined,
      volRatio: detailedIndicators.volume.ratio ?? undefined,
      macdHistory: detailedIndicators.macd.histogramHistory,
    };

    // Step 2: 调用 TradeDecisionService 进行 AI 决策
    const { decision, tradeId } = await tradeDecisionService.makeDecision(
      signal,
      duration,
      marketContext
    );

    // Step 3: Webhook 决策 (是否推送到下游)
    const shouldPush = webhookService.shouldPush({
      symbol: signalSymbol,
      aiApproved: decision.approved,
      historicalWinRate: decision.historicalWinRate,
    });

    // Step 4: 追踪信号 (带 duration / tradeId / webhookPushed 标记)
    await performanceService.trackSignal(
      signal,
      duration,
      decision.approved,
      decision.confidence,
      tradeId,
      shouldPush.should,
    );

    // Step 5: 推送信号给前端
    if (decision.approved) {
      io.emit('signal', {
        ...signal,
        duration,
        aiApproved: true,
        aiDecision: {
          approved: decision.approved,
          confidence: decision.confidence,
          reason: decision.reason,
          similarCases: decision.similarCases,
          historicalWinRate: decision.historicalWinRate,
        },
        tradeId,
      } as any);

      log.info(
        `🚨✅ Signal Approved [${duration}] | ` +
        `${signal.type} @ $${signal.price.toLocaleString()} | ` +
        `Similar: ${decision.similarCases} (WR: ${decision.historicalWinRate}%) | ` +
        `Confidence: ${decision.confidence}% | ` +
        `Reason: ${decision.reason}`
      );
    } else {
      // 即使拒绝也推送给前端 (让用户知道)
      io.emit('signal', {
        ...signal,
        duration,
        aiApproved: false,
        aiDecision: {
          approved: decision.approved,
          confidence: decision.confidence,
          reason: decision.reason,
          similarCases: decision.similarCases,
          historicalWinRate: decision.historicalWinRate,
        },
        tradeId,
      } as any);

      log.info(
        `🚫❌ Signal Rejected [${duration}] | ` +
        `${signal.type} | ` +
        `Confidence: ${decision.confidence}% | ` +
        `Reason: ${decision.reason}`
      );
    }

    // 保存信号到 Redis
    const signalWithMeta = {
      ...signal,
      duration,
      aiApproved: decision.approved,
      aiConfidence: decision.confidence,
      aiReason: decision.reason,
      similarCases: decision.similarCases,
      historicalWinRate: decision.historicalWinRate,
      tradeId,
    } as any;
    redisService.saveSignal(signalSymbol, signalWithMeta).catch(() => {});

    // Step 6: Webhook 推送 (根据过滤配置决定是否推送)
    if (shouldPush.should) {
      const webhookPayload = webhookService.buildPayload({
        symbol: signalSymbol,
        direction: signal.type.includes('CALL') ? 'CALL' : 'PUT',
        duration,
        timestamp: signal.time,
        strategy: signal.reasons?.[0] || 'unknown',
        aiApproved: decision.approved,
        historicalWinRate: decision.historicalWinRate,
      });
      webhookService.pushSignal(webhookPayload).catch(() => {});
    } else {
      log.debug(`│ 🚫 Webhook skipped: ${shouldPush.reason}`);
    }

  } catch (error) {
    log.error('Failed to process signal', { error });
    // 更新对应币种的状态
    const symbolState = symbolStates.get(signalSymbol);
    if (symbolState) {
      symbolState.lastSignals.set(tf, signal);
    }
    io.emit('signal', signal);
    redisService.saveSignal(signalSymbol, signal).catch(() => {});
  }
}

// ============================================================
// REST API 路由
// ============================================================

/**
 * 创建 Fastify 应用
 */
export async function createApp() {
  // 注册 CORS
  await fastify.register(cors, {
    origin: true,
    credentials: true,
  });

  // 健康检查 API
  fastify.get<{ Reply: HealthResponse }>('/api/health', async () => {
    // 收集所有币种的状态
    const symbolsStatus: Record<string, any> = {};
    for (const symbol of SUPPORTED_SYMBOLS) {
      const ms = getMarketService(symbol);
      symbolsStatus[symbol] = {
        buffers: ms.getAllBufferLengths(),
        connection: ms.getConnectionStatus(),
      };
    }
    
    const btcMarket = getMarketService('BTCUSDT');
    const redisStats = await redisService.getStats();

    return {
      status: 'ok',
      uptime: process.uptime(),
      symbols: SUPPORTED_SYMBOLS,
      timeframes: [...SUPPORTED_TIMEFRAMES],
      mode: 'live',
      symbolsStatus,
      connection: {
        websocket: btcMarket.getConnectionStatus().connected,
        redis: redisStats.connected,
      },
      redis: redisStats,
    };
  });

  // 获取历史数据 API (支持 timeframe 参数和 endTime 懒加载)
  fastify.get('/api/history', async (request) => {
    const t0 = Date.now();
    const { symbol, timeframe, limit, endTime } = request.query as {
      symbol?: string;
      timeframe?: string;
      limit?: string;
      endTime?: string;  // 可选: 获取此时间之前的数据 (秒级时间戳)
    };

    const targetSymbol = symbol || 'BTCUSDT';
    const targetTimeframe = (timeframe || '5m') as Timeframe;
    const targetLimit = parseInt(limit || '500');

    const t1 = Date.now();
    const ms = getMarketService(targetSymbol);
    
    let klines: Candle[];
    let cvd: CVDBar[];
    
    const t2 = Date.now();
    if (endTime) {
      // 懒加载模式: 获取 endTime 之前的数据 (使用二分查找优化)
      const endTimeNum = parseInt(endTime);
      klines = ms.getKlinesBeforeTime(targetTimeframe, endTimeNum, targetLimit);
      cvd = ms.getCVDBeforeTime(targetTimeframe, endTimeNum, targetLimit);
    } else {
      // 默认模式: 使用优化方法获取最新数据
      klines = ms.getLastNKlines(targetTimeframe, targetLimit);
      cvd = ms.getLastNCVD(targetTimeframe, targetLimit);
    }

    const t3 = Date.now();
    // 只在小数据量请求时计算指标 (避免大数据量的性能问题)
    let indicators: { rsi: number[]; bollinger: any[] } = { rsi: [], bollinger: [] };
    if (targetLimit <= 200 && klines.length > 0) {
      const closes = klines.map(k => k.close);
      indicators = IndicatorService.getLastNIndicators(closes, targetLimit);
    }

    const t4 = Date.now();
    log.info(`[PERF] /api/history ${targetSymbol}/${targetTimeframe} limit=${targetLimit} | parse=${t1-t0}ms getMS=${t2-t1}ms getData=${t3-t2}ms indicator=${t4-t3}ms total=${t4-t0}ms`);

    return {
      symbol: targetSymbol,
      timeframe: targetTimeframe,
      mode: 'live',
      klines,
      cvd,
      indicators,
      hasMore: klines.length === targetLimit,
    };
  });

  // 获取当前信号 API (支持 timeframe 参数)
  fastify.get('/api/signal', async (request) => {
    const { symbol, timeframe } = request.query as { symbol?: string; timeframe?: string };
    const targetSymbol = symbol || 'BTCUSDT';
    const targetTimeframe = (timeframe || '5m') as Timeframe;

    const ms = getMarketService(targetSymbol);
    const kline = ms.getCurrentKline(targetTimeframe);
    if (!kline) {
      return { signal: null, symbol: targetSymbol, timeframe: targetTimeframe };
    }

    const closes = ms.getCloses(targetTimeframe);
    const indicators = IndicatorService.getLatestIndicators(closes);
    const cvd = ms.getCurrentCVD(targetTimeframe);

    const signal = StrategyService.analyze({
      price: kline.close,
      cvd: cvd.cumulative,
      rsi: indicators.rsi,
      bollinger: indicators.bollinger,
      symbol: targetSymbol,
      timeframe: targetTimeframe,
    });

    return { signal, symbol: targetSymbol, timeframe: targetTimeframe, mode: 'live' };
  });

  // 获取详细技术指标 API (用于前端指标面板)
  fastify.get('/api/indicators', async (request) => {
    const { symbol, timeframe } = request.query as { symbol?: string; timeframe?: string };
    const targetSymbol = symbol || 'BTCUSDT';
    const targetTimeframe = (timeframe || '10m') as Timeframe;

    const ms = getMarketService(targetSymbol);
    const klines = ms.getLastNKlines(targetTimeframe, 100);
    
    if (klines.length < 30) {
      return {
        symbol: targetSymbol,
        timeframe: targetTimeframe,
        indicators: null,
        error: 'Insufficient data',
      };
    }
    
    const closes = klines.map(k => k.close);
    const highs = klines.map(k => k.high);
    const lows = klines.map(k => k.low);
    const volumes = klines.map(k => k.volume);
    
    const indicators = IndicatorService.getDetailedIndicators({
      closes,
      highs,
      lows,
      volumes,
    });
    
    // 添加当前价格
    const currentPrice = closes[closes.length - 1];
    
    return {
      symbol: targetSymbol,
      timeframe: targetTimeframe,
      currentPrice,
      indicators,
      timestamp: Date.now(),
    };
  });

  // 获取当前 CVD 数据 API
  fastify.get('/api/cvd/current', async (request) => {
    const { symbol, timeframe } = request.query as { symbol?: string; timeframe?: string };
    const targetSymbol = symbol || 'BTCUSDT';
    const targetTimeframe = (timeframe || '10m') as Timeframe;

    const ms = getMarketService(targetSymbol);
    const cvd = ms.getCurrentCVD(targetTimeframe);
    
    return {
      symbol: targetSymbol,
      timeframe: targetTimeframe,
      value: cvd.value,
      cumulative: cvd.cumulative,
      timestamp: Date.now(),
    };
  });

  // 获取信号历史 API
  fastify.get('/api/signals/history', async (request) => {
    const { symbol, limit } = request.query as {
      symbol?: string;
      limit?: string;
    };

    const targetSymbol = symbol || 'BTCUSDT';
    const targetLimit = parseInt(limit || '100');

    const signals = await redisService.loadRecentSignals(targetSymbol, targetLimit);
    return { symbol: targetSymbol, signals };
  });

  // Redis 统计 API
  fastify.get('/api/cache/stats', async () => {
    const stats = await redisService.getStats();
    return stats;
  });

  // K线存储统计 API
  fastify.get('/api/klines/stats', async () => {
    const stats = await klineStorage.getStats();
    const bufferStats: Record<string, Record<string, any>> = {};
    const loadingStatus: Record<string, Record<string, string>> = {};
    
    for (const symbol of SUPPORTED_SYMBOLS) {
      const ms = getMarketService(symbol);
      bufferStats[symbol] = ms.getAllBufferLengths();
      loadingStatus[symbol] = ms.getBackgroundLoadingStatus();
    }
    
    return {
      fileStorage: stats,
      memoryBuffers: bufferStats,
      backgroundLoading: loadingStatus,
      timestamp: Date.now(),
    };
  });

  // Task 6: 胜率统计 API
  fastify.get('/api/stats/performance', async () => {
    const stats = await performanceService.getStats();
    return { stats, timestamp: Date.now() };
  });

  // Task 6: 最近追踪的信号
  fastify.get('/api/stats/signals', async (request) => {
    const { timeframe, limit } = request.query as {
      timeframe?: string;
      limit?: string;
    };
    const tf = (timeframe || '5m') as Timeframe;
    const count = parseInt(limit || '20');
    const signals = await performanceService.getRecentSignals(tf, count);
    return { timeframe: tf, signals };
  });

  // Task 5: LLM 服务状态 API
  fastify.get('/api/llm/status', async () => {
    const stats = llmService.getStats();
    return stats;
  });

  // Task 7: SmartTrader (RAG 交易记忆) 状态 API
  fastify.get('/api/smarttrader/status', async () => {
    const stats = smartTraderService.getStats();
    return stats;
  });

  // Task 7: 获取最近的交易记忆
  fastify.get('/api/smarttrader/memories', async (request) => {
    const { limit } = request.query as { limit?: string };
    const count = parseInt(limit || '10');
    const memories = await smartTraderService.getRecentMemories(count);
    return { memories, total: memories.length };
  });

  // === Tasks 8, 10, 11: 市场状态 API ===
  
  // 获取当前市场状态
  fastify.get('/api/regime/status', async () => {
    const stats = regimeService.getStats();
    return {
      ...stats,
      timestamp: Date.now(),
    };
  });

  // 强制触发市场分析
  fastify.post('/api/regime/analyze', async () => {
    const regime = await regimeService.analyzeRegime();
    const stats = regimeService.getStats();
    return {
      regime,
      analysis: stats.lastAnalysis,
      timestamp: Date.now(),
    };
  });

  // 获取变色龙策略分析 (实时市场分析)
  fastify.get('/api/chameleon', async (request) => {
    const { symbol, timeframe } = request.query as { symbol?: string; timeframe?: string };
    const targetSymbol = symbol || 'BTCUSDT';
    const tf = (timeframe || '5m') as Timeframe;
    
    const ms = getMarketService(targetSymbol);
    const closes = ms.getCloses(tf);
    const kline = ms.getCurrentKline(tf);
    const cvd = ms.getCurrentCVD(tf);
    const regime = regimeService.getCurrentRegime();

    if (!kline || closes.length < 20) {
      return { error: 'Insufficient data', strategies: null };
    }

    const analysis = IndicatorService.analyzeMarket({
      closes,
      currentPrice: kline.close,
      cvdValue: cvd.cumulative,
      regime,
    });

    return {
      symbol: targetSymbol,
      timeframe: tf,
      regime,
      strategies: analysis,
      timestamp: Date.now(),
    };
  });

  // 注册策略配置管理路由 (开关控制)
  await fastify.register(strategiesRoutes, { prefix: '/api' });

  // ============================================================
  // Trade Decision API (DeepSeek + LanceDB)
  // ============================================================

  // 获取交易历史记录
  fastify.get('/api/trades/history', async (request) => {
    const { limit, result } = request.query as { limit?: string; result?: string };
    
    try {
      const trades = await tradeDecisionService.getTradeHistory(
        limit ? parseInt(limit, 10) : 50,
        result as 'win' | 'loss' | 'pending' | undefined
      );
      
      return {
        success: true,
        count: trades.length,
        trades,
      };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || 'Failed to fetch trade history',
        trades: [],
      };
    }
  });

  // 查找相似交易
  fastify.get('/api/trades/similar', async (request) => {
    const { direction, regime, rsi, limit } = request.query as {
      direction?: string;
      regime?: string;
      rsi?: string;
      limit?: string;
    };

    if (!direction || !regime) {
      return {
        success: false,
        error: 'direction and regime are required',
        trades: [],
      };
    }

    try {
      const trades = await tradeDecisionService.findSimilarTrades(
        direction as 'CALL' | 'PUT',
        regime as any,
        rsi ? parseFloat(rsi) : undefined,
        limit ? parseInt(limit, 10) : 5
      );

      // 计算历史胜率
      const completedTrades = trades.filter(t => t.result !== 'PENDING');
      const wins = completedTrades.filter(t => t.result === 'WIN').length;
      const winRate = completedTrades.length > 0 
        ? Math.round((wins / completedTrades.length) * 100) 
        : 0;

      return {
        success: true,
        count: trades.length,
        winRate,
        trades,
      };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || 'Failed to find similar trades',
        trades: [],
      };
    }
  });

  // 重新加载 LanceDB (用于加载外部添加的数据)
  fastify.post('/api/trades/reload', async () => {
    try {
      await tradeDecisionService.initialize();
      const trades = await tradeDecisionService.getTradeHistory(10);
      return {
        success: true,
        message: 'LanceDB reloaded successfully',
        tradeCount: trades.length,
      };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || 'Failed to reload LanceDB',
      };
    }
  });

  // 批量回填 AI 复盘 (用于历史数据补全)
  fastify.post('/api/trades/backfill-reviews', async (request) => {
    const { limit, dryRun } = request.query as { limit?: string; dryRun?: string };
    const maxReviews = limit ? parseInt(limit, 10) : 20;
    const isDryRun = dryRun === 'true';
    
    try {
      // 获取需要复盘的交易
      const allTrades = await tradeDecisionService.getTradeHistory(500);
      const tradesNeedingReview = allTrades.filter(t => 
        t.result !== 'PENDING' && 
        (!t.aiReview || t.aiReview.summary === '交易成功' || t.aiReview.summary === '交易失败')
      ).slice(0, maxReviews);
      
      if (isDryRun) {
        return {
          success: true,
          dryRun: true,
          totalNeedingReview: tradesNeedingReview.length,
          trades: tradesNeedingReview.map(t => ({
            id: t.id,
            symbol: t.symbol,
            result: t.result,
            entryPrice: t.entryPrice,
            exitPrice: t.exitPrice,
          })),
        };
      }
      
      // 执行复盘
      const results: { id: string; success: boolean; summary?: string; error?: string }[] = [];
      
      for (const trade of tradesNeedingReview) {
        try {
          const review = await tradeDecisionService.reviewTrade(
            trade.id,
            trade.exitPrice || trade.entryPrice,
            trade.result as 'WIN' | 'LOSS'
          );
          
          results.push({
            id: trade.id,
            success: !!review,
            summary: review?.summary || '无法生成',
          });
          
          // 避免 API 过载，每次请求间隔 1.5 秒
          await new Promise(resolve => setTimeout(resolve, 1500));
        } catch (error: any) {
          results.push({
            id: trade.id,
            success: false,
            error: error.message || 'Unknown error',
          });
        }
      }
      
      const successCount = results.filter(r => r.success).length;
      
      return {
        success: true,
        processed: results.length,
        successCount,
        failedCount: results.length - successCount,
        results,
      };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || 'Failed to backfill reviews',
      };
    }
  });

  // 获取交易统计
  fastify.get('/api/trades/stats', async () => {
    try {
      const trades = await tradeDecisionService.getTradeHistory(1000);
      const completedTrades = trades.filter(t => t.result !== 'PENDING');
      const wins = completedTrades.filter(t => t.result === 'WIN').length;
      const losses = completedTrades.filter(t => t.result === 'LOSS').length;
      const pending = trades.filter(t => t.result === 'PENDING').length;

      // 按时长统计
      const by10m = completedTrades.filter(t => t.duration === '10m');
      const by30m = completedTrades.filter(t => t.duration === '30m');

      return {
        success: true,
        stats: {
          total: trades.length,
          completed: completedTrades.length,
          pending,
          wins,
          losses,
          winRate: completedTrades.length > 0 
            ? Math.round((wins / completedTrades.length) * 100) 
            : 0,
          by10m: {
            total: by10m.length,
            wins: by10m.filter(t => t.result === 'WIN').length,
            winRate: by10m.length > 0 
              ? Math.round((by10m.filter(t => t.result === 'WIN').length / by10m.length) * 100) 
              : 0,
          },
          by30m: {
            total: by30m.length,
            wins: by30m.filter(t => t.result === 'WIN').length,
            winRate: by30m.length > 0 
              ? Math.round((by30m.filter(t => t.result === 'WIN').length / by30m.length) * 100) 
              : 0,
          },
        },
      };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || 'Failed to get trade stats',
        stats: null,
      };
    }
  });

  // ============================================================
  // Webhook API
  // ============================================================

  // 获取 Webhook 配置
  fastify.get('/api/webhook/config', async () => {
    return {
      success: true,
      config: webhookService.getConfig(),
      stats: webhookService.getStats(),
    };
  });

  // 更新 Webhook URLs
  fastify.post('/api/webhook/urls', async (request) => {
    const { urls } = request.body as { urls: string[] };
    
    if (!Array.isArray(urls)) {
      return { success: false, error: 'urls must be an array' };
    }
    
    webhookService.setUrls(urls);
    
    return {
      success: true,
      config: webhookService.getConfig(),
    };
  });

  // 添加单个 Webhook URL
  fastify.post('/api/webhook/add', async (request) => {
    const { url } = request.body as { url: string };
    
    if (!url) {
      return { success: false, error: 'url is required' };
    }
    
    const added = webhookService.addUrl(url);
    
    return {
      success: added,
      message: added ? 'URL added' : 'URL already exists or invalid',
      config: webhookService.getConfig(),
    };
  });

  // 移除单个 Webhook URL
  fastify.post('/api/webhook/remove', async (request) => {
    const { url } = request.body as { url: string };
    
    if (!url) {
      return { success: false, error: 'url is required' };
    }
    
    const removed = webhookService.removeUrl(url);
    
    return {
      success: removed,
      message: removed ? 'URL removed' : 'URL not found',
      config: webhookService.getConfig(),
    };
  });

  // 启用/禁用 Webhook
  fastify.post('/api/webhook/toggle', async (request) => {
    const { enabled } = request.body as { enabled: boolean };
    
    webhookService.setEnabled(enabled);
    
    return {
      success: true,
      config: webhookService.getConfig(),
    };
  });

  // 测试 Webhook 推送
  fastify.post('/api/webhook/test', async (request) => {
    const { url } = request.body as { url?: string };
    
    const result = await webhookService.testPush(url);
    
    return {
      success: result.success,
      error: result.error,
      message: result.success ? '测试推送成功' : `测试推送失败: ${result.error}`,
    };
  });

  // 更新 Webhook 过滤配置
  fastify.post('/api/webhook/filters', async (request) => {
    const filters = request.body as {
      aiApprovedOnly?: boolean;
      btcEnabled?: boolean;
      ethEnabled?: boolean;
      minWinRate?: number;
    };
    
    const updated = webhookService.updateFilters(filters);
    
    return {
      success: true,
      filters: updated,
      config: webhookService.getConfig(),
    };
  });

  // 更新 Webhook 其他设置（默认推送金额 / 金额策略）
  fastify.post('/api/webhook/settings', async (request) => {
    const body = request.body as { 
      defaultAmount?: string;
      bettingMode?: import('./services/WebhookService.js').BettingMode;
      baseAmount?: string;
      winAmounts?: string[];
      lossAmounts?: string[];
    };

    const updates: any = {};

    if (typeof body.defaultAmount === 'string' && body.defaultAmount.trim() !== '') {
      updates.defaultAmount = body.defaultAmount.trim();
    }

    if (typeof body.bettingMode === 'string') {
      updates.bettingMode = body.bettingMode;
    }

    if (typeof body.baseAmount === 'string' && body.baseAmount.trim() !== '') {
      updates.baseAmount = body.baseAmount.trim();
    }

    if (Array.isArray(body.winAmounts) && body.winAmounts.length >= 3) {
      updates.winAmounts = [
        String(body.winAmounts[0] || ''),
        String(body.winAmounts[1] || ''),
        String(body.winAmounts[2] || ''),
      ];
    }

    if (Array.isArray(body.lossAmounts) && body.lossAmounts.length >= 3) {
      updates.lossAmounts = [
        String(body.lossAmounts[0] || ''),
        String(body.lossAmounts[1] || ''),
        String(body.lossAmounts[2] || ''),
      ];
    }

    if (Object.keys(updates).length === 0) {
      return {
        success: false,
        error: 'No valid settings provided',
        config: webhookService.getConfig(),
      };
    }

    const config = webhookService.updateConfig(updates);

    return {
      success: true,
      config,
    };
  });

  return fastify;
}

// ============================================================
// Task 4.1: WebSocket 服务设置
// ============================================================

/**
 * 启动服务器
 */
export async function startServer() {
  log.info('═══════════════════════════════════════════');
  log.info('  🚀 Starting CryptoPulse Server...');
  log.info('═══════════════════════════════════════════');

  // 连接 Redis
  log.info('[DEBUG] Connecting to Redis...');
  try {
    await redisService.connect();
  } catch (error) {
    log.warn('⚠️ Redis 连接失败，继续运行（无持久化）');
  }
  log.info('[DEBUG] Redis done');

  log.info('[DEBUG] Creating Fastify app...');
  const app = await createApp();
  log.info('[DEBUG] Fastify app created');

  // 启动 HTTP 服务器
  log.info('[DEBUG] Starting HTTP server...');
  await app.listen({ 
    port: config.server.port, 
    host: '0.0.0.0' 
  });
  log.info('[DEBUG] HTTP server started');

  log.info(`┌─────────────────────────────────────────`);
  log.info(`│ 🌐 HTTP Server Started`);
  log.info(`│ Port: ${config.server.port}`);
  log.info(`│ Health: http://localhost:${config.server.port}/api/health`);
  log.info(`└─────────────────────────────────────────`);

  // ❗ 先启动 MarketService 加载数据，然后再开启 Socket.IO
  // 这样客户端连接时就能获取到数据
  log.info(`│ Starting MarketService for ${SUPPORTED_SYMBOLS.length} symbols...`);
  for (const symbol of SUPPORTED_SYMBOLS) {
    const ms = getMarketService(symbol);
    await ms.start(symbol);
    log.info(`│ ✅ ${symbol} MarketService started`);
  }

  // 创建 Socket.IO 服务器
  io = new Server(app.server, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST'],
    },
    // WebSocket 优先
    transports: ['websocket', 'polling'],
  });

  // Socket.IO 连接处理
  io.on('connection', async (socket) => {
    log.info(`🔌 Client Connected: ${socket.id}`);

    // 发送初始化数据 - 所有币种
    const allSymbolsData: Record<string, Record<string, { klines: any[]; cvd: any[] }>> = {};
    
    for (const symbol of SUPPORTED_SYMBOLS) {
      const ms = getMarketService(symbol);
      const symbolData: Record<string, { klines: any[]; cvd: any[] }> = {};
      for (const tf of SUPPORTED_TIMEFRAMES) {
        symbolData[tf] = {
          klines: ms.getPriceBuffer(tf),
          cvd: ms.getCVDBuffer(tf),
        };
      }
      allSymbolsData[symbol] = symbolData;
    }

    // 从 Redis 加载所有币种的历史信号
    const signals: Signal[] = [];
    for (const symbol of SUPPORTED_SYMBOLS) {
      try {
        const symbolSignals = await redisService.loadRecentSignals(symbol, 50);
        signals.push(...symbolSignals);
      } catch (e) {
        // 忽略 Redis 加载错误
      }
    }
    
    // 从 PerformanceService 获取追踪的信号结果，合并到信号中
    const trackedSignalsMap = new Map<string, any>();
    for (const tf of SUPPORTED_TIMEFRAMES) {
      try {
        const trackedSignals = await performanceService.getRecentSignals(tf, 100);
        for (const ts of trackedSignals) {
          // 使用 tradeId 或 timestamp 作为 key
          const key = ts.tradeId || `${ts.symbol}-${ts.timeframe}-${ts.timestamp}`;
          trackedSignalsMap.set(key, ts);
        }
      } catch (e) {
        // 忽略错误
      }
    }
    
    // 合并信号结果
    const mergedSignals = signals.map(sig => {
      const tradeId = (sig as any).tradeId || `${sig.symbol}-${sig.timeframe}-${sig.time}`;
      const tracked = trackedSignalsMap.get(tradeId);
      if (tracked && tracked.result) {
        return {
          ...sig,
          result: tracked.result.toLowerCase() as 'win' | 'loss',
          exitPrice: tracked.exitPrice,
          exitTime: tracked.exitPrice ? Date.now() : undefined,
        };
      }
      return sig;
    });
    
    // 按时间排序 (最新的在前面)
    mergedSignals.sort((a, b) => (b.time || 0) - (a.time || 0));

    socket.emit('init', {
      symbols: SUPPORTED_SYMBOLS,
      timeframes: [...SUPPORTED_TIMEFRAMES],
      mode: 'live',
      allSymbolsData,
      signals: mergedSignals,
    });
    
    log.info(`│ Loaded ${mergedSignals.length} signals (${trackedSignalsMap.size} with results)`);

    // 输出初始化日志
    const btcData = allSymbolsData['BTCUSDT'];
    log.info(`│ Sent init data: ${SUPPORTED_SYMBOLS.join(', ')} | BTC: ${SUPPORTED_TIMEFRAMES.map(tf => `${tf}:${btcData[tf].klines.length}k`).join(', ')}`);

    // 订阅处理 - 现在同时支持所有币种，无需切换
    socket.on('subscribe', async ({ symbol, timeframe }) => {
      log.info(`│ Client ${socket.id} subscribed to ${symbol || 'all'} ${timeframe || 'all'}`);
      
      // 如果指定了 symbol，发送该币种的数据
      if (symbol && SUPPORTED_SYMBOLS.includes(symbol)) {
        const ms = getMarketService(symbol);
        const symbolData: Record<string, { klines: any[]; cvd: any[] }> = {};
        for (const tf of SUPPORTED_TIMEFRAMES) {
          symbolData[tf] = {
            klines: ms.getPriceBuffer(tf),
            cvd: ms.getCVDBuffer(tf),
          };
        }
        
        socket.emit('init', {
          symbols: [symbol],
          timeframes: [...SUPPORTED_TIMEFRAMES],
          mode: 'live',
          allSymbolsData: { [symbol]: symbolData },
          signals: [],
        });
        
        log.info(`│ ✅ Sent ${symbol} data to client`);
      }
    });

    // 断开连接
    socket.on('disconnect', (reason) => {
      log.info(`🔌 Client Disconnected: ${socket.id} (${reason})`);
    });
  });

  log.info(`┌─────────────────────────────────────────`);
  log.info(`│ 🔌 Socket.IO Server Started`);
  log.info(`│ WebSocket: ws://localhost:${config.server.port}`);
  log.info(`└─────────────────────────────────────────`);

  // Task 7: 初始化 SmartTraderService (LanceDB)
  await smartTraderService.initialize();

  // 初始化 TradeDecisionService (LanceDB + DeepSeek)
  await tradeDecisionService.initialize();

  // Tasks 8, 10, 11: 启动 RegimeService (AI 宏观定调) - 使用 BTCUSDT 作为基准
  regimeService.start('BTCUSDT');

  // 启动 PerformanceService (胜率追踪)
  performanceService.setSocketIO(io);  // 设置 Socket.IO 用于推送结果
  performanceService.start();

  // 启动 250ms 心跳推送
  startHeartbeatBroadcast();

  log.info('═══════════════════════════════════════════');
  log.info('  ✅ CryptoPulse Server Ready! (🟢 LIVE)');
  log.info(`  Symbols: ${SUPPORTED_SYMBOLS.join(', ')}`);
  log.info('  Features: Multi-TF | Multi-Symbol | AI Regime | Chameleon Strategy');
  log.info(`  LLM Status: ${llmService.isServiceEnabled() ? '✅ Enabled' : '⚠️ Disabled'}`);
  log.info(`  SmartTrader: ${smartTraderService.isServiceEnabled() ? '✅ Enabled' : '⚠️ Disabled'}`);
  log.info(`  RegimeService: ${regimeService.isServiceEnabled() ? '✅ Enabled' : '⚠️ Disabled (default SIDEWAYS)'}`);
  log.info(`  TradeDecision: ${tradeDecisionService.isServiceEnabled() ? '✅ Enabled' : '⚠️ Disabled'}`);
  log.info('═══════════════════════════════════════════');

  return app.server;
}

// ============================================================
// 优雅退出
// ============================================================

/**
 * 优雅退出 - 清理所有资源
 */
export async function gracefulShutdown(): Promise<void> {
  log.info('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  log.info('  🛑 Starting Graceful Shutdown...');
  log.info('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  // 1. 停止心跳定时器
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
    log.info('│ ✅ Heartbeat timer stopped');
  }

  if (statsUpdateInterval) {
    clearInterval(statsUpdateInterval);
    statsUpdateInterval = null;
    log.info('│ ✅ Stats update timer stopped');
  }

  // 2. 停止 RegimeService
  try {
    await regimeService.stop();
    log.info('│ ✅ RegimeService stopped');
  } catch (e) {
    log.warn('│ ⚠️ RegimeService stop failed');
  }

  // 3. 停止 PerformanceService
  try {
    performanceService.stop();
    log.info('│ ✅ PerformanceService stopped');
  } catch (e) {
    log.warn('│ ⚠️ PerformanceService stop failed');
  }

  // 4. 断开所有 MarketService WebSocket
  for (const symbol of SUPPORTED_SYMBOLS) {
    try {
      const ms = getMarketService(symbol);
      await ms.disconnect();
      log.info(`│ ✅ ${symbol} MarketService disconnected`);
    } catch (e) {
      log.warn(`│ ⚠️ ${symbol} MarketService disconnect failed`);
    }
  }

  // 4.5. 关闭 SmartTraderService
  try {
    await smartTraderService.close();
    log.info('│ ✅ SmartTraderService closed');
  } catch (e) {
    log.warn('│ ⚠️ SmartTraderService close failed');
  }

  // 4.6. 关闭 TradeDecisionService
  try {
    await tradeDecisionService.close();
    log.info('│ ✅ TradeDecisionService closed');
  } catch (e) {
    log.warn('│ ⚠️ TradeDecisionService close failed');
  }

  // 5. 关闭 Socket.IO
  if (io) {
    try {
      io.close();
      log.info('│ ✅ Socket.IO server closed');
    } catch (e) {
      log.warn('│ ⚠️ Socket.IO close failed');
    }
  }

  // 6. 关闭 Fastify HTTP 服务器
  try {
    await fastify.close();
    log.info('│ ✅ Fastify HTTP server closed');
  } catch (e) {
    log.warn('│ ⚠️ Fastify close failed');
  }

  // 7. 断开 Redis
  try {
    await redisService.disconnect();
    log.info('│ ✅ Redis disconnected');
  } catch (e) {
    log.warn('│ ⚠️ Redis disconnect failed');
  }

  log.info('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  log.info('  ✅ All resources cleaned up');
  log.info('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
}
