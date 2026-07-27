/**
 * AutopilotOrchestrator - 统一调度器
 * 
 * 流程:
 * MarketScanner → OpportunityDetector → MultiTFAnalyzer → PositionSizer → FuturesExecutor
 * 
 * 功能:
 * - 串联各模块
 * - 控制交易生命周期
 * - 实现风控约束
 */

import { v4 as uuidv4 } from 'uuid';
import { log } from '../utils/logger.js';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import { marketScanner, type SymbolTicker, type AnomalyEvent } from './MarketScanner.js';
import { positionSizer, type PositionSizeOutput } from './PositionSizer.js';
import { futuresExecutor } from './FuturesExecutor.js';
import { autopilotService } from './AutopilotService.js';
import { autopilotSqliteService, type RiskMode, type AutopilotPosition } from './AutopilotSqliteService.js';
import { IndicatorService } from './IndicatorService.js';
import { LLMService } from './LLMService.js';
import { autopilotLearningService, type AnomalyType, type CompletedTrade, type TradeResult } from './AutopilotLearningService.js';
import { RSI, BollingerBands, ATR, EMA } from 'technicalindicators';
import { klineSqliteService } from './KlineSqliteService.js';
import { regimeService } from './RegimeService.js';
import { dynamicKlineService, type DynamicIndicators } from './DynamicKlineService.js';
import { matchAnomalyStrategies, getStrategyRiskParams, type AnomalyStrategyMatch } from '../config/anomaly-strategies.js';

// ============================================================
// 类型定义
// ============================================================
interface TradeOpportunity {
  symbol: string;
  side: 'LONG' | 'SHORT';
  confidence: number;
  reason: string;
  ticker: SymbolTicker;
  anomalyType: AnomalyType;
  strategyId?: string; // 匹配的策略ID
  indicators: {
    rsi?: number;
    atr?: number;
    bbPosition?: string;
  };
}

// 用户保存的合约策略格式
interface SavedFuturesStrategy {
  id: string;
  composition: string;  // 如 "RSI_OVERBOUGHT(75) + REGIME_SIDEWAYS"
  paramsDesc?: string;
  enabled: boolean;
  metrics?: {
    winRate: number;
    profitFactor: number;
    signals: number;
  };
}

// ============================================================
// 风险配置
// ============================================================
const RISK_CONFIG: Record<RiskMode, {
  maxPositions: number;
  maxExposure: number;      // 最大敞口比例
  minConfidence: number;    // 最低置信度
  cooldownMs: number;       // 同币种开仓冷却
}> = {
  conservative: {
    maxPositions: 3,
    maxExposure: 0.3,
    minConfidence: 70,
    cooldownMs: 10 * 60 * 1000, // 10分钟
  },
  balanced: {
    maxPositions: 5,
    maxExposure: 0.5,
    minConfidence: 60,
    cooldownMs: 5 * 60 * 1000,  // 5分钟
  },
  aggressive: {
    maxPositions: 8,
    maxExposure: 0.7,
    minConfidence: 50,
    cooldownMs: 2 * 60 * 1000,  // 2分钟
  },
};

// ============================================================
// AutopilotOrchestrator
// ============================================================
class AutopilotOrchestrator extends EventEmitter {
  private running = false;
  private processTimer: NodeJS.Timeout | null = null;
  private strategyCheckTimer: NodeJS.Timeout | null = null; // 定时检查策略
  
  // 冷却追踪 (symbol -> lastOpenTime)
  private cooldowns: Map<string, number> = new Map();
  
  // 主流币种 (有完整 K 线数据存储)
  private readonly MAIN_COINS = ['BTC-USDT-SWAP', 'ETH-USDT-SWAP'];
  
  // 最小 24h 成交量 (美元) - 低于此不交易
  private readonly MIN_VOLUME_24H = 10_000_000;
  
  // 模拟账户余额 (实际应从 FuturesExecutor 获取)
  private accountBalance = 10000;

  // LLM 服务
  private llmService = LLMService.getInstance();

  // LLM 验证配置
  private readonly LLM_MIN_CONFIDENCE = 55; // LLM 最低置信度要求

  // 交易元数据缓存 (positionId -> anomalyType + reason)
  private tradeMetadata = new Map<string, { anomalyType: AnomalyType; reason: string }>();

  // ============================================================
  // 待执行信号队列 - 等待更好价格入场
  // ============================================================
  private pendingSignals: Map<string, {
    opportunity: TradeOpportunity;
    sizing: PositionSizeOutput;
    ticker: SymbolTicker;
    createdAt: number;
    initialPrice: number;
    bestPrice: number;  // 追踪最优价格
  }> = new Map();
  
  // 价格优化配置
  private readonly PRICE_WAIT_TIMEOUT_MS = 60 * 1000;  // 最长等待 60 秒
  private readonly PRICE_MIN_WAIT_MS = 3 * 1000;       // 最短等待 3 秒 (避免立即入场)
  private priceCheckTimer: NodeJS.Timeout | null = null;

  // 用户保存的合约策略
  private savedStrategies: SavedFuturesStrategy[] = [];
  private strategiesLoadedAt = 0;
  private readonly STRATEGIES_CACHE_TTL = 60 * 1000; // 1分钟缓存
  private readonly STRATEGIES_PATH = '/app/data/futures-strategies.json';

