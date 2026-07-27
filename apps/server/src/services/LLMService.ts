/**
 * LLMService - AI 信号验证服务 (The Smart Filter)
 * 
 * Task 5: LLM Verification Service
 * 
 * 职责:
 * 1. 使用 GPT-4o-mini 对算法信号进行二次验证
 * 2. 检测 RSI/CVD 与信号方向的冲突
 * 3. 提供可解释的 AI 置信度评估
 * 
 * 成本优化:
 * - 使用 gpt-4o-mini (速度快，成本极低)
 * - 仅对非 NEUTRAL 信号进行验证
 * - 设置超时和重试机制
 */

import OpenAI from 'openai';
import { log } from '../utils/logger.js';
import type { Signal, SignalType } from '../types/index.js';

// ============================================================
// 类型定义
// ============================================================

/**
 * LLM 验证请求参数
 */
export interface LLMVerifyRequest {
  symbol: string;
  price: number;
  rsi: number | null;
  cvd_trend: 'positive' | 'negative' | 'neutral';
  cvd_value: number;
  technical_signal: SignalType;
  timeframe: string;
  bollinger?: {
    position: 'above_upper' | 'below_lower' | 'middle';
    pb: number;
  };
}

/**
 * LLM 验证响应
 */
export interface LLMVerification {
  approved: boolean;
  confidence: number;      // 0-100
  reason: string;
  processingTime: number;  // ms
  model: string;
}

/**
 * 带 AI 验证的信号
 */
export interface VerifiedSignal extends Signal {
  llmVerification?: LLMVerification;
  aiApproved: boolean;
}

// ============================================================
// LLMService 实现
// ============================================================

export class LLMService {
  private client: OpenAI | null = null;
  private isEnabled = false;
  private requestCount = 0;
  private totalLatency = 0;
  
  private static instance: LLMService;

  // 配置
  private readonly MODEL = 'gpt-4o-mini';
  private readonly TIMEOUT_MS = 5000;        // 5秒超时
  private readonly MAX_RETRIES = 2;
  private readonly TEMPERATURE = 0.3;        // 低温度保证一致性

  private constructor() {
    const apiKey = process.env.OPENAI_API_KEY;
    
    if (apiKey) {
      this.client = new OpenAI({ apiKey });
      this.isEnabled = true;
      log.info('┌─────────────────────────────────────────');
      log.info('│ 🤖 LLMService Initialized');
      log.info(`│ Model: ${this.MODEL}`);
      log.info('│ Status: ✅ Enabled');
      log.info('└─────────────────────────────────────────');
    } else {
      log.warn('┌─────────────────────────────────────────');
      log.warn('│ ⚠️ LLMService Disabled');
      log.warn('│ Reason: OPENAI_API_KEY not set');
      log.warn('│ All signals will pass without AI verification');
      log.warn('└─────────────────────────────────────────');
    }
  }

  static getInstance(): LLMService {
    if (!LLMService.instance) {
      LLMService.instance = new LLMService();
    }
    return LLMService.instance;
  }

  /**
   * 验证信号 - 核心方法
   */
  async verifySignal(request: LLMVerifyRequest): Promise<LLMVerification> {
    const startTime = Date.now();

    // 如果 LLM 未启用，直接通过
    if (!this.isEnabled || !this.client) {
      return {
        approved: true,
        confidence: 50,
        reason: 'AI verification disabled - auto approved',
        processingTime: 0,
        model: 'none',
      };
    }

    // NEUTRAL 信号不需要验证
    if (request.technical_signal === 'NEUTRAL') {
      return {
        approved: false,
        confidence: 0,
        reason: 'Neutral signals are not tradeable',
        processingTime: Date.now() - startTime,
        model: this.MODEL,
      };
    }

    try {
      const result = await this.callOpenAI(request);
      this.requestCount++;
      this.totalLatency += result.processingTime;
      
      log.info(
        `🤖 LLM Verification | ` +
        `Signal: ${request.technical_signal} | ` +
        `Approved: ${result.approved ? '✅' : '❌'} | ` +
        `Confidence: ${result.confidence}% | ` +
        `Time: ${result.processingTime}ms`
      );
      
      return result;
    } catch (error) {
      log.error('LLM verification failed', { error });
      
      // 失败时保守处理：通过但降低置信度
      return {
        approved: true,
        confidence: 30,
        reason: 'AI verification error - fallback approved with low confidence',
        processingTime: Date.now() - startTime,
        model: this.MODEL,
      };
    }
  }

