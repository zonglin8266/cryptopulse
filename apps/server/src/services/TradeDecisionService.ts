/**
 * TradeDecisionService - DeepSeek AI 交易决策 + 复盘系统
 * 
 * 完整的 AI 交易闭环：
 * 1. 信号产生时 → DeepSeek 判断是否执行 (查找相似历史案例)
 * 2. 10/30分钟后 → 验证结果
 * 3. DeepSeek 复盘 → 总结成功/失败原因
 * 4. 存入 LanceDB → 下次提供参考
 * 
 * 向量搜索:
 * 使用手动构建的特征向量 (8维), 基于:
 * - RSI 归一化 (0-1)
 * - CVD 符号 (-1, 0, 1)
 * - 布林带位置 (-1, 0, 1)
 * - 市场状态 (one-hot: 4维)
 * - 交易方向 (1 or -1)
 */

import * as lancedb from '@lancedb/lancedb';
import * as path from 'path';
import * as fs from 'fs';
import { log } from '../utils/logger.js';
import type { Signal, SignalType } from '../types/index.js';

// ============================================================
// 类型定义
// ============================================================

/** 交易到期时长 */
export type TradeDuration = '10m' | '30m';

/** 交易方向 */
export type TradeDirection = 'CALL' | 'PUT';

/** 市场上下文 */
export interface MarketContext {
  regime: string;           // BULLISH / BEARISH / SIDEWAYS / VOLATILE
  rsi: number | null;
  cvd: number;
  bollingerPosition: 'above_upper' | 'below_lower' | 'middle' | null;
  price: number;
  priceChange1h?: number;
  // 增强字段 - 完整技术指标
  bbUpper?: number;         // 布林带上轨
  bbLower?: number;         // 布林带下轨
  bbWidth?: number;         // 布林带宽度 (%)
  macd?: number;            // MACD 值
  macdHist?: number;        // MACD 柱状图
  ema9?: number;            // EMA9
  ema20?: number;           // EMA20
  atr?: number;             // ATR
  atrPercent?: number;      // ATR 百分比
  mom5?: number;            // 5期动量 (%)
  mom10?: number;           // 10期动量 (%)
  volRatio?: number;        // 成交量比率
  macdHistory?: number[];   // 最近 20 条 MACD 柱状图历史
}

/** AI 决策结果 */
export interface AIDecision {
  approved: boolean;
  confidence: number;       // 0-100
  reason: string;
  similarCases: number;
  historicalWinRate: number;
}

/** AI 复盘结果 */
export interface AIReview {
  summary: string;
  lessonsLearned: string;
  keyFactors: string[];
}

/** 交易记录 (应用层接口) */
export interface TradeRecord {
  id: string;
  timestamp: number;
  symbol: string;
  duration: TradeDuration;
  direction: TradeDirection;
  signalType: SignalType;
  entryPrice: number;
  exitPrice: number | null;
  result: 'WIN' | 'LOSS' | 'PENDING';
  marketContext: MarketContext;
  aiDecision: AIDecision;
  aiReview: AIReview | null;
  textSummary: string;
  // 新增字段
  strategyId?: string;
  session?: TradingSession;
}

/** 交易时段 */
export type TradingSession = 'asia' | 'europe' | 'america';

/** LanceDB 存储记录 (平坦化 + 向量) */
interface VectorRecord {
  [key: string]: unknown;
  id: string;
  vector: number[];         // 8维特征向量
  timestamp: number;
  symbol: string;
  duration: string;
  direction: string;
  signalType: string;
  entryPrice: number;
  exitPrice: number;
  result: string;
  // 市场上下文 (平坦化)
  regime: string;
  rsi: number;
  cvd: number;
  bollingerPosition: string;
  // AI 决策 (平坦化)
  aiApproved: number;
  aiConfidence: number;
  aiReason: string;
  // 复盘 (平坦化)
  reviewSummary: string;
  reviewLessons: string;
  // 文本摘要
  textSummary: string;
  // 新增: 策略和时段
  strategyId: string;
  session: string;
}

// 特征向量维度
const VECTOR_DIMENSIONS = 8;

// ============================================================
// TradeDecisionService 实现
// ============================================================

export class TradeDecisionService {
  private static instance: TradeDecisionService;
  