  constructor() {
    super();
    log.info('[Orchestrator] Initialized');
  }

  // ============================================================
  // 启动/停止
  // ============================================================
  async start(): Promise<void> {
    if (this.running) {
      log.warn('[Orchestrator] Already running');
      return;
    }

    this.running = true;
    log.info('[Orchestrator] Starting...');

    // 加载用户策略
    this.loadSavedStrategies();

    // 启动 MarketScanner
    if (!marketScanner.isRunning()) {
      await marketScanner.start();
    }

    // 监听异动事件
    marketScanner.on('anomaly', (event: AnomalyEvent) => {
      this.handleAnomaly(event).catch(e => 
        log.error('[Orchestrator] Handle anomaly error:', e)
      );
    });

    // 定期检查持仓 (更新价格、检查止损止盈)
    this.processTimer = setInterval(() => {
      this.checkPositions().catch(e => 
        log.error('[Orchestrator] Check positions error:', e)
      );
    }, 5000);

    // 定时检查 BTC/ETH 的策略条件 (每30秒)
    // 这是因为大盘币异动较少，但 RSI 策略可能匹配
    this.strategyCheckTimer = setInterval(() => {
      this.checkStrategiesForMainCoins().catch(e => 
        log.error('[Orchestrator] Strategy check error:', e)
      );
    }, 30 * 1000);

    // 每秒检查待执行信号，等待更好价格入场
    this.priceCheckTimer = setInterval(() => {
      this.checkPendingSignals().catch(e => 
        log.error('[Orchestrator] Pending signal check error:', e)
      );
    }, 1000);

    log.info('[Orchestrator] Started successfully');
  }

  async stop(): Promise<void> {
    this.running = false;

    if (this.processTimer) {
      clearInterval(this.processTimer);
      this.processTimer = null;
    }
    
    if (this.strategyCheckTimer) {
      clearInterval(this.strategyCheckTimer);
      this.strategyCheckTimer = null;
    }
    
    if (this.priceCheckTimer) {
      clearInterval(this.priceCheckTimer);
      this.priceCheckTimer = null;
    }
    
    // 清空待执行队列
    this.pendingSignals.clear();

    marketScanner.removeAllListeners('anomaly');
    await marketScanner.stop();

    log.info('[Orchestrator] Stopped');
  }

  /**
   * 定时检查主流币种 (BTC/ETH) 的策略条件
   * 即使没有异动也检查，因为 RSI 策略不需要异动触发
   */
  private async checkStrategiesForMainCoins(): Promise<void> {
    const status = autopilotService.getStatus();
    if (!status.running) return;

    const config = RISK_CONFIG[status.riskMode];
    const positions = autopilotService.getPositions();

    for (const symbol of this.MAIN_COINS) {
      // 检查是否已有该币种持仓
      const hasPosition = positions.some(p => p.symbol === symbol);
      if (hasPosition) continue;

      // 检查持仓数量限制
      if (positions.length >= config.maxPositions) continue;

      // 检查冷却
      const lastOpen = this.cooldowns.get(symbol) || 0;
      if (Date.now() - lastOpen < config.cooldownMs) continue;

      // 获取当前 Ticker
      const ticker = marketScanner.getTicker(symbol);
      if (!ticker) continue;

      // 匹配用户策略
      const match = this.matchUserStrategies(symbol, ticker);
      if (!match.matched || !match.side || !match.strategy) continue;

      // 构建机会
      const winRate = match.strategy.metrics?.winRate || 60;
      const confidence = Math.max(55, Math.min(90, winRate));

      log.info(`[Orchestrator] 定时检查发现策略匹配: ${match.reason} | RSI=${match.indicators?.rsi?.toFixed(1)} | Regime=${match.indicators?.regime}`);

      const opportunity: TradeOpportunity = {
        symbol,
        side: match.side,
        confidence,
        reason: `${match.reason} | RSI=${match.indicators?.rsi?.toFixed(1)} | Regime=${match.indicators?.regime}`,
        ticker,
        anomalyType: 'strategy_match' as AnomalyType,
        strategyId: match.strategy.id,
        indicators: {
          rsi: match.indicators?.rsi,
          atr: match.indicators?.atr || ticker.price * 0.01,
          bbPosition: match.indicators?.bbPosition,
        },
      };

      // 检查置信度
      if (opportunity.confidence < config.minConfidence) {
        autopilotService.addEvent('rejected', symbol, `Confidence too low: ${opportunity.confidence}%`);
        continue;
      }

      // LLM 验证
      const llmVerification = await this.verifyWithLLM(opportunity, ticker);
      if (!llmVerification.approved) {
        autopilotService.addEvent('rejected', symbol, `AI rejected (${llmVerification.confidence}%): ${llmVerification.reason}`);
        continue;
      }

      // 计算最终置信度
      const finalConfidence = Math.round(opportunity.confidence * 0.6 + llmVerification.confidence * 0.4);
      opportunity.confidence = finalConfidence;
      opportunity.reason += ` | AI: ${llmVerification.confidence}%`;

      // 计算仓位
      const atr = opportunity.indicators.atr || ticker.price * 0.01;
      const sizing = positionSizer.calculate({
        symbol,
        side: opportunity.side,
        entryPrice: ticker.price,
        atr,
        confidence: opportunity.confidence,
        accountBalance: this.accountBalance,
        riskMode: status.riskMode,
      });

      // 验证仓位
      const validation = positionSizer.validate({
        symbol,
        side: opportunity.side,
        entryPrice: ticker.price,
        atr,
        confidence: opportunity.confidence,
        accountBalance: this.accountBalance,
        riskMode: status.riskMode,
      }, sizing);

      if (!validation.valid) {
        autopilotService.addEvent('rejected', symbol, `Position invalid: ${validation.reason}`);
        continue;
      }

      // 执行开仓
      await this.openTrade(opportunity, sizing, ticker);
    }
  }