  /**
   * 调用 OpenAI API
   */
  private async callOpenAI(request: LLMVerifyRequest): Promise<LLMVerification> {
    const startTime = Date.now();

    const systemPrompt = this.buildSystemPrompt();
    const userPrompt = this.buildUserPrompt(request);

    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.MAX_RETRIES; attempt++) {
      try {
        const response = await Promise.race([
          this.client!.chat.completions.create({
            model: this.MODEL,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            temperature: this.TEMPERATURE,
            max_tokens: 150,
            response_format: { type: 'json_object' },
          }),
          this.createTimeout(this.TIMEOUT_MS),
        ]);

        const content = response.choices[0]?.message?.content;
        if (!content) {
          throw new Error('Empty response from OpenAI');
        }

        const parsed = JSON.parse(content) as {
          approved: boolean;
          confidence: number;
          reason: string;
        };

        return {
          approved: parsed.approved,
          confidence: Math.min(100, Math.max(0, parsed.confidence)),
          reason: parsed.reason,
          processingTime: Date.now() - startTime,
          model: this.MODEL,
        };
      } catch (error) {
        lastError = error as Error;
        if (attempt < this.MAX_RETRIES) {
          log.warn(`LLM request failed, retrying (${attempt + 1}/${this.MAX_RETRIES})...`);
          await this.delay(500 * (attempt + 1)); // 递增延迟
        }
      }
    }