  // DeepSeek API
  private apiKey: string | null = null;
  private apiBaseUrl = 'https://api.deepseek.com/v1';
  private modelName = 'deepseek-chat';
  
  // LanceDB
  private db: lancedb.Connection | null = null;
  private table: lancedb.Table | null = null;
  private readonly DB_PATH: string;
  private readonly TABLE_NAME = 'trade_decisions';
  
  // 状态
  private isEnabled = false;
  private tradeCount = 0;
  private decisionCount = 0;
  private reviewCount = 0;
  
  // 内存缓存 - 确保回测时能立即找到刚写入的记录
  private pendingTrades = new Map<string, TradeRecord>();

  private constructor() {
    this.DB_PATH = path.join(process.cwd(), 'data', 'trades');
    
    const deepseekKey = process.env.DEEPSEEK_API_KEY;
    
    if (deepseekKey) {
      this.apiKey = deepseekKey;
      this.isEnabled = true;
      
      log.info('┌─────────────────────────────────────────');
      log.info('│ 🎯 TradeDecisionService Initialized');
      log.info(`│ Model: ${this.modelName} (DeepSeek V3)`);
      log.info(`│ Database: LanceDB (${this.DB_PATH})`);
      log.info(`│ Vector Dimensions: ${VECTOR_DIMENSIONS}`);
      log.info('│ Features: Decision + Review + VectorSearch');
      log.info('│ Status: ✅ Enabled');
      log.info('└─────────────────────────────────────────');
    } else {
      log.warn('┌─────────────────────────────────────────');
      log.warn('│ ⚠️ TradeDecisionService Disabled');
      log.warn('│ Reason: DEEPSEEK_API_KEY not set');
      log.warn('│ All signals will auto-approve');
      log.warn('└─────────────────────────────────────────');
    }
  }

  static getInstance(): TradeDecisionService {
    if (!TradeDecisionService.instance) {
      TradeDecisionService.instance = new TradeDecisionService();
    }
    return TradeDecisionService.instance;
  }

  // ============================================================
  // 特征向量构建
  // ============================================================

  /**
   * 构建 8 维特征向量
   * 
   * [0] RSI 归一化 (0-1, 50 映射到 0.5)
   * [1] CVD 符号 (-1 负, 0 中性, 1 正)
   * [2] 布林带位置 (-1 下轨, 0 中轨, 1 上轨)
   * [3] 交易方向 (1 CALL, -1 PUT)
   * [4-7] 市场状态 one-hot (BULLISH, BEARISH, SIDEWAYS, VOLATILE)
   */
  private buildFeatureVector(
    direction: TradeDirection,
    context: MarketContext
  ): number[] {
    const vector = new Array(VECTOR_DIMENSIONS).fill(0);
    
    // [0] RSI 归一化
    vector[0] = context.rsi !== null ? context.rsi / 100 : 0.5;
    
    // [1] CVD 符号
    vector[1] = context.cvd > 0 ? 1 : context.cvd < 0 ? -1 : 0;
    
    // [2] 布林带位置
    if (context.bollingerPosition === 'above_upper') {
      vector[2] = 1;
    } else if (context.bollingerPosition === 'below_lower') {
      vector[2] = -1;
    } else {
      vector[2] = 0;
    }
    
    // [3] 交易方向
    vector[3] = direction === 'CALL' ? 1 : -1;
    
    // [4-7] 市场状态 one-hot
    const regimeIndex = {
      'BULLISH': 4,
      'BEARISH': 5,
      'SIDEWAYS': 6,
      'VOLATILE': 7,
    }[context.regime] ?? 6; // 默认 SIDEWAYS
    vector[regimeIndex] = 1;
    
    return vector;
  }

  // ============================================================
  // 初始化 LanceDB
  // ============================================================

