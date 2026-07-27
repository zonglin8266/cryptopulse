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
export type TradeDuration = '3m' | '5m' | '10m' | '15m' | '30m';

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
  // 价格行为上下文 - 帮助 AI 判断
  rsiPrev?: number | null;  // 前一根 K线的 RSI
  rsiChange?: number;       // RSI 变化 (当前 - 前一根)
  priceVsBBMid?: number;    // 价格距离 BB 中轨的百分比
  recentHigh3?: number;     // 最近 3 根 K 线的最高价
  recentLow3?: number;      // 最近 3 根 K 线的最低价
  candlePattern?: string;   // K线形态 (doji/hammer/strong)
  // 新增指标 - 用于 AI 决策
  willr?: number;           // Williams %R (-100~0)
  stochK?: number;          // Stochastic %K
  stochD?: number;          // Stochastic %D
  adx?: number;             // ADX趋势强度
  cci?: number;             // CCI
  distToHigh?: number;      // 距1h高%
  distToLow?: number;       // 距1h低%
  upperWick?: number;       // 上影线%
  lowerWick?: number;       // 下影线%
  bodyRatio?: number;       // 实体%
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
  source?: TradeSource;  // 数据来源: backtest/realtime
}

/** 交易时段 */
export type TradingSession = 'asia' | 'europe' | 'america';

/** 数据来源 */
export type TradeSource = 'backtest' | 'realtime';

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
  // 新增: 数据来源 (backtest=回测, realtime=实时预测)
  source: string;
}

// 特征向量维度
const VECTOR_DIMENSIONS = 8;

// ============================================================
// TradeDecisionService 实现
// ============================================================

/** AI 提供商类型 */
export type AIProvider = 'deepseek' | 'chatanywhere';

/** AI 配置 - 单个模型配置 */
export interface AIModelConfig {
  provider: AIProvider;
  model: string;
}

/** AI 配置 - 分离决策和分析模型 */
export interface AIConfig {
  decision: AIModelConfig;   // 决策模型 (makeDecision, makeDecisionWithLossPattern)
  analysis: AIModelConfig;   // 分析模型 (analyzeTradePatterns, reviewTrade)
  apiKey?: string;           // 运行时动态设置的 key，优先级高于环境变量
}

/** 可用的模型列表 */
export const AVAILABLE_MODELS: Record<AIProvider, string[]> = {
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  chatanywhere: ['gpt-3.5-turbo', 'gpt-4', 'gpt-4-turbo', 'gpt-4o', 'gpt-4o-mini', 'claude-3-5-sonnet', 'grok-4-fast'],
};

/** 提供商配置 */
const PROVIDER_CONFIG: Record<AIProvider, { baseUrl: string; envKey: string }> = {
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', envKey: 'DEEPSEEK_API_KEY' },
  chatanywhere: { baseUrl: 'https://api.chatanywhere.tech/v1', envKey: 'CHATANYWHERE_API_KEY' },
};

export class TradeDecisionService {
  private static instance: TradeDecisionService;
  
  // AI API 配置 - 决策模型
  private decisionProvider: AIProvider = 'deepseek';
  private decisionModel = 'deepseek-chat';
  
  // AI API 配置 - 分析模型
  private analysisProvider: AIProvider = 'deepseek';
  private analysisModel = 'deepseek-chat';
  
  // 通用配置
  private apiKeys: Record<AIProvider, string | null> = {
    deepseek: null,
    chatanywhere: null,
  };
  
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

  // AI 配置持久化路径
  private AI_CONFIG_PATH = path.join(process.cwd(), 'data', 'ai-config.json');

  private constructor() {
    this.DB_PATH = path.join(process.cwd(), 'data', 'trades');
    
    // 初始化 AI 提供商配置
    this.initializeAIProvider();
  }

  /**
   * 初始化 AI 提供商配置
   * 1. 加载环境变量中的 API Keys
   * 2. 加载持久化的配置
   * 3. 如果没有持久化配置，使用默认配置
   */
  private initializeAIProvider(): void {
    // 加载环境变量中的 API Keys
    this.apiKeys.deepseek = process.env.DEEPSEEK_API_KEY || null;
    this.apiKeys.chatanywhere = process.env.CHATANYWHERE_API_KEY || null;
    
    // 尝试加载持久化配置
    const savedConfig = this.loadAIConfig();
    
    if (savedConfig?.decision && savedConfig?.analysis) {
      // 验证配置对应的 API Key 是否存在
      const decisionKeyOk = this.apiKeys[savedConfig.decision.provider];
      const analysisKeyOk = this.apiKeys[savedConfig.analysis.provider];
      
      if (decisionKeyOk && analysisKeyOk) {
        this.decisionProvider = savedConfig.decision.provider;
        this.decisionModel = savedConfig.decision.model;
        this.analysisProvider = savedConfig.analysis.provider;
        this.analysisModel = savedConfig.analysis.model;
        this.isEnabled = true;
        
        log.info('┌─────────────────────────────────────────');
        log.info('│ 🎯 TradeDecisionService Initialized');
        log.info(`│ 决策模型: ${this.decisionProvider}/${this.decisionModel}`);
        log.info(`│ 分析模型: ${this.analysisProvider}/${this.analysisModel}`);
        log.info(`│ Database: LanceDB (${this.DB_PATH})`);
        log.info('│ Status: ✅ Enabled (从配置文件加载)');
        log.info('└─────────────────────────────────────────');
        return;
      }
      log.warn(`│ ⚠️ 配置文件存在，但 API Key 未设置，回退到默认`);
    }
    
    // 默认配置：优先 DeepSeek
    if (this.apiKeys.deepseek) {
      this.decisionProvider = 'deepseek';
      this.decisionModel = 'deepseek-chat';
      this.analysisProvider = 'deepseek';
      this.analysisModel = 'deepseek-chat';
      this.isEnabled = true;
      
      log.info('┌─────────────────────────────────────────');
      log.info('│ 🎯 TradeDecisionService Initialized');
      log.info(`│ 决策模型: deepseek/${this.decisionModel}`);
      log.info(`│ 分析模型: deepseek/${this.analysisModel}`);
      log.info(`│ Database: LanceDB (${this.DB_PATH})`);
      log.info('│ Status: ✅ Enabled');
      log.info('└─────────────────────────────────────────');
    } else if (this.apiKeys.chatanywhere) {
      this.decisionProvider = 'chatanywhere';
      this.decisionModel = 'gpt-3.5-turbo';
      this.analysisProvider = 'chatanywhere';
      this.analysisModel = 'gpt-3.5-turbo';
      this.isEnabled = true;
      
      log.info('┌─────────────────────────────────────────');
      log.info('│ 🎯 TradeDecisionService Initialized');
      log.info(`│ 决策模型: chatanywhere/${this.decisionModel}`);
      log.info(`│ 分析模型: chatanywhere/${this.analysisModel}`);
      log.info(`│ Database: LanceDB (${this.DB_PATH})`);
      log.info('│ Status: ✅ Enabled');
      log.info('└─────────────────────────────────────────');
    } else {
      log.warn('┌─────────────────────────────────────────');
      log.warn('│ ⚠️ TradeDecisionService Disabled');
      log.warn('│ Reason: No API key set');
      log.warn('│ Set DEEPSEEK_API_KEY or CHATANYWHERE_API_KEY');
      log.warn('│ All signals will auto-approve');
      log.warn('└─────────────────────────────────────────');
    }
  }

  /**
   * 加载持久化的 AI 配置
   */
  private loadAIConfig(): AIConfig | null {
    try {
      if (fs.existsSync(this.AI_CONFIG_PATH)) {
        const data = fs.readFileSync(this.AI_CONFIG_PATH, 'utf-8');
        const config = JSON.parse(data);
        
        // 兼容旧格式配置 (provider/model)
        if (config.provider && config.model && !config.decision) {
          log.info(`│ 📂 加载 AI 配置 (旧格式): ${config.provider}/${config.model}`);
          return {
            decision: { provider: config.provider, model: config.model },
            analysis: { provider: config.provider, model: config.model },
          };
        }
        
        // 新格式配置
        if (config.decision && config.analysis) {
          log.info(`│ 📂 加载 AI 配置:`);
          log.info(`│   决策: ${config.decision.provider}/${config.decision.model}`);
          log.info(`│   分析: ${config.analysis.provider}/${config.analysis.model}`);
          return config as AIConfig;
        }
      }
    } catch (e: any) {
      log.warn(`│ ⚠️ 加载 AI 配置失败: ${e.message}`);
    }
    return null;
  }