  // ============================================================
  // 策略加载与匹配
  // ============================================================
  
  /**
   * 加载用户保存的合约策略
   */
  private loadSavedStrategies(): void {
    // 检查缓存是否有效
    if (Date.now() - this.strategiesLoadedAt < this.STRATEGIES_CACHE_TTL && this.savedStrategies.length > 0) {
      return;
    }

    try {
      if (fs.existsSync(this.STRATEGIES_PATH)) {
        const content = fs.readFileSync(this.STRATEGIES_PATH, 'utf-8');
        const strategies = JSON.parse(content) as SavedFuturesStrategy[];
        // 只加载启用的策略
        this.savedStrategies = strategies.filter(s => s.enabled !== false);
        this.strategiesLoadedAt = Date.now();
        log.info(`[Orchestrator] Loaded ${this.savedStrategies.length} enabled strategies`);
      } else {
        this.savedStrategies = [];
        log.warn('[Orchestrator] No saved strategies found');
      }
    } catch (error: unknown) {
      log.error('[Orchestrator] Failed to load strategies:', String(error));
      this.savedStrategies = [];
    }
  }

  /**
   * 对异动币种计算指标并匹配用户策略
   */
  private matchUserStrategies(
    symbol: string,
    ticker: SymbolTicker
  ): { matched: boolean; strategy?: SavedFuturesStrategy; side?: 'LONG' | 'SHORT'; reason?: string; indicators?: any } {
    // 刷新策略缓存
    this.loadSavedStrategies();

    if (this.savedStrategies.length === 0) {
      return { matched: false };
    }

    // 1. 获取该币种的K线数据 (100根足够计算指标)
    // 目前只支持 BTCUSDT 和 ETHUSDT
    const dbSymbol = symbol.replace(/-SWAP$/, '').replace(/-/g, '');
    
    // 只处理有K线数据的币种
    const supportedSymbols = ['BTCUSDT', 'ETHUSDT'];
    if (!supportedSymbols.includes(dbSymbol)) {
      // 其他币种暂无K线数据，无法计算指标
      return { matched: false };
    }
    
    const endTime = Math.floor(Date.now() / 1000);
    const startTime = endTime - 100 * 60; // 100分钟
    
    const candles = klineSqliteService.getKlinesByTimeRange(dbSymbol, startTime, endTime);
    if (candles.length < 30) {
      log.warn(`[Orchestrator] Not enough candles for ${symbol}: ${candles.length}`);
      return { matched: false };
    }

    // 2. 计算指标
    const closes = candles.map(c => c.close);
    const highs = candles.map(c => c.high);
    const lows = candles.map(c => c.low);

    const rsiValues = RSI.calculate({ values: closes, period: 14 });
    const currentRsi = rsiValues[rsiValues.length - 1] || 50;

    const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
    const currentBB = bbValues[bbValues.length - 1];
    const currentPrice = closes[closes.length - 1];

    let bbPosition = 'middle';
    if (currentBB) {
      if (currentPrice > currentBB.upper) bbPosition = 'above_upper';
      else if (currentPrice < currentBB.lower) bbPosition = 'below_lower';
    }

    const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
    const currentAtr = atrValues[atrValues.length - 1] || currentPrice * 0.01;

    // 获取当前行情
    const currentRegime = regimeService.getCurrentRegime();

    const indicators = {
      rsi: currentRsi,
      bb: currentBB,
      bbPosition,
      atr: currentAtr,
      regime: currentRegime,
      price: currentPrice,
    };

    // 3. 遍历用户策略进行匹配
    for (const strategy of this.savedStrategies) {
      const matchResult = this.evaluateStrategy(strategy, indicators);
      if (matchResult.matched) {
        log.info(`[Orchestrator] Strategy matched: ${strategy.composition} on ${symbol}`);
        return {
          matched: true,
          strategy,
          side: matchResult.side,
          reason: `${strategy.composition} matched`,
          indicators,
        };
      }
    }

    return { matched: false };
  }

  /**
   * 评估单个策略是否匹配
   */
  private evaluateStrategy(
    strategy: SavedFuturesStrategy,
    indicators: { rsi: number; bbPosition: string; regime: string; price: number }
  ): { matched: boolean; side?: 'LONG' | 'SHORT' } {
    const composition = strategy.composition || strategy.paramsDesc || '';
    
    // 解析策略组合 (e.g., "RSI_OVERBOUGHT(75) + REGIME_SIDEWAYS")
    const factors = composition.split('+').map(f => f.trim());
    
    let signalDirection: 'LONG' | 'SHORT' | null = null;
    let allFiltersPass = true;

    for (const factor of factors) {
      // 解析因子名称和参数
      const match = factor.match(/^(\w+)(?:\(([^)]+)\))?$/);
      if (!match) continue;

      const [, factorId, paramStr] = match;
      const paramVal = paramStr ? parseFloat(paramStr) : 0;

      // 评估每个因子
      const result = this.evaluateFactor(factorId, paramVal, indicators);
      
      if (result === 0) {
        // 因子不满足
        allFiltersPass = false;
        break;
      } else if (result === 1) {
        // 做多信号
        signalDirection = 'LONG';
      } else if (result === -1) {
        // 做空信号
        signalDirection = 'SHORT';
      }
      // result === 2 表示过滤因子通过，继续检查下一个
    }

