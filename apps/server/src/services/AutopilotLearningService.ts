/**
 * AutopilotLearningService - 持续学习服务
 * 
 * 功能:
 * 1. 将完成的交易存入 LanceDB 向量数据库
 * 2. 基于历史胜率动态调整策略权重
 * 3. 提供相似交易搜索，辅助 AI 决策
 * 
 * 向量特征 (10 维):
 * [0] 价格波动方向 (1 上涨, -1 下跌)
 * [1] 波动幅度归一化 (0-1)
 * [2] 资金费率符号 (-1, 0, 1)
 * [3] 成交量比率归一化 (0-1)
 * [4] 交易方向 (1 LONG, -1 SHORT)
 * [5] 风险模式 (1 保守, 2 均衡, 3 激进)
 * [6-9] 异动类型 one-hot (price_spike, volume_spike, funding_extreme, momentum)
 */

import * as lancedb from '@lancedb/lancedb';
import * as path from 'path';
import * as fs from 'fs';
import { log } from '../utils/logger.js';
import type { RiskMode, AutopilotPosition } from './AutopilotSqliteService.js';

// ============================================================
// 类型定义
// ============================================================

/** 异动类型 */
export type AnomalyType = 'price_spike' | 'volume_spike' | 'funding_extreme' | 'momentum' | 'unknown';

/** 交易结果 */
export type TradeResult = 'WIN' | 'LOSS' | 'BREAK_EVEN';

/** 已完成交易记录 (应用层接口) */
export interface CompletedTrade {
  id: string;
  timestamp: number;
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  exitPrice: number;
  pnl: number;
  pnlPercent: number;
  result: TradeResult;
  duration: number;           // 持仓时长 (ms)
  leverage: number;
  anomalyType: AnomalyType;
  riskMode: RiskMode;
  confidence: number;
  reason: string;
  closeReason: string;
  // 市场上下文
  priceChange1m: number;
  volumeRatio: number;
  fundingRate: number;
  // 策略信息
  strategyId?: string;
}

/** LanceDB 存储记录 (平坦化 + 向量) */
interface VectorRecord {
  [key: string]: unknown;
  id: string;
  vector: number[];           // 10维特征向量
  timestamp: number;
  symbol: string;
  side: string;
  entryPrice: number;
  exitPrice: number;
  pnl: number;
  pnlPercent: number;
  result: string;
  duration: number;
  leverage: number;
  anomalyType: string;
  riskMode: string;
  confidence: number;
  reason: string;
  closeReason: string;
  priceChange1m: number;
  volumeRatio: number;
  fundingRate: number;
  strategyId: string;
}

/** 策略权重 */
export interface StrategyWeight {
  strategyId: string;
  weight: number;             // 0-2, 1 为基准
  winRate: number;            // 0-100
  totalTrades: number;
  lastUpdated: number;
}

// 特征向量维度
const VECTOR_DIMENSIONS = 10;

// ============================================================
// AutopilotLearningService 实现
// ============================================================

export class AutopilotLearningService {
  private static instance: AutopilotLearningService;
  
  // LanceDB
  private db: lancedb.Connection | null = null;
  private table: lancedb.Table | null = null;
  private readonly DB_PATH: string;
  private readonly TABLE_NAME = 'autopilot_trades';
  
  // 策略权重缓存
  private strategyWeights = new Map<string, StrategyWeight>();
  
  // 状态
  private initialized = false;
  private tradeCount = 0;

  private constructor() {
    this.DB_PATH = path.join(process.cwd(), 'data', 'autopilot');
    log.info('[AutopilotLearning] Service created');
  }

  static getInstance(): AutopilotLearningService {
    if (!AutopilotLearningService.instance) {
      AutopilotLearningService.instance = new AutopilotLearningService();
    }
    return AutopilotLearningService.instance;
  }

  // ============================================================
  // 初始化 LanceDB
  // ============================================================

