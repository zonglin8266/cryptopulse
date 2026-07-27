/**
 * PerformanceService - 实时胜率统计服务 (Win Rate Engine)
 * 
 * Task 6: Real-time Performance Tracker
 * 
 * 职责:
 * 1. 追踪每一个发出的信号 (trackSignal)
 * 2. 定时检查信号结果 (checkOutcomes) - 每分钟运行
 * 3. 计算实时胜率 (最近 24 小时)
 * 4. 通过 WebSocket 推送统计数据
 * 
 * Redis Key 结构:
 * - HISTORY:SIGNALS:{timeframe} -> List of TrackedSignal
 * - STATS:WINRATE:{timeframe} -> { winRate, totalSignals, wins, losses }
 */

import { config, SUPPORTED_TIMEFRAMES, TIMEFRAME_MS, type Timeframe } from '../config/index.js';
import { redisService } from './RedisService.js';
import { getMarketService } from './MarketService.js';
import { log } from '../utils/logger.js';
import type {
  Signal,
  SignalDecisionContext,
  SignalFactorSnapshot,
  SignalType,
  TradeDuration,
} from '../types/index.js';

// 延迟导入以避免循环依赖
let smartTraderService: any = null;
const getSmartTraderService = async () => {
  if (!smartTraderService) {
    const module = await import('./SmartTraderService.js');
    smartTraderService = module.smartTraderService;
  }
  return smartTraderService;
};

let tradeDecisionService: any = null;
const getTradeDecisionService = async () => {
  if (!tradeDecisionService) {
    const module = await import('./TradeDecisionService.js');
    tradeDecisionService = module.tradeDecisionService;
  }
  return tradeDecisionService;
};

let webhookService: any = null;
const getWebhookService = async () => {
  if (!webhookService) {
    const module = await import('./WebhookService.js');
    webhookService = module.webhookService;
  }
  return webhookService;
};

// 策略管理器
let strategyManagerModule: any = null;
const getStrategyManagerForSymbol = async (symbol?: string) => {
  if (!strategyManagerModule) {
    strategyManagerModule = await import('../config/strategies.js');
  }
  return strategyManagerModule.getStrategyManager(symbol);
};

// 到期时长转换为毫秒
const DURATION_MS: Record<TradeDuration, number> = {
  '3m': 3 * 60 * 1000,
  '5m': 5 * 60 * 1000,
  '10m': 10 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '30m': 30 * 60 * 1000,
};

// ============================================================
// 类型定义
// ============================================================

/**
 * 追踪的信号状态
 */
export type TrackedSignalStatus = 'PENDING' | 'WIN' | 'LOSS' | 'EXPIRED';

/**
 * 追踪的信号
 */
export interface TrackedSignal {
  id: string;                    // 唯一 ID
  timestamp: number;             // 信号发出时间
  entryPrice: number;            // 行权价 = 追踪时刻可成交价 (结算/统计用)
  triggerPrice?: number;         // 触发 tick 价 (仅展示; 触发条件选中的是局部极值, 不可作行权价)
  strikeTime?: number;           // 行权价采样时刻
  direction: 'CALL' | 'PUT';     // 方向
  signalType: SignalType;        // 原始信号类型
  symbol: string;                // 交易对
  timeframe: Timeframe;          // 时间帧
  duration?: TradeDuration;      // 到期时长 (10m/30m)
  expireTime: number;            // 到期时间
  status: TrackedSignalStatus;   // 状态
  exitPrice?: number;            // 出场价格
  result?: 'WIN' | 'LOSS';       // 结果
  aiApproved?: boolean;          // AI 是否批准
  aiConfidence?: number;         // AI 置信度
  tradeId?: string;              // TradeDecisionService 交易 ID
  webhookPushed?: boolean;       // 是否已向 Webhook 推送该信号
  // 新增字段 - 用于前端展示
  session?: string;              // 交易时段: asia/europe/us/late
  strategyId?: string;           // 策略 ID
  regime?: string;               // 市场状态: BULLISH/BEARISH/SIDEWAYS/VOLATILE
  reasons?: string[];            // 信号原因
  factorSnapshot?: SignalFactorSnapshot;
  decisionContext?: SignalDecisionContext;
  // AI 决策信息
  aiDecision?: {
    approved: boolean;
    confidence: number;
    reason: string;
    similarCases?: number;
    historicalWinRate?: number;
  };
  // AI 复盘信息
  aiReview?: {
    summary: string;
    lessonsLearned: string;
    keyFactors?: string[];
  };
}