  async initialize(): Promise<void> {
    if (!this.isEnabled) {
      log.warn('│ ⚠️ TradeDecisionService skipped (disabled)');
      return;
    }

    try {
      // 确保数据目录存在
      if (!fs.existsSync(this.DB_PATH)) {
        fs.mkdirSync(this.DB_PATH, { recursive: true });
        log.info(`│ 📁 Created data directory: ${this.DB_PATH}`);
      }

      // 连接 LanceDB
      log.info(`│ 🗄️ Connecting to LanceDB at ${this.DB_PATH}...`);
      this.db = await lancedb.connect(this.DB_PATH);
      
      // 检查表是否存在
      const tableNames = await this.db.tableNames();
      log.info(`│ 📊 Existing tables: ${tableNames.length > 0 ? tableNames.join(', ') : 'none'}`);
      
      if (tableNames.includes(this.TABLE_NAME)) {
        this.table = await this.db.openTable(this.TABLE_NAME);
        this.tradeCount = await this.table.countRows();
        log.info(`│ 📚 Loaded ${this.tradeCount} trade records from LanceDB`);
      } else {
        // 创建新表 - 使用初始数据定义 schema (带向量)
        const initialRecord: VectorRecord = {
          id: 'init',
          vector: new Array(VECTOR_DIMENSIONS).fill(0),
          timestamp: Date.now(),
          symbol: 'BTCUSDT',
          duration: '10m',
          direction: 'CALL',
          signalType: 'NEUTRAL',
          entryPrice: 0,
          exitPrice: 0,
          result: 'PENDING',
          regime: 'SIDEWAYS',
          rsi: 50,
          cvd: 0,
          bollingerPosition: 'middle',
          aiApproved: 0,
          aiConfidence: 0,
          aiReason: 'Initial record',
          reviewSummary: '',
          reviewLessons: '',
          textSummary: 'Initial record for schema',
          strategyId: '',
          session: 'asia',
        };
        
        log.info(`│ 📝 Creating new LanceDB table: ${this.TABLE_NAME}...`);
        this.table = await this.db.createTable(this.TABLE_NAME, [initialRecord]);
        log.info(`│ ✅ Created new LanceDB table: ${this.TABLE_NAME}`);
      }

      log.info('│ ✅ TradeDecisionService LanceDB initialized successfully');
    } catch (error: any) {
      log.error('Failed to initialize TradeDecisionService LanceDB', { 
        error: error?.message || error,
        stack: error?.stack,
      });
    }
  }

  // ============================================================
  // 核心方法 1: makeDecision - 决策是否执行交易
  // ============================================================