    throw lastError || new Error('LLM verification failed after retries');
  }

  /**
   * 构建系统提示词
   */
  private buildSystemPrompt(): string {
    return `You are a professional crypto binary options trader and risk analyst. Your job is to verify algorithmic trading signals.

RULES:
1. If RSI conflicts with the signal (e.g., CALL but RSI > 70, or PUT but RSI < 30), REJECT it.
2. If CVD trend conflicts with the signal (e.g., CALL but CVD is strongly negative), REJECT it.
3. If the signal appears risky based on the data combination, REJECT it.
4. Be conservative - it's better to miss a trade than to approve a bad one.
5. For STRONG signals, require stronger confirmation.

IMPORTANT: Output ONLY valid JSON in this exact format:
{
  "approved": boolean,
  "confidence": number (0-100),
  "reason": "brief explanation in English, max 50 words"
}`;
  }

  /**
   * 构建用户提示词
   */
  private buildUserPrompt(request: LLMVerifyRequest): string {
    const signalDirection = request.technical_signal.includes('CALL') ? 'CALL (bullish)' : 'PUT (bearish)';
    const signalStrength = request.technical_signal.includes('STRONG') ? 'STRONG' : 'NORMAL';

    let bollingerInfo = 'N/A';
    if (request.bollinger) {
      bollingerInfo = `Position: ${request.bollinger.position}, %B: ${request.bollinger.pb.toFixed(2)}`;
    }

    return `Please verify this trading signal:

MARKET DATA:
- Symbol: ${request.symbol}
- Timeframe: ${request.timeframe}
- Current Price: $${request.price.toLocaleString()}

TECHNICAL INDICATORS:
- RSI(14): ${request.rsi !== null ? request.rsi.toFixed(1) : 'N/A'}
- CVD Trend: ${request.cvd_trend} (value: ${request.cvd_value >= 0 ? '+' : ''}${request.cvd_value.toFixed(2)})
- Bollinger: ${bollingerInfo}

ALGORITHM SIGNAL:
- Direction: ${signalDirection}
- Strength: ${signalStrength}

Should this signal be approved for trading?`;
  }

  /**
   * 创建超时 Promise
   */
  private createTimeout(ms: number): Promise<never> {
    return new Promise((_, reject) => {
      setTimeout(() => reject(new Error(`Request timeout after ${ms}ms`)), ms);
    });
  }

  /**
   * 延迟函数
   */
  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // ============================================================
  // 便捷方法
  // ============================================================

  /**
   * 验证并增强信号
   */
  async verifyAndEnhanceSignal(
    signal: Signal,
    cvdValue: number,
    bollingerPb?: number
  ): Promise<VerifiedSignal> {
    // 非交易信号直接返回
    if (signal.type === 'NEUTRAL') {
      return {
        ...signal,
        aiApproved: false,
      };
    }

    // 确定 CVD 趋势
    const cvdTrend: 'positive' | 'negative' | 'neutral' = 
      cvdValue > 5 ? 'positive' : 
      cvdValue < -5 ? 'negative' : 'neutral';

    // 确定布林带位置
    let bollingerPosition: 'above_upper' | 'below_lower' | 'middle' | undefined;
    if (bollingerPb !== undefined) {
      if (bollingerPb > 1) bollingerPosition = 'above_upper';
      else if (bollingerPb < 0) bollingerPosition = 'below_lower';
      else bollingerPosition = 'middle';
    }

    const request: LLMVerifyRequest = {
      symbol: signal.symbol,
      price: signal.price,
      rsi: signal.reasons.find(r => r.includes('RSI')) 
        ? parseFloat(signal.reasons.find(r => r.includes('RSI'))?.match(/[\d.]+/)?.[0] || '50')
        : null,
      cvd_trend: cvdTrend,
      cvd_value: cvdValue,
      technical_signal: signal.type,
      timeframe: signal.timeframe,
      bollinger: bollingerPosition && bollingerPb !== undefined ? {
        position: bollingerPosition,
        pb: bollingerPb,
      } : undefined,
    };

    const verification = await this.verifySignal(request);

    return {
      ...signal,
      llmVerification: verification,
      aiApproved: verification.approved,
    };
  }

  // ============================================================
  // Grid Analysis
  // ============================================================

  /**
   * 分析网格回测结果 (Factor Lab)
   */
  async analyzeGridResults(
    topResults: any[], 
    context: { symbol: string; strategy: string; bestWinRate: number }
  ): Promise<{ recommendation: string; reasoning: string }> {
    if (!this.isEnabled || !this.client) {
      return { recommendation: 'N/A', reasoning: 'AI disabled' };
    }

    const systemPrompt = `You are an expert Quant Researcher specializing in parameter optimization.
Your goal is to analyze backtest results and recommend the most ROBUST parameter set (not necessarily the one with the highest win rate, but the one with stable neighbors).
Avoid overfitting.

OUTPUT JSON FORMAT:
{
  "recommendation": "Brief actionable advice (e.g., Use Period 14, Threshold 75)",
  "reasoning": "Detailed explanation why this cluster is better than others"
}`;

    const userPrompt = `Here are the Top 20 parameter combinations from a Grid Search for ${context.strategy} on ${context.symbol}:

${JSON.stringify(topResults, null, 2)}

The absolute highest win rate is ${context.bestWinRate}%.

Analyze the data for "Parameter Plateaus" (clusters of good performance).
Which parameters should I deploy for live trading?`;

    try {
      const response = await this.client.chat.completions.create({
        model: this.MODEL,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.2, // Low temp for analytical precision
        max_tokens: 300,
        response_format: { type: 'json_object' },
      });

      const content = response.choices[0]?.message?.content;
      if (!content) return { recommendation: 'Error', reasoning: 'Empty response' };

      const parsed = JSON.parse(content);
      return {
        recommendation: parsed.recommendation,
        reasoning: parsed.reasoning,
      };
    } catch (error) {
      log.error('LLM Grid Analysis failed', { error });
      return { recommendation: 'Error', reasoning: 'Analysis failed' };
    }
  }

  // ============================================================
  // 统计信息
  // ============================================================

  /**
   * 获取服务统计
   */
  getStats(): {
    enabled: boolean;
    model: string;
    requestCount: number;
    avgLatency: number;
  } {
    return {
      enabled: this.isEnabled,
      model: this.MODEL,
      requestCount: this.requestCount,
      avgLatency: this.requestCount > 0 
        ? Math.round(this.totalLatency / this.requestCount) 
        : 0,
    };
  }

  /**
   * 检查服务状态
   */
  isServiceEnabled(): boolean {
    return this.isEnabled;
  }
}

// 导出单例
export const llmService = LLMService.getInstance();
