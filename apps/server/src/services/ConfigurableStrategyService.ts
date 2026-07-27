/**
 * ConfigurableStrategyService
 * 
 * 基于 strategies.ts 配置的信号生成服务
 * - BTC: 使用 30 个因子组合策略 (3个月+1个月验证)
 * - ETH: 使用 46 个因子组合策略
 * - 支持通过 API 动态开关策略
 * - 根据当前时段和行情匹配策略
 * 
 * 实时触发机制:
 * - 指标基于持仓周期的K线计算 (10m/30m)
 * - 但用实时价格(每秒)检测是否满足策略条件
 * 
 * 重要: 使用统一的 StrategyEngine 确保与智能挖掘/深度模拟一致
 */

import { RSI, BollingerBands, EMA, ATR, MACD } from 'technicalindicators';
import type { Timeframe } from '../config/index.js';
import type { Candle, Signal, SignalDecisionContext, SignalFactorSnapshot, SignalType } from '../types/index.js';
import type { MarketRegime } from '../config/strategy.js';
import { strategyManager, btcFactorStrategyManager, ethStrategyManager, type StrategyConfig } from '../config/strategies.js';
import { type BtcStrategyConfig as BtcFactorStrategy } from '../config/btc-strategies.js';
import { log } from '../utils/logger.js';
import { getMarketService } from './MarketService.js';
import { strategyEngine, type StrategyContext, type Candle as EngineCandle } from './StrategyEngine.js';

type Session = 'asia' | 'europe' | 'us' | 'late';
type StructuredFactorRef = { id: string; value: number };
type RuntimeStrategy = StrategyConfig & {
  factors?: string[];
  structuredFactors?: StructuredFactorRef[];
};

// 持仓周期类型 - 支持 3分钟/5分钟/10分钟/30分钟
export type HoldingPeriod = '3m' | '5m' | '10m' | '15m' | '30m';

interface MarketContext {
  price: number;       // 实时价格
  rsi: number;
  mom3: number;        // 3根K线动量 (%)
  mom5: number;        // 5根K线动量 (%)
  mom10: number;       // 10根K线动量 (%)
  mom20: number;       // 20根K线动量 (%)
  bbUpper: number | null;
  bbLower: number | null;
  bbWidth: number;     // BB宽度 (%)
  ema20: number | null;
  priceVsEma20: number; // 价格相对 EMA20 偏离 (%)
  atrSpike: boolean;
  volRatio: number;
  volSpike: boolean;   // 成交量放大
  doji: boolean;
  hammer: boolean;     // 锤子线
  macdHist: number;    // MACD 柱状图
  macdHistUp: boolean; // MACD 柱上升
  session: Session;
  regime: MarketRegime;
  trend: 'up' | 'down' | 'sideways'; // EMA 趋势
  currentKline?: Candle; // 当前K线 (用于doji等形态计算)
  lastClosedKline?: Candle; // 前一根已完成K线 (用于插针因子 - 与回测一致)
}

/**
 * 因子检查函数 - 使用统一的逻辑与 StrategyEngine 保持一致
 * 
 * 重要: 这些因子的阈值必须与 StrategyEngine 中的定义一致!
 * - VOL_SHRINK: 0.5 (与 StrategyEngine 一致)
 * - RSI 超买: 70, RSI 超卖: 30
 * - 插针倍数: 2.0 (默认)
 */
const FACTOR_CHECKS: Record<string, (ctx: MarketContext) => boolean> = {
  // 做多因子
  rsi_oversold: (ctx) => ctx.rsi < 30,  // 与 StrategyEngine RSI_OVERSOLD 一致
  rsi_recovering: (ctx) => ctx.rsi >= 30 && ctx.rsi < 40,
  bb_below_lower: (ctx) => ctx.bbLower !== null && ctx.price < ctx.bbLower,  // 与 BB_LOWER 一致
  bb_touch_lower: (ctx) => ctx.bbLower !== null && ctx.price <= ctx.bbLower * 1.002,
  bb_squeeze: (ctx) => ctx.bbWidth < 2,  // 与 BB_SQUEEZE 一致
  mom5_neg: (ctx) => ctx.mom5 < -0.3,
  mom5_deep_neg: (ctx) => ctx.mom5 < -0.5,  // 与 MOM_DUMP 一致
  mom10_neg: (ctx) => ctx.mom10 < -0.5,
  mom10_deep_neg: (ctx) => ctx.mom10 < -1,
  below_ema20: (ctx) => ctx.ema20 !== null && ctx.price < ctx.ema20,  // 与 EMA_BELOW 一致
  deep_below_ema20: (ctx) => ctx.priceVsEma20 < -0.5,
  low_vol: (ctx) => ctx.volRatio < 0.5,  // 与 VOL_SHRINK 一致 (从 0.6 改为 0.5)
  vol_spike_down: (ctx) => ctx.volSpike && ctx.mom5 < -0.3,
  doji: (ctx) => ctx.doji,  // 与 DOJI 一致 (bodyRatio < 0.1)
  hammer: (ctx) => ctx.hammer,
  macd_hist_up: (ctx) => ctx.macdHist < 0 && ctx.macdHistUp,
  downtrend: (ctx) => ctx.trend === 'down',
  
  // 做空因子
  rsi_overbought: (ctx) => ctx.rsi > 70,  // 与 StrategyEngine RSI_OVERBOUGHT 一致
  rsi_high: (ctx) => ctx.rsi >= 65 && ctx.rsi < 70,
  bb_above_upper: (ctx) => ctx.bbUpper !== null && ctx.price > ctx.bbUpper,  // 与 BB_UPPER 一致
  bb_touch_upper: (ctx) => ctx.bbUpper !== null && ctx.price >= ctx.bbUpper * 0.998,
  mom5_pos: (ctx) => ctx.mom5 > 0.3,
  mom5_strong_pos: (ctx) => ctx.mom5 > 0.5,  // 与 MOM_PUMP 一致
  mom10_pos: (ctx) => ctx.mom10 > 0.5,
  mom10_strong_pos: (ctx) => ctx.mom10 > 1,
  above_ema20: (ctx) => ctx.ema20 !== null && ctx.price > ctx.ema20,  // 与 EMA_ABOVE 一致
  deep_above_ema20: (ctx) => ctx.priceVsEma20 > 0.5,
  vol_spike_up: (ctx) => ctx.volSpike && ctx.mom5 > 0.3,
  uptrend: (ctx) => ctx.trend === 'up',
  
  // 共用因子 - 趋势
  sideways_trend: (ctx) => ctx.trend === 'sideways',
  
  // 共用因子 - 时段 (与 StrategyEngine 一致)
  late_session: (ctx) => ctx.session === 'late',
  asia_session: (ctx) => ctx.session === 'asia',
  europe_session: (ctx) => ctx.session === 'europe',
  us_session: (ctx) => ctx.session === 'us',
  
  // 共用因子 - 行情 (v4.0 简化为3种)
  bullish_regime: (ctx) => ctx.regime === 'BULLISH',
  bearish_regime: (ctx) => ctx.regime === 'BEARISH',
  sideways: (ctx) => ctx.regime === 'SIDEWAYS',
  // v4.0: 兼容旧名称 (全部映射到震荡)
  volatile: (ctx) => ctx.regime === 'SIDEWAYS',  // v4.0: 不再区分高波动
  strong_trend: (ctx) => ctx.regime === 'BULLISH',
  trend_build: (ctx) => ctx.regime === 'SIDEWAYS',
  quiet: (ctx) => ctx.regime === 'SIDEWAYS',
  range: (ctx) => ctx.regime === 'SIDEWAYS',
  choppy: (ctx) => ctx.regime === 'SIDEWAYS',
  exhaustion: (ctx) => ctx.regime === 'SIDEWAYS',
  weak_trend: (ctx) => ctx.regime === 'SIDEWAYS',
  squeeze: (ctx) => ctx.regime === 'SIDEWAYS',
  choppy_high_vol: (ctx) => ctx.regime === 'SIDEWAYS',
  volatility_spike: (ctx) => ctx.regime === 'SIDEWAYS',
  
  // === 新增: 与 StrategyEngine 因子库对齐的因子 ===
  // 插针因子 (与 PIN_SHORT/PIN_LONG 一致, 默认 2.0 倍)
  // 重要: 使用前一根已完成K线 (lastClosedKline) 而不是当前K线，与回测逻辑一致
  pin_short: (ctx) => {
    const kline = ctx.lastClosedKline;  // 使用前一根已完成K线
    if (!kline) return false;
    // 上影线 > 实体 * 2 倍，且收盘在下半部
    const body = Math.abs(kline.close - kline.open);
    const upperWick = kline.high - Math.max(kline.close, kline.open);
    if (body === 0) return false;
    return upperWick > body * 2.0 && kline.close < (kline.high + kline.low) / 2;
  },
  pin_long: (ctx) => {
    const kline = ctx.lastClosedKline;  // 使用前一根已完成K线
    if (!kline) return false;
    // 下影线 > 实体 * 2 倍，且收盘在上半部
    const body = Math.abs(kline.close - kline.open);
    const lowerWick = Math.min(kline.close, kline.open) - kline.low;
    if (body === 0) return false;
    return lowerWick > body * 2.0 && kline.close > (kline.high + kline.low) / 2;
  },
};