    if (allFiltersPass && signalDirection) {
      return { matched: true, side: signalDirection };
    }

    return { matched: false };
  }

  /**
   * 评估单个因子
   * 返回: 1 (做多), -1 (做空), 0 (不满足), 2 (过滤因子通过)
   */
  private evaluateFactor(
    factorId: string,
    paramVal: number,
    indicators: { rsi: number; bbPosition: string; regime: string; price: number }
  ): number {
    switch (factorId) {
      // RSI 因子
      case 'RSI_OVERBOUGHT':
        return indicators.rsi > paramVal ? -1 : 0;
      case 'RSI_OVERSOLD':
        return indicators.rsi < paramVal ? 1 : 0;
      
      // 布林带因子
      case 'BB_UPPER':
        return indicators.bbPosition === 'above_upper' ? -1 : 0;
      case 'BB_LOWER':
        return indicators.bbPosition === 'below_lower' ? 1 : 0;

      // v4.0: 行情因子 (简化为3种)
      case 'REGIME_BULLISH':
        return indicators.regime === 'BULLISH' ? 2 : 0;
      case 'REGIME_BEARISH':
        return indicators.regime === 'BEARISH' ? 2 : 0;
      case 'REGIME_SIDEWAYS':
        return indicators.regime === 'SIDEWAYS' ? 2 : 0;
      // v4.0: 兼容旧因子ID
      case 'REGIME_TREND':
        return ['BULLISH', 'BEARISH'].includes(indicators.regime) ? 2 : 0;
      case 'REGIME_VOLATILE':
      case 'REGIME_STRONG_TREND':
      case 'REGIME_CHOPPY':
        return indicators.regime === 'SIDEWAYS' ? 2 : 0;

      default:
        // 未知因子视为通过
        log.debug(`[Orchestrator] Unknown factor: ${factorId}`);
        return 2;
    }
  }

  // ============================================================
  // 异动处理 - 支持所有币种 (使用 DynamicKlineService)
  // ============================================================
  private async handleAnomaly(event: AnomalyEvent): Promise<void> {
    const status = autopilotService.getStatus();
    if (!status.running) return;

    const { symbol, type, value, data } = event;
    const ticker = data as SymbolTicker;
    const config = RISK_CONFIG[status.riskMode];
    
    // 调试日志
    log.info(`📡 [Orchestrator] Anomaly received: ${symbol} | ${type} | value=${value.toFixed(3)} | vol24h=$${(ticker.volume24h / 1e6).toFixed(1)}M`);

    // 1. 检查流动性 (24h 成交量)
    if (ticker.volume24h < this.MIN_VOLUME_24H) {
      log.info(`[Orchestrator] Skip ${symbol}: low volume ($${(ticker.volume24h / 1e6).toFixed(1)}M < $10M)`);
      return;
    }

    // 2. 检查是否已有该币种持仓
    const positions = autopilotService.getPositions();
    const hasPosition = positions.some(p => p.symbol === symbol);
    if (hasPosition) {
      log.info(`[Orchestrator] Skip ${symbol}: already has position`);
      return;
    }

    // 3. 检查持仓数量限制
    if (positions.length >= config.maxPositions) {
      log.info(`[Orchestrator] Skip ${symbol}: max positions reached (${positions.length}/${config.maxPositions})`);
      return;
    }

    // 4. 检查冷却
    const lastOpen = this.cooldowns.get(symbol) || 0;
    if (Date.now() - lastOpen < config.cooldownMs) {
      log.info(`[Orchestrator] Skip ${symbol}: in cooldown (${((Date.now() - lastOpen) / 1000).toFixed(0)}s since last)`);
      return;
    }

    // 5. 分析机会 (使用新的通用策略)
    log.info(`[Orchestrator] ${symbol}: Analyzing opportunity...`);
    const opportunity = await this.analyzeAnomalyOpportunity(event, ticker);
    if (!opportunity) {
      log.info(`[Orchestrator] Skip ${symbol}: no strategy matched`);
      return;
    }

    // 6. 检查置信度
    log.info(`[Orchestrator] ${symbol}: confidence=${opportunity.confidence}%, required=${config.minConfidence}%`);
    if (opportunity.confidence < config.minConfidence) {
      log.info(`[Orchestrator] Skip ${symbol}: low confidence (${opportunity.confidence}% < ${config.minConfidence}%)`);
      autopilotService.addEvent('rejected', symbol, `Confidence too low: ${opportunity.confidence}%`);
      return;
    }

    // 7. LLM 验证 (AI 二次确认)
    log.info(`[Orchestrator] ${symbol}: Verifying with LLM...`);
    const llmVerification = await this.verifyWithLLM(opportunity, ticker);
    
    // 检查 LLM 是否启用
    const llmDisabled = llmVerification.reason.includes('disabled') || llmVerification.reason.includes('fallback');
    log.info(`[Orchestrator] ${symbol}: LLM result - approved=${llmVerification.approved}, confidence=${llmVerification.confidence}%, reason=${llmVerification.reason}, llmEnabled=${!llmDisabled}`);
    
    // 如果 LLM 启用且拒绝，则跳过
    if (!llmDisabled && !llmVerification.approved) {
      log.info(`[Orchestrator] Skip ${symbol}: LLM rejected - ${llmVerification.reason}`);
      autopilotService.addEvent('rejected', symbol, `AI rejected (${llmVerification.confidence}%): ${llmVerification.reason}`);
      return;
    }

    // 计算最终置信度
    // 如果 LLM 禁用，直接使用算法置信度
    // 否则使用加权平均
    const finalConfidence = llmDisabled 
      ? opportunity.confidence 
      : Math.round(opportunity.confidence * 0.6 + llmVerification.confidence * 0.4);
    opportunity.confidence = finalConfidence;
    if (!llmDisabled) {
      opportunity.reason += ` | AI: ${llmVerification.confidence}%`;
    }

    // 8. 计算仓位 (使用策略的风控参数)
    const atr = opportunity.indicators.atr || ticker.price * 0.01;
    const sizing = positionSizer.calculate({
      symbol,
      side: opportunity.side,
      entryPrice: ticker.price,
      atr,
      confidence: opportunity.confidence,
      accountBalance: this.accountBalance,
      riskMode: status.riskMode,
    });

    // 非主流币限制杠杆
    if (!this.MAIN_COINS.includes(symbol)) {
      const riskParams = getStrategyRiskParams(opportunity.strategyId || '');
      const maxLev = riskParams?.maxLeverage || 5;
      sizing.leverage = Math.min(sizing.leverage, maxLev);
    }

    // 9. 验证仓位
    const validation = positionSizer.validate({
      symbol,
      side: opportunity.side,
      entryPrice: ticker.price,
      atr,
      confidence: opportunity.confidence,
      accountBalance: this.accountBalance,
      riskMode: status.riskMode,
    }, sizing);

    if (!validation.valid) {
      log.debug(`[Orchestrator] Skip ${symbol}: ${validation.reason}`);
      autopilotService.addEvent('rejected', symbol, `Position invalid: ${validation.reason}`);
      return;
    }

    // 10. 加入待执行队列，等待更好价格
    // LONG 等价格下跌再买，SHORT 等价格上涨再卖
    const existingPending = this.pendingSignals.get(symbol);
    if (existingPending) {
      log.info(`[Orchestrator] ${symbol}: Already has pending signal, skip`);
      return;
    }
    
    this.pendingSignals.set(symbol, {
      opportunity,
      sizing,
      ticker,
      createdAt: Date.now(),
      initialPrice: ticker.price,
      bestPrice: ticker.price,
    });
    
    log.info(`⏳ [Orchestrator] ${symbol}: Signal queued, waiting for better price | ${opportunity.side} @ $${ticker.price.toFixed(2)} | Timeout: ${this.PRICE_WAIT_TIMEOUT_MS / 1000}s`);
    autopilotService.addEvent('pending', symbol, `Waiting for better price: ${opportunity.side} @ $${ticker.price.toFixed(2)}`);
  }

  // ============================================================
  // 检查待执行信号 - 等待更好价格入场
  // ============================================================
  /**
   * 每秒检查待执行信号，等待更好价格入场
   * 
   * 逻辑:
   * - LONG 信号: 等价格从上涨转为下跌 (回调时买入)
   * - SHORT 信号: 等价格从下跌转为上涨 (反弹时卖出)
   * 
   * 条件:
   * - 最短等待 3 秒 (避免立即入场)
   * - 最长等待 60 秒 (超时放弃)
   * - 价格转向时入场
   */
  private async checkPendingSignals(): Promise<void> {
    const status = autopilotService.getStatus();
    if (!status.running) return;
    
    const now = Date.now();
    
    for (const [symbol, pending] of this.pendingSignals.entries()) {
      const { opportunity, sizing, createdAt, initialPrice, bestPrice } = pending;
      const elapsed = now - createdAt;
      
      // 获取最新价格
      const currentTicker = marketScanner.getTicker(symbol);
      if (!currentTicker) {
        log.warn(`[Orchestrator] ${symbol}: No ticker for pending signal, removing`);
        this.pendingSignals.delete(symbol);
        continue;
      }
      
      const currentPrice = currentTicker.price;
      const priceChange1m = currentTicker.priceChange1m;  // 最近 1 分钟价格变化
      
      // 更新最优价格
      if (opportunity.side === 'LONG') {
        // LONG: 追踪最低价
        if (currentPrice < bestPrice) {
          pending.bestPrice = currentPrice;
        }
      } else {
        // SHORT: 追踪最高价
        if (currentPrice > bestPrice) {
          pending.bestPrice = currentPrice;
        }
      }
      
      // 检查超时
      if (elapsed > this.PRICE_WAIT_TIMEOUT_MS) {
        log.info(`⏰ [Orchestrator] ${symbol}: Pending signal timeout (${(elapsed / 1000).toFixed(0)}s), discarding | ${opportunity.side} initial=$${initialPrice.toFixed(2)} current=$${currentPrice.toFixed(2)}`);
        autopilotService.addEvent('timeout', symbol, `Signal expired after ${(elapsed / 1000).toFixed(0)}s`);
        this.pendingSignals.delete(symbol);
        continue;
      }
      
      // 最短等待时间
      if (elapsed < this.PRICE_MIN_WAIT_MS) {
        continue;
      }
      
      // 检查价格转向条件
      let shouldExecute = false;
      let executeReason = '';
      
      if (opportunity.side === 'LONG') {
        // LONG 信号: 等待价格下跌/回调
        // 条件: priceChange1m < 0 (最近 1 分钟在跌)
        if (priceChange1m < 0) {
          shouldExecute = true;
          executeReason = `Price dipping (1m: ${priceChange1m.toFixed(2)}%), good entry for LONG`;
        }
      } else {
        // SHORT 信号: 等待价格上涨/反弹
        // 条件: priceChange1m > 0 (最近 1 分钟在涨)
        if (priceChange1m > 0) {
          shouldExecute = true;
          executeReason = `Price bouncing (1m: +${priceChange1m.toFixed(2)}%), good entry for SHORT`;
        }
      }
      
      if (shouldExecute) {
        // 计算价格改善
        const priceImprovement = opportunity.side === 'LONG' 
          ? ((initialPrice - currentPrice) / initialPrice * 100)
          : ((currentPrice - initialPrice) / initialPrice * 100);
        
        log.info(`🎯 [Orchestrator] ${symbol}: Executing ${opportunity.side} @ $${currentPrice.toFixed(2)} | ${executeReason} | Improvement: ${priceImprovement.toFixed(2)}% | Wait: ${(elapsed / 1000).toFixed(0)}s`);
        
        // 更新 ticker 价格
        pending.ticker = currentTicker;
        
        // 重新计算仓位 (使用最新价格)
        const atr = opportunity.indicators.atr || currentPrice * 0.01;
        const newSizing = positionSizer.calculate({
          symbol,
          side: opportunity.side,
          entryPrice: currentPrice,
          atr,
          confidence: opportunity.confidence,
          accountBalance: this.accountBalance,
          riskMode: status.riskMode,
        });
        
        // 执行开仓
        await this.openTrade(opportunity, newSizing, currentTicker);
        
        // 从队列移除
        this.pendingSignals.delete(symbol);
      } else {
        // 输出等待状态 (每 10 秒输出一次)
        if (elapsed % 10000 < 1000) {
          const waitingFor = opportunity.side === 'LONG' ? 'price dip' : 'price bounce';
          log.debug(`[Orchestrator] ${symbol}: Waiting for ${waitingFor} | 1m: ${priceChange1m.toFixed(2)}% | elapsed: ${(elapsed / 1000).toFixed(0)}s`);
        }
      }
    }
  }

  /**
   * 分析异动币种的交易机会
   * 使用 DynamicKlineService 获取 K 线，然后匹配通用异动策略
   */
  private async analyzeAnomalyOpportunity(
    event: AnomalyEvent,
    ticker: SymbolTicker
  ): Promise<TradeOpportunity | null> {
    const { symbol, type } = event;
    const anomalyType: AnomalyType = type as AnomalyType;
    
    // 1. 对主流币种优先使用用户策略
    if (this.MAIN_COINS.includes(symbol)) {
      const userMatch = this.matchUserStrategies(symbol, ticker);
      if (userMatch.matched && userMatch.side && userMatch.strategy) {
        const winRate = userMatch.strategy.metrics?.winRate || 60;
        return {
          symbol,
          side: userMatch.side,
          confidence: Math.max(55, Math.min(90, winRate)),
          reason: userMatch.reason || 'User strategy matched',
          ticker,
          anomalyType,
          strategyId: userMatch.strategy.id,
          indicators: {
            rsi: userMatch.indicators?.rsi,
            atr: userMatch.indicators?.atr || ticker.price * 0.01,
            bbPosition: userMatch.indicators?.bbPosition,
          },
        };
      }
    }
    
    // 2. 使用 DynamicKlineService 获取该币种的 K 线和指标
    const indicators = await dynamicKlineService.getIndicators(symbol);
    if (!indicators) {
      log.info(`[Orchestrator] ${symbol}: Failed to get indicators`);
      return null;
    }
    
    // 打印当前指标
    log.info(`[Orchestrator] ${symbol}: RSI=${indicators.rsi.toFixed(1)} | BB=${indicators.bbPosition} | Mom5=${indicators.mom5.toFixed(2)}% | Vol=${ticker.volumeSpike.toFixed(2)}x | Price1m=${ticker.priceChange1m.toFixed(2)}% | Price5m=${ticker.priceChange5m.toFixed(2)}%`);
    
    // 3. 匹配通用异动策略
    const match = matchAnomalyStrategies(ticker, indicators);
    if (!match.matched || !match.side || !match.strategy) {
      return null;
    }
    
    log.info(`🔥 [Orchestrator] Anomaly strategy matched: ${symbol} | ${match.reason} | RSI=${indicators.rsi.toFixed(1)} | Mom5=${indicators.mom5.toFixed(2)}%`);
    
    return {
      symbol,
      side: match.side,
      confidence: match.confidence || 60,
      reason: match.reason || 'Anomaly strategy matched',
      ticker,
      anomalyType,
      strategyId: match.strategy.id,
      indicators: {
        rsi: indicators.rsi,
        atr: indicators.atr,
        bbPosition: indicators.bbPosition,
      },
    };
  }

  // ============================================================
  // LLM 验证
  // ============================================================
  private async verifyWithLLM(
    opportunity: TradeOpportunity,
    ticker: SymbolTicker
  ): Promise<{ approved: boolean; confidence: number; reason: string }> {
    try {
      // 构建 LLM 请求
      const request = {
        symbol: opportunity.symbol,
        price: ticker.price,
        rsi: opportunity.indicators.rsi || null,
        cvd_trend: this.getCVDTrend(ticker),
        cvd_value: 0, // 简化处理
        technical_signal: opportunity.side === 'LONG' ? 'STRONG_CALL' : 'STRONG_PUT' as any,
        timeframe: '1m',
        bollinger: opportunity.indicators.bbPosition ? {
          position: this.getBBPosition(opportunity.indicators.bbPosition),
          pb: 0.5,
        } : undefined,
      };

      const verification = await this.llmService.verifySignal(request);

      // 检查 LLM 是否禁用 (通过 reason 中的关键词判断)
      const llmDisabled = verification.reason.includes('disabled') || 
                          verification.reason.includes('auto approved');
      
      if (llmDisabled) {
        // LLM 禁用，直接通过
        return {
          approved: true,
          confidence: verification.confidence,
          reason: verification.reason,
        };
      }

      // LLM 置信度低于阈值也拒绝
      if (verification.confidence < this.LLM_MIN_CONFIDENCE) {
        return {
          approved: false,
          confidence: verification.confidence,
          reason: `Low AI confidence: ${verification.confidence}%`,
        };
      }

      return {
        approved: verification.approved,
        confidence: verification.confidence,
        reason: verification.reason,
      };
    } catch (error: unknown) {
      log.error('[Orchestrator] LLM verification error:', String(error));
      // LLM 失败时，保守处理，直接通过但降低置信度
      return {
        approved: true,
        confidence: 40,
        reason: 'LLM error - fallback approved',
      };
    }
  }

  private getCVDTrend(ticker: SymbolTicker): 'positive' | 'negative' | 'neutral' {
    if (ticker.priceChange1m > 0.3) return 'positive';
    if (ticker.priceChange1m < -0.3) return 'negative';
    return 'neutral';
  }

  private getBBPosition(bbPosition: string): 'above_upper' | 'below_lower' | 'middle' {
    if (bbPosition.includes('upper')) return 'above_upper';
    if (bbPosition.includes('lower')) return 'below_lower';
    return 'middle';
  }

  // analyzeOpportunity 已被 analyzeAnomalyOpportunity 替代

  // ============================================================
  // 执行开仓
  // ============================================================
  private async openTrade(
    opportunity: TradeOpportunity,
    sizing: PositionSizeOutput,
    ticker: SymbolTicker
  ): Promise<void> {
    const { symbol, side, confidence, reason } = opportunity;
    const runId = autopilotSqliteService.getCurrentRun()?.id;
    if (!runId) return;

    // 记录候选事件
    autopilotService.addEvent('candidate', symbol, 
      `Opportunity: ${side} | Confidence: ${confidence}% | ${reason}`
    );

    // 执行开仓
    const result = await futuresExecutor.openPosition({
      symbol,
      side,
      quantity: sizing.quantity,
      leverage: sizing.leverage,
      stopLoss: sizing.stopLoss,
      takeProfit: sizing.takeProfit,
    });

    if (!result.success) {
      autopilotService.addEvent('rejected', symbol, `Open failed: ${result.error}`);
      return;
    }

    // 记录持仓
    const positionId = `pos_${Date.now()}_${uuidv4().slice(0, 8)}`;
    const position: AutopilotPosition = {
      id: positionId,
      runId,
      symbol,
      side,
      entryPrice: ticker.price,
      currentPrice: ticker.price,
      quantity: sizing.quantity,
      leverage: sizing.leverage,
      tp: sizing.takeProfit,
      sl: sizing.stopLoss,
      openTime: Date.now(),
      pnl: 0,
      status: 'open',
      orderId: result.orderId,
    };
    autopilotSqliteService.createPosition(position);

    // 保存元数据供平仓时使用
    this.tradeMetadata.set(positionId, {
      anomalyType: opportunity.anomalyType,
      reason: opportunity.reason,
    });

    // 更新冷却
    this.cooldowns.set(symbol, Date.now());

    // 记录入场事件
    autopilotService.addEvent('entry', symbol,
      `Opened ${side} @ $${ticker.price.toFixed(2)} | ` +
      `Qty: ${sizing.quantity.toFixed(4)} | ` +
      `Leverage: ${sizing.leverage}x | ` +
      `TP: $${sizing.takeProfit.toFixed(2)} | ` +
      `SL: $${sizing.stopLoss.toFixed(2)}`
    );

    log.info(
      `[Orchestrator] Opened ${side} ${symbol} | ` +
      `Entry: $${ticker.price.toFixed(2)} | ` +
      `Qty: ${sizing.quantity.toFixed(4)} | ` +
      `Confidence: ${confidence}%`
    );

    this.emit('trade_opened', { position, opportunity, sizing });
  }

  // ============================================================
  // 持仓检查
  // ============================================================
  private async checkPositions(): Promise<void> {
    const status = autopilotService.getStatus();
    if (!status.running) return;

    const runId = autopilotSqliteService.getCurrentRun()?.id;
    if (!runId) return;

    const positions = autopilotSqliteService.getOpenPositions(runId);
    
    for (const pos of positions) {
      // 获取最新价格
      const ticker = marketScanner.getTicker(pos.symbol);
      if (!ticker) continue;

      const currentPrice = ticker.price;
      const priceDiff = pos.side === 'LONG'
        ? currentPrice - pos.entryPrice
        : pos.entryPrice - currentPrice;
      const pnl = priceDiff * pos.quantity * pos.leverage;
      const pnlPercent = (priceDiff / pos.entryPrice) * 100 * pos.leverage;

      // 更新当前价格和 PNL
      autopilotSqliteService.updatePosition(pos.id, {
        currentPrice,
        pnl,
      });

      // 检查止损
      if (pos.side === 'LONG' && currentPrice <= pos.sl) {
        await this.closeTrade(pos, currentPrice, 'stop_loss');
      } else if (pos.side === 'SHORT' && currentPrice >= pos.sl) {
        await this.closeTrade(pos, currentPrice, 'stop_loss');
      }
      // 检查止盈
      else if (pos.side === 'LONG' && currentPrice >= pos.tp) {
        await this.closeTrade(pos, currentPrice, 'take_profit');
      } else if (pos.side === 'SHORT' && currentPrice <= pos.tp) {
        await this.closeTrade(pos, currentPrice, 'take_profit');
      }
    }
  }

  // ============================================================
  // 执行平仓
  // ============================================================
  private async closeTrade(
    position: AutopilotPosition,
    exitPrice: number,
    reason: string
  ): Promise<void> {
    // 执行平仓
    const result = await futuresExecutor.closePosition({
      symbol: position.symbol,
      side: position.side,
      quantity: position.quantity,
      reason,
    });

    if (!result.success) {
      log.error(`[Orchestrator] Close failed: ${result.error}`);
      return;
    }

    // 计算最终 PNL
    const priceDiff = position.side === 'LONG'
      ? exitPrice - position.entryPrice
      : position.entryPrice - exitPrice;
    const pnl = priceDiff * position.quantity * position.leverage;

    // 更新持仓状态
    autopilotSqliteService.updatePosition(position.id, {
      status: 'closed',
      closeTime: Date.now(),
      exitPrice,
      pnl,
      closeReason: reason,
    });

    // 记录交易结果
    autopilotService.recordTrade(pnl);

    // 记录平仓事件
    autopilotService.addEvent('exit', position.symbol,
      `Closed ${position.side} @ $${exitPrice.toFixed(2)} | ` +
      `PNL: ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} USDT | ` +
      `Reason: ${reason}`
    );

    log.info(
      `[Orchestrator] Closed ${position.side} ${position.symbol} | ` +
      `Exit: $${exitPrice.toFixed(2)} | ` +
      `PNL: ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} USDT | ` +
      `Reason: ${reason}`
    );

    // 保存到 LanceDB (持续学习)
    await this.saveTradeToLearning(position, exitPrice, pnl, reason);

    // 清理元数据
    this.tradeMetadata.delete(position.id);

    this.emit('trade_closed', { position, exitPrice, pnl, reason });
  }

  // ============================================================
  // 保存交易到 LanceDB (持续学习)
  // ============================================================
  private async saveTradeToLearning(
    position: AutopilotPosition,
    exitPrice: number,
    pnl: number,
    closeReason: string
  ): Promise<void> {
    try {
      const status = autopilotService.getStatus();
      const metadata = this.tradeMetadata.get(position.id);
      const ticker = marketScanner.getTicker(position.symbol);

      // 计算结果
      const pnlPercent = ((exitPrice - position.entryPrice) / position.entryPrice) * 100 * position.leverage;
      let result: TradeResult = 'BREAK_EVEN';
      if (pnl > 0) result = 'WIN';
      else if (pnl < 0) result = 'LOSS';

      const completedTrade: CompletedTrade = {
        id: position.id,
        timestamp: Date.now(),
        symbol: position.symbol,
        side: position.side,
        entryPrice: position.entryPrice,
        exitPrice,
        pnl,
        pnlPercent,
        result,
        duration: Date.now() - position.openTime,
        leverage: position.leverage,
        anomalyType: metadata?.anomalyType || 'unknown',
        riskMode: status.riskMode,
        confidence: 50, // 可以从 position 扩展字段获取
        reason: metadata?.reason || '',
        closeReason,
        priceChange1m: ticker?.priceChange1m || 0,
        volumeRatio: ticker?.volumeSpike || 1, // 使用 volumeSpike 代替 volumeRatio
        fundingRate: ticker?.fundingRate || 0,
      };

      await autopilotLearningService.saveTrade(completedTrade);
    } catch (error: unknown) {
      log.error('[Orchestrator] Save to learning failed:', String(error));
    }
  }

  // ============================================================
  // 公共接口
  // ============================================================
  isRunning(): boolean {
    return this.running;
  }

  getStats(): {
    running: boolean;
    scannerStats: any;
    candidates: number;
  } {
    return {
      running: this.running,
      scannerStats: marketScanner.getStats(),
      candidates: marketScanner.getCandidates().length,
    };
  }
}

export const autopilotOrchestrator = new AutopilotOrchestrator();
