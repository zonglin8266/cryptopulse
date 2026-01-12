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
import type { Signal, SignalType, TradeDuration } from '../types/index.js';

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

// 到期时长转换为毫秒
const DURATION_MS: Record<TradeDuration, number> = {
  '10m': 10 * 60 * 1000,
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
  entryPrice: number;            // 入场价格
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
  private checkInterval: NodeJS.Timeout | null = null;
  private isRunning = false;

  // Socket.IO 实例 (用于推送结果更新)
  private io: any = null;

  // 内存缓存 (备用，当 Redis 不可用时)
  private signalCache: Map<Timeframe, TrackedSignal[]> = new Map();
  private statsCache: Map<Timeframe, TimeframeStats> = new Map();

  private constructor() {
    // 初始化缓存
    for (const tf of SUPPORTED_TIMEFRAMES) {
      this.signalCache.set(tf, []);
      this.statsCache.set(tf, this.createEmptyStats());
    }

    log.info('┌─────────────────────────────────────────');
    log.info('│ 📊 PerformanceService Initialized');
    log.info(`│ Timeframes: ${SUPPORTED_TIMEFRAMES.join(', ')}`);
    log.info('│ Check Interval: 60 seconds');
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
   * 启动定时检查任务
   */
  start(): void {
    if (this.isRunning) return;

    this.isRunning = true;

    // 每 60 秒检查一次结果
    this.checkInterval = setInterval(async () => {
      await this.checkOutcomes();
    }, 60 * 1000);

    // 立即执行一次
    this.checkOutcomes();

    log.info('│ ✅ PerformanceService Started');
    log.info('│ Auto-checking outcomes every 60 seconds');
  }

  /**
   * 停止定时检查任务
   */
  stop(): void {
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = null;
    }
    this.isRunning = false;
    log.info('PerformanceService stopped');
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
   */
  async trackSignal(
    signal: Signal,
    duration?: TradeDuration,
    aiApproved?: boolean,
    aiConfidence?: number,
    tradeId?: string,
    webhookPushed: boolean = false,
  ): Promise<TrackedSignal> {
    const tf = signal.timeframe as Timeframe;
    
    // 确定方向
    const direction: 'CALL' | 'PUT' = 
      signal.type.includes('CALL') ? 'CALL' : 'PUT';

    // 计算到期时间 - 优先使用 duration，否则使用 timeframe
    const expireDurationMs = duration ? DURATION_MS[duration] : TIMEFRAME_MS[tf];
    const expireTime = signal.time + expireDurationMs;

    const trackedSignal: TrackedSignal = {
      id: `${signal.symbol}-${duration || tf}-${signal.time}`,
      timestamp: signal.time,
      entryPrice: signal.price,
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
    };

    // 存入 Redis
    await this.saveTrackedSignal(trackedSignal);

    // 同时存入内存缓存
    const cache = this.signalCache.get(tf) || [];
    cache.push(trackedSignal);
    this.signalCache.set(tf, cache);

    const durationText = duration || tf;
    log.info(
      `📝 Signal Tracked | ` +
      `${durationText} ${direction} @ $${signal.price.toLocaleString()} | ` +
      `Expires: ${new Date(expireTime).toLocaleTimeString()} | ` +
      `AI: ${aiApproved ? '✅' : '❌'} (${aiConfidence || 0}%)`
    );

    return trackedSignal;
  }

  // ============================================================
  // 核心方法: checkOutcomes
  // ============================================================

  /**
   * 检查所有待结算的信号
   * 每分钟运行一次
   */
  async checkOutcomes(): Promise<void> {
    const now = Date.now();
    let totalChecked = 0;
    let totalSettled = 0;

    for (const tf of SUPPORTED_TIMEFRAMES) {
      const signals = await this.loadTrackedSignals(tf);
      const pendingSignals = signals.filter(s => s.status === 'PENDING');

      for (const signal of pendingSignals) {
        // 检查是否到期
        if (now >= signal.expireTime) {
          totalChecked++;
          
          // 获取当前价格 - 使用信号对应的币种
          const symbolMarketService = getMarketService(signal.symbol);
          const currentPrice = symbolMarketService.getLatestPrice(tf);
          if (currentPrice === null) continue;

          // 判断输赢
          const isWin = this.determineOutcome(signal, currentPrice);
          
          // 更新信号状态
          signal.status = isWin ? 'WIN' : 'LOSS';
          signal.result = isWin ? 'WIN' : 'LOSS';
          signal.exitPrice = currentPrice;

          totalSettled++;

          totalSettled++;

          const emoji = isWin ? '🎯' : '❌';
          const durationText = signal.duration || tf;
          log.info(
            `${emoji} Signal Settled | ` +
            `${durationText} ${signal.direction} | ` +
            `Entry: $${signal.entryPrice.toLocaleString()} → ` +
            `Exit: $${currentPrice.toLocaleString()} | ` +
            `Result: ${signal.result}`
          );

          // 推送结果更新给前端
          this.emitSignalResult(signal);

          // Task 7: 将结果存入 SmartTrader 记忆
          this.addToSmartTraderMemory(signal, signal.result as 'WIN' | 'LOSS');

          // 调用 TradeDecisionService 进行 AI 复盘
          if (signal.tradeId) {
            this.triggerAIReview(signal.tradeId, currentPrice, signal.result as 'WIN' | 'LOSS', signal);
          }
        }
      }

      // 保存更新后的信号
      await this.saveAllTrackedSignals(tf, signals);

      // 重新计算统计
      await this.recalculateStats(tf);
    }

    if (totalChecked > 0) {
      log.debug(`📊 Checked ${totalChecked} signals, settled ${totalSettled}`);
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
            
            // 推送 AI 复盘结果给前端
            if (this.io && signal.timestamp) {
              this.io.emit('signalReview', {
                signalTime: signal.timestamp,
                tradeId,
                aiReview: review.summary,
                lessons: review.lessons,
              });
              log.debug(`📡 Emitted signalReview | ${tradeId}`);
            }

            // Webhook 推送结果
            try {
              const webhook = await getWebhookService();
              const cfg = webhook?.getConfig();

              // 只对“已经通过 Webhook 推送过”的策略推送结果
              if (webhook && cfg?.enabled && signal.webhookPushed) {
                // 获取今日统计
                const todayStats = await this.getTodayStats();
                
                const resultPayload = webhook.buildResultPayload({
                  result,
                  entryTimestamp: signal.timestamp,
                  entryPrice: signal.entryPrice,
                  exitPrice,
                  strategy: signal.signalType || 'unknown',
                  aiSummary: review.summary || '',
                  todayStats,
                });
                
                webhook.pushSignal(resultPayload).catch(() => {});
              }
            } catch (webhookError) {
              // 忽略 Webhook 错误
            }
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
   * 获取今日统计 (所有时间帧累加)
   */
  private async getTodayStats(): Promise<{ wins: number; losses: number }> {
    const now = Date.now();
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayStartMs = todayStart.getTime();

    let totalWins = 0;
    let totalLosses = 0;

    for (const tf of SUPPORTED_TIMEFRAMES) {
      const signals = await this.loadTrackedSignals(tf);
      // 只统计当天且已经通过 Webhook 推送、并且已结算的信号
      const todaySignals = signals.filter(
        (s) =>
          s.webhookPushed === true &&
          s.timestamp >= todayStartMs &&
          (s.status === 'WIN' || s.status === 'LOSS')
      );
      
      totalWins += todaySignals.filter((s) => s.result === 'WIN').length;
      totalLosses += todaySignals.filter((s) => s.result === 'LOSS').length;
    }

    return { wins: totalWins, losses: totalLosses };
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
    
    // 只统计最近 24 小时且已经通过 Webhook 推送的信号
    const recentSignals = signals.filter(
      (s) =>
        s.webhookPushed === true &&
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
   * 获取最近的追踪信号
   */
  async getRecentSignals(tf: Timeframe, count = 20): Promise<TrackedSignal[]> {
    const signals = await this.loadTrackedSignals(tf);
    return signals.slice(0, count);
  }
}

// 导出单例
export const performanceService = PerformanceService.getInstance();