/**
 * 获取当前筛选设置
 */
function getFilterSettings(): { enableRegimeFilter: boolean; enableSessionFilter: boolean } {
  return (global as any).filterSettings || {
    enableRegimeFilter: true,
    enableSessionFilter: true,
  };
}

/**
 * 可配置策略服务 - 支持实时价格触发
 */
export class ConfigurableStrategyService {
  private static lastEthLogTime: number = 0;
  private static lastBtcLogTime: number = 0;
  
  // 信号匹配日志冷却 (全局，不区分策略)
  private static lastBtcSignalLogTime: number = 0;
  private static lastEthSignalLogTime: number = 0;
  private static SIGNAL_LOG_COOLDOWN_MS = 10000; // 10秒内不重复打印匹配日志

  private static closedBarInput(symbolMarketService: {
    getPriceBuffer: (tf: Timeframe) => Candle[];
    getCurrentKline: (tf: Timeframe) => Candle | null;
  }): {
    bars: Candle[];
    currentKline: Candle | null;
    lastClosedBar: Candle | null;
    provenance: NonNullable<SignalDecisionContext['closedBarProvenance']>;
  } {
    const rawBars = symbolMarketService.getPriceBuffer('1m' as Timeframe) || [];
    const currentKline = symbolMarketService.getCurrentKline('1m' as Timeframe);
    let bars = rawBars;
    let ignoredFormingBarTime: number | null = null;

    const lastRaw = rawBars[rawBars.length - 1];
    if (lastRaw && currentKline && lastRaw.time === currentKline.time) {
      const closeTimeMs = (lastRaw.time + 60) * 1000;
      if (Date.now() < closeTimeMs) {
        bars = rawBars.slice(0, -1);
        ignoredFormingBarTime = lastRaw.time * 1000;
      }
    }

    const lastClosedBar = bars.length > 0 ? bars[bars.length - 1] : null;
    return {
      bars,
      currentKline,
      lastClosedBar,
      provenance: {
        sourceTimeframe: '1m',
        usedClosedBarTime: lastClosedBar ? lastClosedBar.time * 1000 : 0,
        usedClosedBarIndex: Math.max(0, bars.length - 1),
        closedBarsAvailable: bars.length,
        ignoredFormingBarTime,
      },
    };
  }
  
  /**
   * 实时分析 - 基于实时价格检测策略
   * 
   * @param params.realtimePrice - 实时价格 (每秒推送)
   * @param params.holdingPeriod - 持仓周期 (10m 或 30m)
   * @param params.regime - 当前市场趋势
   * @param params.symbol - 交易对
   */
  static analyzeRealtime(params: {
    symbol: string;
    realtimePrice: number;
    holdingPeriod: HoldingPeriod;
    regime: MarketRegime;
  }): Signal | null {
    const { symbol, realtimePrice, holdingPeriod, regime } = params;
    
    // ETH 使用独立的因子组合策略
    if (symbol === 'ETHUSDT') {
      return this.analyzeEthRealtime(params);
    }
    
    // BTC 使用因子组合策略
    return this.analyzeBtcRealtime(params);
  }
  