  async initialize(): Promise<void> {
    if (this.initialized) return;

    try {
      // 确保数据目录存在
      if (!fs.existsSync(this.DB_PATH)) {
        fs.mkdirSync(this.DB_PATH, { recursive: true });
        log.info(`[AutopilotLearning] Created data directory: ${this.DB_PATH}`);
      }

      // 连接 LanceDB
      log.info(`[AutopilotLearning] Connecting to LanceDB...`);
      this.db = await lancedb.connect(this.DB_PATH);
      
      // 检查表是否存在
      const tableNames = await this.db.tableNames();
      
      if (tableNames.includes(this.TABLE_NAME)) {
        this.table = await this.db.openTable(this.TABLE_NAME);
        this.tradeCount = await this.table.countRows();
        log.info(`[AutopilotLearning] Loaded ${this.tradeCount} trade records`);
        
        // 加载策略权重
        await this.loadStrategyWeights();
      } else {
        // 创建新表
        const initialRecord: VectorRecord = {
          id: 'init',
          vector: new Array(VECTOR_DIMENSIONS).fill(0),
          timestamp: Date.now(),
          symbol: 'BTCUSDT',
          side: 'LONG',
          entryPrice: 0,
          exitPrice: 0,
          pnl: 0,
          pnlPercent: 0,
          result: 'WIN',
          duration: 0,
          leverage: 1,
          anomalyType: 'unknown',
          riskMode: 'balanced',
          confidence: 50,
          reason: 'Initial record',
          closeReason: 'init',
          priceChange1m: 0,
          volumeRatio: 1,
          fundingRate: 0,
          strategyId: '',
        };
        
        this.table = await this.db.createTable(this.TABLE_NAME, [initialRecord]);
        log.info(`[AutopilotLearning] Created new table: ${this.TABLE_NAME}`);
      }

      this.initialized = true;
      log.info('[AutopilotLearning] Initialized successfully');
    } catch (error: any) {
      log.error('[AutopilotLearning] Initialization failed:', error);
    }
  }

  // ============================================================
  // 特征向量构建
  // ============================================================

  private buildFeatureVector(trade: CompletedTrade): number[] {
    const vector = new Array(VECTOR_DIMENSIONS).fill(0);
    
    // [0] 价格波动方向
    vector[0] = trade.priceChange1m > 0 ? 1 : trade.priceChange1m < 0 ? -1 : 0;
    
    // [1] 波动幅度归一化 (假设最大 5%)
    vector[1] = Math.min(Math.abs(trade.priceChange1m) / 5, 1);
    
    // [2] 资金费率符号
    vector[2] = trade.fundingRate > 0 ? 1 : trade.fundingRate < 0 ? -1 : 0;
    
    // [3] 成交量比率归一化 (假设最大 5 倍)
    vector[3] = Math.min(trade.volumeRatio / 5, 1);
    
    // [4] 交易方向
    vector[4] = trade.side === 'LONG' ? 1 : -1;
    
    // [5] 风险模式
    const riskModeMap: Record<RiskMode, number> = {
      conservative: 1,
      balanced: 2,
      aggressive: 3,
    };
    vector[5] = (riskModeMap[trade.riskMode] || 2) / 3; // 归一化
    
    // [6-9] 异动类型 one-hot
    const anomalyIndex: Record<AnomalyType, number> = {
      price_spike: 6,
      volume_spike: 7,
      funding_extreme: 8,
      momentum: 9,
      unknown: -1, // 不激活任何位
    };
    const idx = anomalyIndex[trade.anomalyType];
    if (idx >= 0) {
      vector[idx] = 1;
    }
    
    return vector;
  }

  // ============================================================
  // 核心方法: 保存交易结果
  // ============================================================