/**
 * 时间帧统计数据
 */
export interface TimeframeStats {
  winRate24h: number;            // 24 小时胜率 (%)
  totalSignals: number;          // 总信号数
  wins: number;                  // 胜利次数
  losses: number;                // 失败次数
  pendingCount: number;          // 待结算数量
  lastUpdated: number;           // 最后更新时间
}

/**
 * 所有时间帧的统计
 */
export type PerformanceStats = {
  [key in Timeframe]?: TimeframeStats;
};

// ============================================================
// Redis Key 定义
// ============================================================

const KEY_PREFIX = config.redis.keyPrefix;
const KEYS = {
  TRACKED_SIGNALS: (tf: Timeframe) => `${KEY_PREFIX}performance:signals:${tf}`,
  STATS: (tf: Timeframe) => `${KEY_PREFIX}performance:stats:${tf}`,
};

// 24 小时 (毫秒)
const HOURS_24_MS = 24 * 60 * 60 * 1000;

// ============================================================
// PerformanceService 实现
// ============================================================

export class PerformanceService {
  private static instance: PerformanceService;
  private isRunning = false;

  // Socket.IO 实例 (用于推送结果更新)
  private io: any = null;

  // 内存缓存 (备用，当 Redis 不可用时)
  private signalCache: Map<Timeframe, TrackedSignal[]> = new Map();
  private statsCache: Map<Timeframe, TimeframeStats> = new Map();
  
  // 结算定时器 (signal.id -> setTimeout handle)
  private settlementTimers: Map<string, NodeJS.Timeout> = new Map();

  private constructor() {
    // 初始化缓存
    for (const tf of SUPPORTED_TIMEFRAMES) {
      this.signalCache.set(tf, []);
      this.statsCache.set(tf, this.createEmptyStats());
    }

    log.info('┌─────────────────────────────────────────');
    log.info('│ 📊 PerformanceService Initialized');
    log.info(`│ Timeframes: ${SUPPORTED_TIMEFRAMES.join(', ')}`);
    log.info('│ Settlement: setTimeout (精确到秒)');
    log.info('└─────────────────────────────────────────');
  }

  static getInstance(): PerformanceService {
    if (!PerformanceService.instance) {
      PerformanceService.instance = new PerformanceService();
    }
    return PerformanceService.instance;
  }

  /**
   * 设置 Socket.IO 实例 (用于推送结果更新)
   */
  setSocketIO(io: any): void {
    this.io = io;
  }

  /**
   * 启动服务
   */
  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;

    // 恢复未结算的信号定时器 (服务重启时)
    this.restorePendingTimers();
    
    // 从历史信号恢复策略统计
    this.restoreStrategyStats();