  /**
   * BTC 策略分析 - 因子组合匹配 (30 个验证策略)
   * 重要: 使用 1分钟K线，与回测一致
   * 支持 5m/10m/30m 持仓周期
   */
  private static analyzeBtcRealtime(params: {
    symbol: string;
    realtimePrice: number;
    holdingPeriod: HoldingPeriod;
    regime: MarketRegime;
  }): Signal | null {
    const { symbol, realtimePrice, holdingPeriod, regime } = params;
    
    const symbolMarketService = getMarketService(symbol);
    
    // 改用 1分钟已收盘K线，与回测/挖掘一致
    const closedInput = this.closedBarInput(symbolMarketService);
    const buffer: Candle[] = closedInput.bars;
    if (!buffer || buffer.length < 50) return null;  // 需要足够的K线计算指标
    
    const closes = buffer.map(c => c.close);
    if (closes.length < 50) return null;
    
    const lastClosedKline = closedInput.lastClosedBar;
    if (!lastClosedKline) return null;
    
    // 构建市场上下文 (包含 MACD)
    const ctx = this.buildBtcContextRealtime(buffer, closes, lastClosedKline.close, lastClosedKline, lastClosedKline, regime);
    if (!ctx) return null;
    let factorSnapshot: SignalFactorSnapshot = {
      sourceTimeframe: '1m',
      candleTime: closedInput.provenance.usedClosedBarTime,
      rsi: Number.isFinite(ctx.rsi) ? ctx.rsi : null,
    };
    let decisionContext: SignalDecisionContext = {
      timeframe: '1m',
      rsi: factorSnapshot.rsi,
      closedBarProvenance: closedInput.provenance,
    };

    // 每60秒输出一次 BTC 市场状态日志
    const now = Date.now();
    if (!this.lastBtcLogTime || now - this.lastBtcLogTime > 60000) {
      this.lastBtcLogTime = now;
      // 检查关键因子状态
      const bbAbove = ctx.bbUpper !== null && realtimePrice > ctx.bbUpper;
      const bbBelow = ctx.bbLower !== null && realtimePrice < ctx.bbLower;
      log.info(
        `📊 [BTC] Market | ` +
        `Session: ${ctx.session} | Regime: ${regime} | ` +
        `Price: $${realtimePrice.toFixed(2)} | RSI: ${ctx.rsi.toFixed(1)} | ` +
        `BB: ${ctx.bbLower?.toFixed(2) || 'N/A'} - ${ctx.bbUpper?.toFixed(2) || 'N/A'} | ` +
        `Mom5: ${(ctx.mom5).toFixed(2)}% | Trend: ${ctx.trend} | ` +
        `Doji: ${ctx.doji} | VolSpike: ${ctx.volSpike} | BB上: ${bbAbove} | BB下: ${bbBelow}`
      );
    }

    // 获取启用的 BTC 因子策略 (从管理器获取)
    const enabledFactorStrategies = btcFactorStrategyManager.getEnabledFactorStrategies();
    // 获取所有启用的 BTC 策略 (包括 DeepSim 策略)
    const allEnabledStrategies = btcFactorStrategyManager.getEnabledStrategies();
    
    // 如果两者都为空，返回 null
    if (enabledFactorStrategies.length === 0 && allEnabledStrategies.length === 0) return null;

    const matchedStrategies: { strategy: BtcFactorStrategy | RuntimeStrategy; score: number }[] = [];

    // 获取筛选设置
    const filterSettings = getFilterSettings();
    
    // === 方案1: 使用 factors 数组的策略 ===
    for (const strategy of enabledFactorStrategies) {
      // 检查持仓周期过滤 - 5m策略只触发5m信号，10m策略只触发10m信号
      const strategyHoldingPeriod = (strategy as any).holdingPeriod || '10m';
      if (strategyHoldingPeriod !== holdingPeriod) continue;
      
      // 检查时段过滤 (如果策略有 sessions 字段) - 可被开关控制
      if (filterSettings.enableSessionFilter) {
        const strategySessions = (strategy as any).sessions;
        if (strategySessions && Array.isArray(strategySessions) && strategySessions.length > 0) {
          if (!strategySessions.includes(ctx.session)) continue;
        }
      }
      
      // 检查行情过滤 - 以策略定义的 regimes 为准 - 可被开关控制
      if (filterSettings.enableRegimeFilter) {
        const strategyRegimes = (strategy as any).regimes;
        if (strategyRegimes && Array.isArray(strategyRegimes) && strategyRegimes.length > 0) {
          if (!strategyRegimes.includes(regime)) continue;
        }
      }
      
      // 检查所有因子
      let allFactorsMatch = true;
      for (const factor of strategy.factors) {
        const checkFn = FACTOR_CHECKS[factor];
        if (!checkFn || !checkFn(ctx)) {
          allFactorsMatch = false;
          break;
        }
      }
      
      if (allFactorsMatch) {
        // 使用历史胜率作为分数
        matchedStrategies.push({ strategy, score: strategy.historicalWinRate });
      }
    }

    // === 方案2: 使用 structuredFactors 或 StrategyEngine 解析策略名称 ===
    // 处理没有老式 factors 数组的策略
    const deepSimStrategies = allEnabledStrategies.filter((s: any) => {
      const factors = (s as any).factors;
      return !factors || (Array.isArray(factors) && factors.length === 0);
    });
    
    if (deepSimStrategies.length > 0) {
      // 构建 StrategyEngine 的 Context
      const engineCandles: EngineCandle[] = buffer.map(c => ({
        time: c.time * 1000, // StrategyEngine 使用毫秒
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        // v3 流字段透传 (丢掉的话 FLOW 因子永远不触发)
        takerBuy: (c as any).takerBuy,
        tradeCount: (c as any).tradeCount,
      }));
      const engineCtx = strategyEngine.buildContext(engineCandles);
      // v4 跨资产: 挂对手币序列 (不可用则 CROSS 因子不触发)
      try {
        const xSymbol = symbol === 'ETHUSDT' ? 'BTCUSDT' : 'ETHUSDT';
        const xBars = this.closedBarInput(getMarketService(xSymbol)).bars
          .map((c) => ({ time: c.time, close: c.close }));
        if (xBars.length > 0) strategyEngine.attachCrossContext(engineCtx, xBars);
      } catch { /* 对手币行情服务未就绪 */ }
      const factorLib = strategyEngine.getFactorLibrary(engineCtx);
      const lastIdx = engineCandles.length - 1;
      const engineRsi = engineCtx.indicators['rsi'][lastIdx];
      factorSnapshot = {
        sourceTimeframe: '1m',
        candleTime: engineCandles[lastIdx].time,
        rsi: Number.isFinite(engineRsi) ? engineRsi : null,
      };
      decisionContext = {
        timeframe: '1m',
        rsi: factorSnapshot.rsi,
        closedBarProvenance: closedInput.provenance,
      };
      
      // 所有 mining/StrategyEngine 因子均只评估最后一根已收盘 K 线。
      const closedIdx = engineCandles.length - 1;
      
      // 🔧 企稳/反转确认因子 - 这些因子需要比较前后K线变化，必须等K线收盘确认
      // 实时触发时应使用 prevIdx (前一根已完成K线) 而不是 lastIdx
      const CONFIRMATION_FACTORS = [
        'RSI_OVERSOLD_STABLE', 'RSI_OVERBOUGHT_STABLE',
        'RSI_REVERSAL_UP', 'RSI_REVERSAL_DOWN',
        'BB_LOWER_STABLE', 'BB_UPPER_STABLE',
        'BB_LOWER_REVERSAL', 'BB_UPPER_REVERSAL',
        'CCI_OVERSOLD_STABLE', 'CCI_OVERBOUGHT_STABLE',
        'CCI_REVERSAL_UP', 'CCI_REVERSAL_DOWN',
        'ZSCORE_LOW_STABLE', 'ZSCORE_HIGH_STABLE',
        'ZSCORE_REVERSAL_UP', 'ZSCORE_REVERSAL_DOWN',
        'STOCH_OVERSOLD_STABLE', 'STOCH_OVERBOUGHT_STABLE',
        'MOM_DUMP_SLOWING', 'MOM_PUMP_SLOWING',
        'MACD_BULL_DIV', 'MACD_BEAR_DIV',
        'OBV_BULL_DIV', 'OBV_BEAR_DIV',
      ];
      
      for (const strategy of deepSimStrategies) {
        // 检查持仓周期过滤 - 5m策略只触发5m信号，10m策略只触发10m信号
        const strategyHoldingPeriod = (strategy as any).holdingPeriod || '10m';
        if (strategyHoldingPeriod !== holdingPeriod) continue;
        
        // 检查时段过滤 - 可被开关控制
        if (filterSettings.enableSessionFilter) {
          const strategySessions = (strategy as any).sessions;
          if (strategySessions && Array.isArray(strategySessions) && strategySessions.length > 0) {
            if (!strategySessions.includes(ctx.session)) continue;
          }
        }
        
        // 检查行情过滤 - 以策略定义的 regimes 为准 - 可被开关控制
        if (filterSettings.enableRegimeFilter) {
          const strategyRegimes = (strategy as any).regimes;
          if (strategyRegimes && Array.isArray(strategyRegimes) && strategyRegimes.length > 0) {
            if (!strategyRegimes.includes(regime)) {
              continue;
            }
          }
        }
        
        // v6.0: 支持三种模式
        // 模式1: primaryFactor + commonFilters (AND) + alternativeFilters (OR)
        // 模式2: primaryFactor + alternativeFilters (OR 逻辑)
        // 模式3: structuredFactors (AND 逻辑, 向后兼容)
        const primaryFactor = (strategy as any).primaryFactor as { id: string; value: number } | undefined;
        const commonFilters = (strategy as any).commonFilters as Array<{ id: string; value: number }> | undefined;
        const alternativeFilters = (strategy as any).alternativeFilters as Array<{ id: string; value: number }[]> | undefined;
        const structuredFactors = (strategy as any).structuredFactors as Array<{ id: string; value: number }> | undefined;
        
        let signalResult = 0;
        let direction = 0;
        
        // 模式1/2: 主因子 + 交集因子(AND) + 可选因子(OR)
        if (primaryFactor) {
          // 检查主因子 (必须满足)
          const primaryDef = factorLib[primaryFactor.id];
          if (!primaryDef) continue;
          
          const primaryRes = primaryDef.logic(closedIdx, engineCtx, primaryFactor.value);
          if (primaryRes === 0) continue;
          if (primaryRes === 1 || primaryRes === -1) direction = primaryRes;
          
          // 检查交集因子 (必须全部满足)
          let commonMatch = true;
          if (commonFilters && commonFilters.length > 0) {
            for (const cf of commonFilters) {
              const cfDef = factorLib[cf.id];
              if (!cfDef) {
                commonMatch = false;
                break;
              }
              const cfRes = cfDef.logic(closedIdx, engineCtx, cf.value);
              if (cfRes === 0) {
                commonMatch = false;
                break;
              }
            }
          }
          if (!commonMatch) continue;
          
          // 检查可选辅助因子 (OR 逻辑 - 满足任意一组即可)
          let anyFilterGroupMatch = true; // 默认通过 (如果没有可选因子)
          if (alternativeFilters && alternativeFilters.length > 0) {
            anyFilterGroupMatch = false;
            for (const filterGroup of alternativeFilters) {
              let groupMatch = true;
              for (const sf of filterGroup) {
                const filterDef = factorLib[sf.id];
                if (!filterDef) {
                  groupMatch = false;
                  break;
                }
                const filterRes = filterDef.logic(closedIdx, engineCtx, sf.value);
                if (filterRes === 0) {
                  groupMatch = false;
                  break;
                }
              }
              if (groupMatch) {
                anyFilterGroupMatch = true;
                break;
              }
            }
          }
          
          if (anyFilterGroupMatch && direction !== 0) {
            signalResult = direction;
          }
        }
        // 模式3: 结构化因子 (AND 逻辑, 向后兼容)
        else if (structuredFactors && structuredFactors.length > 0) {
          let allMatch = true;
          
          for (const sf of structuredFactors) {
            const factorDef = factorLib[sf.id];
            if (!factorDef) {
              allMatch = false;
              break;
            }
            const res = factorDef.logic(closedIdx, engineCtx, sf.value);
            if (res === 0) {
              allMatch = false;
              break;
            }
            if (res === 1 || res === -1) direction = res;
          }
          
          if (allMatch && direction !== 0) {
            signalResult = direction;
          }
        } else {
          continue;
        }
        
        // signalResult: 1 = 做多, -1 = 做空, 0 = 无信号
        if (signalResult !== 0) {
          // 检查方向是否匹配
          const expectedDirection = signalResult > 0 ? 'long' : 'short';
          if (strategy.direction === expectedDirection) {
            const factorRefs = structuredFactors ?? [
              ...(primaryFactor ? [primaryFactor] : []),
              ...(commonFilters ?? []),
              ...((alternativeFilters ?? [])[0] ?? []),
            ];
            const matchedFactors = factorRefs.map(sf => `${sf.id}(${sf.value})`);
            // 输出详细触发日志 (包含当前K线状态)
            const lastCandle = buffer[buffer.length - 1];
            const bbLower = engineCtx.indicators['bb_lower'][lastIdx];
            const bbUpper = engineCtx.indicators['bb_upper'][lastIdx];
            const avgVol = engineCtx.volumes.slice(lastIdx - 20, lastIdx).reduce((a, b) => a + b, 0) / 20;
            const volRatio = engineCtx.volumes[lastIdx] / avgVol;
            log.info(
              `🔍 [BTC StructuredFactors] Trigger Debug | ` +
              `[${strategy.id}] | Factors: ${matchedFactors.join('+')} | ` +
              `Price: ${realtimePrice.toFixed(2)} | Close: ${lastCandle?.close.toFixed(2)} | ` +
              `RSI: ${Number.isFinite(engineRsi) ? engineRsi.toFixed(2) : 'N/A'} | ` +
              `BB: ${bbLower?.toFixed(2)} - ${bbUpper?.toFixed(2)} | VolRatio: ${volRatio.toFixed(2)} | ` +
              `KlineTime: ${lastCandle ? new Date(lastCandle.time * 1000).toISOString() : 'N/A'}`
            );
            
            matchedStrategies.push({
              strategy: {
                ...strategy,
                factors: matchedFactors,
              } as RuntimeStrategy,
              score: strategy.historicalWinRate,
            });
          }
        }
      }
    }

    if (matchedStrategies.length === 0) return null;

    // 选择最高胜率的策略
    matchedStrategies.sort((a, b) => b.score - a.score);
    const best = matchedStrategies[0];

    const isStrong = best.strategy.historicalWinRate >= 70;
    const signalType: SignalType = best.strategy.direction === 'long'
      ? (isStrong ? 'STRONG_CALL' : 'CALL')
      : (isStrong ? 'STRONG_PUT' : 'PUT');
    const bestFactors = (best.strategy as RuntimeStrategy).factors || [];

    // 信号匹配日志冷却: 10秒内不重复打印
    const signalNow = Date.now();
    if (signalNow - this.lastBtcSignalLogTime >= this.SIGNAL_LOG_COOLDOWN_MS) {
      this.lastBtcSignalLogTime = signalNow;
      log.info(
        `🎯 [BTC 1m] Factor Combo Matched | ` +
        `[${best.strategy.id}] ${best.strategy.name} | ` +
        `${signalType} @ $${realtimePrice.toFixed(1)} | ` +
        `WinRate: ${best.strategy.historicalWinRate}% (${best.strategy.historicalTrades} trades) | ` +
        `Session: ${ctx.session} | Regime: ${regime} | Factors: ${bestFactors.join('+')}`
      );
    }

    return {
      type: signalType,
      price: realtimePrice,
      time: Date.now(),
      reasons: [
        `[${best.strategy.id}] ${best.strategy.name}`,
        `Factors: ${bestFactors.join(' + ')}`,
        `Session=${ctx.session}`,
        `WinRate=${best.strategy.historicalWinRate}%`,
        `Trades=${best.strategy.historicalTrades}`,
      ],
      confidence: Math.min(0.5 + (best.strategy.historicalWinRate - 55) / 50, 0.95),
      symbol,
      timeframe: holdingPeriod,
      session: ctx.session,
      strategyId: best.strategy.id,
      strategyName: best.strategy.name,
      regime: regime,
      factorSnapshot,
      decisionContext,
    };
  }
  