  async saveTrade(trade: CompletedTrade): Promise<void> {
    if (!this.initialized || !this.table) {
      await this.initialize();
    }

    try {
      const vector = this.buildFeatureVector(trade);
      
      const record: VectorRecord = {
        id: trade.id,
        vector,
        timestamp: trade.timestamp,
        symbol: trade.symbol,
        side: trade.side,
        entryPrice: trade.entryPrice,
        exitPrice: trade.exitPrice,
        pnl: trade.pnl,
        pnlPercent: trade.pnlPercent,
        result: trade.result,
        duration: trade.duration,
        leverage: trade.leverage,
        anomalyType: trade.anomalyType,
        riskMode: trade.riskMode,
        confidence: trade.confidence,
        reason: trade.reason,
        closeReason: trade.closeReason,
        priceChange1m: trade.priceChange1m,
        volumeRatio: trade.volumeRatio,
        fundingRate: trade.fundingRate,
        strategyId: trade.strategyId || '',
      };

      await this.table!.add([record]);
      this.tradeCount++;

      // 更新策略权重
      if (trade.strategyId) {
        await this.updateStrategyWeight(trade.strategyId, trade.result);
      }

      log.info(
        `[AutopilotLearning] Saved trade | ` +
        `${trade.symbol} ${trade.side} | ` +
        `Result: ${trade.result} | ` +
        `PNL: ${trade.pnl >= 0 ? '+' : ''}${trade.pnl.toFixed(2)}`
      );
    } catch (error: any) {
      log.error('[AutopilotLearning] Save trade failed:', error);
    }
  }

  // ============================================================
  // 相似交易搜索
  // ============================================================

  async findSimilarTrades(
    anomalyType: AnomalyType,
    side: 'LONG' | 'SHORT',
    priceChange: number,
    limit = 10
  ): Promise<CompletedTrade[]> {
    if (!this.initialized || !this.table) {
      return [];
    }

    try {
      // 构建查询向量
      const queryVector = new Array(VECTOR_DIMENSIONS).fill(0);
      queryVector[0] = priceChange > 0 ? 1 : priceChange < 0 ? -1 : 0;
      queryVector[1] = Math.min(Math.abs(priceChange) / 5, 1);
      queryVector[4] = side === 'LONG' ? 1 : -1;
      
      const anomalyIndex: Record<AnomalyType, number> = {
        price_spike: 6,
        volume_spike: 7,
        funding_extreme: 8,
        momentum: 9,
        unknown: -1,
      };
      const idx = anomalyIndex[anomalyType];
      if (idx >= 0) {
        queryVector[idx] = 1;
      }

      // 向量搜索
      const results = await this.table
        .search(queryVector)
        .limit(limit)
        .toArray();

      return results
        .filter(r => r.id !== 'init')
        .map(r => this.recordToTrade(r));
    } catch (error: any) {
      log.error('[AutopilotLearning] Search failed:', error);
      return [];
    }
  }

  private recordToTrade(record: any): CompletedTrade {
    return {
      id: record.id,
      timestamp: record.timestamp,
      symbol: record.symbol,
      side: record.side as 'LONG' | 'SHORT',
      entryPrice: record.entryPrice,
      exitPrice: record.exitPrice,
      pnl: record.pnl,
      pnlPercent: record.pnlPercent,
      result: record.result as TradeResult,
      duration: record.duration,
      leverage: record.leverage,
      anomalyType: record.anomalyType as AnomalyType,
      riskMode: record.riskMode as RiskMode,
      confidence: record.confidence,
      reason: record.reason,
      closeReason: record.closeReason,
      priceChange1m: record.priceChange1m,
      volumeRatio: record.volumeRatio,
      fundingRate: record.fundingRate,
      strategyId: record.strategyId,
    };
  }

  // ============================================================
  // 策略权重管理
  // ============================================================

