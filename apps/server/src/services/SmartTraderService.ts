/**
 * SmartTraderService - 基于 LangChain + LanceDB 的 RAG 交易记忆系统
 * 
 * Task 7: AI Evolution (The LangChain Way)
 * 
 * 功能:
 * 1. 使用 LanceDB 作为向量数据库存储交易记忆
 * 2. 使用 OpenAI Embeddings 将行情数据转化为向量
 * 3. 语义搜索相似历史案例进行 RAG 增强预测
 * 
 * 优势 vs 手写 JSON:
 * - 模糊匹配: RSI=71 和 RSI=72 可以匹配（向量距离近）
 * - 零轮子: LangChain 处理所有复杂逻辑
 */

import { ChatOpenAI, OpenAIEmbeddings } from '@langchain/openai';
import { Document } from '@langchain/core/documents';
import * as lancedb from '@lancedb/lancedb';
import * as path from 'path';
import * as fs from 'fs';
import { log } from '../utils/logger.js';
import type { Signal, SignalType, BollingerResult } from '../types/index.js';

// ============================================================
// 类型定义
// ============================================================

/**
 * 交易记忆上下文
 */
export interface TradeContext {
  symbol: string;
  timeframe: string;
  price: number;
  rsi: number | null;
  cvdTrend: 'positive' | 'negative' | 'neutral';
  cvdValue: number;
  bollingerPosition: 'above_upper' | 'below_lower' | 'middle' | null;
  signalType: SignalType;
  timestamp: number;
}

/**
 * 交易结果
 */
export type TradeResult = 'WIN' | 'LOSS';

/**
 * AI 咨询响应
 */
export interface AIConsultResponse {
  recommendation: 'PROCEED' | 'ABSTAIN' | 'CAUTION';
  confidence: number;        // 0-100
  reason: string;
  similarCases: number;      // 找到的相似案例数
  winRate: number;           // 相似案例的胜率
  processingTime: number;    // ms
}

/**
 * 向量存储记录
 */
interface MemoryRecord {
  [key: string]: unknown;
  id: string;
  text: string;
  vector: number[];
  result: string;
  timestamp: number;
  symbol: string;
  timeframe: string;
  rsi: number;
  cvdValue: number;
  signalType: string;
}

// ============================================================
// SmartTraderService 实现
// ============================================================

export class SmartTraderService {
  private static instance: SmartTraderService;
  
  // LangChain 组件
  private llm: ChatOpenAI | null = null;
  private embeddings: OpenAIEmbeddings | null = null;
  
  // LanceDB
  private db: lancedb.Connection | null = null;
  private table: lancedb.Table | null = null;
  private readonly DB_PATH: string;
  private readonly TABLE_NAME = 'trade_memories';
  
  // 状态
  private isEnabled = false;
  private memoryCount = 0;
  private consultCount = 0;
  private totalLatency = 0;

  // 配置
  private readonly MODEL = 'gpt-4o-mini';
  private readonly EMBEDDING_MODEL = 'text-embedding-3-small';
  private readonly SIMILARITY_K = 5;  // 搜索相似案例数量
  private readonly EMBEDDING_DIMENSIONS = 1536;

  private constructor() {
    // 设置数据库路径
    this.DB_PATH = path.join(process.cwd(), 'data', 'lancedb');
    
    const apiKey = process.env.OPENAI_API_KEY;
    
    if (apiKey) {
      // 初始化 LangChain 组件
      this.llm = new ChatOpenAI({
        modelName: this.MODEL,
        temperature: 0.3,
        maxTokens: 200,
        openAIApiKey: apiKey,
      });
      
      this.embeddings = new OpenAIEmbeddings({
        modelName: this.EMBEDDING_MODEL,
        openAIApiKey: apiKey,
      });
      
      this.isEnabled = true;
      
      log.info('┌─────────────────────────────────────────');
      log.info('│ 🧠 SmartTraderService Initialized');
      log.info(`│ LLM Model: ${this.MODEL}`);
      log.info(`│ Embedding: ${this.EMBEDDING_MODEL}`);
      log.info(`│ Vector DB: LanceDB (${this.DB_PATH})`);
      log.info('│ Status: ✅ Enabled');
      log.info('└─────────────────────────────────────────');
    } else {
      log.warn('┌─────────────────────────────────────────');
      log.warn('│ ⚠️ SmartTraderService Disabled');
      log.warn('│ Reason: OPENAI_API_KEY not set');
      log.warn('│ All signals will pass without AI memory');
      log.warn('└─────────────────────────────────────────');
    }
  }