  /**
   * ETH 策略分析 - 因子组合匹配
   * 重要: 使用 1分钟K线，与回测一致
   * 支持 5m/10m/30m 持仓周期
   */
  private static analyzeEthRealtime(params: {
    symbol: string;
    realtimePrice: number;
    holdingPeriod: HoldingPeriod;
    regime: MarketRegime;
  }): Signal | null {
    const { symbol, realtimePrice, holdingPeriod, regime } = params;
    
    const symbolMarketService = getMarketService(symbol);
    
    // 改用 1分钟已收盘K线，与回测/挖掘一致
    const closedInput = this.closedBarInput(symbolMarketService);
    const buffer: Candle[] = closedInput.bars;
    if (!buffer || buffer.length < 50) {
      return null;
    }
    
    const closes = buffer.map(c => c.close);
    if (closes.length < 50) return null;
    
    const lastClosedKline = closedInput.lastClosedBar;
    if (!lastClosedKline) return null;
    
    // 构建扩展的市场上下文
    const ctx = this.buildEthContextRealtime(buffer, closes, lastClosedKline.close, lastClosedKline, lastClosedKline, regime);
    if (!ctx) return null;
    let factorSnapshot: SignalFactorSnapshot = {
      sourceTimeframe: '1m',
      candleTime: closedInput.provenance.usedClosedBarTime,
      rsi: Number.isFinite(ctx.rsi) ? ctx.rsi : null,
    };
    let decisionContext: SignalDecisionContext = {
      timeframe: '1m',
      rsi: factorSnapshot.rsi,
      closedBarProvenance: closedInput.provenance,
    };

    // 获取启用的 ETH 策略
    const enabledStrategies = ethStrategyManager.getEnabledStrategies() as RuntimeStrategy[];
    
    // 每60秒输出一次市场状态日志
    const now = Date.now();
    if (!this.lastEthLogTime || now - this.lastEthLogTime > 60000) {
      this.lastEthLogTime = now;
      log.info(
        `📊 [ETH] Market | ` +
        `Session: ${ctx.session} | Regime: ${regime} | ` +
        `Price: $${realtimePrice.toFixed(2)} | RSI: ${ctx.rsi.toFixed(1)} | ` +
        `BB: ${ctx.bbLower?.toFixed(2) || 'N/A'} - ${ctx.bbUpper?.toFixed(2) || 'N/A'} | ` +
        `Mom5: ${(ctx.mom5).toFixed(2)}% | Trend: ${ctx.trend} | ` +
        `EnabledStrategies: ${enabledStrategies.length}`
      );
    }

    const matchedStrategies: { strategy: RuntimeStrategy; score: number }[] = [];

    // 区分有 factors 和无 factors 的策略
    const factorStrategies = enabledStrategies.filter(
      (s): s is RuntimeStrategy & { factors: string[] } =>
        Array.isArray(s.factors) && s.factors.length > 0,
    );
    const deepSimStrategies = enabledStrategies.filter(
      s => !Array.isArray(s.factors) || s.factors.length === 0,
    );
    
    // 获取筛选设置
    const filterSettings = getFilterSettings();

    // === 方案 1: 使用 FACTOR_CHECKS 的策略 ===
    for (const strategy of factorStrategies) {
      // 检查持仓周期过滤 - 5m策略只触发5m信号，10m策略只触发10m信号
      if (strategy.holdingPeriod !== holdingPeriod) continue;
      
      // 检查时段 - 可被开关控制
      if (filterSettings.enableSessionFilter) {
        if (!strategy.sessions.includes(ctx.session)) continue;
      }
      
      // 检查行情过滤 - 以策略定义的 regimes 为准 - 可被开关控制
      if (filterSettings.enableRegimeFilter) {
        const strategyRegimes = (strategy as any).regimes;
        if (strategyRegimes && Array.isArray(strategyRegimes) && strategyRegimes.length > 0) {
          if (!strategyRegimes.includes(regime)) continue;
        }
      }

      // 检查所有因子
      let allFactorsMatch = true;
      for (const factor of strategy.factors) {
        const checkFn = FACTOR_CHECKS[factor];
        if (!checkFn || !checkFn(ctx)) {
          allFactorsMatch = false;
          break;
        }
      }
      
      if (allFactorsMatch) {
        matchedStrategies.push({ strategy, score: strategy.historicalWinRate });
      }
    }

    // === 方案 2: 必须使用 structuredFactors 精确匹配 ===
    if (deepSimStrategies.length > 0) {
      // 构建 StrategyEngine 的 Context
      const engineCandles: EngineCandle[] = buffer.map(c => ({
        time: c.time * 1000, // StrategyEngine 使用毫秒
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        // v3 流字段透传 (丢掉的话 FLOW 因子永远不触发)
        takerBuy: (c as any).takerBuy,
        tradeCount: (c as any).tradeCount,
      }));
      const engineCtx = strategyEngine.buildContext(engineCandles);
      // v4 跨资产: 挂对手币序列 (不可用则 CROSS 因子不触发)
      try {
        const xSymbol = symbol === 'ETHUSDT' ? 'BTCUSDT' : 'ETHUSDT';
        const xBars = this.closedBarInput(getMarketService(xSymbol)).bars
          .map((c) => ({ time: c.time, close: c.close }));
        if (xBars.length > 0) strategyEngine.attachCrossContext(engineCtx, xBars);
      } catch { /* 对手币行情服务未就绪 */ }
      const factorLib = strategyEngine.getFactorLibrary(engineCtx);
      const lastIdx = engineCandles.length - 1;
      const engineRsi = engineCtx.indicators['rsi'][lastIdx];
      factorSnapshot = {
        sourceTimeframe: '1m',
        candleTime: engineCandles[lastIdx].time,
        rsi: Number.isFinite(engineRsi) ? engineRsi : null,
      };
      decisionContext = {
        timeframe: '1m',
        rsi: factorSnapshot.rsi,
        closedBarProvenance: closedInput.provenance,
      };
      
      // 所有 mining/StrategyEngine 因子均只评估最后一根已收盘 K 线。
      const closedIdx = engineCandles.length - 1;
      
      for (const strategy of deepSimStrategies) {
        // 检查持仓周期过滤 - 5m策略只触发5m信号，10m策略只触发10m信号
        if (strategy.holdingPeriod !== holdingPeriod) continue;
        
        // 检查时段 - 可被开关控制
        if (filterSettings.enableSessionFilter) {
          if (!strategy.sessions.includes(ctx.session)) continue;
        }
        
        // 检查行情过滤 - 可被开关控制
        if (filterSettings.enableRegimeFilter) {
          const strategyRegimes = (strategy as any).regimes;
          if (strategyRegimes && Array.isArray(strategyRegimes) && strategyRegimes.length > 0) {
            if (!strategyRegimes.includes(regime)) {
              continue;
            }
          }
        }
        
        // 必须使用 structuredFactors (精确参数)
        const structuredFactors = (strategy as any).structuredFactors as Array<{ id: string; value: number }> | undefined;
        
        // 没有结构化因子的策略跳过
        if (!structuredFactors || structuredFactors.length === 0) {
          continue;
        }
        
        let signalResult = 0;
        let direction = 0;
        let allMatch = true;
        
        for (const sf of structuredFactors) {
          const factorDef = factorLib[sf.id];
          if (!factorDef) {
            allMatch = false;
            break;
          }
          const res = factorDef.logic(closedIdx, engineCtx, sf.value);
          if (res === 0) {
            allMatch = false;
            break;
          }
          if (res === 1 || res === -1) direction = res;
          // res === 2 表示过滤因子通过，继续
        }
        
        if (allMatch && direction !== 0) {
          signalResult = direction;
        }
        
        // signalResult: 1 = 做多, -1 = 做空, 0 = 无信号
        if (signalResult !== 0) {
          const expectedDirection = signalResult > 0 ? 'long' : 'short';
          if (strategy.direction === expectedDirection) {
            const matchedFactors = structuredFactors.map(sf => `${sf.id}(${sf.value})`);
            matchedStrategies.push({
              strategy: {
                ...strategy,
                factors: matchedFactors,
              },
              score: strategy.historicalWinRate,
            });
          }
        }
      }
    }

    if (matchedStrategies.length === 0) return null;

    // 选择最高胜率的策略
    matchedStrategies.sort((a, b) => b.score - a.score);
    const best = matchedStrategies[0];

    const isStrong = best.strategy.historicalWinRate >= 70;
    const signalType: SignalType = best.strategy.direction === 'long'
      ? (isStrong ? 'STRONG_CALL' : 'CALL')
      : (isStrong ? 'STRONG_PUT' : 'PUT');
    const ethBestFactors = best.strategy.factors || [];

    // 信号匹配日志冷却: 10秒内不重复打印
    const logNow = Date.now();
    if (logNow - this.lastEthSignalLogTime >= this.SIGNAL_LOG_COOLDOWN_MS) {
      this.lastEthSignalLogTime = logNow;
      log.info(
        `🎯 [ETH 1m] Factor Combo Matched | ` +
        `[${best.strategy.id}] ${best.strategy.name} | ` +
        `${signalType} @ $${realtimePrice.toFixed(1)} | ` +
        `WinRate: ${best.strategy.historicalWinRate}% | ` +
        `Session: ${ctx.session} | Factors: ${ethBestFactors.join('+')}`
      );
    }

    return {
      type: signalType,
      price: realtimePrice,
      time: Date.now(),
      reasons: [
        `[${best.strategy.id}] ${best.strategy.name}`,
        best.strategy.description,
        `Factors: ${ethBestFactors.join(' + ')}`,
        `Session=${ctx.session}`,
        `WinRate=${best.strategy.historicalWinRate}%`,
      ],
      confidence: Math.min(0.5 + (best.strategy.historicalWinRate - 55) / 50, 0.95),
      symbol,
      timeframe: holdingPeriod,
      session: ctx.session,
      strategyId: best.strategy.id,
      strategyName: best.strategy.name,
      regime: regime,
      factorSnapshot,
      decisionContext,
    };
  }

