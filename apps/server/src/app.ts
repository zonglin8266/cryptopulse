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
import path from 'path';
import { config, SUPPORTED_TIMEFRAMES, SUPPORTED_SYMBOLS, HISTORY_PAGE_SIZE, TIMEFRAME_MS, type Timeframe } from './config/index.js';
import { MARKET_REGIMES, type MarketRegime } from './config/strategy.js';
import { log } from './utils/logger.js';
import { trackedSignalToClientSignal } from './utils/signalPayload.js';
import { getMarketService, marketServiceManager } from './services/MarketService.js';
import { IndicatorService } from './services/IndicatorService.js';
import { StrategyService } from './services/StrategyService.js';
import { ConfigurableStrategyService, type HoldingPeriod } from './services/ConfigurableStrategyService.js';
import { shadowRecorderClient } from './services/ShadowRecorderClient.js';
import { ShadowStrategyService } from './services/ShadowStrategyService.js';
import { researchShadowService } from './services/ResearchShadowService.js';
import { redisService } from './services/RedisService.js';
import { klineStorage } from './services/KlineStorageService.js';
import { klineSqliteService } from './services/KlineSqliteService.js';
import { llmService, type VerifiedSignal } from './services/LLMService.js';
import { performanceService, type PerformanceStats } from './services/PerformanceService.js';
import { smartTraderService, type AIConsultResponse } from './services/SmartTraderService.js';
import { regimeService } from './services/RegimeService.js';
import { hmmRegimeService } from './services/HmmRegimeService.js';
import { multiTimeframeRegimeService } from './services/MultiTimeframeRegimeService.js';
import { tradeDecisionService, type TradeDuration, type MarketContext as TradeMarketContext } from './services/TradeDecisionService.js';
import { autopilotLearningService } from './services/AutopilotLearningService.js';
import { webhookService } from './services/WebhookService.js';
import { hibtAutoOrderClient, logHibtAutoOrderResult } from './services/HibtAutoOrderClient.js';
import { strategiesRoutes } from './routes/strategies.js';
import { labRoutes } from './routes/lab.js';
import { deepSimRoutes } from './routes/deepSim.js';
import { autopilotRoutes } from './routes/autopilot.js';
import { marketScanner } from './services/MarketScanner.js';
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
  // 新增: 按策略ID追踪最后信号时间
  lastStrategySignalTimes: Map<string, number>;
  lastAnySignalTime: number;  // 任何策略的最后信号时间
  // 冷却跳过日志控制: 记录最后一次输出冷却日志的策略ID
  lastSkippedStrategyId: string | null;
};
const symbolStates: Map<string, SymbolSignalState> = new Map();

// 初始化每个币种的状态
for (const symbol of SUPPORTED_SYMBOLS) {
  const state: SymbolSignalState = {
    lastSignals: new Map(),
    lastKlineTimes: new Map(),
    lastSignalTime: 0,
    lastStrategySignalTimes: new Map(),
    lastAnySignalTime: 0,
    lastSkippedStrategyId: null,
  };
  for (const tf of SUPPORTED_TIMEFRAMES) {
    state.lastSignals.set(tf, null);
    state.lastKlineTimes.set(tf, 0);
  }
  symbolStates.set(symbol, state);
}

// 信号冷却时间配置
const SAME_STRATEGY_COOLDOWN_MS = 10 * 60 * 1000;  // 同一策略: 10分钟
const DIFF_STRATEGY_COOLDOWN_MS = 5 * 60 * 1000;   // 不同策略: 5分钟 (同币种)
const GLOBAL_COOLDOWN_MS = 5 * 60 * 1000;          // 全局冷却 (跨币种): 5分钟
// 兼容旧代码
const SIGNAL_COOLDOWN_MS = DIFF_STRATEGY_COOLDOWN_MS;

// 全局冷却追踪 (跨币种)
let globalLastSignalTime = 0;

/**
 * 从 Redis 恢复冷却状态 (服务器重启后调用)
 */
async function restoreCooldownState(): Promise<void> {
  try {
    // 恢复全局冷却
    const savedGlobal = await redisService.loadGlobalCooldown();
    if (savedGlobal > 0) {
      globalLastSignalTime = savedGlobal;
      log.info(`✅ Restored global cooldown: ${new Date(savedGlobal).toLocaleTimeString()}`);
    }

    // 恢复每个币种的冷却状态
    for (const symbol of SUPPORTED_SYMBOLS) {
      const saved = await redisService.loadSymbolCooldown(symbol);
      const state = symbolStates.get(symbol);
      if (state && saved.lastSignalTime > 0) {
        state.lastAnySignalTime = saved.lastSignalTime;
        state.lastStrategySignalTimes = saved.strategyTimes;
        log.info(`✅ Restored ${symbol} cooldown: ${new Date(saved.lastSignalTime).toLocaleTimeString()}, strategies: ${saved.strategyTimes.size}`);
      }
    }
  } catch (error) {
    log.warn('⚠️ Failed to restore cooldown state from Redis');
  }
}

/**
 * 保存冷却状态到 Redis (异步，不阻塞主流程)
 */
function saveCooldownState(symbol: string): void {
  const state = symbolStates.get(symbol);
  if (!state) return;
  
  // 异步保存，不等待结果
  redisService.saveGlobalCooldown(globalLastSignalTime).catch(() => {});
  redisService.saveSymbolCooldown(
    symbol, 
    state.lastAnySignalTime, 
    state.lastStrategySignalTimes
  ).catch(() => {});
}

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
// 从 SQLite 缓存获取最新 regime（与表格显示一致）
// ============================================================

/**
 * 从 regime_cache.db 获取最新的 regime
 * 这样策略触发时使用的 regime 与图表显示的一致
 */