    log.info('│ ✅ PerformanceService Started');
    log.info('│ Settlement: setTimeout (精确到秒, 无轮询)');
  }

  /**
   * 停止服务
   */
  stop(): void {
    // 清除所有定时器
    for (const timer of this.settlementTimers.values()) {
      clearTimeout(timer);
    }
    this.settlementTimers.clear();
    this.isRunning = false;
    log.info('PerformanceService stopped');
  }

  /**
   * 恢复未结算的信号定时器 (服务重启时调用)
   */
  private async restorePendingTimers(): Promise<void> {
    const now = Date.now();
    let restored = 0;
    let settledImmediately = 0;

    for (const tf of SUPPORTED_TIMEFRAMES) {
      const signals = await this.loadTrackedSignals(tf);
      const pendingSignals = signals.filter(s => s.status === 'PENDING');

      for (const signal of pendingSignals) {
        if (now >= signal.expireTime) {
          // 已经到期，立即结算
          await this.settleSignal(signal);
          settledImmediately++;
        } else {
          // 设置定时器
          this.scheduleSettlement(signal);
          restored++;
        }
      }
    }

    if (restored > 0 || settledImmediately > 0) {
      log.info(`│ 🔄 Restored ${restored} timers, settled ${settledImmediately} expired signals`);
    }
  }

  /**
   * 从历史信号恢复策略统计 (服务重启时)
   * 扫描所有已结算信号，更新策略的 stats 字段
   */
  private async restoreStrategyStats(): Promise<void> {
    try {
      let totalRestored = 0;
      const statsByStrategy: Record<string, { wins: number; losses: number }> = {};

      for (const tf of SUPPORTED_TIMEFRAMES) {
        const signals = await this.loadTrackedSignals(tf);
        
        for (const signal of signals) {
          // 只统计已结算且有 strategyId 的信号
          if (!signal.strategyId || !signal.result) continue;
          if (signal.status !== 'WIN' && signal.status !== 'LOSS') continue;

          const key = `${signal.symbol}:${signal.strategyId}`;
          if (!statsByStrategy[key]) {
            statsByStrategy[key] = { wins: 0, losses: 0 };
          }
          if (signal.result === 'WIN') {
            statsByStrategy[key].wins++;
          } else {
            statsByStrategy[key].losses++;
          }
          totalRestored++;
        }
      }

      // 更新策略管理器的统计
      for (const [key, stats] of Object.entries(statsByStrategy)) {
        const [symbol, strategyId] = key.split(':');
        const manager = await getStrategyManagerForSymbol(symbol);
        if (manager) {
          // 重置并重新统计
          const strategy = manager.getStrategy(strategyId);
          if (strategy) {
            strategy.stats = {
              totalTrades: stats.wins + stats.losses,
              wins: stats.wins,
              losses: stats.losses,
              winRate: stats.wins + stats.losses > 0 
                ? (stats.wins / (stats.wins + stats.losses)) * 100 
                : 0,
              lastUpdated: Date.now(),
            };
          }
        }
      }

      if (totalRestored > 0) {
        log.info(`│ 📊 Restored strategy stats from ${totalRestored} historical signals`);
      }
    } catch (error) {
      log.error('Failed to restore strategy stats', { error });
    }
  }

  // ============================================================
  // 核心方法: trackSignal
  // ============================================================

  /**
   * 追踪信号
   * 当发出信号时调用此方法
   * @param signal - 信号
   * @param duration - 到期时长 (10m/30m)
   * @param aiApproved - AI 是否批准
   * @param aiConfidence - AI 置信度
   * @param tradeId - TradeDecisionService 交易 ID
   * @param webhookPushed - 是否已推送 Webhook
   * @param aiDecision - AI 决策信息
   */
  async trackSignal(
    signal: Signal,
    duration?: TradeDuration,
    aiApproved?: boolean,
    aiConfidence?: number,
    tradeId?: string,
    webhookPushed: boolean = false,
    aiDecision?: {
      approved: boolean;
      confidence: number;
      reason: string;
      similarCases?: number;
      historicalWinRate?: number;
    },
  ): Promise<TrackedSignal> {
    const tf = signal.timeframe as Timeframe;
    
    // 确定方向
    const direction: 'CALL' | 'PUT' = 
      signal.type.includes('CALL') ? 'CALL' : 'PUT';

    // 计算到期时间 - 优先使用 duration，否则使用 timeframe
    const expireDurationMs = duration ? DURATION_MS[duration] : TIMEFRAME_MS[tf];
    const expireTime = signal.time + expireDurationMs;

    // 行权价: 采样追踪时刻的实时价, 而非触发 tick。
    // 触发条件 (如 价格>BB上轨) 选中的 tick 本身就是局部极值, 拿它当行权价会系统性虚增胜率
    // (2026-07 审计: PUT 记录价中位优于市场价 15bp)。经过 AI 决策的自然延迟后采样, 才接近真实可成交价。
    const strikeTime = Date.now();
    const strikePrice = getMarketService(signal.symbol).getLatestPrice('1m') ?? signal.price;

    const trackedSignal: TrackedSignal = {
      id: `${signal.symbol}-${duration || tf}-${signal.time}`,
      timestamp: signal.time,
      entryPrice: strikePrice,
      triggerPrice: signal.price,
      strikeTime,
      direction,
      signalType: signal.type,
      symbol: signal.symbol,
      timeframe: tf,
      duration,
      expireTime,
      status: 'PENDING',
      aiApproved,
      aiConfidence,
      tradeId,
      webhookPushed,
      // 新增字段 - 从原始 Signal 复制
      session: signal.session,
      strategyId: signal.strategyId,
      regime: signal.regime,
      reasons: signal.reasons,
      factorSnapshot: signal.factorSnapshot,
      decisionContext: signal.decisionContext,
      // AI 决策信息
      aiDecision,
    };

    // 存入 Redis
    await this.saveTrackedSignal(trackedSignal);

    // 同时存入内存缓存
    const cache = this.signalCache.get(tf) || [];
    cache.push(trackedSignal);
    this.signalCache.set(tf, cache);

    // 设置结算定时器 - 到期时精确结算
    this.scheduleSettlement(trackedSignal);

    const durationText = duration || tf;
    log.info(
      `📝 Signal Tracked | ` +
      `${durationText} ${direction} @ $${signal.price.toLocaleString()} | ` +
      `Expires: ${new Date(expireTime).toLocaleTimeString()} | ` +
      `AI: ${aiApproved ? '✅' : '❌'} (${aiConfidence || 0}%)`
    );

    return trackedSignal;
  }

  /**
   * 设置结算定时器
   */
  private scheduleSettlement(signal: TrackedSignal): void {
    const now = Date.now();
    const delay = Math.max(0, signal.expireTime - now);

    const timer = setTimeout(async () => {
      await this.settleSignal(signal);
      this.settlementTimers.delete(signal.id);
    }, delay);

    this.settlementTimers.set(signal.id, timer);
  }

  /**
   * 结算单个信号
   */
  private async settleSignal(signal: TrackedSignal): Promise<void> {
    const tf = signal.timeframe as Timeframe;
    
    // 获取当前实时价格
    const symbolMarketService = getMarketService(signal.symbol);
    const exitPrice = symbolMarketService.getLatestPrice('1m');
    if (exitPrice === null) {
      log.warn(`⚠️ Cannot settle signal ${signal.id}: no price available`);
      return;
    }

    // 判断输赢
    const isWin = this.determineOutcome(signal, exitPrice);
    
    // 更新信号状态
    signal.status = isWin ? 'WIN' : 'LOSS';
    signal.result = isWin ? 'WIN' : 'LOSS';
    signal.exitPrice = exitPrice;

    const emoji = isWin ? '🎯' : '❌';
    const durationText = signal.duration || tf;
    log.info(
      `${emoji} Signal Settled | ` +
      `${durationText} ${signal.direction} | ` +
      `Entry: $${signal.entryPrice.toLocaleString()} → ` +
      `Exit: $${exitPrice.toLocaleString()} | ` +
      `Result: ${signal.result}`
    );

    // 保存更新后的信号
    const signals = await this.loadTrackedSignals(tf);
    const idx = signals.findIndex(s => s.id === signal.id);
    if (idx >= 0) {
      signals[idx] = signal;
      await this.saveAllTrackedSignals(tf, signals);
    }

    // 重新计算统计
    await this.recalculateStats(tf);

    // 推送结果更新给前端
    this.emitSignalResult(signal);

    // 将结果存入 SmartTrader 记忆
    this.addToSmartTraderMemory(signal, signal.result as 'WIN' | 'LOSS');

    // 调用 TradeDecisionService 进行 AI 复盘
    if (signal.tradeId) {
      this.triggerAIReview(signal.tradeId, exitPrice, signal.result as 'WIN' | 'LOSS', signal);
    }

    // 更新策略统计 (实时胜率)
    if (signal.strategyId) {
      this.updateStrategyStats(signal.strategyId, signal.result as 'WIN' | 'LOSS', signal.symbol);
    }

    // 保存到 LanceDB (无论是否有 tradeId，都保存已结算的交易)
    this.saveSettledTradeToLanceDB(signal);

    // Webhook 推送结果 (独立于 AI 复盘，只要入场时已推送就推送结果)
    this.pushWebhookResult(signal, exitPrice, signal.result as 'WIN' | 'LOSS');
  }

  /**
   * 推送 Webhook 结果通知 (独立于 AI 复盘)
   */
  private async pushWebhookResult(
    signal: TrackedSignal,
    exitPrice: number,
    result: 'WIN' | 'LOSS'
  ): Promise<void> {
    try {
      const webhook = await getWebhookService();
      const cfg = webhook?.getConfig();

      // 检查结果通知开关 + 已推送过入场信号
      if (webhook && cfg?.enabled && webhook.isResultNotificationEnabled() && signal.webhookPushed === true) {
        // 获取今日统计
        const todayStats = await this.getTodayStats();
        
        // 策略名称: 优先用 reasons[0]，否则用 signalType
        const strategyName = signal.reasons?.[0] || signal.signalType || 'unknown';
        
        const resultPayload = webhook.buildResultPayload({
          result,
          entryTimestamp: signal.timestamp,
          entryPrice: signal.entryPrice,
          exitPrice,
          strategy: strategyName,
          aiSummary: signal.aiReview?.summary || '',
          todayStats,
        });
        
        webhook.pushSignal(resultPayload, 'result').catch(() => {});
        log.info(`📡 Webhook Result Pushed | ${signal.id} | ${result}`);
      }
    } catch (webhookError) {
      log.error('Failed to push webhook result', { error: webhookError });
    }
  }

  /**
   * 保存已结算的交易到 LanceDB
   */
  private async saveSettledTradeToLanceDB(signal: TrackedSignal): Promise<void> {
    // 如果已经有 tradeId，说明已经由 TradeDecisionService 处理了
    if (signal.tradeId) {
      return;
    }

    try {
      const decisionService = await getTradeDecisionService();
      if (!decisionService) return;

      await decisionService.saveSettledTrade({
        id: `realtime-${signal.id}`,
        timestamp: signal.timestamp,
        symbol: signal.symbol,
        duration: (signal.duration || '10m') as any,
        direction: signal.direction,
        signalType: signal.signalType,
        entryPrice: signal.entryPrice,
        exitPrice: signal.exitPrice || 0,
        result: signal.result as 'WIN' | 'LOSS',
        regime: signal.regime || 'SIDEWAYS',
        rsi: null,  // 实时信号无法回溯 RSI
        cvd: 0,
        bollingerPosition: null,
        aiApproved: signal.aiApproved ?? false,
        aiConfidence: signal.aiConfidence ?? 0,
        aiReason: '',
        strategyId: signal.strategyId || 'unknown',
        session: signal.session || 'unknown',
        source: 'realtime',
      });

      log.debug(`💾 Saved realtime signal to LanceDB | ${signal.id} | ${signal.result}`);
    } catch (error) {
      log.error('Failed to save settled trade to LanceDB', { error });
    }
  }

  /**
   * 更新策略统计
   */
  private async updateStrategyStats(
    strategyId: string,
    result: 'WIN' | 'LOSS',
    symbol?: string
  ): Promise<void> {
    try {
      const manager = await getStrategyManagerForSymbol(symbol);
      if (manager && manager.updateStrategyStats) {
        manager.updateStrategyStats(strategyId, result);
        log.debug(`📊 Updated strategy stats | ${strategyId} | ${result}`);
      }
    } catch (error) {
      log.error('Failed to update strategy stats', { strategyId, error });
    }
  }


  /**
   * 判断信号结果
   */
  private determineOutcome(signal: TrackedSignal, currentPrice: number): boolean {
    if (signal.direction === 'CALL') {
      // CALL: 当前价格 > 入场价格 = WIN
      return currentPrice > signal.entryPrice;
    } else {
      // PUT: 当前价格 < 入场价格 = WIN
      return currentPrice < signal.entryPrice;
    }
  }

  /**
   * Task 7: 将交易结果存入 SmartTrader 记忆
   */
  private async addToSmartTraderMemory(
    signal: TrackedSignal,
    result: 'WIN' | 'LOSS'
  ): Promise<void> {
    try {
      const trader = await getSmartTraderService();
      if (!trader || !trader.isServiceEnabled()) return;

      // 构建交易上下文
      const context = {
        symbol: signal.symbol,
        timeframe: signal.timeframe,
        price: signal.entryPrice,
        rsi: null, // 无法回溯
        cvdTrend: 'neutral' as const,
        cvdValue: 0,
        bollingerPosition: null,
        signalType: signal.signalType,
        timestamp: signal.timestamp,
      };

      await trader.addMemory(context, result);
    } catch (error) {
      // 忽略记忆添加错误
    }
  }

  /**
   * 推送信号结果给前端
   */
  private emitSignalResult(signal: TrackedSignal): void {
    if (!this.io) return;

    try {
      // 计算盈亏百分比
      const pnl = signal.exitPrice && signal.entryPrice
        ? ((signal.exitPrice - signal.entryPrice) / signal.entryPrice) * 100
        : 0;

      this.io.emit('signalResult', {
        signalTime: signal.timestamp,
        result: signal.result?.toLowerCase() || 'expired',
        exitPrice: signal.exitPrice,
        exitTime: Date.now(),
        pnl: signal.direction === 'CALL' ? pnl : -pnl,
        tradeId: signal.tradeId,
      });

      log.debug(`📡 Emitted signalResult | ${signal.id} | ${signal.result}`);
    } catch (error) {
      log.error('Failed to emit signal result', { error });
    }
  }

  /**
   * 触发 TradeDecisionService AI 复盘
   */
  private async triggerAIReview(
    tradeId: string,
    exitPrice: number,
    result: 'WIN' | 'LOSS',
    signal: TrackedSignal
  ): Promise<void> {
    try {
      const decisionService = await getTradeDecisionService();
      if (!decisionService || !decisionService.isServiceEnabled()) return;

      // 异步调用，不阻塞主流程
      decisionService.reviewTrade(tradeId, exitPrice, result)
        .then(async (review: any) => {
          if (review) {
            log.info(
              `📝 AI Review Complete | ` +
              `Trade: ${tradeId} | ` +
              `Summary: ${review.summary}`
            );
            
            // 保存 aiReview 到 TrackedSignal
            const aiReview = {
              summary: review.summary || '',
              lessonsLearned: review.lessons || '',
              keyFactors: review.keyFactors || [],
            };
            signal.aiReview = aiReview;
            // 更新 Redis 中的信号
            try {
              await this.updateTrackedSignal(signal);
            } catch (e) {
              // 忽略保存错误
            }
            
            // 推送 AI 复盘结果给前端
            if (this.io && signal.timestamp) {
              const reviewPayload = {
                signalTime: signal.timestamp,
                tradeId,
                aiReview,
              };
              this.io.emit('signalReview', reviewPayload);
              log.info(`📡 Emitted signalReview | ${tradeId} | payload: ${JSON.stringify(reviewPayload)}`);
            }
            // 注: Webhook 结果推送已移至 settleSignal 中的 pushWebhookResult 方法
          }
        })
        .catch(() => {
          // 忽略复盘错误
        });
    } catch (error) {
      // 忽略错误
    }
  }

  /**
   * 获取今日统计 (返回两组数据: 已推送的 + 全部AI批准的)
   * 使用中国时区 (Asia/Shanghai) 计算"今日"
   * 分别计算 5m 和 10m 的胜率
   */
  private async getTodayStats(): Promise<{ 
    wins: number; 
    losses: number;
    allWins: number;
    allLosses: number;
    wins5m: number;
    losses5m: number;
    wins10m: number;
    losses10m: number;
  }> {
    const now = Date.now();
    
    // 使用中国时区计算今日开始时间
    const chinaFormatter = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = chinaFormatter.formatToParts(new Date(now));
    const year = parseInt(parts.find(p => p.type === 'year')?.value || '2026');
    const month = parseInt(parts.find(p => p.type === 'month')?.value || '1') - 1;
    const day = parseInt(parts.find(p => p.type === 'day')?.value || '1');
    
    // 创建中国时间今日 00:00:00 的 UTC 时间戳
    // 中国时间 = UTC + 8小时，所以中国时间的 00:00 = UTC 的前一天 16:00
    const todayStartMs = Date.UTC(year, month, day) - 8 * 60 * 60 * 1000;

    let pushedWins = 0;
    let pushedLosses = 0;
    let allWins = 0;
    let allLosses = 0;
    let pushedWins5m = 0;
    let pushedLosses5m = 0;
    let pushedWins10m = 0;
    let pushedLosses10m = 0;

    for (const tf of SUPPORTED_TIMEFRAMES) {
      const signals = await this.loadTrackedSignals(tf);
      
      // 统计已推送 Webhook 的
      const pushedSignals = signals.filter(
        (s) =>
          s.webhookPushed === true &&
          s.timestamp >= todayStartMs &&
          (s.status === 'WIN' || s.status === 'LOSS')
      );
      pushedWins += pushedSignals.filter((s) => s.result === 'WIN').length;
      pushedLosses += pushedSignals.filter((s) => s.result === 'LOSS').length;
      
      // 分别统计 5m 和 10m
      const pushed5m = pushedSignals.filter((s) => s.duration === '5m' || s.timeframe === '5m');
      pushedWins5m += pushed5m.filter((s) => s.result === 'WIN').length;
      pushedLosses5m += pushed5m.filter((s) => s.result === 'LOSS').length;
      
      const pushed10m = pushedSignals.filter((s) => s.duration === '10m' || s.timeframe === '10m');
      pushedWins10m += pushed10m.filter((s) => s.result === 'WIN').length;
      pushedLosses10m += pushed10m.filter((s) => s.result === 'LOSS').length;
      
      // 统计全部 AI 批准的
      const allSignals = signals.filter(
        (s) =>
          s.aiApproved === true &&
          s.timestamp >= todayStartMs &&
          (s.status === 'WIN' || s.status === 'LOSS')
      );
      allWins += allSignals.filter((s) => s.result === 'WIN').length;
      allLosses += allSignals.filter((s) => s.result === 'LOSS').length;
    }

    return { 
      wins: pushedWins, 
      losses: pushedLosses,
      allWins,
      allLosses,
      wins5m: pushedWins5m,
      losses5m: pushedLosses5m,
      wins10m: pushedWins10m,
      losses10m: pushedLosses10m,
    };
  }

  // ============================================================
  // 统计计算
  // ============================================================

  /**
   * 重新计算指定时间帧的统计数据
   */
  private async recalculateStats(tf: Timeframe): Promise<void> {
    const signals = await this.loadTrackedSignals(tf);
    const now = Date.now();
    
    // 只统计最近 24 小时且 AI 批准执行的信号
    const recentSignals = signals.filter(
      (s) =>
        s.aiApproved === true &&
        (now - s.timestamp) <= HOURS_24_MS
    );

    // 已结算的信号
    const settledSignals = recentSignals.filter(
      (s) => s.status === 'WIN' || s.status === 'LOSS'
    );

    const wins = settledSignals.filter(s => s.result === 'WIN').length;
    const losses = settledSignals.filter(s => s.result === 'LOSS').length;
    const total = wins + losses;

    const stats: TimeframeStats = {
      winRate24h: total > 0 ? Math.round((wins / total) * 100) : 0,
      totalSignals: total,
      wins,
      losses,
      pendingCount: recentSignals.filter(s => s.status === 'PENDING').length,
      lastUpdated: now,
    };

    // 保存统计
    await this.saveStats(tf, stats);
    this.statsCache.set(tf, stats);
  }

  /**
   * 获取所有时间帧的统计
   */
  async getStats(): Promise<PerformanceStats> {
    const stats: PerformanceStats = {};

    for (const tf of SUPPORTED_TIMEFRAMES) {
      stats[tf] = await this.loadStats(tf);
    }

    return stats;
  }

  /**
   * 获取指定时间帧的统计
   */
  async getTimeframeStats(tf: Timeframe): Promise<TimeframeStats> {
    return await this.loadStats(tf);
  }

  // ============================================================
  // Redis 操作
  // ============================================================

  /**
   * 保存单个追踪信号
   */
  private async saveTrackedSignal(signal: TrackedSignal): Promise<void> {
    if (!redisService.getConnectionStatus()) return;

    const key = KEYS.TRACKED_SIGNALS(signal.timeframe);
    
    try {
      // 使用 Redis List
      const client = (redisService as any).client;
      await client.lPush(key, JSON.stringify(signal));
      // 只保留最近 1000 个信号
      await client.lTrim(key, 0, 999);
      // 设置 7 天过期
      await client.expire(key, 60 * 60 * 24 * 7);
    } catch (error) {
      log.error('Failed to save tracked signal', { error });
    }
  }

  /**
   * 保存所有追踪信号 (覆盖)
   */
  private async saveAllTrackedSignals(tf: Timeframe, signals: TrackedSignal[]): Promise<void> {
    if (!redisService.getConnectionStatus()) return;

    const key = KEYS.TRACKED_SIGNALS(tf);
    
    try {
      const client = (redisService as any).client;
      // 删除旧数据
      await client.del(key);
      // 保存新数据
      if (signals.length > 0) {
        const jsonSignals = signals.map(s => JSON.stringify(s));
        await client.rPush(key, jsonSignals);
        await client.expire(key, 60 * 60 * 24 * 7);
      }
    } catch (error) {
      log.error('Failed to save all tracked signals', { error });
    }
  }

  /**
   * 更新单个追踪信号 (根据 id 查找并更新)
   */
  private async updateTrackedSignal(signal: TrackedSignal): Promise<void> {
    const tf = signal.timeframe as Timeframe;
    const signals = await this.loadTrackedSignals(tf);
    
    // 查找并更新
    const index = signals.findIndex(s => s.id === signal.id);
    if (index !== -1) {
      signals[index] = signal;
      // 更新缓存
      this.signalCache.set(tf, signals);
      // 保存到 Redis
      await this.saveAllTrackedSignals(tf, signals);
    }
  }

  /**
   * 加载追踪信号
   */
  private async loadTrackedSignals(tf: Timeframe): Promise<TrackedSignal[]> {
    if (!redisService.getConnectionStatus()) {
      return this.signalCache.get(tf) || [];
    }

    const key = KEYS.TRACKED_SIGNALS(tf);
    
    try {
      const client = (redisService as any).client;
      const data = await client.lRange(key, 0, -1);
      const signals = data.map((item: string) => JSON.parse(item) as TrackedSignal);
      
      // 更新缓存
      this.signalCache.set(tf, signals);
      
      return signals;
    } catch (error) {
      log.error('Failed to load tracked signals', { error });
      return this.signalCache.get(tf) || [];
    }
  }

  /**
   * 保存统计数据
   */
  private async saveStats(tf: Timeframe, stats: TimeframeStats): Promise<void> {
    if (!redisService.getConnectionStatus()) return;

    const key = KEYS.STATS(tf);
    
    try {
      const client = (redisService as any).client;
      await client.set(key, JSON.stringify(stats));
      await client.expire(key, 60 * 60 * 24); // 1 天过期
    } catch (error) {
      log.error('Failed to save stats', { error });
    }
  }

  /**
   * 加载统计数据
   */
  private async loadStats(tf: Timeframe): Promise<TimeframeStats> {
    if (!redisService.getConnectionStatus()) {
      return this.statsCache.get(tf) || this.createEmptyStats();
    }

    const key = KEYS.STATS(tf);
    
    try {
      const client = (redisService as any).client;
      const data = await client.get(key);
      
      if (data) {
        const stats = JSON.parse(data) as TimeframeStats;
        this.statsCache.set(tf, stats);
        return stats;
      }
    } catch (error) {
      log.error('Failed to load stats', { error });
    }

    return this.statsCache.get(tf) || this.createEmptyStats();
  }

  /**
   * 创建空统计数据
   */
  private createEmptyStats(): TimeframeStats {
    return {
      winRate24h: 0,
      totalSignals: 0,
      wins: 0,
      losses: 0,
      pendingCount: 0,
      lastUpdated: Date.now(),
    };
  }

  // ============================================================
  // 便捷方法
  // ============================================================

  /**
   * 清除所有统计数据 (用于测试)
   */
  async clearAllStats(): Promise<void> {
    for (const tf of SUPPORTED_TIMEFRAMES) {
      this.signalCache.set(tf, []);
      this.statsCache.set(tf, this.createEmptyStats());
      
      if (redisService.getConnectionStatus()) {
        const client = (redisService as any).client;
        await client.del(KEYS.TRACKED_SIGNALS(tf));
        await client.del(KEYS.STATS(tf));
      }
    }
    log.info('All performance stats cleared');
  }

  /**
   * 按 duration 清空信号
   * @param duration - 到期时长 (5m/10m/30m)
   * @returns 删除的数量
   */
  async clearSignalsByDuration(duration: TradeDuration): Promise<{ deleted: number; kept: number }> {
    let totalDeleted = 0;
    let totalKept = 0;

    for (const tf of SUPPORTED_TIMEFRAMES) {
      const signals = await this.loadTrackedSignals(tf);
      const toKeep = signals.filter(s => s.duration !== duration);
      const toDelete = signals.filter(s => s.duration === duration);
      
      // 清除待删除信号的定时器
      for (const signal of toDelete) {
        const timer = this.settlementTimers.get(signal.id);
        if (timer) {
          clearTimeout(timer);
          this.settlementTimers.delete(signal.id);
        }
      }

      // 更新缓存和 Redis
      this.signalCache.set(tf, toKeep);
      await this.saveAllTrackedSignals(tf, toKeep);
      
      totalDeleted += toDelete.length;
      totalKept += toKeep.length;
    }

    // 重新计算统计
    for (const tf of SUPPORTED_TIMEFRAMES) {
      await this.recalculateStats(tf);
    }

    log.info(`🗑️ Cleared ${totalDeleted} signals with duration=${duration}, kept ${totalKept}`);
    return { deleted: totalDeleted, kept: totalKept };
  }

  /**
   * 获取最近的追踪信号 (优先使用缓存)
   */
  async getRecentSignals(tf: Timeframe, count = 20): Promise<TrackedSignal[]> {
    // 优先使用内存缓存，避免重复 Redis 调用
    const cached = this.signalCache.get(tf);
    if (cached && cached.length > 0) {
      return cached.slice(0, count);
    }
    const signals = await this.loadTrackedSignals(tf);
    return signals.slice(0, count);
  }
}

// 导出单例
export const performanceService = PerformanceService.getInstance();