  /**
   * 检查策略条件是否满足
   */
  private static checkConditions(strategy: StrategyConfig, ctx: MarketContext): boolean {
    const { conditions } = strategy;

    // RSI 条件
    if (conditions.rsiMin !== undefined && ctx.rsi < conditions.rsiMin) return false;
    if (conditions.rsiMax !== undefined && ctx.rsi > conditions.rsiMax) return false;

    // 动量条件
    const momValue = this.getMomentum(ctx, conditions.momPeriod || 5);
    if (conditions.momMin !== undefined && momValue < conditions.momMin) return false;
    if (conditions.momMax !== undefined && momValue > conditions.momMax) return false;

    // 布林带位置
    if (conditions.bbPosition === 'above_upper') {
      if (ctx.bbUpper === null || ctx.price <= ctx.bbUpper) return false;
    } else if (conditions.bbPosition === 'below_lower') {
      if (ctx.bbLower === null || ctx.price >= ctx.bbLower) return false;
    }

    // 布林带宽度
    if (conditions.bbWidthMax !== undefined && ctx.bbWidth > conditions.bbWidthMax) return false;

    // 成交量比率
    if (conditions.volumeRatioMin !== undefined && ctx.volRatio < conditions.volumeRatioMin) return false;
    if (conditions.volumeRatioMax !== undefined && ctx.volRatio > conditions.volumeRatioMax) return false;

    // ATR 放大
    if (conditions.atrSpike === true && !ctx.atrSpike) return false;

    // Doji 形态
    if (conditions.doji === true && !ctx.doji) return false;

    // EMA 位置
    if (conditions.belowEma === true) {
      if (ctx.ema20 === null || ctx.price >= ctx.ema20) return false;
    }
    if (conditions.aboveEma === true) {
      if (ctx.ema20 === null || ctx.price <= ctx.ema20) return false;
    }

    return true;
  }