  static getInstance(): SmartTraderService {
    if (!SmartTraderService.instance) {
      SmartTraderService.instance = new SmartTraderService();
    }
    return SmartTraderService.instance;
  }

  /**
   * 初始化 LanceDB 数据库
   */
  async initialize(): Promise<void> {
    if (!this.isEnabled) return;

    try {
      // 确保数据目录存在
      if (!fs.existsSync(this.DB_PATH)) {
        fs.mkdirSync(this.DB_PATH, { recursive: true });
      }

      // 连接 LanceDB
      this.db = await lancedb.connect(this.DB_PATH);
      
      // 检查表是否存在
      const tableNames = await this.db.tableNames();
      
      if (tableNames.includes(this.TABLE_NAME)) {
        this.table = await this.db.openTable(this.TABLE_NAME);
        this.memoryCount = await this.table.countRows();
        log.info(`│ 📚 Loaded ${this.memoryCount} trade memories from LanceDB`);
      } else {
        // 创建新表 - 使用初始数据
        const initialData: MemoryRecord[] = [{
          id: 'init',
          text: 'Initial record for schema',
          vector: new Array(this.EMBEDDING_DIMENSIONS).fill(0),
          result: 'WIN',
          timestamp: Date.now(),
          symbol: 'BTCUSDT',
          timeframe: '5m',
          rsi: 50,
          cvdValue: 0,
          signalType: 'NEUTRAL',
        }];
        
        this.table = await this.db.createTable(this.TABLE_NAME, initialData);
        log.info(`│ 📚 Created new LanceDB table: ${this.TABLE_NAME}`);
      }

      log.info('│ ✅ LanceDB initialized successfully');
    } catch (error) {
      log.error('Failed to initialize LanceDB', { error });
      this.isEnabled = false;
    }
  }

  // ============================================================
  // 核心方法: addMemory
  // ============================================================

  /**
   * 添加交易记忆
   * 将交易结果存入向量数据库
   */
  async addMemory(context: TradeContext, result: TradeResult): Promise<void> {
    if (!this.isEnabled || !this.table || !this.embeddings) {
      return;
    }

    try {
      // 将上下文转换为文本描述
      const text = this.contextToText(context);
      
      // 生成向量嵌入
      const vector = await this.embeddings.embedQuery(text);
      
      // 创建记录
      const record: MemoryRecord = {
        id: `${context.symbol}-${context.timeframe}-${context.timestamp}`,
        text,
        vector,
        result,
        timestamp: context.timestamp,
        symbol: context.symbol,
        timeframe: context.timeframe,
        rsi: context.rsi || 50,
        cvdValue: context.cvdValue,
        signalType: context.signalType,
      };
      
      // 添加到 LanceDB
      await this.table.add([record]);
      this.memoryCount++;
      
      log.info(
        `🧠 Memory Added | ` +
        `${context.timeframe} ${context.signalType} | ` +
        `Result: ${result} | ` +
        `Total Memories: ${this.memoryCount}`
      );
    } catch (error) {
      log.error('Failed to add memory', { error });
    }
  }

  // ============================================================
  // 核心方法: consultAI
  // ============================================================