  /**
   * 保存 AI 配置到文件
   */
  private saveAIConfig(): void {
    try {
      const dataDir = path.dirname(this.AI_CONFIG_PATH);
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      }
      const config: AIConfig = {
        decision: { provider: this.decisionProvider, model: this.decisionModel },
        analysis: { provider: this.analysisProvider, model: this.analysisModel },
      };
      fs.writeFileSync(this.AI_CONFIG_PATH, JSON.stringify(config, null, 2));
      log.info(`│ 💾 AI 配置已保存`);
    } catch (e: any) {
      log.error(`│ ❌ 保存 AI 配置失败: ${e.message}`);
    }
  }

  /**
   * 获取当前 AI 配置
   */
  getAIConfig(): AIConfig {
    return {
      decision: { provider: this.decisionProvider, model: this.decisionModel },
      analysis: { provider: this.analysisProvider, model: this.analysisModel },
    };
  }

  /**
   * 设置 AI 配置 (运行时动态切换)
   */
  setAIConfig(config: Partial<AIConfig>): { success: boolean; error?: string } {
    try {
      // 设置决策模型
      if (config.decision) {
        const providerConfig = PROVIDER_CONFIG[config.decision.provider];
        if (!providerConfig) {
          return { success: false, error: `未知的决策提供商: ${config.decision.provider}` };
        }
        if (!this.apiKeys[config.decision.provider]) {
          return { success: false, error: `${config.decision.provider} API Key 未配置` };
        }
        const availableModels = AVAILABLE_MODELS[config.decision.provider];
        if (!availableModels.includes(config.decision.model)) {
          return { success: false, error: `决策模型 ${config.decision.model} 不可用于 ${config.decision.provider}` };
        }
        this.decisionProvider = config.decision.provider;
        this.decisionModel = config.decision.model;
      }
      
      // 设置分析模型
      if (config.analysis) {
        const providerConfig = PROVIDER_CONFIG[config.analysis.provider];
        if (!providerConfig) {
          return { success: false, error: `未知的分析提供商: ${config.analysis.provider}` };
        }
        if (!this.apiKeys[config.analysis.provider]) {
          return { success: false, error: `${config.analysis.provider} API Key 未配置` };
        }
        const availableModels = AVAILABLE_MODELS[config.analysis.provider];
        if (!availableModels.includes(config.analysis.model)) {
          return { success: false, error: `分析模型 ${config.analysis.model} 不可用于 ${config.analysis.provider}` };
        }
        this.analysisProvider = config.analysis.provider;
        this.analysisModel = config.analysis.model;
      }
      
      this.isEnabled = true;
      log.info(`[AI Config] 决策: ${this.decisionProvider}/${this.decisionModel}, 分析: ${this.analysisProvider}/${this.analysisModel}`);
      
      // 持久化保存
      this.saveAIConfig();
      
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  }

  /**
   * 获取所有可用的模型列表
   */
  getAvailableModels(): typeof AVAILABLE_MODELS {
    return AVAILABLE_MODELS;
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
          source: 'realtime',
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
    if (!this.isEnabled) {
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
      
      // 获取策略配置的历史胜率 (优先使用策略配置的回测胜率)
      let historicalWinRate = 60; // 默认 60%
      
      // 优先从策略配置读取
      if (strategyId) {
        try {
          const { strategyPersistence } = await import('./StrategyPersistence.js');
          const strategy = strategyPersistence.getStrategy(strategyId);
          if (strategy?.historicalWinRate && strategy.historicalWinRate > 0) {
            historicalWinRate = Math.round(strategy.historicalWinRate);
          }
        } catch (e) {
          // 忽略
        }
      }
      
      // 如果策略配置没有，则从实际交易记录计算
      if (historicalWinRate === 60 && strategyTrades.length >= 5) {
        const wins = strategyTrades.filter(t => t.result === 'WIN').length;
        historicalWinRate = Math.round((wins / strategyTrades.length) * 100);
      }

      // Step 3: 构建 Prompt (传入策略历史) - 会加载策略专属的 aiInstruction
      const prompt = await this.buildDecisionPrompt(signal, duration, marketContext, strategyTrades);

      // === 如果策略没有专属 AI 指令，直接批准 ===
      if (prompt.system === '__SKIP_AI__') {
        log.info(`🎯 Skip AI for ${signal.symbol} ${duration} ${signal.type} - 无专属指令，直接批准`);
        
        const autoApproveDecision: AIDecision = {
          approved: true,
          confidence: 60,
          reason: '无专属AI指令，自动批准',
          similarCases: similarTrades.length,
          historicalWinRate,
        };
        
        // 保存记录
        await this.saveTradeToLanceDB(
          tradeId,
          signal,
          duration,
          direction,
          marketContext,
          autoApproveDecision
        );
        
        return { decision: autoApproveDecision, tradeId };
      }

      // Step 4: 调用 DeepSeek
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
    if (!this.isEnabled || !this.table) {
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

      // Step 3: 调用 AI (使用分析模型)
      log.info(`📝 Reviewing trade ${tradeId}...`);
      
      const response = await this.callAI(prompt.system, prompt.user, 'analysis');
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

  /**
   * 直接复盘 - 不依赖 LanceDB，直接根据传入数据生成复盘
   * 用于深度模拟的回测交易
   */
  async reviewTradeDirectly(
    direction: TradeDirection,
    entryPrice: number,
    exitPrice: number,
    result: 'WIN' | 'LOSS',
    duration: TradeDuration,
    context: MarketContext,
    strategyId?: string,
    strategyWinRate?: number,
    session?: string
  ): Promise<AIReview | null> {
    if (!this.isEnabled) {
      return null;
    }

    const startTime = Date.now();

    try {
      // 构建临时 TradeRecord
      const tempTrade: TradeRecord = {
        id: 'temp-review',
        timestamp: Date.now(),
        symbol: 'BTCUSDT',
        duration,
        direction,
        signalType: direction === 'CALL' ? 'STRONG_CALL' : 'STRONG_PUT',
        entryPrice,
        exitPrice,
        result,
        marketContext: context,
        aiDecision: {
          approved: true,
          confidence: 70,
          reason: '',
          similarCases: 0,
          historicalWinRate: 0,
        },
        aiReview: null,
        textSummary: '',
      };

      // 构建复盘 Prompt (传入策略信息)
      const prompt = this.buildReviewPrompt(tempTrade, exitPrice, result, strategyId, strategyWinRate, session);

      // 调用 AI (使用分析模型)
      log.info(`📝 Reviewing trade directly (strategy: ${strategyId || 'unknown'}, WR: ${strategyWinRate?.toFixed(1) || '?'}%)...`);
      
      const response = await this.callAI(prompt.system, prompt.user, 'analysis');
      const review = this.parseReviewResponse(response);
      
      this.reviewCount++;
      const elapsed = Date.now() - startTime;

      log.info(
        `📝 Trade Reviewed (Direct) | ` +
        `${direction} ${duration} | ` +
        `Result: ${result} | ` +
        `Time: ${elapsed}ms`
      );

      return review;
    } catch (error: any) {
      log.error('Failed to review trade directly', { error: error?.message || error });
      return null;
    }
  }

  /**
   * 分析历史交易数据，找出失败特征
   * 返回 AI 总结的规律，用于后续决策
   */
  async analyzeTradePatterns(
    tradesData: { 
      result: 'WIN' | 'LOSS'; 
      dir: string;      // C=CALL, P=PUT
      price: number;    // 开仓价
      rsi: number; 
      rsiChg: number; 
      pos: number; 
      mom5: number; 
      mom10: number;
      bbWidth: number;
      atr: number;
      volRatio: number;
      macd: number;
      distHigh: number;  // 距1h高
      distLow: number;   // 距1h低
      willr: number;     // Williams %R
      stochK: number;    // Stochastic K
      adx: number;       // ADX
      cci: number;       // CCI
      vsEma: number;     // vs EMA20%
      upWick: number;    // 上影线%
      dnWick: number;    // 下影线%
      body: number;      // 实体%
      pattern: string;   // d/s/n
      regime: string; 
      session: string 
    }[],
    strategyId: string,
    winCount: number,
    lossCount: number,
    direction: 'CALL' | 'PUT' = 'CALL'  // 策略方向
  ): Promise<{
    lossFeatures: string[];
    winFeatures: string[];
    rejectConditions: string[];
    approveConditions: string[];
    summary: string;
  } | null> {
    log.info(`[analyzeTradePatterns] isEnabled=${this.isEnabled}, tradesCount=${tradesData.length}`);
    if (!this.isEnabled || tradesData.length === 0) {
      log.warn(`[analyzeTradePatterns] Skipped: isEnabled=${this.isEnabled}, tradesCount=${tradesData.length}`);
      return null;
    }

    const startTime = Date.now();
    
    try {
      // 构建历史数据字符串 (包含所有指标)
      const historyLines = tradesData.map(t => 
        `${t.result === 'WIN' ? 'W' : 'L'} ${t.dir} ${t.price} ${t.rsi} ${t.rsiChg} ${t.pos} ${t.mom5} ${t.mom10} ${t.bbWidth} ${t.atr} ${t.volRatio} ${t.macd} ${t.distHigh} ${t.distLow} ${t.willr} ${t.stochK} ${t.adx} ${t.cci} ${t.vsEma} ${t.upWick} ${t.dnWick} ${t.body} ${t.pattern} ${t.regime} ${t.session}`
      ).join('\n');

      // 计算胜率
      const winRate = winCount + lossCount > 0 ? (winCount / (winCount + lossCount) * 100).toFixed(1) : '0';
      
      // 放宽要求: 只要拦截的失败 > 误伤的成功 就值得
      const minLossHit = Math.max(2, Math.ceil(lossCount * 0.25));  // 至少拦截 25% 的失败，最少2笔
      
      // 根据方向生成危险信号提示
      const dangerTips = direction === 'PUT' 
        ? `做空策略的危险信号:
- RSIΔ > 0 (价格正在反弹)
- W%R > -50 (不在超卖区)
- StochK > 50 (不在超卖区)
- Mom5 > 0 (短期上涨)
- 上影线 > 30% (可能反转)`
        : `做多策略的危险信号:
- RSIΔ < 0 (价格正在下跌)
- W%R < -50 (不在超买区)
- StochK < 50 (不在超买区)
- Mom5 < 0 (短期下跌)
- 下影线 > 30% (可能反转)`;

      const system = `你是量化交易分析师。分析${direction === 'PUT' ? '做空' : '做多'}策略的失败交易，找出精准的拒绝条件。

## 策略信息:
- 策略: ${strategyId}
- 方向: **${direction === 'PUT' ? '做空(PUT)' : '做多(CALL)'}**
- 胜/负: ${winCount}/${lossCount} (胜率${winRate}%)

## ${dangerTips}

## 任务:
找出能精准拦截失败交易的条件，**必须满足 L > W**（拦截的失败数 > 误杀的成功数）

## 条件格式（支持两种）:
1. 单条件: "RSI > 65 (L:X, W:Y)"
2. 组合条件: "RSI > 65 AND Mom5 > 0.1 (L:X, W:Y)" - 用 AND 连接多个条件

## 数据格式 (空格分隔):
结果 方向 价格 RSI RSIΔ BBPos Mom5 Mom10 BBWidth ATR VolRatio MACD DistH DistL W%R StochK ADX CCI vsEMA UpWick DnWick Body Pattern Regime Session

## 指标说明:
- RSI: 14周期RSI (30以下超卖, 70以上超买)
- RSIΔ (RSICHG): 当前RSI - 前一根RSI
- Mom5/Mom10 (M5/M10): 5/10根K线的价格变化%
- UpWick/DnWick: 上/下影线占比%
- W%R (WILLR): Williams%R (-100~0)
- StochK: Stochastic K
- ADX: 趋势强度
- CCI: 商品通道指标

## 历史数据 (${tradesData.length}笔):
${historyLines}

## 分析策略:
1. 先尝试单条件，找不到 L>W 的则尝试组合条件
2. 组合条件用 AND 连接，如: "RSI > 65 AND StochK > 90 (L:3, W:1)"
3. 统计时必须精确计算每个条件在L和W中的命中数

## 输出 JSON:
{
  "lossFeatures": ["失败特征1", "失败特征2"],
  "winFeatures": ["成功特征1", "成功特征2"],
  "rejectConditions": ["RSI > 65 AND StochK > 90 (L:3, W:1)"],
  "summary": "20字内的失败原因"
}`;

      const user = `分析${tradesData.length}笔交易，直接输出 JSON，不要解释。`;

      log.info(`📊 Analyzing ${tradesData.length} trades for patterns (使用分析模型: ${this.analysisProvider}/${this.analysisModel})...`);
      
      const response = await this.callAI(system, user, 'analysis');
      
      // 调试: 记录完整响应
      log.info(`[analyzeTradePatterns] AI 响应长度: ${response.length}`);
      // 转义特殊字符以便日志显示
      const safeResponse = JSON.stringify(response.substring(0, 1000));
      log.info(`[analyzeTradePatterns] AI 响应内容: ${safeResponse}`);
      
      // 解析 JSON 响应 - 处理 markdown 代码块
      let jsonStr = response;
      
      // 先尝试提取 ```json ... ``` 块
      const codeBlockMatch = response.match(/```(?:json)?\s*([\s\S]*?)```/);
      if (codeBlockMatch) {
        jsonStr = codeBlockMatch[1].trim();
        log.info(`[analyzeTradePatterns] 提取代码块: ${jsonStr.substring(0, 500)}`);
      }
      
      // 再尝试匹配 JSON 对象
      const jsonMatch = jsonStr.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        log.warn(`[analyzeTradePatterns] 无法匹配 JSON。完整响应: ${response}`);
        return null;
      }
      
      let result;
      try {
        result = JSON.parse(jsonMatch[0]);
      } catch (parseErr: any) {
        log.warn(`JSON parse error: ${parseErr.message}. Content: ${jsonMatch[0].substring(0, 200)}...`);
        return null;
      }
      
      const elapsed = Date.now() - startTime;
      
      log.info(`📊 Pattern Analysis Complete | Time: ${elapsed}ms | Summary: ${result.summary}`);
      
      // 后端验证AI返回的拒绝条件 - 支持单条件和组合条件(AND)
      let filteredRejectConditions = result.rejectConditions || [];
      
      // 辅助函数: 获取指标值
      const getIndicatorValue = (trade: typeof tradesData[0], indicatorUpper: string): number | undefined => {
        switch (indicatorUpper) {
          case 'RSI': return trade.rsi;
          case 'RSICHG': case 'RSIDELTA': case 'RSIΔ': return trade.rsiChg;
          case 'MOM5': case 'M5': return trade.mom5;
          case 'MOM10': case 'M10': return trade.mom10;
          case 'UPWICK': return trade.upWick;
          case 'DNWICK': return trade.dnWick;
          case 'BODY': return trade.body;
          case 'WILLR': case 'WR': return trade.willr;
          case 'STOCHK': case 'STOCH': return trade.stochK;
          case 'ADX': return trade.adx;
          case 'CCI': return trade.cci;
          case 'BBWIDTH': return trade.bbWidth;
          case 'VOLRATIO': return trade.volRatio;
          case 'ATR': return trade.atr;
          case 'DISTHIGH': case 'DISTH': return trade.distHigh;
          case 'DISTLOW': case 'DISTL': return trade.distLow;
          case 'VSEMA': return trade.vsEma;
          case 'MACD': return trade.macd;
          case 'POS': case 'BBPOS': return trade.pos;
          default: return undefined;
        }
      };
      
      // 辅助函数: 检查单个条件
      const checkSingleCondition = (trade: typeof tradesData[0], condStr: string): boolean => {
        const match = condStr.match(/([A-Za-z0-9%_]+)\s*([<>=!]+)\s*(-?[\d.]+)/);
        if (!match) return false;
        const [, indicator, operator, thresholdStr] = match;
        const value = getIndicatorValue(trade, indicator.toUpperCase().replace(/[^A-Z0-9]/g, ''));
        if (value === undefined || isNaN(value)) return false;
        const threshold = parseFloat(thresholdStr);
        switch (operator) {
          case '>': return value > threshold;
          case '>=': return value >= threshold;
          case '<': return value < threshold;
          case '<=': return value <= threshold;
          case '=': case '==': return Math.abs(value - threshold) < 0.01;
          default: return false;
        }
      };
      
      if (Array.isArray(filteredRejectConditions)) {
        filteredRejectConditions = filteredRejectConditions.filter((cond: string) => {
          if (!cond || cond === 'null' || cond === '') return false;
          
          // 移除统计部分 (L:X, W:Y)
          const condWithoutStats = cond.replace(/\s*\(L:\d+,?\s*W:\d+\)\s*$/, '').trim();
          
          // 分割 AND 条件
          const subConditions = condWithoutStats.split(/\s+AND\s+/i).map(s => s.trim()).filter(s => s);
          if (subConditions.length === 0) {
            log.info(`[过滤] 无法解析条件: ${cond}`);
            return false;
          }
          
          // 后端重新统计: 遍历所有交易
          let actualL = 0, actualW = 0;
          for (const trade of tradesData) {
            // 所有子条件都必须满足 (AND)
            const allMatch = subConditions.every(subCond => checkSingleCondition(trade, subCond));
            if (allMatch) {
              if (trade.result === 'LOSS') actualL++;
              else actualW++;
            }
          }
          
          // 检查实际统计: L > W 且 L/W >= 1.3
          const ratio = actualW > 0 ? actualL / actualW : actualL;
          if (actualL <= actualW || ratio < 1.3) {
            log.info(`[过滤] 移除低精准条件: ${cond} | L:${actualL}, W:${actualW}, 比例:${ratio.toFixed(2)}`);
            return false;
          }
          
          // 拦截的失败数至少要2笔
          if (actualL < 2) {
            log.info(`[过滤] 移除拦截数过少的条件: ${cond} | L:${actualL} < 2`);
            return false;
          }
          
          log.info(`[保留] 有效拒绝条件: ${cond} | 后端验证: L:${actualL} > W:${actualW}, 净收益:+${actualL - actualW}`);
          return true;
        });
      }
      
      log.info(`[结果] AI返回的有效拒绝条件数: ${filteredRejectConditions.length}`);
      
      // 如果 AI 没有返回有效的 rejectConditions，穷举搜索有效组合
      if (filteredRejectConditions.length === 0) {
        log.info(`[补全] 开始穷举搜索有效组合条件...`);
        
        // 定义要搜索的指标和阈值组合 (完整版)
        const indicatorThresholds: { name: string; thresholds: number[]; op: string }[] = [
          // RSI系列
          { name: 'rsi', thresholds: [55, 60, 65, 70, 75], op: '>' },
          { name: 'rsiChg', thresholds: [0, 2, 4, 6], op: '>' },
          // 动量系列
          { name: 'mom5', thresholds: [0, 0.1, 0.15, 0.2, 0.25, 0.3], op: '>' },
          { name: 'mom10', thresholds: [0, 0.1, 0.15, 0.2], op: '>' },
          // 随机/Williams
          { name: 'stochK', thresholds: [60, 70, 80, 90], op: '>' },
          { name: 'willr', thresholds: [-40, -30, -20, -10], op: '>' },
          // CCI
          { name: 'cci', thresholds: [50, 100, 150, 200], op: '>' },
          // 其他
          { name: 'adx', thresholds: [25, 30, 35, 40], op: '>' },
          { name: 'pos', thresholds: [0.1, 0.2, 0.3, 0.4], op: '>' },
          { name: 'volRatio', thresholds: [1.5, 2, 3, 5], op: '>' },
          { name: 'upWick', thresholds: [30, 40, 50, 60], op: '>' },
          { name: 'body', thresholds: [60, 70, 80, 90], op: '>' },
        ];
        
        // 指标名称映射
        const nameMap: Record<string, string> = {
          rsi: 'RSI', rsiChg: 'RSIΔ', mom5: 'Mom5', mom10: 'Mom10',
          stochK: 'StochK', willr: 'W%R', cci: 'CCI', adx: 'ADX',
          pos: 'BBPos', volRatio: 'VolRatio', upWick: 'UpWick', body: 'Body'
        };
        
        // 生成单条件列表
        const singleConditions: { cond: string; field: string; op: string; threshold: number }[] = [];
        for (const { name, thresholds, op } of indicatorThresholds) {
          for (const threshold of thresholds) {
            singleConditions.push({ 
              cond: `${nameMap[name]} ${op} ${threshold}`,
              field: name,
              op,
              threshold
            });
          }
        }
        log.info(`[补全] 生成 ${singleConditions.length} 个单条件，将穷举 ${singleConditions.length * (singleConditions.length - 1) / 2} 种组合`);
        
        // 穷举所有两两组合，收集所有有效组合
        const validCombinations: { cond: string; L: number; W: number; net: number }[] = [];
        
        for (let i = 0; i < singleConditions.length; i++) {
          for (let j = i + 1; j < singleConditions.length; j++) {
            const c1 = singleConditions[i];
            const c2 = singleConditions[j];
            
            // 跳过同一指标的组合
            if (c1.field === c2.field) continue;
            
            let L = 0, W = 0;
            for (const trade of tradesData) {
              const v1 = (trade as any)[c1.field];
              const v2 = (trade as any)[c2.field];
              if (v1 === undefined || v2 === undefined) continue;
              
              const match1 = c1.op === '>' ? v1 > c1.threshold : v1 < c1.threshold;
              const match2 = c2.op === '>' ? v2 > c2.threshold : v2 < c2.threshold;
              
              if (match1 && match2) {
                if (trade.result === 'LOSS') L++;
                else W++;
              }
            }
            
            // 只保留 L > W 且 L >= 2 且 L/W >= 1.3 的组合
            const ratio = W > 0 ? L / W : L;
            if (L > W && L >= 2 && ratio >= 1.3) {
              validCombinations.push({ 
                cond: `${c1.cond} AND ${c2.cond}`,
                L, W, net: L - W, ratio
              });
            }
          }
        }
        
        // 按 L/W 比例排序，然后按净收益，取前3个不重复的条件
        validCombinations.sort((a, b) => (b.ratio || 0) - (a.ratio || 0) || b.net - a.net || b.L - a.L);
        
        // 去重: 避免条件覆盖重复的交易
        const usedTrades = new Set<number>();
        for (const combo of validCombinations) {
          if (filteredRejectConditions.length >= 5) break;
          
          // 检查这个条件覆盖的失败交易是否已被其他条件覆盖
          const coveredLossIndices: number[] = [];
          tradesData.forEach((trade, idx) => {
            if (trade.result !== 'LOSS') return;
            // 解析条件并检查
            const parts = combo.cond.split(' AND ');
            let allMatch = true;
            for (const part of parts) {
              const match = part.match(/([A-Za-z0-9Δ%]+)\s*>\s*(-?[\d.]+)/);
              if (!match) { allMatch = false; break; }
              const [, indicator, thresholdStr] = match;
              const threshold = parseFloat(thresholdStr);
              const fieldName = Object.entries(nameMap).find(([k, v]) => v === indicator)?.[0];
              if (!fieldName) { allMatch = false; break; }
              const value = (trade as any)[fieldName];
              if (value === undefined || value <= threshold) { allMatch = false; break; }
            }
            if (allMatch) coveredLossIndices.push(idx);
          });
          
          // 如果至少有一个新的失败交易被覆盖，则添加这个条件
          const newCovered = coveredLossIndices.filter(idx => !usedTrades.has(idx));
          if (newCovered.length > 0) {
            const validCond = `${combo.cond} (L:${combo.L}, W:${combo.W})`;
            filteredRejectConditions.push(validCond);
            newCovered.forEach(idx => usedTrades.add(idx));
            log.info(`[补全] 找到有效组合: ${validCond} (新覆盖${newCovered.length}笔失败)`);
          }
        }
        
        if (filteredRejectConditions.length === 0) {
          log.info(`[补全] 穷举搜索未找到有效组合 (L>W 且 L>=2)`);
        } else {
          log.info(`[补全] 共找到 ${filteredRejectConditions.length} 个有效组合，覆盖 ${usedTrades.size} 笔失败交易`);
        }
      }
      
      log.info(`[最终] 有效拒绝条件数: ${filteredRejectConditions.length}`);
      
      return {
        lossFeatures: result.lossFeatures || [],
        winFeatures: result.winFeatures || [],
        rejectConditions: filteredRejectConditions,
        approveConditions: result.approveConditions || [],
        summary: result.summary || '',
      };
    } catch (error: any) {
      log.error('Failed to analyze trade patterns', { error: error?.message || error });
      return null;
    }
  }

  /**
   * 直接决策 - 不依赖 LanceDB，直接使用传入的胜率
   * 用于深度模拟的回测交易
   */
  async makeDecisionDirectly(
    signal: Signal,
    duration: TradeDuration,
    context: MarketContext,
    strategyWinRate: number,
    totalTrades: number
  ): Promise<{ decision: AIDecision; tradeId: string }> {
    const startTime = Date.now();
    const tradeId = `${signal.symbol}-${duration}-${signal.time}`;
    const direction: TradeDirection = signal.type.includes('CALL') ? 'CALL' : 'PUT';

    // 未启用时默认批准
    if (!this.isEnabled) {
      return {
        decision: {
          approved: true,
          confidence: 50,
          reason: 'AI disabled - auto approved',
          similarCases: 0,
          historicalWinRate: strategyWinRate,
        },
        tradeId,
      };
    }

    try {
      // 构建虚拟的历史交易记录 (用于 Prompt)
      const mockTrades: TradeRecord[] = [];
      
      // 构建 Prompt (直接使用传入的胜率)
      const prompt = this.buildDecisionPromptWithWinRate(
        signal, 
        duration, 
        context, 
        strategyWinRate,
        totalTrades
      );

      log.info(`🎯 Making decision directly (WR: ${strategyWinRate.toFixed(1)}%)...`);
      
      const response = await this.callDeepSeek(prompt.system, prompt.user);
      const decision = this.parseDecisionResponse(response, 0, strategyWinRate);
      
      this.decisionCount++;
      const elapsed = Date.now() - startTime;

      log.info(
        `🎯 Decision Made (Direct) | ` +
        `${signal.symbol} ${duration} ${signal.type} | ` +
        `Approved: ${decision.approved ? '✅' : '❌'} | ` +
        `WR: ${strategyWinRate.toFixed(1)}% | ` +
        `Time: ${elapsed}ms`
      );

      return { decision, tradeId };
    } catch (error: any) {
      log.error('Failed to make decision directly', { error: error?.message || error });
      
      return {
        decision: {
          approved: true,
          confidence: 30,
          reason: `Decision error - auto approved`,
          similarCases: 0,
          historicalWinRate: strategyWinRate,
        },
        tradeId,
      };
    }
  }

  /**
   * 基于历史交易数据做决策 - 用于深度模拟
   */
  async makeDecisionWithLossPattern(
    signal: Signal,
    duration: TradeDuration,
    context: MarketContext,
    strategyWinRate: number,
    totalTrades: number,
    lossPattern?: {
      totalTrades: number;
      winCount: number;
      lossCount: number;
      loss: { avgRsi: number; avgRsiChange: number; avgPriceVsBBMid: number; avgMom5: number; bearishRatio: number; sidewaysRatio: number };
      win: { avgRsi: number; avgRsiChange: number; avgPriceVsBBMid: number; avgMom5: number; bearishRatio: number; sidewaysRatio: number };
      keyDifferences: string[];
      description: string;
      tradesData?: { result: 'WIN' | 'LOSS'; rsi: number; rsiChg: number; pos: number; mom: number; regime: string; session: string }[];
      aiAnalysis?: {
        lossFeatures: string[];
        winFeatures: string[];
        rejectConditions: string[];
        approveConditions: string[];
        summary: string;
      };
    }
  ): Promise<{ decision: AIDecision; tradeId: string }> {
    const startTime = Date.now();
    const tradeId = `${signal.symbol}-${duration}-${signal.time}`;
    const direction: TradeDirection = signal.type.includes('CALL') ? 'CALL' : 'PUT';

    // 未启用或无失败特征时默认批准
    if (!this.isEnabled || !lossPattern) {
      return {
        decision: {
          approved: true,
          confidence: 50,
          reason: lossPattern ? 'AI disabled' : '未分析失败特征',
          similarCases: 0,
          historicalWinRate: strategyWinRate,
        },
        tradeId,
      };
    }

    try {
      // 构建 Prompt (使用失败特征)
      const prompt = this.buildDecisionPromptWithLossPattern(
        signal, 
        duration, 
        context, 
        strategyWinRate,
        totalTrades,
        lossPattern
      );

      log.info(`🎯 Making decision with loss pattern (WR: ${strategyWinRate.toFixed(1)}%)`);
      log.info(`🎯 RejectConditions: ${JSON.stringify(lossPattern.aiAnalysis?.rejectConditions || [])}`);
      
      const response = await this.callDeepSeek(prompt.system, prompt.user);
      const decision = this.parseDecisionResponse(response, 0, strategyWinRate);
      
      this.decisionCount++;
      const elapsed = Date.now() - startTime;

      log.info(
        `🎯 Decision (LossPattern) | ` +
        `${signal.symbol} ${duration} ${signal.type} | ` +
        `Approved: ${decision.approved ? '✅' : '❌'} | ` +
        `WR: ${strategyWinRate.toFixed(1)}% | ` +
        `Time: ${elapsed}ms`
      );

      return { decision, tradeId };
    } catch (error: any) {
      log.error('Failed to make decision with loss pattern', { error: error?.message || error });
      
      return {
        decision: {
          approved: true,
          confidence: 30,
          reason: `Decision error - auto approved`,
          similarCases: 0,
          historicalWinRate: strategyWinRate,
        },
        tradeId,
      };
    }
  }

  /**
   * 解析拒绝条件字符串，提取可比较的数值条件
   * 支持格式: "ADX <= 14 AND M5 > 0.1", "CCI <= 0", "StochK >= 100 AND ADX < 20"
   */
  private parseRejectCondition(condition: string): Array<{ indicator: string; operator: string; value: number }> {
    const parts: Array<{ indicator: string; operator: string; value: number }> = [];
    
    // 分割 AND 条件
    const subConditions = condition.split(/\s+AND\s+/i);
    
    for (const sub of subConditions) {
      // 匹配 "指标名 运算符 数值" 格式
      const match = sub.match(/([A-Za-z0-9%_]+)\s*([<>=!]+)\s*(-?[\d.]+)/);
      if (match) {
        const [, indicator, operator, value] = match;
        parts.push({
          indicator: indicator.toUpperCase().replace(/[^A-Z0-9]/g, ''),
          operator,
          value: parseFloat(value)
        });
      }
    }
    
    return parts;
  }

  /**
   * 程序化检查单个条件是否满足
   */
  private checkCondition(part: { indicator: string; operator: string; value: number }, context: MarketContext): boolean {
    let actual: number | undefined;
    const indicator = part.indicator;
    
    switch (indicator) {
      case 'ADX': actual = context.adx; break;
      case 'CCI': actual = context.cci; break;
      case 'STOCHK': case 'STOCH': actual = context.stochK; break;
      case 'RSI': actual = context.rsi; break;
      case 'RSICHG': case 'RSIDELTA': actual = context.rsiChange; break;
      case 'M5': case 'MOM5': actual = context.mom5; break;
      case 'M10': case 'MOM10': actual = context.mom10; break;
      case 'WILLR': case 'WR': actual = context.willr; break;
      case 'BBWIDTH': actual = context.bbWidth; break;
      case 'UPWICK': actual = context.upperWick; break;
      case 'DNWICK': actual = context.lowerWick; break;
      case 'BODY': actual = context.bodyRatio; break;
      default: return false;
    }
    
    if (actual === undefined || actual === null || isNaN(actual)) return false;
    
    const { operator, value } = part;
    switch (operator) {
      case '<': return actual < value;
      case '<=': return actual <= value;
      case '>': return actual > value;
      case '>=': return actual >= value;
      case '=': case '==': return Math.abs(actual - value) < 0.01;
      case '!=': case '<>': return Math.abs(actual - value) >= 0.01;
      default: return false;
    }
  }

  /**
   * 程序化评估所有拒绝条件
   */
  private evaluateRejectConditions(conditions: string[], context: MarketContext): { hit: boolean; matchedConditions: string[]; details: string[] } {
    const matchedConditions: string[] = [];
    const details: string[] = [];
    
    for (const condition of conditions) {
      if (!condition || condition === 'null' || condition.toLowerCase().includes('null')) continue;
      
      const parts = this.parseRejectCondition(condition);
      if (parts.length === 0) continue;
      
      const allMatch = parts.every(part => this.checkCondition(part, context));
      
      if (allMatch) {
        matchedConditions.push(condition);
        const detail = parts.map(p => {
          let actual: number | undefined;
          switch (p.indicator) {
            case 'ADX': actual = context.adx; break;
            case 'CCI': actual = context.cci; break;
            case 'STOCHK': case 'STOCH': actual = context.stochK; break;
            case 'RSI': actual = context.rsi; break;
            case 'M5': case 'MOM5': actual = context.mom5; break;
            case 'M10': case 'MOM10': actual = context.mom10; break;
            case 'WILLR': case 'WR': actual = context.willr; break;
            default: actual = undefined;
          }
          return `${p.indicator}=${actual?.toFixed?.(1) ?? '?'}`;
        }).join(', ');
        details.push(`${condition} → ${detail}`);
      }
    }
    
    return { hit: matchedConditions.length > 0, matchedConditions, details };
  }

  /**
   * 构建决策 Prompt - 程序化判断条件，AI只做最终确认
   */
  private buildDecisionPromptWithLossPattern(
    signal: Signal,
    duration: TradeDuration,
    context: MarketContext,
    winRate: number,
    totalTrades: number,
    lossPattern: {
      totalTrades: number;
      winCount: number;
      lossCount: number;
      loss: { avgRsi: number; avgRsiChange: number; avgPriceVsBBMid: number; avgMom5: number; bearishRatio: number; sidewaysRatio: number };
      win: { avgRsi: number; avgRsiChange: number; avgPriceVsBBMid: number; avgMom5: number; bearishRatio: number; sidewaysRatio: number };
      keyDifferences: string[];
      description: string;
      tradesData?: { result: 'WIN' | 'LOSS'; rsi: number; rsiChg: number; pos: number; mom: number; regime: string; session: string }[];
      aiAnalysis?: {
        lossFeatures: string[];
        winFeatures: string[];
        rejectConditions: string[];
        approveConditions: string[];
        summary: string;
      };
    }
  ): { system: string; user: string } {
    const direction = signal.type.includes('CALL') ? '做多' : '做空';

    // 获取拒绝条件
    const rejectConditions = lossPattern.aiAnalysis?.rejectConditions || [];
    const validConditions = rejectConditions.filter(c => c && c !== 'null' && !c.toLowerCase().includes('null'));
    
    // 没有有效拒绝条件时，直接批准
    // 策略本身已经通过回测验证，没有找到有效拒绝条件说明很难通过简单规则提升胜率
    if (validConditions.length === 0) {
      log.info(`✅ 无有效拒绝条件，依据策略原始胜率${winRate.toFixed(0)}%批准`);
      const system = `你是BTC二元期权交易审核员。

## 策略胜率: ${winRate.toFixed(0)}%
## AI分析结果: 未发现有效拒绝条件 (L>W)

批准该交易，依据策略原始胜率执行。

输出: {"approved": true, "confidence": 65, "reason": "无有效拒绝条件"}`;
      return { system, user: `批准该交易` };
    }

    // 程序化判断条件
    const evaluation = this.evaluateRejectConditions(validConditions, context);
    
    if (evaluation.hit) {
      log.info(`🚫 Condition HIT: ${evaluation.matchedConditions.join(', ')} | ${evaluation.details.join(' | ')}`);
    } else {
      log.info(`✅ No condition matched, will approve`);
    }
    
    const ai = lossPattern.aiAnalysis!;
    
    // 命中拒绝条件
    if (evaluation.hit) {
      const system = `你是BTC${direction}策略的交易审核员。策略胜率${winRate.toFixed(0)}%。

## 程序已判断：该信号命中拒绝条件！
命中条件: ${evaluation.matchedConditions.join('; ')}
实际数值: ${evaluation.details.join('; ')}

## 请输出拒绝决策:
{"approved": false, "confidence": 75, "reason": "命中: ${evaluation.matchedConditions[0].substring(0, 15)}..."}`;
      
      return { system, user: `该信号已被程序判定命中拒绝条件，请输出拒绝决策。` };
    }
    
    // 未命中，批准
    const system = `你是BTC${direction}策略的交易审核员。策略胜率${winRate.toFixed(0)}%。

## 程序已判断：该信号未命中任何拒绝条件

## 拒绝条件列表 (均未命中):
${validConditions.map((c, i) => `${i + 1}. ${c}`).join('\n')}

## 历史总结
${ai.summary || '无'}

## 请输出批准决策:
{"approved": true, "confidence": 70, "reason": "未命中拒绝条件"}`;
    
    return { system, user: `该信号未命中任何拒绝条件，请输出批准决策。` };
  }

  /**
   * 构建决策 Prompt - 使用价格行为上下文做精准判断
   */
  private buildDecisionPromptWithWinRate(
    signal: Signal,
    duration: TradeDuration,
    context: MarketContext,
    winRate: number,
    totalTrades: number
  ): { system: string; user: string } {
    const direction = signal.type.includes('CALL') ? '看涨' : '看跌';
    const strategy = signal.strategyId || signal.reasons?.[0] || 'unknown';
    
    // 分析策略类型
    const isRsiOversold = strategy.includes('RSI超卖') || strategy.includes('超卖');
    const isRsiOverbought = strategy.includes('RSI超买') || strategy.includes('超买');
    const isSidewaysStrategy = strategy.includes('震荡') || context.regime === 'SIDEWAYS';
    
    // 计算失败率
    const lossRate = Math.round(100 - winRate);

    // 核心提示词 - 基于价格行为上下文
    const system = `你是BTC二元期权交易审核员。

## 策略信息:
- 策略: ${strategy}
- 历史胜率: ${winRate.toFixed(1)}% (共${totalTrades}笔, 约${lossRate}%会失败)
- 方向: ${direction}

## 你的任务:
策略已通过回测验证。你需要识别出那${lossRate}%可能失败的交易。

## 失败特征 (基于价格行为):
${isRsiOversold ? `1. RSI已回升: RSI变化>5说明已开始反弹，进场太晚
2. 价格已反弹: 价格已离开BB下轨，靠近中轨(>-0.3%)
3. 趋势矛盾: 行情BEARISH且动量严重为负(<-0.5%)` : 
`1. RSI极端追高/追低: ${direction === '看涨' ? 'RSI>70追高' : 'RSI<30追低'}
2. 动量耗尽: 动量与方向相反
3. 行情矛盾: ${direction === '看涨' ? 'BEARISH行情做多' : 'BULLISH行情做空'}`}

## 关键上下文指标:
- RSI变化: 当前RSI - 前一根RSI (正=在回升, 负=在下降)
- 价格位置: 距离BB中轨的% (负=在中轨下方, 正=在中轨上方)

## 输出:
{"approved": true/false, "confidence": 50-90, "reason": "25字以内"}`;
    
    const rsi = context.rsi?.toFixed(1) ?? 'N/A';
    const rsiPrev = context.rsiPrev?.toFixed(1) ?? 'N/A';
    const rsiChange = context.rsiChange?.toFixed(1) ?? '0';
    const priceVsBBMid = context.priceVsBBMid?.toFixed(2) ?? '0';
    const mom5 = context.mom5?.toFixed(2) ?? 'N/A';
    const candlePattern = context.candlePattern ?? 'normal';

    const user = `策略: ${strategy} | 方向: ${direction}
行情: ${context.regime} | K线形态: ${candlePattern}

指标:
- RSI: ${rsi} (前一根: ${rsiPrev}, 变化: ${rsiChange})
- 价格位置: 距BB中轨 ${priceVsBBMid}%
- 动量5期: ${mom5}%

请判断此交易是否属于那${lossRate}%可能失败的情况。`;

    return { system, user };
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
      source: (r.source as 'backtest' | 'realtime') || undefined,
    };
  }

  // ============================================================
  // AI API 调用
  // ============================================================

  /** AI 调用用途 */
  private readonly AI_PURPOSE = {
    DECISION: 'decision',   // 决策 (makeDecision, makeDecisionWithLossPattern)
    ANALYSIS: 'analysis',   // 分析 (analyzeTradePatterns, reviewTrade)
  } as const;

  /**
   * 统一的 AI API 调用方法
   * @param systemPrompt 系统提示词
   * @param userPrompt 用户提示词
   * @param purpose 用途: 'decision' 或 'analysis'
   */
  private async callAI(
    systemPrompt: string, 
    userPrompt: string, 
    purpose: 'decision' | 'analysis' = 'decision'
  ): Promise<string> {
    // 分析任务需要更长时间 (reasoner 模型需要思考)
    const timeoutMs = purpose === 'analysis' ? 120000 : 15000;  // 分析 2分钟，决策 15秒
    const maxTokens = purpose === 'analysis' ? 4000 : 800;      // 分析需要更多 token
    
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    // 根据用途选择模型
    const provider = purpose === 'decision' ? this.decisionProvider : this.analysisProvider;
    const model = purpose === 'decision' ? this.decisionModel : this.analysisModel;
    const apiKey = this.apiKeys[provider];
    const baseUrl = PROVIDER_CONFIG[provider].baseUrl;

    if (!apiKey) {
      throw new Error(`${provider} API Key 未配置`);
    }

    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.3,
          max_tokens: maxTokens,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(`API error: ${response.status}`);
      }

      const data = await response.json() as {
        choices?: { message?: { content?: string; reasoning_content?: string } }[];
      };

      // deepseek-reasoner 模型返回 reasoning_content，其他模型返回 content
      const message = data.choices?.[0]?.message;
      return message?.content || message?.reasoning_content || '';
    } catch (error: any) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * 兼容旧的 callDeepSeek 方法
   * 默认使用决策模型
   */
  private async callDeepSeek(systemPrompt: string, userPrompt: string): Promise<string> {
    return this.callAI(systemPrompt, userPrompt, 'decision');
  }

  // ============================================================
  // Prompt 构建
  // ============================================================

  private async buildDecisionPrompt(
    signal: Signal,
    duration: TradeDuration,
    context: MarketContext,
    similarTrades: TradeRecord[]
  ): Promise<{ system: string; user: string }> {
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
    const strategyId = signal.strategyId || signal.reasons?.[0]?.match(/^\[([^\]]+)\]/)?.[1] || '';
    const strategyName = signal.strategyName || signal.reasons?.[0] || 'unknown';
    
    // 计算应拒绝的比例 (如果胜率 65%，应该拒绝约 35% 的信号)
    const rejectRate = historicalWinRate > 0 ? (100 - historicalWinRate) : 35;
    const winRateInfo = historicalWinRate > 0 ? `${historicalWinRate}%` : '未知';

    // === 尝试获取策略自身的 aiInstruction ===
    let aiInstruction: {
      lossFeatures?: string[];
      winFeatures?: string[];
      rejectConditions?: string[];
      approveConditions?: string[];
      summary?: string;
    } | null = null;
    
    if (strategyId) {
      try {
        const { strategyPersistence } = await import('./StrategyPersistence.js');
        const strategy = strategyPersistence.getStrategy(strategyId);
        if (strategy?.aiInstruction) {
          aiInstruction = strategy.aiInstruction;
          log.info(`[AI决策] 使用策略 ${strategyId} 的专属 AI 指令`);
        }
      } catch (e) {
        // 忽略加载失败
      }
    }

    // === 如果没有策略专属指令，返回 null 表示跳过 AI 决策 ===
    if (!aiInstruction || !aiInstruction.rejectConditions?.length) {
      log.info(`[无AI指令] 策略 ${strategyId} 无专属 AI 指令，跳过 AI 决策`);
      // 返回特殊标记，让调用方知道要跳过
      return { system: '__SKIP_AI__', user: '' };
    }

    // === 使用与深度模拟相同的程序化判断逻辑 ===
    // 过滤掉行情相关条件
    const regimeKeywords = ['行情', 'SIDEWAYS', 'BULLISH', 'BEARISH', 'VOLATILE', '震荡', '上涨行情', '下跌行情', '趋势行情'];
    const filterRegimeContent = (items: string[] | undefined): string[] => {
      if (!items) return [];
      return items.filter(item => !regimeKeywords.some(kw => item.includes(kw)));
    };
    
    const rejectConditions = filterRegimeContent(aiInstruction.rejectConditions);
    const validConditions = rejectConditions.filter(c => c && c !== 'null' && !c.toLowerCase().includes('null'));
    
    // 没有有效拒绝条件时，直接批准
    if (validConditions.length === 0) {
      log.info(`✅ 无有效拒绝条件，依据策略原始胜率${winRateInfo}批准`);
      const system = `你是BTC二元期权交易审核员。

## 策略胜率: ${winRateInfo}
## AI分析结果: 未发现有效拒绝条件 (L>W)

批准该交易，依据策略原始胜率执行。

输出: {"approved": true, "confidence": 65, "reason": "无有效拒绝条件"}`;
      return { system, user: `批准该交易` };
    }

    // 程序化判断条件
    const evaluation = this.evaluateRejectConditions(validConditions, context);
    
    if (evaluation.hit) {
      log.info(`🚫 Condition HIT: ${evaluation.matchedConditions.join(', ')} | ${evaluation.details.join(' | ')}`);
    } else {
      log.info(`✅ No condition matched, will approve`);
    }
    
    const filteredSummary = aiInstruction.summary ? 
      (regimeKeywords.some(kw => aiInstruction.summary!.includes(kw)) ? '' : aiInstruction.summary) : '';
    
    // 命中拒绝条件
    if (evaluation.hit) {
      const system = `你是BTC${direction}策略的交易审核员。策略胜率${winRateInfo}。

## 程序已判断：该信号命中拒绝条件！
命中条件: ${evaluation.matchedConditions.join('; ')}
实际数值: ${evaluation.details.join('; ')}

## 请输出拒绝决策:
{"approved": false, "confidence": 75, "reason": "命中: ${evaluation.matchedConditions[0].substring(0, 15)}..."}`;
      
      return { system, user: `该信号已被程序判定命中拒绝条件，请输出拒绝决策。` };
    }
    
    // 未命中，批准
    const system = `你是BTC${direction}策略的交易审核员。策略胜率${winRateInfo}。

## 程序已判断：该信号未命中任何拒绝条件

## 拒绝条件列表 (均未命中):
${validConditions.map((c, i) => `${i + 1}. ${c}`).join('\n')}

## 历史总结
${filteredSummary || '无'}

## 请输出批准决策:
{"approved": true, "confidence": 70, "reason": "未命中拒绝条件"}`;
    
    return { system, user: `该信号未命中任何拒绝条件，请输出批准决策。` };
  }

  private buildReviewPrompt(
    trade: TradeRecord,
    exitPrice: number,
    result: 'WIN' | 'LOSS',
    strategyId?: string,
    strategyWinRate?: number,
    session?: string
  ): { system: string; user: string } {
    const priceChange = ((exitPrice - trade.entryPrice) / trade.entryPrice * 100).toFixed(3);
    const direction = trade.direction === 'CALL' ? '看涨' : '看跌';
    const priceDir = exitPrice > trade.entryPrice ? '上涨' : '下跌';
    const rsi = trade.marketContext.rsi?.toFixed(0) || '?';
    const regime = trade.marketContext.regime || 'SIDEWAYS';
    const strategyName = strategyId || '未知策略';
    const winRateStr = strategyWinRate !== undefined ? `${strategyWinRate.toFixed(1)}%` : '未知';
    // 时段转换为中文
    const sessionMap: Record<string, string> = {
      'asia': '亚盘', 'europe': '欧盘', 'us': '美盘', 'late': '晚盘', 'america': '美盘'
    };
    const sessionStr = session ? (sessionMap[session] || session) : '未知';
    // 行情转换为中文
    const regimeMap: Record<string, string> = {
      'BULLISH': '看涨', 'BEARISH': '看跌', 'SIDEWAYS': '震荡', 'VOLATILE': '高波动'
    };
    const regimeStr = regimeMap[regime] || regime;

    // 更详细的复盘提示词 - 强调具体数据和可操作经验
    const system = `你是BTC二元期权复盘分析师。根据本次交易的具体数据分析原因。

## 本次交易数据:
- 策略: ${strategyName} (历史胜率${winRateStr})
- 时段: ${sessionStr} | 行情: ${regimeStr}
- 方向: ${direction} | RSI: ${rsi}
- 结果: ${result === 'WIN' ? '胜利' : '失败'}

## 你的任务:
${result === 'WIN' ? `分析成功原因:
1. ${sessionStr}+${regimeStr}行情下做${direction}为什么能赢?
2. RSI=${rsi}这个数值在此场景下是否理想?` : `分析失败原因:
1. ${sessionStr}+${regimeStr}行情下做${direction}为什么输?
2. RSI=${rsi}是否在此场景下不合适? 应该要求RSI在什么范围?`}

## 输出要求:
1. summary: 用具体数据说明原因，如"美盘震荡RSI=47做多动量不足"
2. lessonsLearned: 给出可操作的调整建议，如"震荡行情需RSI<35才应做多"

## JSON格式:
{
  "summary": "包含具体数据的原因分析 (25字内)",
  "lessonsLearned": "可操作的调整建议，包含具体数值 (35字内)",
  "keyFactors": ["关键因素1", "关键因素2"]
}`;

    const user = `交易详情:
- 策略: ${strategyName} (历史胜率: ${winRateStr})
- 方向: ${direction} | 周期: ${trade.duration}
- 时段: ${sessionStr} | 行情: ${regimeStr}
- RSI: ${rsi}
- 开仓: $${trade.entryPrice.toFixed(2)}
- 平仓: $${exitPrice.toFixed(2)} (${priceDir}${Math.abs(parseFloat(priceChange))}%)
- 结果: ${result === 'WIN' ? '胜利 ✓' : '失败 ✗'}`;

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
   * 保存已结算的交易到 LanceDB (不需要 AI 决策)
   * 用于实时预测信号结算后的存储
   */
  async saveSettledTrade(params: {
    id: string;
    timestamp: number;
    symbol: string;
    duration: TradeDuration;
    direction: TradeDirection;
    signalType: string;
    entryPrice: number;
    exitPrice: number;
    result: 'WIN' | 'LOSS';
    regime: string;
    rsi: number | null;
    cvd: number;
    bollingerPosition: string | null;
    aiApproved: boolean;
    aiConfidence: number;
    aiReason: string;
    strategyId: string;
    session: string;
    source: TradeSource;  // 'backtest' | 'realtime'
  }): Promise<boolean> {
    if (!this.table) {
      log.warn('[TradeDecisionService] Cannot save trade: table not initialized');
      return false;
    }

    try {
      // 构建特征向量
      const context: MarketContext = {
        regime: params.regime,
        rsi: params.rsi,
        cvd: params.cvd,
        bollingerPosition: params.bollingerPosition as any,
        price: params.entryPrice,
      };
      const vector = this.buildFeatureVector(params.direction, context);

      // 构建文本摘要
      const textSummary = `${params.symbol} ${params.duration} ${params.direction} @ $${params.entryPrice.toLocaleString()} → $${params.exitPrice.toLocaleString()} | ${params.result} | Regime: ${params.regime} | Strategy: ${params.strategyId} | Session: ${params.session} | Source: ${params.source}`;

      const record: VectorRecord = {
        id: params.id,
        vector,
        timestamp: params.timestamp,
        symbol: params.symbol,
        duration: params.duration,
        direction: params.direction,
        signalType: params.signalType,
        entryPrice: params.entryPrice,
        exitPrice: params.exitPrice,
        result: params.result,
        regime: params.regime,
        rsi: params.rsi ?? 50,
        cvd: params.cvd,
        bollingerPosition: params.bollingerPosition ?? 'middle',
        aiApproved: params.aiApproved ? 1 : 0,
        aiConfidence: params.aiConfidence,
        aiReason: params.aiReason,
        reviewSummary: '',
        reviewLessons: '',
        textSummary,
        strategyId: params.strategyId,
        session: params.session,
        source: params.source,
      };

      await this.table.add([record]);
      this.tradeCount++;

      log.debug(`💾 Saved settled trade | ${params.id} | ${params.result} | Source: ${params.source}`);
      return true;
    } catch (error: any) {
      log.error('Failed to save settled trade to LanceDB', { error: error?.message || error });
      return false;
    }
  }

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
    decisionModel: string;
    analysisModel: string;
  } {
    return {
      enabled: this.isEnabled,
      tradeCount: this.tradeCount,
      decisionCount: this.decisionCount,
      reviewCount: this.reviewCount,
      decisionModel: `${this.decisionProvider}/${this.decisionModel}`,
      analysisModel: `${this.analysisProvider}/${this.analysisModel}`,
    };
  }

  /**
   * 检查服务是否启用
   */
  isServiceEnabled(): boolean {
    return this.isEnabled;
  }

  /**
   * 删除指定交易
   */
  async deleteTrade(id: string): Promise<boolean> {
    if (!this.table) {
      log.warn('[TradeDecisionService] Cannot delete trade: table not initialized');
      return false;
    }

    try {
      // LanceDB 使用 delete 方法根据条件删除
      await this.table.delete(`id = '${id}'`);
      this.tradeCount = Math.max(0, this.tradeCount - 1);
      log.info(`🗑️ Deleted trade: ${id}`);
      return true;
    } catch (error: any) {
      log.error('Failed to delete trade', { id, error: error?.message || error });
      return false;
    }
  }

  /**
   * 删除所有已完成的交易，保留 PENDING 的
   */
  async clearCompletedTrades(): Promise<{ deleted: number; kept: number }> {
    if (!this.table) {
      log.warn('[TradeDecisionService] Cannot clear trades: table not initialized');
      return { deleted: 0, kept: 0 };
    }

    try {
      // 获取所有记录
      const allRecords = await this.table.query().limit(5000).toArray() as VectorRecord[];
      
      // 分离 PENDING 和已完成的
      const pendingRecords = allRecords.filter(r => r.result === 'PENDING' && r.id !== 'init');
      const completedRecords = allRecords.filter(r => r.result !== 'PENDING' && r.id !== 'init');
      
      // 删除已完成的记录
      for (const record of completedRecords) {
        await this.table.delete(`id = '${record.id}'`);
      }
      
      this.tradeCount = pendingRecords.length;
      
      log.info(`🗑️ Cleared ${completedRecords.length} completed trades, kept ${pendingRecords.length} pending`);
      return { deleted: completedRecords.length, kept: pendingRecords.length };
    } catch (error: any) {
      log.error('Failed to clear completed trades', { error: error?.message || error });
      throw error;
    }
  }

  /**
   * 按条件清空交易
   * @param filters 过滤条件
   */
  async clearTradesByFilter(filters: {
    source?: 'backtest' | 'realtime';
    duration?: TradeDuration;
  }): Promise<{ deleted: number; kept: number }> {
    if (!this.table) {
      log.warn('[TradeDecisionService] Cannot clear trades: table not initialized');
      return { deleted: 0, kept: 0 };
    }

    try {
      // 获取所有记录
      const allRecords = await this.table.query().limit(5000).toArray() as VectorRecord[];
      
      // 根据过滤条件筛选要删除的记录
      const toDelete = allRecords.filter(r => {
        if (r.id === 'init') return false;
        let match = true;
        if (filters.source && r.source !== filters.source) match = false;
        if (filters.duration && r.duration !== filters.duration) match = false;
        return match;
      });
      
      const toKeep = allRecords.filter(r => r.id !== 'init' && !toDelete.includes(r));
      
      // 删除匹配的记录
      for (const record of toDelete) {
        await this.table.delete(`id = '${record.id}'`);
      }
      
      this.tradeCount = toKeep.length;
      
      log.info(`🗑️ Cleared ${toDelete.length} trades (source=${filters.source || 'any'}, duration=${filters.duration || 'any'}), kept ${toKeep.length}`);
      return { deleted: toDelete.length, kept: toKeep.length };
    } catch (error: any) {
      log.error('Failed to clear trades by filter', { error: error?.message || error });
      throw error;
    }
  }

  /**
   * 清空所有交易
   */
  async clearAllTrades(): Promise<number> {
    if (!this.table || !this.db) {
      log.warn('[TradeDecisionService] Cannot clear trades: table not initialized');
      return 0;
    }

    try {
      // 获取当前记录数
      const count = await this.table.countRows();
      
      // 删除表并重新创建
      await this.db.dropTable(this.TABLE_NAME);
      
      // 重新创建空表
      const initialRecord: VectorRecord = {
        id: 'init',
        vector: new Array(8).fill(0),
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
        source: 'realtime',
      };
      
      this.table = await this.db.createTable(this.TABLE_NAME, [initialRecord]);
      this.tradeCount = 0;
      
      log.info(`🗑️ Cleared all ${count} trades from LanceDB`);
      return count - 1; // 不计算 init 记录
    } catch (error: any) {
      log.error('Failed to clear all trades', { error: error?.message || error });
      throw error;
    }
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