  /**
   * 获取指定周期的动量
   */
  private static getMomentum(ctx: MarketContext, period: number): number {
    switch (period) {
      case 3: return ctx.mom3;
      case 5: return ctx.mom5;
      case 10: return ctx.mom10;
      case 20: return ctx.mom20;
      default: return ctx.mom5;
    }
  }

  /**
   * 构建市场上下文
   */
  private static buildContext(
    buffer: Candle[],
    closes: number[],
    kline: Candle,
    regime: MarketRegime
  ): MarketContext | null {
    try {
      const highs = buffer.map(c => c.high);
      const lows = buffer.map(c => c.low);
      const volumes = buffer.map(c => c.volume);

      // RSI
      const rsiArr = RSI.calculate({ values: closes, period: 14 });
      const rsi = rsiArr.length ? rsiArr[rsiArr.length - 1] : 50;

      // Bollinger Bands
      const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
      const bb = bbArr.length ? bbArr[bbArr.length - 1] : null;
      const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;

      // EMA 20
      const emaArr = EMA.calculate({ values: closes, period: 20 });
      const ema20 = emaArr.length ? emaArr[emaArr.length - 1] : null;

      // ATR spike
      const atrArr = ATR.calculate({ high: highs, low: lows, close: buffer.map(c => c.close), period: 14 });
      const atr = atrArr.length >= 2 ? atrArr[atrArr.length - 1] : 0;
      const atrPrev = atrArr.length >= 2 ? atrArr[atrArr.length - 2] : atr;
      const atrSpike = atrPrev > 0 && atr > atrPrev * 1.3;

      // Volume ratio
      const recentVol = volumes.slice(-20);
      const avgVol = recentVol.slice(0, -1).reduce((s, v) => s + v, 0) / 19;
      const volRatio = avgVol > 0 ? recentVol[recentVol.length - 1] / avgVol : 1;

      // Doji 检测 (实体很小)
      const bodySize = Math.abs(kline.close - kline.open);
      const totalRange = kline.high - kline.low;
      const doji = totalRange > 0 && bodySize / totalRange < 0.1;

      // 动量计算
      const n = closes.length - 1;
      const price3 = n >= 3 ? closes[n - 3] : closes[n];
      const price5 = n >= 5 ? closes[n - 5] : closes[n];
      const price10 = n >= 10 ? closes[n - 10] : closes[n];
      const price20 = n >= 20 ? closes[n - 20] : closes[n];
      const mom3 = ((closes[n] - price3) / price3) * 100;
      const mom5 = ((closes[n] - price5) / price5) * 100;
      const mom10 = ((closes[n] - price10) / price10) * 100;
      const mom20 = ((closes[n] - price20) / price20) * 100;

      // 交易时段
      const hour = new Date(kline.time * 1000).getUTCHours();
      const session: Session = hour >= 14 && hour < 21 ? 'us'
        : hour >= 8 && hour < 14 ? 'europe'
        : hour >= 0 && hour < 8 ? 'asia'
        : 'late';

      const priceVsEma20 = ema20 ? ((kline.close - ema20) / ema20) * 100 : 0;
      const volSpike = volRatio > 1.8;
      const upperWick = kline.high - Math.max(kline.close, kline.open);
      const lowerWick = Math.min(kline.close, kline.open) - kline.low;
      const hammer = lowerWick > bodySize * 2.5 && upperWick < bodySize * 0.3 && bodySize > 0;
      
      let trend: 'up' | 'down' | 'sideways' = 'sideways';
      const emaArr2 = EMA.calculate({ values: closes, period: 20 });
      if (emaArr2.length > 5) {
        const ema5ago = emaArr2[emaArr2.length - 6];
        const emaTrend = ((ema20! - ema5ago) / ema5ago) * 100;
        if (emaTrend > 0.2) trend = 'up';
        else if (emaTrend < -0.2) trend = 'down';
      }

      return {
        price: kline.close,
        rsi,
        mom3, mom5, mom10, mom20,
        bbUpper: bb?.upper ?? null,
        bbLower: bb?.lower ?? null,
        bbWidth,
        ema20,
        priceVsEma20,
        atrSpike,
        volRatio,
        volSpike,
        doji,
        hammer,
        macdHist: 0,
        macdHistUp: false,
        session,
        regime,
        trend,
        currentKline: kline,  // 用于插针因子
      };
    } catch (e) {
      log.error('Failed to build market context', e instanceof Error ? e : undefined);
      return null;
    }
  }