  /**
   * 咨询 AI - RAG 增强预测
   * 1. 搜索相似历史案例
   * 2. 注入 Prompt
   * 3. 获取 AI 建议
   */
  async consultAI(context: TradeContext): Promise<AIConsultResponse> {
    const startTime = Date.now();

    // 如果未启用，返回默认通过
    if (!this.isEnabled || !this.table || !this.embeddings || !this.llm) {
      return {
        recommendation: 'PROCEED',
        confidence: 50,
        reason: 'AI memory disabled - auto approved',
        similarCases: 0,
        winRate: 0,
        processingTime: 0,
      };
    }

    try {
      // Step 1: Recall - 搜索相似历史案例
      const text = this.contextToText(context);
      const queryVector = await this.embeddings.embedQuery(text);
      
      const results = await this.table
        .vectorSearch(queryVector)
        .limit(this.SIMILARITY_K)
        .toArray();
      
      // 过滤掉初始记录
      const similarCases = results.filter(r => r.id !== 'init');
      
      // 计算相似案例的胜率
      const wins = similarCases.filter(r => r.result === 'WIN').length;
      const total = similarCases.length;
      const winRate = total > 0 ? Math.round((wins / total) * 100) : 50;

      // Step 2: 构建 RAG Prompt
      const systemPrompt = this.buildRAGPrompt(similarCases, context);
      
      // Step 3: 调用 LLM
      const response = await this.llm.invoke([
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `Current market setup:\n${text}\n\nShould I proceed with this ${context.signalType} signal?` },
      ]);
      
      // 解析响应
      const aiResponse = this.parseAIResponse(response.content as string, winRate);
      
      this.consultCount++;
      const processingTime = Date.now() - startTime;
      this.totalLatency += processingTime;

      log.info(
        `🧠 AI Consulted | ` +
        `Found ${similarCases.length} similar cases | ` +
        `Historical WinRate: ${winRate}% | ` +
        `Recommendation: ${aiResponse.recommendation} | ` +
        `Time: ${processingTime}ms`
      );

      return {
        ...aiResponse,
        similarCases: similarCases.length,
        winRate,
        processingTime,
      };
    } catch (error) {
      log.error('Failed to consult AI', { error });
      
      return {
        recommendation: 'CAUTION',
        confidence: 30,
        reason: 'AI consultation error - proceed with caution',
        similarCases: 0,
        winRate: 0,
        processingTime: Date.now() - startTime,
      };
    }
  }

  // ============================================================
  // 辅助方法
  // ============================================================

  /**
   * 将交易上下文转换为文本描述
   */
  private contextToText(context: TradeContext): string {
    const rsiDesc = context.rsi !== null 
      ? (context.rsi < 30 ? 'oversold' : context.rsi > 70 ? 'overbought' : 'neutral')
      : 'unknown';
    
    const cvdDesc = context.cvdTrend === 'positive' 
      ? 'bullish accumulation' 
      : context.cvdTrend === 'negative' 
        ? 'bearish distribution' 
        : 'neutral flow';
    
    const bbDesc = context.bollingerPosition === 'above_upper'
      ? 'price above upper band'
      : context.bollingerPosition === 'below_lower'
        ? 'price below lower band'
        : 'price in middle band';

    return `
${context.symbol} ${context.timeframe} trading setup:
- Signal: ${context.signalType}
- Price: $${context.price.toLocaleString()}
- RSI(14): ${context.rsi?.toFixed(1) || 'N/A'} (${rsiDesc})
- CVD: ${context.cvdValue >= 0 ? '+' : ''}${context.cvdValue.toFixed(2)} (${cvdDesc})
- Bollinger: ${bbDesc}
`.trim();
  }

  /**
   * 构建 RAG 增强的 Prompt
   */
  private buildRAGPrompt(similarCases: any[], context: TradeContext): string {
    let historySection = '';
    
    if (similarCases.length > 0) {
      const caseDescriptions = similarCases.map((c, i) => 
        `${i + 1}. ${c.text.split('\n').slice(0, 2).join(', ')} → Result: ${c.result}`
      ).join('\n');
      
      const wins = similarCases.filter(c => c.result === 'WIN').length;
      const losses = similarCases.filter(c => c.result === 'LOSS').length;
      
      historySection = `
HISTORICAL MEMORY (${similarCases.length} similar setups found):
${caseDescriptions}

Summary: ${wins} WINs, ${losses} LOSSes (${Math.round((wins / similarCases.length) * 100)}% win rate)
`;
    } else {
      historySection = `
HISTORICAL MEMORY: No similar past setups found in memory.
`;
    }

    return `You are a professional crypto binary options risk analyst with access to historical trading memory.

${historySection}

DECISION RULES:
1. If most (>60%) similar past setups resulted in LOSS, recommend ABSTAIN.
2. If most (>60%) similar past setups resulted in WIN, recommend PROCEED.
3. If mixed results or no history, recommend CAUTION with specific concerns.
4. Always consider if RSI or CVD conflicts with the signal direction.

RESPONSE FORMAT (JSON only):
{
  "recommendation": "PROCEED" | "ABSTAIN" | "CAUTION",
  "confidence": <number 0-100>,
  "reason": "<brief explanation, max 50 words>"
}`;
  }

  /**
   * 解析 AI 响应
   */
  private parseAIResponse(content: string, historicalWinRate: number): Omit<AIConsultResponse, 'similarCases' | 'winRate' | 'processingTime'> {
    try {
      // 尝试提取 JSON
      const jsonMatch = content.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        return {
          recommendation: parsed.recommendation || 'CAUTION',
          confidence: Math.min(100, Math.max(0, parsed.confidence || 50)),
          reason: parsed.reason || 'Unable to parse AI response',
        };
      }
    } catch (e) {
      // JSON 解析失败
    }

    // 回退: 基于历史胜率决定
    if (historicalWinRate >= 60) {
      return {
        recommendation: 'PROCEED',
        confidence: historicalWinRate,
        reason: `Historical win rate of ${historicalWinRate}% suggests favorable conditions`,
      };
    } else if (historicalWinRate <= 40) {
      return {
        recommendation: 'ABSTAIN',
        confidence: 100 - historicalWinRate,
        reason: `Historical win rate of ${historicalWinRate}% suggests unfavorable conditions`,
      };
    }
    
    return {
      recommendation: 'CAUTION',
      confidence: 50,
      reason: 'Mixed historical results - proceed with caution',
    };
  }

  // ============================================================
  // 便捷方法
  // ============================================================

  /**
   * 从信号和指标创建交易上下文
   */
  createContext(
    signal: Signal,
    cvdValue: number,
    bollinger?: BollingerResult | null
  ): TradeContext {
    // 从 reasons 中提取 RSI 值
    let rsi: number | null = null;
    const rsiReason = signal.reasons.find(r => r.includes('RSI'));
    if (rsiReason) {
      const match = rsiReason.match(/[\d.]+/);
      if (match) rsi = parseFloat(match[0]);
    }

    // CVD 趋势
    const cvdTrend: 'positive' | 'negative' | 'neutral' = 
      cvdValue > 5 ? 'positive' : 
      cvdValue < -5 ? 'negative' : 'neutral';

    // 布林带位置
    let bollingerPosition: 'above_upper' | 'below_lower' | 'middle' | null = null;
    if (bollinger) {
      if (bollinger.pb > 1) bollingerPosition = 'above_upper';
      else if (bollinger.pb < 0) bollingerPosition = 'below_lower';
      else bollingerPosition = 'middle';
    }

    return {
      symbol: signal.symbol,
      timeframe: signal.timeframe,
      price: signal.price,
      rsi,
      cvdTrend,
      cvdValue,
      bollingerPosition,
      signalType: signal.type,
      timestamp: signal.time,
    };
  }

  /**
   * 获取统计信息
   */
  getStats(): {
    enabled: boolean;
    model: string;
    memoryCount: number;
    consultCount: number;
    avgLatency: number;
  } {
    return {
      enabled: this.isEnabled,
      model: this.MODEL,
      memoryCount: this.memoryCount,
      consultCount: this.consultCount,
      avgLatency: this.consultCount > 0 
        ? Math.round(this.totalLatency / this.consultCount) 
        : 0,
    };
  }

  /**
   * 检查服务状态
   */
  isServiceEnabled(): boolean {
    return this.isEnabled;
  }

  /**
   * 关闭服务
   */
  async close(): Promise<void> {
    // LanceDB 使用文件系统，不需要显式关闭
    // 但清理引用以允许 GC
    this.table = null;
    this.db = null;
    log.info('SmartTraderService closed');
  }

  /**
   * 获取最近的记忆
   */
  async getRecentMemories(limit = 10): Promise<any[]> {
    if (!this.isEnabled || !this.table) return [];
    
    try {
      const results = await this.table
        .search(new Array(this.EMBEDDING_DIMENSIONS).fill(0))
        .limit(limit)
        .toArray();
      
      return results
        .filter(r => r.id !== 'init')
        .map(r => ({
          id: r.id,
          text: r.text,
          result: r.result,
          timestamp: r.timestamp,
          symbol: r.symbol,
          timeframe: r.timeframe,
        }));
    } catch (error) {
      return [];
    }
  }
}

// 导出单例
export const smartTraderService = SmartTraderService.getInstance();