async function getRegimeFromSqlite(symbol: string = 'BTC-USDT-SWAP'): Promise<{ regime: MarketRegime; ageSec: number }> {
  const possibleDbPaths = [
    '/app/regime-data/regime_cache.db',
    path.join(process.cwd(), 'apps/regime-service/data/regime_cache.db'),
  ];

  for (const dbPath of possibleDbPaths) {
    try {
      const fs = await import('fs');
      if (!fs.existsSync(dbPath)) continue;

      const Database = (await import('better-sqlite3')).default;
      const db = new Database(dbPath, { readonly: true });

      // 读取最后一条记录（不加时间窗口），并计算新鲜度
      const stmt = db.prepare(`
        SELECT regime, timestamp
        FROM regime_cache
        WHERE symbol = ?
        ORDER BY timestamp DESC
        LIMIT 1
      `);
      const row = stmt.get(symbol) as { regime: string; timestamp: number } | undefined;
      db.close();

      if (row) {
        const regime = (row.regime as MarketRegime) || 'SIDEWAYS';
        const ageSec = Math.max(0, Math.floor(Date.now() / 1000) - (row.timestamp || 0));
        return { regime: (regime === 'BULLISH' || regime === 'BEARISH' || regime === 'SIDEWAYS') ? regime : 'SIDEWAYS', ageSec };
      }
    } catch (e) {
      // 尝试下一个路径
    }
  }

  // 无可用记录时，返回过期标记
  return { regime: 'SIDEWAYS', ageSec: Number.POSITIVE_INFINITY };
}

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
  const REGIME_STALE_SEC = parseInt(process.env.REGIME_STALE_SEC || '180', 10);    // 超过此阈值视为过期，停止触发
  
  // 缓存每个币种的 regime（独立计算）
  const cachedRegimeBySymbol: Map<string, MarketRegime> = new Map([
    ['BTCUSDT', 'SIDEWAYS'],
    ['ETHUSDT', 'SIDEWAYS'],
  ]);
  let lastHmmUpdateTime = 0;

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
  
  // 每 5 秒从 SQLite 缓存更新每个币种的 regime
  const cachedRegimeAgeBySymbol: Map<string, number> = new Map([
    ['BTCUSDT', Number.POSITIVE_INFINITY],
    ['ETHUSDT', Number.POSITIVE_INFINITY],
  ]);
  setInterval(() => {
    // 避免并发请求
    if (Date.now() - lastHmmUpdateTime < 4000) return;
    lastHmmUpdateTime = Date.now();

    // 为每个币种独立获取 regime
    Promise.all([
      getRegimeFromSqlite('BTC-USDT-SWAP'),
      getRegimeFromSqlite('ETH-USDT-SWAP'),
    ]).then(([btc, eth]) => {
      cachedRegimeBySymbol.set('BTCUSDT', btc.regime);
      cachedRegimeBySymbol.set('ETHUSDT', eth.regime);
      cachedRegimeAgeBySymbol.set('BTCUSDT', btc.ageSec);
      cachedRegimeAgeBySymbol.set('ETHUSDT', eth.ageSec);
      log.info(`[Regime独立] BTC=${btc.regime}(${btc.ageSec}s), ETH=${eth.regime}(${eth.ageSec}s)`);
    }).catch(() => {});
  }, 5000);

  heartbeatInterval = setInterval(() => {
    try {
    const now = Date.now();
    void researchShadowService.poll();

    // === Tasks 8, 10, 11: 变色龙策略结果 (使用缓存，每秒更新一次) ===
    let strategies = cachedStrategies;
    const shouldUpdateStrategies = now - lastStrategiesUpdate > 1000;

    // ========================================
    // 多币种循环 - 为每个币种生成信号
    // ========================================
    for (const symbol of SUPPORTED_SYMBOLS) {
      const symbolMarketService = getMarketService(symbol);
      const symbolState = symbolStates.get(symbol)!
      
      // 获取该币种的 regime（独立计算）
      const symbolRegime = cachedRegimeBySymbol.get(symbol) || 'SIDEWAYS';
      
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
            regime: symbolRegime,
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
        // 实时价格触发 - 支持 5m/10m/30m 持仓周期
        // 5m/10m K线由我们从 1m 聚合生成
        // ========================================
        let signal = null as any;
        
        // 对 3m/5m/10m/30m K线生成信号
        if (tf === '3m' || tf === '5m' || tf === '10m' || tf === '15m' || tf === '30m') {
          // 3m/5m/10m/30m 直接使用对应的持仓周期
          const holdingPeriod = tf as HoldingPeriod;
          
          // 使用 1m K线的实时价格 (每秒更新，最灵敏)
          const m1Kline = symbolMarketService.getCurrentKline('1m');
          const realtimePrice = m1Kline?.close || kline.close;

          // 新鲜度守卫：行情数据过期则不触发
          const regimeAgeSec = (cachedRegimeAgeBySymbol as any)?.get(symbol) ?? Number.POSITIVE_INFINITY;
          if (regimeAgeSec > REGIME_STALE_SEC) {
            signal = {
              type: 'NEUTRAL',
              price: kline.close,
              time: Date.now(),
              reasons: [`Regime stale (${regimeAgeSec}s > ${REGIME_STALE_SEC}s) - skip trigger`],
              confidence: 0,
              symbol,
              timeframe: tf,
              regime: symbolRegime,
            } as any;
          } else {
            const shadowEvents = ShadowStrategyService.analyze({
              symbol,
              realtimePrice,
              holdingPeriod,
              regime: symbolRegime,
            });
            if (shadowEvents.length > 0) {
              void shadowRecorderClient.submitMany(shadowEvents);
            }

            // 使用实时价格触发策略检测
            const strategySignal = ConfigurableStrategyService.analyzeRealtime({
              symbol,
              realtimePrice,  // 1m 实时价格
              holdingPeriod: holdingPeriod,  // 5m/10m/30m
              regime: symbolRegime,  // 使用该币种的行情
            });
            
            if (strategySignal) {
              signal = {
                ...strategySignal,
                regime: symbolRegime,  // 添加该币种的行情
              };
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
                regime: symbolRegime,  // 添加该币种的行情
              } as any;
            }
          }
        } else {
          // 其他周期 (1m, 15m) - 不生成信号，只展示数据
          signal = {
            type: 'NEUTRAL',
            price: kline.close,
            time: Date.now(),
            reasons: ['Only 5m/10m/30m signals'],
            confidence: 0,
            symbol,
            timeframe: tf,
            regime: symbolRegime,  // 添加该币种的行情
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
          const strategyId = signal.strategyId || 'unknown';
          
          // 去重逻辑: 同一根 K 线 + 同一方向 = 不重复追踪
          const isDuplicate = lastSignal && 
            lastKlineTime === kline.time && 
            lastSignal.type === signal.type;
          
          // 冷却逻辑:
          // 1. 同一策略: 10分钟冷却 (同币种)
          // 2. 不同策略: 5分钟冷却 (同币种)
          // 3. 全局冷却: 5分钟 (跨币种)
          const lastSameStrategyTime = symbolState.lastStrategySignalTimes.get(strategyId) || 0;
          const lastAnyStrategyTime = symbolState.lastAnySignalTime || 0;
          
          const sameStrategyCooldown = (now - lastSameStrategyTime) < SAME_STRATEGY_COOLDOWN_MS;
          const diffStrategyCooldown = (now - lastAnyStrategyTime) < DIFF_STRATEGY_COOLDOWN_MS;
          const globalCooldown = (now - globalLastSignalTime) < GLOBAL_COOLDOWN_MS;
          
          // 综合冷却检查: 任意一个冷却生效都跳过
          const isInCooldown = sameStrategyCooldown || diffStrategyCooldown || globalCooldown;
          
          if (!isDuplicate && !isInCooldown) {
            // 更新去重状态
            symbolState.lastSignals.set(tf, signal);
            symbolState.lastKlineTimes.set(tf, kline.time);
            symbolState.lastSignalTime = now;
            // 更新策略级别的冷却追踪
            symbolState.lastStrategySignalTimes.set(strategyId, now);
            symbolState.lastAnySignalTime = now;
            // 更新全局冷却
            globalLastSignalTime = now;
            // 清空跳过记录 (新信号被接受后，下次跳过要重新输出日志)
            symbolState.lastSkippedStrategyId = null;
            // 保存冷却状态到 Redis (防止服务器重启后冷却失效)
            saveCooldownState(symbol);
            log.info(`✅ [${symbol}] Signal ACCEPTED | ${tf} ${signal.type} | Strategy: ${strategyId}`);
            // 异步处理信号 (AI 决策 + 追踪)
            // 5m/10m/30m K线直接对应持仓时间
            const holdingDuration = tf as TradeDuration;
            processSignalAsync(signal, cvd.cumulative, indicators.bollinger?.pb, holdingDuration).catch(() => {});
          } else if (!isDuplicate) {
            // 只在第一次跳过时输出日志 (避免每秒刷屏)
            if (symbolState.lastSkippedStrategyId !== strategyId) {
              let cooldownType = '全局';
              let cooldownMs = DIFF_STRATEGY_COOLDOWN_MS;
              let baseTime = lastAnyStrategyTime;
              
              if (sameStrategyCooldown) {
                cooldownType = '同策略';
                cooldownMs = SAME_STRATEGY_COOLDOWN_MS;
                baseTime = lastSameStrategyTime;
              } else if (globalCooldown) {
                cooldownType = '跨币种';
                cooldownMs = GLOBAL_COOLDOWN_MS;
                baseTime = globalLastSignalTime;
              }
              
              const remainingCooldown = Math.ceil((cooldownMs - (now - baseTime)) / 1000);
              log.info(`⏳ [${symbol}] Signal SKIPPED (${cooldownType}冷却: ${remainingCooldown}s) | ${tf} ${signal.type} | Strategy: ${strategyId}`);
              symbolState.lastSkippedStrategyId = strategyId;
            }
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
        // 新增字段 - 使用该币种的 regime
        marketRegime: symbolRegime,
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
      const btcRegime = cachedRegimeBySymbol.get('BTCUSDT') || 'SIDEWAYS';
      log.debug(
        `📊 🟢 LIVE | ` +
        `Symbols: ${SUPPORTED_SYMBOLS.join(', ')} | ` +
        `Regime: BTC=${btcRegime} ETH=${cachedRegimeBySymbol.get('ETHUSDT') || 'SIDEWAYS'} | ` +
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
    // 获取 HMM 行情
    let currentRegime = 'SIDEWAYS';
    try {
      const hmmRegime = await hmmRegimeService.getCurrentRegime('BTC-USDT-SWAP');
      if (hmmRegime) {
        currentRegime = hmmRegime.regime;
      } else {
        currentRegime = regimeService.getCurrentRegime();
      }
    } catch {
      currentRegime = regimeService.getCurrentRegime();
    }
    
    const marketContext: TradeMarketContext = {
      regime: currentRegime,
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
    signal.decisionContext = {
      ...signal.decisionContext,
      timeframe: signal.decisionContext?.timeframe || tf,
      rsi: signal.decisionContext?.rsi ?? (
        Number.isFinite(detailedIndicators.rsi) ? detailedIndicators.rsi : null
      ),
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
      duration,  // 传入时长用于 5m/10m/30m 过滤
    });

    // Step 4: 追踪信号 (带 duration / tradeId / webhookPushed / aiDecision 标记)
    const aiDecision = {
      approved: decision.approved,
      confidence: decision.confidence,
      reason: decision.reason,
      similarCases: decision.similarCases,
      historicalWinRate: decision.historicalWinRate,
    };
    const tracked = await performanceService.trackSignal(
      signal,
      duration,
      decision.approved,
      decision.confidence,
      tradeId,
      shouldPush.should,
      aiDecision,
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

    // 信号已通过 performanceService.trackSignal() 保存到 Redis
    // 不再重复存储到 CP:signals:{symbol}

    // Step 6: Webhook 推送 (根据过滤配置决定是否推送)
    if (shouldPush.should) {
      const webhookPayload = webhookService.buildPayload({
        symbol: signalSymbol,
        direction: signal.type.includes('CALL') ? 'CALL' : 'PUT',
        duration,
        timestamp: signal.time,
        strategy: signal.reasons?.[0] || 'unknown',
        strategyId: signal.strategyId,
        aiApproved: decision.approved,
        historicalWinRate: decision.historicalWinRate,
        price: tracked.entryPrice,  // 行权价 (追踪时刻可成交价), 供下游滑点审计
      });
      webhookService.pushSignal(webhookPayload, 'signal', duration).catch(() => {});
      hibtAutoOrderClient
        .submitAcceptedSignal(signal, duration, tracked.entryPrice)
        .then(logHibtAutoOrderResult)
        .catch((error) => {
          log.warn('HIBT auto order request failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        });
    } else {
      // info 级: 前向采集期间必须能从日志看出信号为何没到 recorder
      log.info(`│ 🚫 Webhook skipped: ${shouldPush.reason}`);
    }

  } catch (error) {
    log.error('Failed to process signal', { error });
    // 更新对应币种的状态
    const symbolState = symbolStates.get(signalSymbol);
    if (symbolState) {
      symbolState.lastSignals.set(tf, signal);
    }
    io.emit('signal', signal);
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

  fastify.get('/api/shadow/status', async () => {
    return ShadowStrategyService.status();
  });

  fastify.get('/api/research-shadow/health', async () => {
    return researchShadowService.health();
  });

  // 获取历史数据 API (支持 timeframe 参数和 endTime 懒加载)
  // v5.0: BTCUSDT 使用 Tardis Parquet 数据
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
    const pageCap = HISTORY_PAGE_SIZE[targetTimeframe] ?? 500;
    let targetLimit = parseInt(limit || String(pageCap));
    if (!Number.isFinite(targetLimit) || targetLimit <= 0) targetLimit = pageCap;
    targetLimit = Math.min(targetLimit, pageCap);

    // NOTE: Tardis Parquet 仅用于回测服务，前端继续使用 MarketService 实时数据

    const t1 = Date.now();
    const ms = getMarketService(targetSymbol);
    
    let klines: Candle[];
    let cvd: CVDBar[];
    
    const t2 = Date.now();
    if (endTime) {
      // 懒加载模式: endTime 之前的数据
      const endTimeNum = parseInt(endTime);
      klines = ms.getKlinesBeforeTimeSmart(targetTimeframe, endTimeNum, targetLimit);
      // 从 SQLite 加载对应时间范围的 CVD
      if (klines.length > 0) {
        const startKlineTime = klines[0].time;
        const endKlineTime = klines[klines.length - 1].time;
        cvd = klineSqliteService.getCVDByTimeRange(targetSymbol, targetTimeframe, startKlineTime, endKlineTime);
      } else {
        cvd = [];
      }
    } else {
      // 默认模式: 使用优化方法获取最新数据（直接从内存）
      klines = ms.getLastNKlines(targetTimeframe, targetLimit);
      // 根据 K线时间范围获取对应的 CVD
      if (klines.length > 0) {
        const startKlineTime = klines[0].time;
        const endKlineTime = klines[klines.length - 1].time;
        // 优先从内存获取
        const memoryCvd = ms.getLastNCVD(targetTimeframe, targetLimit);
        
        // 检查内存 CVD 是否覆盖 K线时间范围
        // CVD 是周期结束时才保存，所以最后一条 CVD 会比 K线晚一个周期
        // 容差设为周期长度 + 2分钟缓冲
        const tfSeconds = Math.floor(TIMEFRAME_MS[targetTimeframe] / 1000);
        const tolerance = tfSeconds + 120; // 周期长度 + 2分钟
        const lastCvdTime = memoryCvd.length > 0 ? memoryCvd[memoryCvd.length - 1].time : 0;
        const firstCvdTime = memoryCvd.length > 0 ? memoryCvd[0].time : 0;
        const isCvdAligned = memoryCvd.length > 0 && 
          lastCvdTime >= endKlineTime - tolerance &&
          firstCvdTime <= startKlineTime;
        
        log.debug(`[CVD] ${targetTimeframe} | klines: ${startKlineTime}-${endKlineTime} | cvd: ${firstCvdTime}-${lastCvdTime} | aligned: ${isCvdAligned} | tolerance: ${tolerance}s | count: ${memoryCvd.length}`);
        
        if (isCvdAligned) {
          cvd = memoryCvd;
        } else {
          // 内存 CVD 不对齐，尝试从 SQLite 加载
          const sqliteCvd = klineSqliteService.getCVDByTimeRange(targetSymbol, targetTimeframe, startKlineTime, endKlineTime);
          // 只有当 SQLite CVD 覆盖了大部分 K线时间范围时才使用
          const isSqliteCvdAligned = sqliteCvd.length > 0 && 
            sqliteCvd[sqliteCvd.length - 1].time >= endKlineTime - 120;
          
          if (isSqliteCvdAligned) {
            cvd = sqliteCvd;
          } else {
            cvd = []; // 让前端回退到计算的 CVD
          }
        }
      } else {
        cvd = [];
      }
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

  // 获取信号历史 API (所有时间帧)
  fastify.get('/api/signals/history', async (request) => {
    const { symbol, limit } = request.query as {
      symbol?: string;
      limit?: string;
    };

    const targetSymbol = symbol || 'BTCUSDT';
    const targetLimit = limit ? parseInt(limit) : 10000;

    // 从 PerformanceService 获取所有时间帧的信号
    const allSignals: any[] = [];
    for (const tf of SUPPORTED_TIMEFRAMES) {
      const trackedSignals = await performanceService.getRecentSignals(tf, targetLimit);
      for (const ts of trackedSignals) {
        if (ts.symbol === targetSymbol) {
          allSignals.push(trackedSignalToClientSignal(ts));
        }
      }
    }
    
    // 按时间排序 (最新的在前面) 并截取
    allSignals.sort((a, b) => (b.time || 0) - (a.time || 0));
    const signals = allSignals.slice(0, targetLimit);
    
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

  // K线数据缺口检测 API
  fastify.get('/api/klines/gaps', async (request) => {
    const { symbol, days } = request.query as { symbol?: string; days?: string };
    const targetSymbol = symbol || 'BTCUSDT';
    const targetDays = parseInt(days || '7');
    
    const { klineSqliteService } = await import('./services/KlineSqliteService.js');
    const gaps = klineSqliteService.findGaps(targetSymbol, 20, 5, targetDays);
    
    return {
      symbol: targetSymbol,
      days: targetDays,
      gapCount: gaps.length,
      totalMissingMinutes: gaps.reduce((sum, g) => sum + g.minutes, 0),
      gaps: gaps.map(g => ({
        start: new Date(g.start * 1000).toISOString(),
        end: new Date(g.end * 1000).toISOString(),
        minutes: g.minutes,
      })),
      timestamp: Date.now(),
    };
  });

  // K线数据补缺 API
  fastify.post('/api/klines/fill-gaps', async (request) => {
    const { symbol, maxGaps } = request.query as { symbol?: string; maxGaps?: string };
    const targetSymbol = symbol || 'BTCUSDT';
    const maxGapsCount = parseInt(maxGaps || '10');
    
    const { klineSqliteService } = await import('./services/KlineSqliteService.js');
    const ms = getMarketService(targetSymbol);
    const ccxtSymbol = targetSymbol === 'BTCUSDT' ? 'BTC/USDT:USDT' : 'ETH/USDT:USDT';
    
    // 检测缺口
    const gaps = klineSqliteService.findGaps(targetSymbol, maxGapsCount, 5, 7);
    
    if (gaps.length === 0) {
      return {
        symbol: targetSymbol,
        message: '没有检测到数据缺口',
        filled: 0,
        timestamp: Date.now(),
      };
    }
    
    let totalFilled = 0;
    const results: any[] = [];
    
    for (const gap of gaps) {
      try {
        // 从 OKX API 拉取缺口数据
        const gapKlines = await ms.fillGapFromApi(ccxtSymbol, gap.start, gap.minutes);
        
        if (gapKlines.length > 0) {
          const filled = klineSqliteService.fillGap(targetSymbol, gap.start, gap.end, gapKlines);
          totalFilled += filled;
          results.push({
            start: new Date(gap.start * 1000).toISOString(),
            end: new Date(gap.end * 1000).toISOString(),
            minutes: gap.minutes,
            filled,
          });
        }
        
        // 防止 API 过载
        await new Promise(r => setTimeout(r, 200));
      } catch (error: any) {
        log.error(`补缺失败: ${gap.start} ~ ${gap.end}`, { error: error.message });
      }
    }
    
    return {
      symbol: targetSymbol,
      gapsFound: gaps.length,
      totalFilled,
      results,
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

  // 按 duration 清空信号 (Redis 中的实时预测记录)
  fastify.delete('/api/stats/signals/clear', async (request) => {
    const { confirm, duration } = request.query as { 
      confirm?: string; 
      duration?: '3m' | '5m' | '10m' | '15m' | '30m';
    };

    if (confirm !== 'yes') {
      return {
        success: false,
        error: 'Please add ?confirm=yes&duration=3m|5m|10m|30m',
      };
    }

    if (!duration || !['3m', '5m', '10m', '15m', '30m'].includes(duration)) {
      return {
        success: false,
        error: 'duration must be one of: 3m, 5m, 10m, 30m',
      };
    }
    
    try {
      const result = await performanceService.clearSignalsByDuration(duration);
      return {
        success: true,
        message: `已删除 ${result.deleted} 条 ${duration} 信号，保留 ${result.kept} 条`,
        ...result,
      };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || 'Failed to clear signals',
      };
    }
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

  // === HMM 行情识别 API ===
  
  // 获取 HMM 行情状态
  fastify.get('/api/regime/hmm', async (request) => {
    const { symbol } = request.query as { symbol?: string };
    const targetSymbol = symbol || 'BTC-USDT-SWAP';
    
    const hmmRegime = await hmmRegimeService.getCurrentRegime(targetSymbol);
    const isAvailable = hmmRegimeService.isServiceAvailable();
    
    if (!hmmRegime) {
      return {
        available: isAvailable,
        regime: null,
        message: isAvailable ? '服务正在初始化' : 'HMM 服务不可用',
        timestamp: Date.now(),
      };
    }
    
    return {
      available: true,
      regime: hmmRegime,
      timestamp: Date.now(),
    };
  });

  // === Sniper 行情识别 API (代理到 regime-service) ===
  
  // 获取 Sniper 行情状态 (代理到 Python 服务)
  fastify.get('/api/regime/current', async (request) => {
    const { symbol } = request.query as { symbol?: string };
    const targetSymbol = symbol || 'BTC-USDT-SWAP';
    
    const REGIME_SERVICE_URL = process.env.HMM_SERVICE_URL || 'http://localhost:3010';
    
    try {
      const response = await fetch(
        `${REGIME_SERVICE_URL}/api/regime/current?symbol=${encodeURIComponent(targetSymbol)}`,
        { signal: AbortSignal.timeout(15000) }
      );
      
      if (!response.ok) {
        return {
          available: false,
          regime: 'Noise',
          regime_cn: '服务不可用',
          message: `Sniper 服务返回错误: ${response.status}`,
          timestamp: Date.now(),
        };
      }
      
      const data = await response.json() as any;
      return {
        available: true,
        regime: data.regime,
        regime_cn: data.regime_cn,
        confidence: data.confidence,
        features: data.features,
        source: 'sniper_v3',
        timestamp: Date.now(),
      };
    } catch (error: any) {
      log.warn(`Sniper regime service error: ${error.message}`);
      return {
        available: false,
        regime: 'Noise',
        regime_cn: '服务不可用',
        message: error.message,
        timestamp: Date.now(),
      };
    }
  });

  // 获取 HMM 行情历史
  fastify.get('/api/regime/hmm/history', async (request) => {
    const { symbol, limit } = request.query as { symbol?: string; limit?: string };
    const targetSymbol = symbol || 'BTC-USDT-SWAP';
    const count = parseInt(limit || '100');
    
    const history = await hmmRegimeService.getRegimeHistory(targetSymbol, count);
    
    return {
      symbol: targetSymbol,
      count: history.length,
      history,
      timestamp: Date.now(),
    };
  });

  // 获取所有行情类型信息
  fastify.get('/api/regime/hmm/info', async () => {
    const regimes = hmmRegimeService.getAllRegimeInfo();
    return {
      regimes,
      timestamp: Date.now(),
    };
  });

  // 获取 HMM 服务状态
  fastify.get('/api/regime/hmm/stats', async () => {
    const stats = hmmRegimeService.getStats();
    return {
      ...stats,
      timestamp: Date.now(),
    };
  });

  // 多时间周期行情计算 API - v4.0: 优先从 SQLite 读取历史数据
  fastify.get('/api/regime/multi-timeframe', async (request) => {
    const { symbol, timeframe, limit, startTime, endTime } = request.query as {
      symbol?: string;
      timeframe?: string;
      limit?: string;
      startTime?: string; // v4.0: 支持时间范围查询
      endTime?: string;
    };
    
    const targetSymbol = symbol || 'BTCUSDT';
    const tf = (timeframe || '5m') as Timeframe;
    const count = parseInt(limit || '500');
    const startTs = startTime ? parseInt(startTime) : undefined;
    const endTs = endTime ? parseInt(endTime) : undefined;
    
    // v4.0: 将 BTCUSDT 转换为 OKX 格式
    const okxSymbol = targetSymbol === 'BTCUSDT' ? 'BTC-USDT-SWAP' : 'ETH-USDT-SWAP';
    
    // v4.0: 行情类型与颜色映射
    const regimeColorMap: Record<string, { regime_cn: string; color: string }> = {
      'BULLISH': { regime_cn: '上涨', color: '#22C55E' },
      'BEARISH': { regime_cn: '下跌', color: '#EF4444' },
      'SIDEWAYS': { regime_cn: '震荡', color: '#94A3B8' },
    };
    
    try {
      // v4.0: 尝试从 SQLite 读取历史行情数据
      const possibleDbPaths = [
        '/app/regime-data/regime_cache.db',
        path.join(process.cwd(), 'apps/regime-service/data/regime_cache.db'),
      ];
      
      let regimesFromDb: { time: number; regime: string; regime_cn: string; color: string; confidence: number; direction: string }[] = [];
      
      for (const dbPath of possibleDbPaths) {
        try {
          const fs = await import('fs');
          if (!fs.existsSync(dbPath)) continue;
          
          const Database = (await import('better-sqlite3')).default;
          const db = new Database(dbPath, { readonly: true });
          
          // v4.0: 支持指定时间范围查询（用于加载更多历史）
          let queryStartTime: number;
          let queryEndTime: number;
          let queryKlines: Candle[] = [];
          
          if (startTs && endTs) {
            // 指定时间范围查询
            queryStartTime = startTs;
            queryEndTime = endTs;
            log.debug(`[Regime API] Query by time range: ${startTs} ~ ${endTs}`);
          } else {
            // 默认模式：与 /api/history 使用相同的数据范围
            const marketService = getMarketService(targetSymbol);
            queryKlines = marketService.getLastNKlines(tf, count);
            if (queryKlines.length === 0) {
              db.close();
              continue;
            }
            queryStartTime = queryKlines[0].time;
            queryEndTime = queryKlines[queryKlines.length - 1].time;
          }
          
          if (queryStartTime && queryEndTime) {
            
            // 查询时间范围内的所有行情记录
            const stmt = db.prepare(`
              SELECT timestamp, regime, confidence 
              FROM regime_cache 
              WHERE symbol = ? AND timestamp BETWEEN ? AND ?
              ORDER BY timestamp ASC
            `);
            const rows = stmt.all(okxSymbol, queryStartTime, queryEndTime) as { timestamp: number; regime: string; confidence: number }[];
            
            if (rows.length > 0) {
              // 构建时间戳到行情的映射（取最新的记录）
              const regimeByTime = new Map<number, { regime: string; confidence: number }>();
              for (const row of rows) {
                regimeByTime.set(row.timestamp, { regime: row.regime, confidence: row.confidence });
              }
              
              // v4.0: 如果指定了时间范围，直接按时间点返回（每 5 分钟一个点）
              if (startTs && endTs) {
                // 生成时间点序列（5分钟间隔）
                const timePoints: number[] = [];
                const interval = tf === '1m' ? 60 : tf === '3m' ? 180 : tf === '5m' ? 300 : tf === '10m' ? 600 : tf === '15m' ? 900 : tf === '30m' ? 1800 : 3600;
                for (let t = queryStartTime; t <= queryEndTime; t += interval) {
                  timePoints.push(t);
                }
                
                let lastRegime = { regime: 'SIDEWAYS', confidence: 0.7 };
                regimesFromDb = timePoints.map(t => {
                  let found = regimeByTime.get(t);
                  if (!found) {
                    for (let searchT = t; searchT >= t - 300; searchT -= 60) {
                      found = regimeByTime.get(searchT);
                      if (found) break;
                    }
                  }
                  if (found) lastRegime = found;
                  
                  const info = regimeColorMap[lastRegime.regime] || regimeColorMap['SIDEWAYS'];
                  return {
                    time: t,
                    regime: lastRegime.regime,
                    regime_cn: info.regime_cn,
                    color: info.color,
                    confidence: lastRegime.confidence || 0.7,
                    direction: lastRegime.regime === 'SIDEWAYS' ? 'NEUTRAL' : lastRegime.regime,
                  };
                });
              } else {
                // 默认模式：为每个 K线时间点找到对应的行情
                let lastRegime = { regime: 'SIDEWAYS', confidence: 0.7 };
                regimesFromDb = queryKlines.map(candle => {
                // 查找该 K线时间点或之前最近的行情记录
                // 先精确匹配，再向前找 5 分钟内的记录
                let found = regimeByTime.get(candle.time);
                if (!found) {
                  // 向前查找 5 分钟内的记录
                  for (let t = candle.time; t >= candle.time - 300; t -= 60) {
                    found = regimeByTime.get(t);
                    if (found) break;
                  }
                }
                
                if (found) {
                  lastRegime = found;
                }
                
                const info = regimeColorMap[lastRegime.regime] || regimeColorMap['SIDEWAYS'];
                return {
                  time: candle.time,
                  regime: lastRegime.regime,
                  regime_cn: info.regime_cn,
                  color: info.color,
                  confidence: lastRegime.confidence || 0.7,
                  direction: lastRegime.regime === 'SIDEWAYS' ? 'NEUTRAL' : lastRegime.regime,
                };
              });
              }
              
              db.close();
              log.debug(`[Regime API] Returned ${regimesFromDb.length} regimes from SQLite`);
              
              return {
                success: true,
                symbol: targetSymbol,
                timeframe: tf,
                count: regimesFromDb.length,
                regimes: regimesFromDb,
                source: 'sqlite',
              };
            }
          }
          db.close();
        } catch (dbError) {
          // 尝试下一个路径
        }
      }
      
      // 回退: 实时计算
      const marketService = getMarketService(targetSymbol);
      const buffer = marketService.getPriceBuffer(tf);
      const candles = buffer.slice(-Math.min(count + 50, buffer.length));
      
      if (candles.length < 50) {
        return {
          success: false,
          error: 'Insufficient data',
          symbol: targetSymbol,
          timeframe: tf,
          count: 0,
          regimes: [],
        };
      }
      
      // 计算历史行情
      const regimes = multiTimeframeRegimeService.calculateHistoricalRegimes(
        candles as Candle[],
        tf,
        50
      );
      
      // v4.0: 将 6 种行情类型转换为简化的 3 种
      const convertToSimpleRegime = (r: typeof regimes[0]) => {
        if (r.direction === 'BULLISH') {
          return { regime: 'BULLISH', regime_cn: '上涨', color: '#22C55E' };
        } else if (r.direction === 'BEARISH') {
          return { regime: 'BEARISH', regime_cn: '下跌', color: '#EF4444' };
        } else {
          return { regime: 'SIDEWAYS', regime_cn: '震荡', color: '#94A3B8' };
        }
      };
      
      const formattedRegimes = regimes.map(r => {
        const simple = convertToSimpleRegime(r);
        return {
          time: r.timestamp,
          regime: simple.regime,
          regime_cn: simple.regime_cn,
          color: simple.color,
          confidence: r.confidence,
          direction: r.direction,
        };
      });
      
      return {
        success: true,
        symbol: targetSymbol,
        timeframe: tf,
        count: formattedRegimes.length,
        regimes: formattedRegimes,
        source: 'calculated',
      };
    } catch (error: any) {
      log.error(`Multi-timeframe regime calculation failed: ${error.message}`);
      return {
        success: false,
        error: error.message,
        symbol: targetSymbol,
        timeframe: tf,
        count: 0,
        regimes: [],
      };
    }
  });
  
  // 批量获取历史 K 线的行情状态 (用于 K 线图可视化)
  fastify.get('/api/regime/hmm/batch', async (request) => {
    const { symbol, limit, timeframe, startTime, endTime } = request.query as { 
      symbol?: string; 
      limit?: string;
      timeframe?: string;
      startTime?: string;
      endTime?: string;
    };
    const targetSymbol = symbol || 'BTC-USDT-SWAP';
    const count = parseInt(limit || '500');
    const tf = timeframe || '5m';
    
    const HMM_SERVICE_URL = process.env.HMM_SERVICE_URL || 'http://localhost:3010';
    
    try {
      let url = `${HMM_SERVICE_URL}/api/regime/batch?symbol=${encodeURIComponent(targetSymbol)}&limit=${count}&timeframe=${encodeURIComponent(tf)}`;
      if (startTime) url += `&startTime=${startTime}`;
      if (endTime) url += `&endTime=${endTime}`;
      
      const response = await fetch(url, {
        method: 'GET',
        signal: AbortSignal.timeout(30000), // 30秒超时
      });
      
      if (!response.ok) {
        return {
          success: false,
          error: `HMM 服务返回错误: ${response.status}`,
          symbol: targetSymbol,
          timeframe: tf,
          count: 0,
          regimes: [],
        };
      }
      
      const data = await response.json() as { symbol: string; timeframe: string; count: number; regimes: any[] };
      return {
        success: true,
        ...data,
      };
    } catch (error: any) {
      log.error(`批量行情预测失败: ${error.message}`);
      return {
        success: false,
        error: error.message,
        symbol: targetSymbol,
        timeframe: tf,
        count: 0,
        regimes: [],
      };
    }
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

  // 注册 Factor Lab 路由
  await fastify.register(labRoutes, { prefix: '/api' });

  // 注册深度模拟路由
  await fastify.register(deepSimRoutes, { prefix: '/api' });

  // 注册 Autopilot 路由
  await fastify.register(autopilotRoutes, { prefix: '/api' });

  // ==========================================================
  // Tardis Flow 数据 API (v5.0)
  // ==========================================================
  
  // 获取 Flow 历史数据
  fastify.get('/api/flow/history', async (request) => {
    const { symbol, startDate, endDate, limit } = request.query as {
      symbol?: string;
      startDate?: string;  // YYYY-MM-DD
      endDate?: string;    // YYYY-MM-DD
      limit?: string;
    };
    
    try {
      const { TardisDataService } = await import('./services/TardisDataService.js');
      const tardis = TardisDataService.getInstance();
      await tardis.init();
      
      const targetLimit = parseInt(limit || '500');
      
      // 如果指定了日期范围
      if (startDate && endDate) {
        const startTime = Math.floor(new Date(startDate + 'T00:00:00Z').getTime() / 1000);
        const endTime = Math.floor(new Date(endDate + 'T23:59:59Z').getTime() / 1000);
        const flowBars = await tardis.getFlowBars(startTime, endTime);
        
        return {
          success: true,
          symbol: symbol || 'BTC-USDT-SWAP',
          count: flowBars.length,
          data: flowBars.slice(-targetLimit),
        };
      } else {
        // 获取最新数据
        const flowBars = await tardis.getLatestFlowBars(targetLimit);
        
        return {
          success: true,
          symbol: symbol || 'BTC-USDT-SWAP',
          count: flowBars.length,
          data: flowBars,
        };
      }
    } catch (error: any) {
      log.error(`[Flow API] Error: ${error.message}`);
      return {
        success: false,
        error: error.message,
      };
    }
  });
  
  // 获取 Flow 因子
  fastify.get('/api/flow/factors', async (request) => {
    const { startDate, endDate } = request.query as {
      startDate?: string;
      endDate?: string;
    };
    
    try {
      const { TardisDataService } = await import('./services/TardisDataService.js');
      const tardis = TardisDataService.getInstance();
      await tardis.init();
      
      if (!startDate || !endDate) {
        return {
          success: false,
          error: 'startDate and endDate are required (YYYY-MM-DD)',
        };
      }
      
      const startTime = Math.floor(new Date(startDate + 'T00:00:00Z').getTime() / 1000);
      const endTime = Math.floor(new Date(endDate + 'T23:59:59Z').getTime() / 1000);
      const factors = await tardis.getFlowFactors(startTime, endTime);
      
      return {
        success: true,
        count: factors.length,
        factors,
      };
    } catch (error: any) {
      log.error(`[Flow Factors API] Error: ${error.message}`);
      return {
        success: false,
        error: error.message,
      };
    }
  });
  
  // 获取聚合 K 线 (1h, 4h 等)
  fastify.get('/api/flow/aggregated', async (request) => {
    const { startDate, endDate, intervalMinutes } = request.query as {
      startDate?: string;
      endDate?: string;
      intervalMinutes?: string;
    };
    
    try {
      const { TardisDataService } = await import('./services/TardisDataService.js');
      const tardis = TardisDataService.getInstance();
      await tardis.init();
      
      if (!startDate || !endDate) {
        return {
          success: false,
          error: 'startDate and endDate are required (YYYY-MM-DD)',
        };
      }
      
      const startTime = Math.floor(new Date(startDate + 'T00:00:00Z').getTime() / 1000);
      const endTime = Math.floor(new Date(endDate + 'T23:59:59Z').getTime() / 1000);
      const interval = parseInt(intervalMinutes || '60');
      const bars = tardis.getAggregatedBars(startTime, endTime, interval);
      
      return {
        success: true,
        count: bars.length,
        intervalMinutes: interval,
        data: bars,
      };
    } catch (error: any) {
      log.error(`[Flow Aggregated API] Error: ${error.message}`);
      return {
        success: false,
        error: error.message,
      };
    }
  });
  
  // 获取数据范围信息
  fastify.get('/api/flow/info', async () => {
    try {
      const { TardisDataService } = await import('./services/TardisDataService.js');
      const tardis = TardisDataService.getInstance();
      await tardis.init();
      
      const range = await tardis.getDataRange();
      
      return {
        success: true,
        ...range,
        oldestDate: range.oldest ? new Date(range.oldest * 1000).toISOString().split('T')[0] : null,
        newestDate: range.newest ? new Date(range.newest * 1000).toISOString().split('T')[0] : null,
      };
    } catch (error: any) {
      return {
        success: false,
        error: error.message,
      };
    }
  });

  // 注册合约因子实验室路由
  fastify.get('/api/futures-lab/factors', async () => {
    const { futuresMiningService } = await import('./services/FuturesMiningService.js');
    const factors = futuresMiningService.getAvailableFactors();
    const grouped: Record<string, typeof factors> = {};
    for (const factor of factors) {
      if (!grouped[factor.category]) grouped[factor.category] = [];
      grouped[factor.category].push(factor);
    }
    return { factors, grouped };
  });

  fastify.post('/api/futures-lab/mine', async (request) => {
    const { futuresMiningService } = await import('./services/FuturesMiningService.js');
    const body = request.body as any;
    const results = await futuresMiningService.mine(body);
    return { success: true, count: results.length, results };
  });

  fastify.post('/api/futures-lab/backtest', async (request) => {
    const { futuresMiningService } = await import('./services/FuturesMiningService.js');
    const { symbol = 'BTCUSDT', timeframe = '1m', days = 7, composition, leverage = 10, tpAtrMultiple = 2, slAtrMultiple = 1 } = request.body as any;
    const result = await futuresMiningService.backtest(symbol, timeframe, days, composition, leverage, tpAtrMultiple, slAtrMultiple);
    return { success: true, result };
  });

  fastify.post('/api/futures-lab/save', async (request) => {
    const fs = await import('fs');
    const path = await import('path');
    const SAVED_PATH = '/app/data/futures-strategies.json';
    const body = request.body as any;
    // 支持两种格式: { strategy: {...} } 或直接 {...}
    const strategy = body.strategy || body;
    if (!strategy.composition && !strategy.paramsDesc) {
      return { success: false, error: '缺少 composition 或 paramsDesc' };
    }
    let saved: any[] = [];
    try { if (fs.existsSync(SAVED_PATH)) saved = JSON.parse(fs.readFileSync(SAVED_PATH, 'utf-8')); } catch {}
    const comp = strategy.composition || strategy.paramsDesc;
    if (saved.some(s => (s.composition || s.paramsDesc) === comp)) return { success: false, error: '该策略已保存' };
    const newStrategy = { id: `futures_${Date.now()}`, composition: comp, ...strategy, enabled: true, savedAt: Date.now() };
    saved.push(newStrategy);
    const dir = path.dirname(SAVED_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(SAVED_PATH, JSON.stringify(saved, null, 2));
    return { success: true, strategy: newStrategy };
  });

  fastify.get('/api/futures-lab/saved', async () => {
    const fs = await import('fs');
    const SAVED_PATH = '/app/data/futures-strategies.json';
    let saved: any[] = [];
    try { if (fs.existsSync(SAVED_PATH)) saved = JSON.parse(fs.readFileSync(SAVED_PATH, 'utf-8')); } catch {}
    return { strategies: saved };
  });

  fastify.delete('/api/futures-lab/saved/:id', async (request) => {
    const fs = await import('fs');
    const SAVED_PATH = '/app/data/futures-strategies.json';
    const { id } = request.params as { id: string };
    let saved: any[] = [];
    try { if (fs.existsSync(SAVED_PATH)) saved = JSON.parse(fs.readFileSync(SAVED_PATH, 'utf-8')); } catch {}
    const idx = saved.findIndex(s => s.id === id);
    if (idx === -1) return { error: '策略不存在' };
    saved.splice(idx, 1);
    fs.writeFileSync(SAVED_PATH, JSON.stringify(saved, null, 2));
    return { success: true };
  });

  // ============================================================
  // Trade Decision API (DeepSeek + LanceDB)
  // ============================================================

  // 获取交易历史记录
  fastify.get('/api/trades/history', async (request) => {
    const { limit, result, strategyId } = request.query as { 
      limit?: string; 
      result?: string;
      strategyId?: string;
    };
    
    try {
      let trades = await tradeDecisionService.getTradeHistory(
        limit ? parseInt(limit, 10) : 50,
        result as 'win' | 'loss' | 'pending' | undefined
      );
      
      // 按策略ID过滤
      if (strategyId) {
        trades = trades.filter(t => t.strategyId === strategyId);
      }
      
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

  // 删除指定交易
  fastify.delete('/api/trades/:id', async (request) => {
    const { id } = request.params as { id: string };
    
    try {
      const success = await tradeDecisionService.deleteTrade(id);
      return {
        success,
        message: success ? `Trade ${id} deleted` : `Trade ${id} not found`,
      };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || 'Failed to delete trade',
      };
    }
  });

  // 清空所有交易 (危险操作)
  fastify.delete('/api/trades/clear/all', async (request) => {
    const { confirm } = request.query as { confirm?: string };
    
    if (confirm !== 'yes') {
      return {
        success: false,
        error: 'Please add ?confirm=yes to confirm this dangerous operation',
      };
    }
    
    try {
      const count = await tradeDecisionService.clearAllTrades();
      return {
        success: true,
        message: `Cleared ${count} trades from LanceDB`,
        deletedCount: count,
      };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || 'Failed to clear trades',
      };
    }
  });

  // 批量删除交易
  fastify.post('/api/trades/delete-batch', async (request) => {
    const { ids } = request.body as { ids: string[] };
    
    if (!Array.isArray(ids) || ids.length === 0) {
      return {
        success: false,
        error: 'ids must be a non-empty array',
      };
    }
    
    try {
      let deleted = 0;
      for (const id of ids) {
        const success = await tradeDecisionService.deleteTrade(id);
        if (success) deleted++;
      }
      return {
        success: true,
        message: `Deleted ${deleted}/${ids.length} trades`,
        deletedCount: deleted,
      };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || 'Failed to delete trades',
      };
    }
  });

  // 清除已完成的交易，保留 PENDING
  fastify.delete('/api/trades/clear/completed', async (request) => {
    const { confirm } = request.query as { confirm?: string };
    
    if (confirm !== 'yes') {
      return {
        success: false,
        error: 'Please add ?confirm=yes to confirm this operation',
      };
    }
    
    try {
      const result = await tradeDecisionService.clearCompletedTrades();
      return {
        success: true,
        message: `已删除 ${result.deleted} 条已完成交易，保留 ${result.kept} 条 PENDING`,
        ...result,
      };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || 'Failed to clear completed trades',
      };
    }
  });

  // 按条件清空交易 (source/duration)
  fastify.delete('/api/trades/clear/filter', async (request) => {
    const { confirm, source, duration } = request.query as { 
      confirm?: string; 
      source?: 'backtest' | 'realtime';
      duration?: '3m' | '5m' | '10m' | '15m' | '30m';
    };
    
    if (confirm !== 'yes') {
      return {
        success: false,
        error: 'Please add ?confirm=yes to confirm. Optional params: source=backtest|realtime, duration=5m|10m|30m',
      };
    }
    
    if (!source && !duration) {
      return {
        success: false,
        error: 'At least one filter (source or duration) must be specified',
      };
    }
    
    try {
      const result = await tradeDecisionService.clearTradesByFilter({ source, duration });
      return {
        success: true,
        message: `已删除 ${result.deleted} 条交易 (source=${source || 'any'}, duration=${duration || 'any'})，保留 ${result.kept} 条`,
        ...result,
      };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || 'Failed to clear trades by filter',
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
      const by5m = completedTrades.filter(t => t.duration === '5m');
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
          by5m: {
            total: by5m.length,
            wins: by5m.filter(t => t.result === 'WIN').length,
            winRate: by5m.length > 0 
              ? Math.round((by5m.filter(t => t.result === 'WIN').length / by5m.length) * 100) 
              : 0,
          },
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

  // 更新单个 URL 的配置（信号/结果/时长开关）
  fastify.post('/api/webhook/url-config', async (request) => {
    const { url, signalEnabled, resultEnabled, duration5mEnabled, duration10mEnabled, duration30mEnabled } = request.body as {
      url: string;
      signalEnabled?: boolean;
      resultEnabled?: boolean;
      duration5mEnabled?: boolean;
      duration10mEnabled?: boolean;
      duration30mEnabled?: boolean;
    };
    
    if (!url) {
      return { success: false, error: 'url is required' };
    }
    
    const updated = webhookService.updateUrlConfig(url, { 
      signalEnabled, 
      resultEnabled,
      duration5mEnabled,
      duration10mEnabled,
      duration30mEnabled,
    });
    
    return {
      success: updated,
      message: updated ? 'URL config updated' : 'URL not found',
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
      resultNotificationEnabled?: boolean;
      resultTemplate?: string;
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

    // 结果通知开关
    if (typeof body.resultNotificationEnabled === 'boolean') {
      updates.resultNotificationEnabled = body.resultNotificationEnabled;
    }

    // 结果通知模板
    if (typeof body.resultTemplate === 'string') {
      updates.resultTemplate = body.resultTemplate;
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
    // 恢复冷却状态 (服务器重启后防止冷却失效)
    await restoreCooldownState();
  } catch (error) {
    log.warn('⚠️ Redis 连接失败，继续运行（无持久化）');
  }
  log.info('[DEBUG] Redis done');

  // 初始化策略管理器 (加载持久化策略)
  log.info('[DEBUG] Initializing strategy managers...');
  try {
    const { initializeStrategyManagers } = await import('./config/strategies.js');
    await initializeStrategyManagers();
    log.info('[DEBUG] Strategy managers initialized');
  } catch (error: any) {
    log.warn(`⚠️ 策略管理器初始化失败: ${error?.message}`);
  }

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
  await researchShadowService.initialize();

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

    // 直接从 PerformanceService 获取所有信号 (并行加载，不限制数量)
    const allSignals: any[] = [];
    const signalPromises = SUPPORTED_TIMEFRAMES.map(tf => 
      performanceService.getRecentSignals(tf, 10000).catch(() => [])
    );
    const signalResults = await Promise.all(signalPromises);
    
    for (const trackedSignals of signalResults) {
      for (const ts of trackedSignals) {
        allSignals.push(trackedSignalToClientSignal(ts));
      }
    }
    
    // 按时间排序 (最新的在前面)
    allSignals.sort((a, b) => (b.time || 0) - (a.time || 0));

    socket.emit('init', {
      symbols: SUPPORTED_SYMBOLS,
      timeframes: [...SUPPORTED_TIMEFRAMES],
      mode: 'live',
      allSymbolsData,
      signals: allSignals,
    });
    
    const settledCount = allSignals.filter(s => s.result).length;
    log.info(`│ Loaded ${allSignals.length} signals (${settledCount} settled)`);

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

  // 初始化 AutopilotLearningService (LanceDB)
  await autopilotLearningService.initialize();

  // Tasks 8, 10, 11: 启动 RegimeService (AI 宏观定调) - 使用 BTCUSDT 作为基准
  regimeService.start('BTCUSDT');

  // 启动 PerformanceService (胜率追踪)
  performanceService.setSocketIO(io);  // 设置 Socket.IO 用于推送结果
  performanceService.start();

  // 启动 250ms 心跳推送
  startHeartbeatBroadcast();

  // 启动 MarketScanner (全市场扫描)
  try {
    await marketScanner.start();
    log.info('✅ MarketScanner started');
  } catch (e: any) {
    log.warn(`⚠️ MarketScanner start failed: ${e?.message || e}`);
  }

  log.info('═══════════════════════════════════════════');
  log.info('  ✅ CryptoPulse Server Ready! (🟢 LIVE)');
  log.info(`  Symbols: ${SUPPORTED_SYMBOLS.join(', ')}`);
  log.info('  Features: Multi-TF | Multi-Symbol | AI Regime | Chameleon Strategy');
  log.info(`  LLM Status: ${llmService.isServiceEnabled() ? '✅ Enabled' : '⚠️ Disabled'}`);
  log.info(`  SmartTrader: ${smartTraderService.isServiceEnabled() ? '✅ Enabled' : '⚠️ Disabled'}`);
  log.info(`  RegimeService: ${regimeService.isServiceEnabled() ? '✅ Enabled' : '⚠️ Disabled (default SIDEWAYS)'}`);
  log.info(`  TradeDecision: ${tradeDecisionService.isServiceEnabled() ? '✅ Enabled' : '⚠️ Disabled'}`);
  log.info(`  MarketScanner: ${marketScanner.isRunning() ? '✅ Running' : '⚠️ Stopped'}`);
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

  // 3.5. 停止 MarketScanner
  try {
    await marketScanner.stop();
    log.info('│ ✅ MarketScanner stopped');
  } catch (e) {
    log.warn('│ ⚠️ MarketScanner stop failed');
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