  /**
   * 构建市场上下文 - 使用实时价格 (BTC)
   */
  private static buildContextRealtime(
    buffer: Candle[],
    closes: number[],
    realtimePrice: number,
    currentKline: Candle,
    regime: MarketRegime
  ): MarketContext | null {
    try {
      const highs = buffer.map(c => c.high);
      const lows = buffer.map(c => c.low);
      const volumes = buffer.map(c => c.volume);

      const rsiArr = RSI.calculate({ values: closes, period: 14 });
      const rsi = rsiArr.length ? rsiArr[rsiArr.length - 1] : 50;

      const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
      const bb = bbArr.length ? bbArr[bbArr.length - 1] : null;
      const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;

      const emaArr = EMA.calculate({ values: closes, period: 20 });
      const ema20 = emaArr.length ? emaArr[emaArr.length - 1] : null;
      const priceVsEma20 = ema20 ? ((realtimePrice - ema20) / ema20) * 100 : 0;

      const atrArr = ATR.calculate({ high: highs, low: lows, close: buffer.map(c => c.close), period: 14 });
      const atr = atrArr.length >= 2 ? atrArr[atrArr.length - 1] : 0;
      const atrPrev = atrArr.length >= 2 ? atrArr[atrArr.length - 2] : atr;
      const atrSpike = atrPrev > 0 && atr > atrPrev * 1.3;

      const recentVol = volumes.slice(-20);
      const avgVol = recentVol.slice(0, -1).reduce((s, v) => s + v, 0) / 19;
      const volRatio = avgVol > 0 ? recentVol[recentVol.length - 1] / avgVol : 1;
      const volSpike = volRatio > 1.8;

      const bodySize = Math.abs(currentKline.close - currentKline.open);
      const totalRange = currentKline.high - currentKline.low;
      const upperWick = currentKline.high - Math.max(currentKline.close, currentKline.open);
      const lowerWick = Math.min(currentKline.close, currentKline.open) - currentKline.low;
      const doji = totalRange > 0 && bodySize / totalRange < 0.1;
      const hammer = lowerWick > bodySize * 2.5 && upperWick < bodySize * 0.3 && bodySize > 0;

      const n = closes.length - 1;
      const price3 = n >= 3 ? closes[n - 3] : closes[n];
      const price5 = n >= 5 ? closes[n - 5] : closes[n];
      const price10 = n >= 10 ? closes[n - 10] : closes[n];
      const price20 = n >= 20 ? closes[n - 20] : closes[n];
      
      const mom3 = ((realtimePrice - price3) / price3) * 100;
      const mom5 = ((realtimePrice - price5) / price5) * 100;
      const mom10 = ((realtimePrice - price10) / price10) * 100;
      const mom20 = ((realtimePrice - price20) / price20) * 100;

      const hour = new Date().getUTCHours();
      const session: Session = hour >= 14 && hour < 21 ? 'us'
        : hour >= 8 && hour < 14 ? 'europe'
        : hour >= 0 && hour < 8 ? 'asia'
        : 'late';

      // 趋势判断
      let trend: 'up' | 'down' | 'sideways' = 'sideways';
      if (emaArr.length > 5) {
        const ema5ago = emaArr[emaArr.length - 6];
        const emaTrend = ((ema20! - ema5ago) / ema5ago) * 100;
        if (emaTrend > 0.2) trend = 'up';
        else if (emaTrend < -0.2) trend = 'down';
      }

      return {
        price: realtimePrice,
        rsi,
        mom3, mom5, mom10, mom20,
        bbUpper: bb?.upper ?? null,
        bbLower: bb?.lower ?? null,
        bbWidth,
        ema20,
        priceVsEma20,
        atrSpike,
        volRatio,
        volSpike,
        doji,
        hammer,
        macdHist: 0,
        macdHistUp: false,
        session,
        regime,
        trend,
        currentKline,  // 用于插针因子
      };
    } catch (e) {
      log.error('Failed to build realtime market context', e instanceof Error ? e : undefined);
      return null;
    }
  }
  
  /**
   * 构建 BTC 市场上下文 - 包含 MACD 等因子策略所需指标
   * 重要: lastClosedKline 用于插针因子，与回测一致
   */
  private static buildBtcContextRealtime(
    buffer: Candle[],
    closes: number[],
    realtimePrice: number,
    currentKline: Candle,
    lastClosedKline: Candle | null,
    regime: MarketRegime
  ): MarketContext | null {
    try {
      const highs = buffer.map(c => c.high);
      const lows = buffer.map(c => c.low);
      const volumes = buffer.map(c => c.volume);

      const rsiArr = RSI.calculate({ values: closes, period: 14 });
      const rsi = rsiArr.length ? rsiArr[rsiArr.length - 1] : 50;

      const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
      const bb = bbArr.length ? bbArr[bbArr.length - 1] : null;
      const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;

      const emaArr = EMA.calculate({ values: closes, period: 20 });
      const ema20 = emaArr.length ? emaArr[emaArr.length - 1] : null;
      const priceVsEma20 = ema20 ? ((realtimePrice - ema20) / ema20) * 100 : 0;

      const atrArr = ATR.calculate({ high: highs, low: lows, close: buffer.map(c => c.close), period: 14 });
      const atr = atrArr.length >= 2 ? atrArr[atrArr.length - 1] : 0;
      const atrPrev = atrArr.length >= 2 ? atrArr[atrArr.length - 2] : atr;
      const atrSpike = atrPrev > 0 && atr > atrPrev * 1.3;

      // MACD
      const macdArr = MACD.calculate({
        values: closes,
        fastPeriod: 12,
        slowPeriod: 26,
        signalPeriod: 9,
        SimpleMAOscillator: false,
        SimpleMASignal: false,
      });
      const macd = macdArr.length ? macdArr[macdArr.length - 1] : null;
      const macdPrev = macdArr.length > 1 ? macdArr[macdArr.length - 2] : null;
      const macdHist = macd?.histogram || 0;
      const macdHistUp = macd && macdPrev ? (macd.histogram || 0) > (macdPrev.histogram || 0) : false;

      const recentVol = volumes.slice(-20);
      const avgVol = recentVol.slice(0, -1).reduce((s, v) => s + v, 0) / 19;
      const volRatio = avgVol > 0 ? recentVol[recentVol.length - 1] / avgVol : 1;
      const volSpike = volRatio > 1.8;

      const bodySize = Math.abs(currentKline.close - currentKline.open);
      const totalRange = currentKline.high - currentKline.low;
      const upperWick = currentKline.high - Math.max(currentKline.close, currentKline.open);
      const lowerWick = Math.min(currentKline.close, currentKline.open) - currentKline.low;
      const doji = totalRange > 0 && bodySize / totalRange < 0.1;
      const hammer = lowerWick > bodySize * 2.5 && upperWick < bodySize * 0.3 && bodySize > 0;

      const n = closes.length - 1;
      const price3 = n >= 3 ? closes[n - 3] : closes[n];
      const price5 = n >= 5 ? closes[n - 5] : closes[n];
      const price10 = n >= 10 ? closes[n - 10] : closes[n];
      const price20 = n >= 20 ? closes[n - 20] : closes[n];
      
      const mom3 = ((realtimePrice - price3) / price3) * 100;
      const mom5 = ((realtimePrice - price5) / price5) * 100;
      const mom10 = ((realtimePrice - price10) / price10) * 100;
      const mom20 = ((realtimePrice - price20) / price20) * 100;

      const hour = new Date().getUTCHours();
      const session: Session = hour >= 14 && hour < 21 ? 'us'
        : hour >= 8 && hour < 14 ? 'europe'
        : hour >= 0 && hour < 8 ? 'asia'
        : 'late';

      // 趋势判断
      let trend: 'up' | 'down' | 'sideways' = 'sideways';
      if (emaArr.length > 5) {
        const ema5ago = emaArr[emaArr.length - 6];
        const emaTrend = ((ema20! - ema5ago) / ema5ago) * 100;
        if (emaTrend > 0.15) trend = 'up';
        else if (emaTrend < -0.15) trend = 'down';
      }

      return {
        price: realtimePrice,
        rsi,
        mom3, mom5, mom10, mom20,
        bbUpper: bb?.upper ?? null,
        bbLower: bb?.lower ?? null,
        bbWidth,
        ema20,
        priceVsEma20,
        atrSpike,
        volRatio,
        volSpike,
        doji,
        hammer,
        macdHist,
        macdHistUp,
        session,
        regime,
        trend,
        currentKline,
        lastClosedKline: lastClosedKline || undefined,  // 插针因子使用前一根已完成K线
      };
    } catch (e) {
      log.error('Failed to build BTC market context', e instanceof Error ? e : undefined);
      return null;
    }
  }
  