  private async loadStrategyWeights(): Promise<void> {
    if (!this.table) return;

    try {
      // 查询所有交易并按策略分组统计
      const allTrades = await this.table.search([0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
        .limit(10000)
        .toArray();

      const strategyStats = new Map<string, { wins: number; total: number }>();

      for (const trade of allTrades) {
        if (!trade.strategyId || trade.id === 'init') continue;
        
        if (!strategyStats.has(trade.strategyId)) {
          strategyStats.set(trade.strategyId, { wins: 0, total: 0 });
        }
        
        const stats = strategyStats.get(trade.strategyId)!;
        stats.total++;
        if (trade.result === 'WIN') {
          stats.wins++;
        }
      }

      // 计算权重: 胜率 > 60% 权重上调, < 40% 权重下调
      for (const [strategyId, stats] of strategyStats) {
        const winRate = stats.total > 0 ? (stats.wins / stats.total) * 100 : 50;
        let weight = 1;
        
        if (winRate >= 70) weight = 1.5;
        else if (winRate >= 60) weight = 1.2;
        else if (winRate <= 30) weight = 0.5;
        else if (winRate <= 40) weight = 0.7;

        this.strategyWeights.set(strategyId, {
          strategyId,
          weight,
          winRate,
          totalTrades: stats.total,
          lastUpdated: Date.now(),
        });
      }

      log.info(`[AutopilotLearning] Loaded ${this.strategyWeights.size} strategy weights`);
    } catch (error: any) {
      log.error('[AutopilotLearning] Load weights failed:', error);
    }
  }

  private async updateStrategyWeight(strategyId: string, result: TradeResult): Promise<void> {
    const current = this.strategyWeights.get(strategyId) || {
      strategyId,
      weight: 1,
      winRate: 50,
      totalTrades: 0,
      lastUpdated: Date.now(),
    };

    current.totalTrades++;
    
    // 重新计算胜率 (基于内存数据简化处理)
    // 实际应该从 LanceDB 重新查询
    const oldWins = Math.round(current.winRate * (current.totalTrades - 1) / 100);
    const newWins = result === 'WIN' ? oldWins + 1 : oldWins;
    current.winRate = Math.round((newWins / current.totalTrades) * 100);

    // 更新权重
    if (current.winRate >= 70) current.weight = 1.5;
    else if (current.winRate >= 60) current.weight = 1.2;
    else if (current.winRate <= 30) current.weight = 0.5;
    else if (current.winRate <= 40) current.weight = 0.7;
    else current.weight = 1;

    current.lastUpdated = Date.now();
    this.strategyWeights.set(strategyId, current);

    log.info(
      `[AutopilotLearning] Updated strategy weight | ` +
      `${strategyId} | WR: ${current.winRate}% | Weight: ${current.weight}`
    );
  }

  // ============================================================
  // 公共接口
  // ============================================================

  getStrategyWeight(strategyId: string): number {
    return this.strategyWeights.get(strategyId)?.weight || 1;
  }

  getAllStrategyWeights(): StrategyWeight[] {
    return Array.from(this.strategyWeights.values());
  }

  getStats(): {
    tradeCount: number;
    strategyCount: number;
    initialized: boolean;
  } {
    return {
      tradeCount: this.tradeCount,
      strategyCount: this.strategyWeights.size,
      initialized: this.initialized,
    };
  }

  /**
   * 计算相似交易的历史胜率
   */
  async getHistoricalWinRate(
    anomalyType: AnomalyType,
    side: 'LONG' | 'SHORT',
    priceChange: number
  ): Promise<{ winRate: number; sampleSize: number }> {
    const similar = await this.findSimilarTrades(anomalyType, side, priceChange, 20);
    
    if (similar.length === 0) {
      return { winRate: 50, sampleSize: 0 };
    }

    const wins = similar.filter(t => t.result === 'WIN').length;
    const winRate = Math.round((wins / similar.length) * 100);
    
    return { winRate, sampleSize: similar.length };
  }
}

export const autopilotLearningService = AutopilotLearningService.getInstance();