  async makeDecision(
    signal: Signal,
    duration: TradeDuration,
    marketContext: MarketContext
  ): Promise<{ decision: AIDecision; tradeId: string }> {
    const startTime = Date.now();
    const tradeId = `${signal.symbol}-${duration}-${signal.time}`;
    const direction: TradeDirection = signal.type.includes('CALL') ? 'CALL' : 'PUT';
    
    // 默认决策 (未启用时)
    if (!this.isEnabled || !this.apiKey) {
      return {
        decision: {
          approved: true,
          confidence: 50,
          reason: 'AI disabled - auto approved',
          similarCases: 0,
          historicalWinRate: 0,
        },
        tradeId,
      };
    }

    try {
      // Step 1: 获取该策略的最近交易历史 (最多 10 笔)
      const strategyId = signal.strategyId || signal.reasons?.[0]?.match(/^\[([^\]]+)\]/)?.[1] || '';
      const strategyTrades = await this.getRecentTradesByStrategy(strategyId, 10);
      
      // Step 2: 构建特征向量并搜索相似历史交易
      const queryVector = this.buildFeatureVector(direction, marketContext);
      const similarTrades = await this.vectorSearchSimilar(queryVector, 5);
      
      // 计算该策略的历史胜率
      const wins = strategyTrades.filter(t => t.result === 'WIN').length;
      const losses = strategyTrades.filter(t => t.result === 'LOSS').length;
      const historicalWinRate = strategyTrades.length > 0 
        ? Math.round((wins / strategyTrades.length) * 100) 
        : 50;

      // Step 3: 构建 Prompt (传入策略历史)
      const prompt = this.buildDecisionPrompt(signal, duration, marketContext, strategyTrades);

      // Step 3: 调用 DeepSeek
      log.info(`🎯 Making decision for ${signal.symbol} ${duration} ${signal.type}...`);
      
      const response = await this.callDeepSeek(prompt.system, prompt.user);
      const decision = this.parseDecisionResponse(response, similarTrades.length, historicalWinRate);
      
      this.decisionCount++;
      const elapsed = Date.now() - startTime;

      log.info(
        `🎯 Decision Made | ` +
        `${signal.symbol} ${duration} ${signal.type} | ` +
        `Approved: ${decision.approved ? '✅' : '❌'} | ` +
        `Confidence: ${decision.confidence}% | ` +
        `Similar: ${decision.similarCases} (WR: ${decision.historicalWinRate}%) | ` +
        `Time: ${elapsed}ms`
      );

      // Step 4: 保存交易记录 (PENDING 状态)
      await this.saveTradeToLanceDB(
        tradeId,
        signal,
        duration,
        direction,
        marketContext,
        decision
      );

      return { decision, tradeId };
    } catch (error: any) {
      log.error('Failed to make decision', { error: error?.message || error });
      
      return {
        decision: {
          approved: true,
          confidence: 30,
          reason: `Decision error: ${error?.message || 'unknown'} - auto approved`,
          similarCases: 0,
          historicalWinRate: 0,
        },
        tradeId,
      };
    }
  }

  // ============================================================
  // 核心方法 2: reviewTrade - 复盘交易结果
  // ============================================================

  async reviewTrade(
    tradeId: string,
    exitPrice: number,
    result: 'WIN' | 'LOSS'
  ): Promise<AIReview | null> {
    if (!this.isEnabled || !this.apiKey || !this.table) {
      return null;
    }

    const startTime = Date.now();

    try {
      // Step 1: 获取原始交易记录
      const trade = await this.getTradeById(tradeId);
      if (!trade) {
        log.warn(`Trade not found for review: ${tradeId}`);
        return null;
      }

      // Step 2: 构建复盘 Prompt
      const prompt = this.buildReviewPrompt(trade, exitPrice, result);

      // Step 3: 调用 DeepSeek
      log.info(`📝 Reviewing trade ${tradeId}...`);
      
      const response = await this.callDeepSeek(prompt.system, prompt.user);
      const review = this.parseReviewResponse(response);
      
      this.reviewCount++;
      const elapsed = Date.now() - startTime;

      // Step 4: 更新交易记录
      await this.updateTradeResult(tradeId, exitPrice, result, review);

      log.info(
        `📝 Trade Reviewed | ` +
        `${trade.symbol} ${trade.duration} ${trade.direction} | ` +
        `Result: ${result} | ` +
        `Time: ${elapsed}ms`
      );

      return review;
    } catch (error: any) {
      log.error('Failed to review trade', { error: error?.message || error });
      return null;
    }
  }

  // ============================================================
  // 向量搜索
  // ============================================================

  private async vectorSearchSimilar(
    queryVector: number[],
    limit: number = 5
  ): Promise<TradeRecord[]> {
    if (!this.table) return [];

    try {
      const results = await this.table
        .vectorSearch(queryVector)
        .limit(limit + 1)  // +1 因为可能包含 init 记录
        .toArray() as VectorRecord[];
      
      // 过滤 init 记录并转换为 TradeRecord
      return results
        .filter(r => r.id !== 'init')
        .slice(0, limit)
        .map(r => this.vectorRecordToTradeRecord(r));
    } catch (error) {
      log.error('Vector search failed', { error });
      return [];
    }
  }

  /**
   * 根据策略 ID 获取最近的交易历史
   */
  private async getRecentTradesByStrategy(
    strategyId: string,
    limit: number = 10
  ): Promise<TradeRecord[]> {
    if (!this.table || !strategyId) return [];

    try {
      // 查询所有记录并按策略过滤
      const allRecords = await this.table.query().limit(2000).toArray() as VectorRecord[];
      
      // 过滤出相同策略的记录，排除 init 和 PENDING
      const strategyTrades = allRecords
        .filter(r => 
          r.id !== 'init' && 
          r.strategyId === strategyId &&
          r.result !== 'PENDING'
        )
        .sort((a, b) => b.timestamp - a.timestamp)  // 按时间倒序
        .slice(0, limit)
        .map(r => this.vectorRecordToTradeRecord(r));
      
      return strategyTrades;
    } catch (error) {
      log.error('Failed to get trades by strategy', { error });
      return [];
    }
  }

  // ============================================================
  // LanceDB 数据操作
  // ============================================================

  private async saveTradeToLanceDB(
    tradeId: string,
    signal: Signal,
    duration: TradeDuration,
    direction: TradeDirection,
    context: MarketContext,
    decision: AIDecision
  ): Promise<void> {
    if (!this.table) return;

    try {
      const vector = this.buildFeatureVector(direction, context);
      const textSummary = this.buildTextSummary(signal, duration, direction, context, decision);
      
      // 获取策略名称 (从信号原因中提取 [CODE] 格式或第一个词)
      let strategyId = 'unknown';
      const firstReason = signal.reasons?.[0] || '';
      const codeMatch = firstReason.match(/^\[([^\]]+)\]/);
      if (codeMatch) {
        strategyId = codeMatch[1];
      } else {
        strategyId = firstReason.split(' ')[0] || 'unknown';
      }
      
      // 获取交易时段
      const session = this.getSessionFromTimestamp(signal.time);
      
      const record: VectorRecord = {
        id: tradeId,
        vector,
        timestamp: signal.time,
        symbol: signal.symbol,
        duration,
        direction,
        signalType: signal.type,
        entryPrice: signal.price,
        exitPrice: 0,
        result: 'PENDING',
        regime: context.regime,
        rsi: context.rsi ?? 50,
        cvd: context.cvd,
        bollingerPosition: context.bollingerPosition ?? 'middle',
        aiApproved: decision.approved ? 1 : 0,
        aiConfidence: decision.confidence,
        aiReason: decision.reason,
        reviewSummary: '',
        reviewLessons: '',
        textSummary,
        strategyId,
        session,
      };

      await this.table.add([record]);
      this.tradeCount++;
      
      // 同时存入内存缓存
      this.pendingTrades.set(tradeId, this.vectorRecordToTradeRecord(record));
    } catch (error) {
      log.error('Failed to save trade to LanceDB', { error });
    }
  }

  private async updateTradeResult(
    tradeId: string,
    exitPrice: number,
    result: 'WIN' | 'LOSS',
    review: AIReview
  ): Promise<void> {
    const cached = this.pendingTrades.get(tradeId);
    
    if (cached && this.table) {
      try {
        // 使用 LanceDB update 更新原记录
        const newTextSummary = `${cached.textSummary} → ${result} | ${review.lessonsLearned}`;
        
        await this.table.update({
          where: `id = '${tradeId}'`,
          values: {
            exitPrice,
            result,
            reviewSummary: review.summary,
            reviewLessons: review.lessonsLearned,
            textSummary: newTextSummary,
          },
        });
      } catch (error: any) {
        log.error('Failed to update trade result', { error: error?.message });
      }
    }
    
    // 从内存缓存移除
    this.pendingTrades.delete(tradeId);
  }

  private async getTradeById(tradeId: string): Promise<TradeRecord | null> {
    // 首先检查内存缓存 (回测时必需)
    const cached = this.pendingTrades.get(tradeId);
    if (cached) return cached;
    
    if (!this.table) return null;

    try {
      // 使用零向量进行全表扫描
      const zeroVector = new Array(VECTOR_DIMENSIONS).fill(0);
      const results = await this.table.search(zeroVector).limit(1000).toArray() as VectorRecord[];
      const record = results.find(r => r.id === tradeId);
      return record ? this.vectorRecordToTradeRecord(record) : null;
    } catch (error) {
      log.error('Failed to get trade by id', { error });
      return null;
    }
  }

  private vectorRecordToTradeRecord(r: VectorRecord): TradeRecord {
    return {
      id: r.id,
      timestamp: r.timestamp,
      symbol: r.symbol,
      duration: r.duration as TradeDuration,
      direction: r.direction as TradeDirection,
      signalType: r.signalType as SignalType,
      entryPrice: r.entryPrice,
      exitPrice: r.exitPrice || null,
      result: r.result as 'WIN' | 'LOSS' | 'PENDING',
      marketContext: {
        regime: r.regime,
        rsi: r.rsi,
        cvd: r.cvd,
        bollingerPosition: r.bollingerPosition as any,
        price: r.entryPrice,
      },
      aiDecision: {
        approved: r.aiApproved === 1,
        confidence: r.aiConfidence,
        reason: r.aiReason,
        similarCases: 0,
        historicalWinRate: 0,
      },
      aiReview: r.reviewSummary ? {
        summary: r.reviewSummary,
        lessonsLearned: r.reviewLessons,
        keyFactors: [],
      } : null,
      textSummary: r.textSummary,
      // 新增字段
      strategyId: r.strategyId || undefined,
      session: (r.session as TradingSession) || undefined,
    };
  }

  // ============================================================
  // DeepSeek API 调用
  // ============================================================

  private async callDeepSeek(systemPrompt: string, userPrompt: string): Promise<string> {
    const timeoutMs = 15000;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(`${this.apiBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.modelName,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.3,
          max_tokens: 500,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(`API error: ${response.status}`);
      }

      const data = await response.json() as {
        choices?: { message?: { content?: string } }[];
      };

      return data.choices?.[0]?.message?.content || '';
    } catch (error: any) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  // ============================================================
  // Prompt 构建
  // ============================================================

  private buildDecisionPrompt(
    signal: Signal,
    duration: TradeDuration,
    context: MarketContext,
    similarTrades: TradeRecord[]
  ): { system: string; user: string } {
    // 计算历史胜率
    const completedTrades = similarTrades.filter(t => t.result === 'WIN' || t.result === 'LOSS');
    const wins = completedTrades.filter(t => t.result === 'WIN').length;
    const losses = completedTrades.length - wins;
    const historicalWinRate = completedTrades.length > 0 
      ? Math.round((wins / completedTrades.length) * 100) 
      : -1; // -1表示无数据

    // 构建详细的策略历史记录
    let historySection = '';
    if (completedTrades.length > 0) {
      historySection = `\n该策略最近 ${completedTrades.length} 笔交易: ${wins}胜${losses}负, 胜率${historicalWinRate}%`;
      if (historicalWinRate < 45) {
        historySection += ' (❗低胜率警告)';
      } else if (historicalWinRate >= 60) {
        historySection += ' (✅高胜率)';
      }
      
      // 添加详细历史记录 (最近 5 笔)
      const recentTrades = completedTrades.slice(0, 5);
      historySection += '\n最近交易:';
      for (const trade of recentTrades) {
        const time = new Date(trade.timestamp).toLocaleString('zh-CN', {
          month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
        });
        const pnl = trade.exitPrice && trade.entryPrice
          ? ((trade.exitPrice - trade.entryPrice) / trade.entryPrice * 100).toFixed(2)
          : '?';
        const pnlSign = parseFloat(pnl) >= 0 ? '+' : '';
        historySection += `\n  ${time} | ${trade.direction} | ${trade.result} (${pnlSign}${pnl}%)`;
      }
    }

    const direction = signal.type.includes('CALL') ? '看涨' : '看跌';
    const strategy = signal.strategyId || signal.reasons?.[0] || 'unknown';

    // 核心提示词 - 根据历史数据和技术指标判断
    const system = `你是二元期权交易信号审核员。根据该策略的历史交易记录和当前技术指标判断是否执行。

## 核心决策依据 (按优先级):
1. ⭐ 策略历史胜率 (最重要):
   - 胜率>=60% 且样本>=3 → 倾向批准
   - 胜率<45% 且样本>=3 → 倾向拒绝
   - 无历史数据 → 根据技术指标判断

2. 技术指标确认:
   - RSI: 30-70区间正常，超买超卖谨慎
   - MACD走势: 与方向一致加分
   - 动量: 与方向一致加分
   - BB带宽: <0.3%波动太小拒绝

3. 拒绝条件 (任一满足则拒):
   - 看涨且RSI>75
   - 看跌且RSI<25
   - BB带宽<0.3%
   - 策略胜率<40%且样本>=5

## 输出格式:
{"approved": true/false, "confidence": 50-90, "reason": "20字以内"}`;
    
    // 构建完整技术指标字符串
    const rsi = context.rsi?.toFixed(1) ?? 'N/A';
    const bbPos = context.bollingerPosition || 'middle';
    const bbWidth = context.bbWidth?.toFixed(2) ?? 'N/A';
    const macdHist = context.macdHist?.toFixed(2) ?? 'N/A';
    const mom5 = context.mom5?.toFixed(2) ?? 'N/A';
    const mom10 = context.mom10?.toFixed(2) ?? 'N/A';
    const cvd = context.cvd >= 0 ? `+${context.cvd.toFixed(0)}` : context.cvd.toFixed(0);
    const atrPct = context.atrPercent?.toFixed(3) ?? 'N/A';
    const volRatio = context.volRatio?.toFixed(2) ?? 'N/A';
    const priceVsEma = context.ema20 
      ? ((context.price - context.ema20) / context.ema20 * 100).toFixed(2) 
      : 'N/A';

    // MACD 历史走势 (最近 20 根)
    let macdTrend = 'N/A';
    if (context.macdHistory && context.macdHistory.length >= 5) {
      const recent = context.macdHistory.slice(-5);
      const increasing = recent.every((v, i) => i === 0 || v >= recent[i - 1]);
      const decreasing = recent.every((v, i) => i === 0 || v <= recent[i - 1]);
      const allPositive = recent.every(v => v > 0);
      const allNegative = recent.every(v => v < 0);
      
      if (increasing && allPositive) macdTrend = '持续上升(多头)';
      else if (decreasing && allNegative) macdTrend = '持续下降(空头)';
      else if (increasing) macdTrend = '上升中';
      else if (decreasing) macdTrend = '下降中';
      else macdTrend = '震荡';
    }
    
    // MACD 柱状图历史 (简化显示)
    const macdHistoryStr = context.macdHistory && context.macdHistory.length > 0
      ? context.macdHistory.slice(-10).map(v => v >= 0 ? '+' : '-').join('')
      : 'N/A';

    const user = `策略: ${strategy}
方向: ${direction} | 周期: ${duration} | 行情: ${context.regime}

技术指标:
- RSI(14): ${rsi}
- BB位置: ${bbPos} | 带宽: ${bbWidth}%
- MACD柱: ${macdHist} | 走势: ${macdTrend}
- MACD历史(10): ${macdHistoryStr}
- 动量: 5期=${mom5}% | 10期=${mom10}%
- 价格vsEMA20: ${priceVsEma}%
- CVD: ${cvd}
- ATR%: ${atrPct}%
- 成交量比: ${volRatio}x
${historySection ? `\n${historySection}` : ''}`;

    return { system, user };
  }

  private buildReviewPrompt(
    trade: TradeRecord,
    exitPrice: number,
    result: 'WIN' | 'LOSS'
  ): { system: string; user: string } {
    const priceChange = ((exitPrice - trade.entryPrice) / trade.entryPrice * 100).toFixed(3);
    const aiDecisionCorrect = (trade.aiDecision.approved && result === 'WIN') || 
                              (!trade.aiDecision.approved && result === 'LOSS');
    const direction = trade.direction === 'CALL' ? '看涨' : '看跌';
    const priceDir = exitPrice > trade.entryPrice ? '上涨' : '下跌';

    // 重新设计: 更简洁、更实用的复盘提示词
    const system = `你是BTC二元期权复盘分析师。给出简短、可操作的分析。

## 输出规则:
- summary: 1句话说明为什么${result === 'WIN' ? '赢' : '输'} (15字内)
- lessonsLearned: 下次遇到相同情况应该怎么做 (20字内)
- keyFactors: 2个关键因素 (4字以内/个)

## 分析思路:
${result === 'LOSS' ? `- 这笔${direction}亏了，价格${priceDir}${Math.abs(parseFloat(priceChange))}%
- 思考: 是进场时机错误? RSI已超买超卖? 波动太小? 大趋势反转?` : `- 这笔${direction}赢了，价格${priceDir}${Math.abs(parseFloat(priceChange))}%
- 思考: 什么指标预测准确? 时机为什么好?`}

返回JSON: {"summary":"...","lessonsLearned":"...","keyFactors":["...","..."]}`;

    const user = `${trade.symbol} ${trade.duration} ${direction} | RSI:${trade.marketContext.rsi?.toFixed(0) || '?'} | ${trade.marketContext.regime}
开仓:$${trade.entryPrice.toFixed(2)} → 平仓:$${exitPrice.toFixed(2)} (${priceChange}%) | ${result}`;

    return { system, user };
  }

  // ============================================================
  // 响应解析
  // ============================================================

  private parseDecisionResponse(
    response: string,
    similarCases: number,
    historicalWinRate: number
  ): AIDecision {
    try {
      const jsonMatch = response.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        return {
          approved: parsed.approved === true,
          confidence: Math.min(100, Math.max(0, parseInt(parsed.confidence) || 50)),
          reason: parsed.reason || 'No reason provided',
          similarCases,
          historicalWinRate,
        };
      }
    } catch (e) {}

    const approved = response.toLowerCase().includes('approve') || 
                     response.toLowerCase().includes('yes') ||
                     response.includes('true');
    
    return {
      approved,
      confidence: 50,
      reason: response.slice(0, 200) || 'Unable to parse response',
      similarCases,
      historicalWinRate,
    };
  }

  private parseReviewResponse(response: string): AIReview {
    try {
      const jsonMatch = response.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        return {
          summary: parsed.summary || '无法生成总结',
          lessonsLearned: parsed.lessonsLearned || '无经验教训',
          keyFactors: Array.isArray(parsed.keyFactors) ? parsed.keyFactors : [],
        };
      }
    } catch (e) {}

    return {
      summary: response.slice(0, 50) || '无法生成总结',
      lessonsLearned: '无法解析复盘结果',
      keyFactors: [],
    };
  }

  // ============================================================
  // 辅助方法
  // ============================================================

  /**
   * 根据时间戳获取交易时段
   */
  private getSessionFromTimestamp(timestamp: number): TradingSession {
    const date = new Date(timestamp);
    const utcHour = date.getUTCHours();
    
    // 亚盘: UTC 00:00 - 08:00 (北京 08:00 - 16:00)
    if (utcHour >= 0 && utcHour < 8) return 'asia';
    // 欧盘: UTC 08:00 - 13:00 (北京 16:00 - 21:00)
    if (utcHour >= 8 && utcHour < 13) return 'europe';
    // 美盘: UTC 13:00 - 22:00 (北京 21:00 - 06:00)
    if (utcHour >= 13 && utcHour < 22) return 'america';
    // 深夜: UTC 22:00 - 00:00 归入亚盘
    return 'asia';
  }

  private buildTextSummary(
    signal: Signal,
    duration: TradeDuration,
    direction: TradeDirection,
    context: MarketContext,
    decision: AIDecision
  ): string {
    return `${signal.symbol} ${duration} ${direction} @ $${signal.price.toLocaleString()} | ` +
           `Regime: ${context.regime} | RSI: ${context.rsi?.toFixed(0) || 'N/A'} | ` +
           `CVD: ${context.cvd >= 0 ? '+' : ''}${context.cvd.toFixed(2)} | ` +
           `AI: ${decision.approved ? 'Approved' : 'Rejected'} (${decision.confidence}%)`;
  }

  // ============================================================
  // 公共方法
  // ============================================================

  /**
   * 获取交易历史
   */
  async getTradeHistory(
    limit: number = 50,
    resultFilter?: 'win' | 'loss' | 'pending'
  ): Promise<TradeRecord[]> {
    if (!this.table) return [];

    try {
      const results = await this.table.query().limit(2000).toArray() as VectorRecord[];
      
      // 过滤 init 记录
      let filtered = results.filter(r => r.id !== 'init');
      
      // 按结果过滤
      if (resultFilter) {
        const filterUpper = resultFilter.toUpperCase();
        filtered = filtered.filter(r => r.result === filterUpper);
      }
      
      return filtered
        .map(r => this.vectorRecordToTradeRecord(r))
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, limit);
    } catch (error: any) {
      log.error('Failed to get trade history', { error: error?.message || error });
      return [];
    }
  }

  /**
   * 查找相似交易 (公开 API)
   */
  async findSimilarTrades(
    direction: 'CALL' | 'PUT',
    regime: string,
    rsi?: number,
    limit: number = 5
  ): Promise<TradeRecord[]> {
    const context: MarketContext = {
      regime,
      rsi: rsi ?? 50,
      cvd: 0,
      bollingerPosition: 'middle',
      price: 0,
    };
    
    const queryVector = this.buildFeatureVector(direction, context);
    return this.vectorSearchSimilar(queryVector, limit);
  }

  /**
   * 获取统计数据
   */
  getStats(): {
    enabled: boolean;
    tradeCount: number;
    decisionCount: number;
    reviewCount: number;
    model: string;
  } {
    return {
      enabled: this.isEnabled,
      tradeCount: this.tradeCount,
      decisionCount: this.decisionCount,
      reviewCount: this.reviewCount,
      model: this.modelName,
    };
  }

  /**
   * 检查服务是否启用
   */
  isServiceEnabled(): boolean {
    return this.isEnabled;
  }

  /**
   * 关闭服务
   */
  async close(): Promise<void> {
    log.info('TradeDecisionService closed');
  }
}

// 导出单例
export const tradeDecisionService = TradeDecisionService.getInstance();