  /**
   * 构建 ETH 市场上下文 - 包含 MACD 等额外指标
   * 重要: lastClosedKline 用于插针因子，与回测一致
   */
  private static buildEthContextRealtime(
    buffer: Candle[],
    closes: number[],
    realtimePrice: number,
    currentKline: Candle,
    lastClosedKline: Candle | null,
    regime: MarketRegime
  ): MarketContext | null {
    try {
      const highs = buffer.map(c => c.high);
      const lows = buffer.map(c => c.low);
      const volumes = buffer.map(c => c.volume);

      const rsiArr = RSI.calculate({ values: closes, period: 14 });
      const rsi = rsiArr.length ? rsiArr[rsiArr.length - 1] : 50;

      const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
      const bb = bbArr.length ? bbArr[bbArr.length - 1] : null;
      const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;

      const emaArr = EMA.calculate({ values: closes, period: 20 });
      const ema20 = emaArr.length ? emaArr[emaArr.length - 1] : null;
      const priceVsEma20 = ema20 ? ((realtimePrice - ema20) / ema20) * 100 : 0;

      const atrArr = ATR.calculate({ high: highs, low: lows, close: buffer.map(c => c.close), period: 14 });
      const atr = atrArr.length >= 2 ? atrArr[atrArr.length - 1] : 0;
      const atrPrev = atrArr.length >= 2 ? atrArr[atrArr.length - 2] : atr;
      const atrSpike = atrPrev > 0 && atr > atrPrev * 1.3;

      // MACD
      const macdArr = MACD.calculate({
        values: closes,
        fastPeriod: 12,
        slowPeriod: 26,
        signalPeriod: 9,
        SimpleMAOscillator: false,
        SimpleMASignal: false,
      });
      const macd = macdArr.length ? macdArr[macdArr.length - 1] : null;
      const macdPrev = macdArr.length > 1 ? macdArr[macdArr.length - 2] : null;
      const macdHist = macd?.histogram || 0;
      const macdHistUp = macd && macdPrev ? (macd.histogram || 0) > (macdPrev.histogram || 0) : false;

      const recentVol = volumes.slice(-20);
      const avgVol = recentVol.slice(0, -1).reduce((s, v) => s + v, 0) / 19;
      const volRatio = avgVol > 0 ? recentVol[recentVol.length - 1] / avgVol : 1;
      const volSpike = volRatio > 1.8;

      const bodySize = Math.abs(currentKline.close - currentKline.open);
      const totalRange = currentKline.high - currentKline.low;
      const upperWick = currentKline.high - Math.max(currentKline.close, currentKline.open);
      const lowerWick = Math.min(currentKline.close, currentKline.open) - currentKline.low;
      const doji = totalRange > 0 && bodySize / totalRange < 0.1;
      const hammer = lowerWick > bodySize * 2.5 && upperWick < bodySize * 0.3 && bodySize > 0;

      const n = closes.length - 1;
      const price3 = n >= 3 ? closes[n - 3] : closes[n];
      const price5 = n >= 5 ? closes[n - 5] : closes[n];
      const price10 = n >= 10 ? closes[n - 10] : closes[n];
      const price20 = n >= 20 ? closes[n - 20] : closes[n];
      
      const mom3 = ((realtimePrice - price3) / price3) * 100;
      const mom5 = ((realtimePrice - price5) / price5) * 100;
      const mom10 = ((realtimePrice - price10) / price10) * 100;
      const mom20 = ((realtimePrice - price20) / price20) * 100;

      const hour = new Date().getUTCHours();
      const session: Session = hour >= 14 && hour < 21 ? 'us'
        : hour >= 8 && hour < 14 ? 'europe'
        : hour >= 0 && hour < 8 ? 'asia'
        : 'late';

      // 趋势判断
      let trend: 'up' | 'down' | 'sideways' = 'sideways';
      if (emaArr.length > 5) {
        const ema5ago = emaArr[emaArr.length - 6];
        const emaTrend = ((ema20! - ema5ago) / ema5ago) * 100;
        if (emaTrend > 0.2) trend = 'up';
        else if (emaTrend < -0.2) trend = 'down';
      }

      return {
        price: realtimePrice,
        rsi,
        mom3, mom5, mom10, mom20,
        bbUpper: bb?.upper ?? null,
        bbLower: bb?.lower ?? null,
        bbWidth,
        ema20,
        priceVsEma20,
        atrSpike,
        volRatio,
        volSpike,
        doji,
        hammer,
        macdHist,
        macdHistUp,
        session,
        regime,
        trend,
        currentKline,
        lastClosedKline: lastClosedKline || undefined,  // 插针因子使用前一根已完成K线
      };
    } catch (e) {
      log.error('Failed to build ETH market context', e instanceof Error ? e : undefined);
      return null;
    }
  }

  /**
   * 获取统计信息 (委托给管理器)
   */
  static getStats(symbol?: string): {
    total: number;
    enabled: number;
    bySession: Record<string, number>;
    byDirection: Record<string, number>;
    avgWinRate?: number;
  } {
    if (symbol === 'ETHUSDT') {
      return ethStrategyManager.getStatsSummary();
    }
    // BTC 使用因子策略管理器
    return btcFactorStrategyManager.getStatsSummary();
  }
  
  /**
   * 获取 ETH 策略列表
   */
  static getEthStrategies() {
    return ethStrategyManager.getAllStrategies();
  }
  
  /**
   * 获取 BTC 因子策略列表
   */
  static getBtcStrategies() {
    return btcFactorStrategyManager.getAllStrategies();
  }
  
  /**
   * 设置 ETH 策略开关
   */
  static setEthStrategyEnabled(id: string, enabled: boolean): boolean {
    return ethStrategyManager.setStrategyEnabled(id, enabled);
  }
  
  /**
   * 设置 BTC 策略开关
   */
  static setBtcStrategyEnabled(id: string, enabled: boolean): boolean {
    return btcFactorStrategyManager.setStrategyEnabled(id, enabled);
  }
}

export const configurableStrategyService = ConfigurableStrategyService;
