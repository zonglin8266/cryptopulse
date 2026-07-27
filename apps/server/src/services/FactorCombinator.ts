/**
 * FactorCombinator - 智能因子组合生成器
 * 
 * 核心原则 (基于业界最佳实践):
 * 1. 避免使用功能相似的指标组合 - 用互补指标获得更好效果
 * 2. 趋势类工具适合趋势市场，震荡类适合区间市场
 * 3. 多层技术分析：趋势 + 动量 + 波动率 + 支撑阻力
 * 4. ADX > 25 表示强趋势，仅用于确认而非入场
 * 
 * 组合框架:
 * - 主信号因子: 产生交易方向 (RSI超买卖、插针、吞没等)
 * - 确认因子: 同向确认 (另一个主信号或价格位置)
 * - 过滤因子: 条件过滤 (成交量、波动率、趋势强度)
 */

import { log } from '../utils/logger.js';

// ============================================================
// 因子元数据定义
// ============================================================

/**
 * 参数最佳实践来源 (基于行业标准和网络搜索结果):
 * 
 * RSI: 70/30 (标准); 80/20 (激进); Fidelity, StockCharts, Charles Schwab
 * CCI: ±100 (标准); ±200 (高波动资产); TradingView, StockCharts
 * Stochastic: 80/20 (标准); 可调至 70/30; StockCharts, Dukascopy
 * Williams %R: -20/-80 (标准); 范围 0 到 -100; Fidelity, Wikipedia
 * ADX: <20 弱趋势, >25 强趋势; Wilder 原始设置; Fidelity, StockCharts
 * BB宽度: <4% 窄 (股票); <5% (BTC); 基于实际数据调整为 0.15%
 * 成交量: >2x 极端 spike; >1.5x 强确认; TradefundRR, HyroTrader
 * 动量: 基于 BTC 1m 实际数据 (10%ile=-0.109%, 90%ile=0.110%)
 */

/** 因子类别 */
export type FactorCategory = 
  | 'OSCILLATOR'      // 震荡器类 (RSI, Stoch, CCI, Williams%R, Z-Score)
  | 'PRICE_POSITION'  // 价格位置类 (BB, VWAP, EMA, Fibonacci)
  | 'MOMENTUM'        // 动量类 (MOM, MA交叉, SAR翻转)
  | 'PATTERN'         // 形态类 (插针, 吞没, 十字星, 锤子)
  | 'DIVERGENCE'      // 背离类 (RSI背离, MACD背离, OBV背离)
  | 'SUPPORT_RESIST'  // 支撑阻力类 (日高低)
  | 'FILTER';         // 过滤类 (成交量, ATR, ADX, BB收窄)

/** 信号方向 */
export type SignalDirection = 'LONG' | 'SHORT' | 'BOTH' | 'NONE';

/** 因子元数据 */
export interface FactorMeta {
  id: string;
  category: FactorCategory;
  direction: SignalDirection;  // LONG=做多, SHORT=做空, BOTH=双向, NONE=过滤
  defaultValue: number;
  description: string;
  // 可组合的类别 (互补原则)
  compatibleCategories: FactorCategory[];
}

// ============================================================
// 因子元数据库
// ============================================================

export const FACTOR_META: Record<string, FactorMeta> = {
  // === 震荡器类 (超买超卖) ===
  'RSI_OVERBOUGHT': {
    id: 'RSI_OVERBOUGHT', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: 70, description: 'RSI超买做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'RSI_OVERSOLD': {
    id: 'RSI_OVERSOLD', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: 30, description: 'RSI超卖做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  // RSI回升/回落确认 - 等待RSI从极端区域回归再入场 (Charles Schwab 最佳实践)
  'RSI_REVERSAL_UP': {
    id: 'RSI_REVERSAL_UP', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: 30, description: 'RSI超卖回升确认做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'RSI_REVERSAL_DOWN': {
    id: 'RSI_REVERSAL_DOWN', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: 70, description: 'RSI超买回落确认做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  // RSI企稳 - RSI在极端区且开始反向
  'RSI_OVERSOLD_STABLE': {
    id: 'RSI_OVERSOLD_STABLE', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: 30, description: 'RSI超卖企稳做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'RSI_OVERBOUGHT_STABLE': {
    id: 'RSI_OVERBOUGHT_STABLE', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: 70, description: 'RSI超买企稳做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'CCI_OVERBOUGHT': {
    id: 'CCI_OVERBOUGHT', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: 100, description: 'CCI超买做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'CCI_OVERSOLD': {
    id: 'CCI_OVERSOLD', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: -100, description: 'CCI超卖做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  // CCI回升/回落确认 - 等待CCI从极端区域回归再入场
  'CCI_REVERSAL_UP': {
    id: 'CCI_REVERSAL_UP', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: 100, description: 'CCI超卖回升确认做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'CCI_REVERSAL_DOWN': {
    id: 'CCI_REVERSAL_DOWN', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: 100, description: 'CCI超买回落确认做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  // CCI企稳 - CCI在极端区且开始反向
  'CCI_OVERSOLD_STABLE': {
    id: 'CCI_OVERSOLD_STABLE', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: 100, description: 'CCI超卖企稳做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'CCI_OVERBOUGHT_STABLE': {
    id: 'CCI_OVERBOUGHT_STABLE', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: 100, description: 'CCI超买企稳做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'WILLR_OVERBOUGHT': {
    id: 'WILLR_OVERBOUGHT', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: -20, description: 'Williams%R超买做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'WILLR_OVERSOLD': {
    id: 'WILLR_OVERSOLD', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: -80, description: 'Williams%R超卖做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  // Williams%R回升/回落确认
  'WILLR_REVERSAL_UP': {
    id: 'WILLR_REVERSAL_UP', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: 20, description: 'Williams%R超卖回升确认做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'WILLR_REVERSAL_DOWN': {
    id: 'WILLR_REVERSAL_DOWN', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: 20, description: 'Williams%R超买回落确认做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  // Williams%R企稳
  'WILLR_OVERSOLD_STABLE': {
    id: 'WILLR_OVERSOLD_STABLE', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: 20, description: 'Williams%R超卖企稳做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'WILLR_OVERBOUGHT_STABLE': {
    id: 'WILLR_OVERBOUGHT_STABLE', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: 20, description: 'Williams%R超买企稳做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'STOCH_OVERBOUGHT': {
    id: 'STOCH_OVERBOUGHT', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: 80, description: 'Stoch超买做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'STOCH_OVERSOLD': {
    id: 'STOCH_OVERSOLD', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: 20, description: 'Stoch超卖做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  // Stochastic回升/回落确认
  'STOCH_REVERSAL_UP': {
    id: 'STOCH_REVERSAL_UP', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: 20, description: 'Stoch超卖回升确认做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'STOCH_REVERSAL_DOWN': {
    id: 'STOCH_REVERSAL_DOWN', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: 80, description: 'Stoch超买回落确认做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  // Stochastic企稳
  'STOCH_OVERSOLD_STABLE': {
    id: 'STOCH_OVERSOLD_STABLE', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: 20, description: 'Stoch超卖企稳做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'STOCH_OVERBOUGHT_STABLE': {
    id: 'STOCH_OVERBOUGHT_STABLE', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: 80, description: 'Stoch超买企稳做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'ZSCORE_HIGH': {
    id: 'ZSCORE_HIGH', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: 2, description: 'Z-Score过高做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'ZSCORE_LOW': {
    id: 'ZSCORE_LOW', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: -2, description: 'Z-Score过低做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  // Z-Score回升/回落确认
  'ZSCORE_REVERSAL_UP': {
    id: 'ZSCORE_REVERSAL_UP', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: 2, description: 'Z-Score低位回升确认做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'ZSCORE_REVERSAL_DOWN': {
    id: 'ZSCORE_REVERSAL_DOWN', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: 2, description: 'Z-Score高位回落确认做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  // Z-Score企稳
  'ZSCORE_LOW_STABLE': {
    id: 'ZSCORE_LOW_STABLE', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: 2, description: 'Z-Score低位企稳做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'ZSCORE_HIGH_STABLE': {
    id: 'ZSCORE_HIGH_STABLE', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: 2, description: 'Z-Score高位企稳做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },

  // === 价格位置类 ===
  'BB_UPPER': {
    id: 'BB_UPPER', category: 'PRICE_POSITION', direction: 'SHORT',
    defaultValue: 0, description: 'BB上轨突破做空',
    compatibleCategories: ['OSCILLATOR', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },
  'BB_LOWER': {
    id: 'BB_LOWER', category: 'PRICE_POSITION', direction: 'LONG',
    defaultValue: 0, description: 'BB下轨突破做多',
    compatibleCategories: ['OSCILLATOR', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },
  // BB回升/回落确认 - 等待价格从极端区域回归再入场
  'BB_LOWER_REVERSAL': {
    id: 'BB_LOWER_REVERSAL', category: 'PRICE_POSITION', direction: 'LONG',
    defaultValue: 0, description: 'BB下轨回升确认做多',
    compatibleCategories: ['OSCILLATOR', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },
  'BB_UPPER_REVERSAL': {
    id: 'BB_UPPER_REVERSAL', category: 'PRICE_POSITION', direction: 'SHORT',
    defaultValue: 0, description: 'BB上轨回落确认做空',
    compatibleCategories: ['OSCILLATOR', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },
  // BB企稳 - 价格在极端区且开始反向
  'BB_LOWER_STABLE': {
    id: 'BB_LOWER_STABLE', category: 'PRICE_POSITION', direction: 'LONG',
    defaultValue: 0, description: 'BB下轨企稳做多',
    compatibleCategories: ['OSCILLATOR', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },
  'BB_UPPER_STABLE': {
    id: 'BB_UPPER_STABLE', category: 'PRICE_POSITION', direction: 'SHORT',
    defaultValue: 0, description: 'BB上轨企稳做空',
    compatibleCategories: ['OSCILLATOR', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },
  // VWAP_ABOVE/BELOW, EMA_ABOVE/BELOW 是过滤因子 (StrategyEngine 返回 2)
  'VWAP_ABOVE': {
    id: 'VWAP_ABOVE', category: 'FILTER', direction: 'NONE',
    defaultValue: 0, description: '价格在VWAP上方确认',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'MOMENTUM', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
  'VWAP_BELOW': {
    id: 'VWAP_BELOW', category: 'FILTER', direction: 'NONE',
    defaultValue: 0, description: '价格在VWAP下方确认',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'MOMENTUM', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
  'EMA_ABOVE': {
    id: 'EMA_ABOVE', category: 'FILTER', direction: 'NONE',
    defaultValue: 0, description: '价格在EMA上方确认',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'MOMENTUM', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
  'EMA_BELOW': {
    id: 'EMA_BELOW', category: 'FILTER', direction: 'NONE',
    defaultValue: 0, description: '价格在EMA下方确认',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'MOMENTUM', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
  'FIB_382_SUPPORT': {
    id: 'FIB_382_SUPPORT', category: 'PRICE_POSITION', direction: 'LONG',
    defaultValue: 0, description: 'Fib38.2%支撑做多',
    compatibleCategories: ['OSCILLATOR', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },
  'FIB_618_SUPPORT': {
    id: 'FIB_618_SUPPORT', category: 'PRICE_POSITION', direction: 'LONG',
    defaultValue: 0, description: 'Fib61.8%支撑做多',
    compatibleCategories: ['OSCILLATOR', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },
  'FIB_382_RESIST': {
    id: 'FIB_382_RESIST', category: 'PRICE_POSITION', direction: 'SHORT',
    defaultValue: 0, description: 'Fib38.2%压力做空',
    compatibleCategories: ['OSCILLATOR', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },
  'FIB_618_RESIST': {
    id: 'FIB_618_RESIST', category: 'PRICE_POSITION', direction: 'SHORT',
    defaultValue: 0, description: 'Fib61.8%压力做空',
    compatibleCategories: ['OSCILLATOR', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },

  // === 动量类 ===
  // 注: BTC 1m K线实测数据 - 5根动量 10%ile=-0.109%, 90%ile=0.110%
  // 使用 0.15% 作为阈值，覆盖约 95%ile 的极端情况
  'MOM_PUMP': {
    id: 'MOM_PUMP', category: 'MOMENTUM', direction: 'SHORT',
    defaultValue: 0.15, description: '动量急涨做空 (>0.15%)',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'PATTERN', 'FILTER']
  },
  'MOM_DUMP': {
    id: 'MOM_DUMP', category: 'MOMENTUM', direction: 'LONG',
    defaultValue: 0.15, description: '动量急跌做多 (<-0.15%)',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'PATTERN', 'FILTER']
  },
  // 动量减缓因子 - 极端行情开始减弱
  'MOM_DUMP_SLOWING': {
    id: 'MOM_DUMP_SLOWING', category: 'MOMENTUM', direction: 'LONG',
    defaultValue: 0.3, description: '下跌动量减缓做多',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'PATTERN', 'FILTER']
  },
  'MOM_PUMP_SLOWING': {
    id: 'MOM_PUMP_SLOWING', category: 'MOMENTUM', direction: 'SHORT',
    defaultValue: 0.3, description: '上涨动量减缓做空',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'PATTERN', 'FILTER']
  },
  // v5.2: 顺势因子 - 跟随趋势而非反转
  'MOM_TREND_LONG': {
    id: 'MOM_TREND_LONG', category: 'MOMENTUM', direction: 'LONG',
    defaultValue: 0.15, description: '动量顺势做多 (动量加速上涨)',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'PATTERN', 'FILTER']
  },
  'MOM_TREND_SHORT': {
    id: 'MOM_TREND_SHORT', category: 'MOMENTUM', direction: 'SHORT',
    defaultValue: 0.15, description: '动量顺势做空 (动量加速下跌)',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'PATTERN', 'FILTER']
  },
  'RSI_TREND_LONG': {
    id: 'RSI_TREND_LONG', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: 65, description: 'RSI顺势做多 (RSI>50且上升)',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'RSI_TREND_SHORT': {
    id: 'RSI_TREND_SHORT', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: 35, description: 'RSI顺势做空 (RSI<50且下降)',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'EMA_BREAKOUT_LONG': {
    id: 'EMA_BREAKOUT_LONG', category: 'MOMENTUM', direction: 'LONG',
    defaultValue: 0, description: 'EMA突破做多 (价格上穿EMA)',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'PATTERN', 'FILTER']
  },
  'EMA_BREAKOUT_SHORT': {
    id: 'EMA_BREAKOUT_SHORT', category: 'MOMENTUM', direction: 'SHORT',
    defaultValue: 0, description: 'EMA跌破做空 (价格下穿EMA)',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'PATTERN', 'FILTER']
  },
  'BB_MID_BOUNCE_LONG': {
    id: 'BB_MID_BOUNCE_LONG', category: 'PRICE_POSITION', direction: 'LONG',
    defaultValue: 0, description: 'BB中轨反弹做多 (回踌后继续上涨)',
    compatibleCategories: ['OSCILLATOR', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },
  'BB_MID_BOUNCE_SHORT': {
    id: 'BB_MID_BOUNCE_SHORT', category: 'PRICE_POSITION', direction: 'SHORT',
    defaultValue: 0, description: 'BB中轨反弹做空 (反弹后继续下跌)',
    compatibleCategories: ['OSCILLATOR', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },
  'STOCH_TREND_LONG': {
    id: 'STOCH_TREND_LONG', category: 'OSCILLATOR', direction: 'LONG',
    defaultValue: 60, description: 'Stoch顺势做多 (%K>50且金叉)',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'STOCH_TREND_SHORT': {
    id: 'STOCH_TREND_SHORT', category: 'OSCILLATOR', direction: 'SHORT',
    defaultValue: 40, description: 'Stoch顺势做空 (%K<50且死叉)',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'MOMENTUM', 'FILTER']
  },
  'BREAKOUT_HIGH': {
    id: 'BREAKOUT_HIGH', category: 'MOMENTUM', direction: 'LONG',
    defaultValue: 20, description: '突破前N根高点做多',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'PATTERN', 'FILTER']
  },
  'BREAKOUT_LOW': {
    id: 'BREAKOUT_LOW', category: 'MOMENTUM', direction: 'SHORT',
    defaultValue: 20, description: '突破前N根低点做空',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'PATTERN', 'FILTER']
  },
  // 极端行情过滤因子 - 避免在急跌/急涨中逆势操作
  'NOT_IN_DUMP': {
    id: 'NOT_IN_DUMP', category: 'FILTER', direction: 'NONE',
    defaultValue: 0.5, description: '非急跌中(做多过滤)',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'MOMENTUM', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
  'NOT_IN_PUMP': {
    id: 'NOT_IN_PUMP', category: 'FILTER', direction: 'NONE',
    defaultValue: 0.5, description: '非急涨中(做空过滤)',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'MOMENTUM', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
  'MA_CROSS_UP': {
    id: 'MA_CROSS_UP', category: 'MOMENTUM', direction: 'LONG',
    defaultValue: 0, description: 'MA金叉做多',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'FILTER']
  },
  'MA_CROSS_DOWN': {
    id: 'MA_CROSS_DOWN', category: 'MOMENTUM', direction: 'SHORT',
    defaultValue: 0, description: 'MA死叉做空',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'FILTER']
  },
  'VWAP_CROSS_UP': {
    id: 'VWAP_CROSS_UP', category: 'MOMENTUM', direction: 'LONG',
    defaultValue: 0, description: '上穿VWAP做多',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'PATTERN', 'FILTER']
  },
  'VWAP_CROSS_DOWN': {
    id: 'VWAP_CROSS_DOWN', category: 'MOMENTUM', direction: 'SHORT',
    defaultValue: 0, description: '下穿VWAP做空',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'PATTERN', 'FILTER']
  },
  'PSAR_FLIP_BULL': {
    id: 'PSAR_FLIP_BULL', category: 'MOMENTUM', direction: 'LONG',
    defaultValue: 0, description: 'SAR翻多做多',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'PATTERN', 'FILTER']
  },
  'PSAR_FLIP_BEAR': {
    id: 'PSAR_FLIP_BEAR', category: 'MOMENTUM', direction: 'SHORT',
    defaultValue: 0, description: 'SAR翻空做空',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'PATTERN', 'FILTER']
  },

  // === 形态类 ===
  'PIN_LONG': {
    id: 'PIN_LONG', category: 'PATTERN', direction: 'LONG',
    defaultValue: 2, description: '下插针做多',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'DIVERGENCE', 'FILTER']
  },
  'PIN_SHORT': {
    id: 'PIN_SHORT', category: 'PATTERN', direction: 'SHORT',
    defaultValue: 2, description: '上插针做空',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'DIVERGENCE', 'FILTER']
  },
  'ENGULF_BULL': {
    id: 'ENGULF_BULL', category: 'PATTERN', direction: 'LONG',
    defaultValue: 0, description: '看涨吞没做多',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'DIVERGENCE', 'FILTER']
  },
  'ENGULF_BEAR': {
    id: 'ENGULF_BEAR', category: 'PATTERN', direction: 'SHORT',
    defaultValue: 0, description: '看跌吞没做空',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'DIVERGENCE', 'FILTER']
  },
  // DOJI/HAMMER 是过滤因子 (StrategyEngine 返回 2)
  'DOJI': {
    id: 'DOJI', category: 'FILTER', direction: 'NONE',
    defaultValue: 0.1, description: '十字星形态确认',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'MOMENTUM', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
  'HAMMER': {
    id: 'HAMMER', category: 'FILTER', direction: 'NONE',
    defaultValue: 2, description: '锤子线形态确认',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'MOMENTUM', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
  'CONSECUTIVE_UP': {
    id: 'CONSECUTIVE_UP', category: 'PATTERN', direction: 'SHORT',
    defaultValue: 3, description: '连续阳线后做空',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'FILTER']
  },
  'CONSECUTIVE_DOWN': {
    id: 'CONSECUTIVE_DOWN', category: 'PATTERN', direction: 'LONG',
    defaultValue: 3, description: '连续阴线后做多',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'FILTER']
  },

  // === 背离类 ===
  'RSI_BULL_DIV': {
    id: 'RSI_BULL_DIV', category: 'DIVERGENCE', direction: 'LONG',
    defaultValue: 0, description: 'RSI底背离做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },
  'RSI_BEAR_DIV': {
    id: 'RSI_BEAR_DIV', category: 'DIVERGENCE', direction: 'SHORT',
    defaultValue: 0, description: 'RSI顶背离做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },
  'MACD_BULL_DIV': {
    id: 'MACD_BULL_DIV', category: 'DIVERGENCE', direction: 'LONG',
    defaultValue: 0, description: 'MACD底背离做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },
  'MACD_BEAR_DIV': {
    id: 'MACD_BEAR_DIV', category: 'DIVERGENCE', direction: 'SHORT',
    defaultValue: 0, description: 'MACD顶背离做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },
  'OBV_BULL_DIV': {
    id: 'OBV_BULL_DIV', category: 'DIVERGENCE', direction: 'LONG',
    defaultValue: 0, description: 'OBV底背离做多',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },
  'OBV_BEAR_DIV': {
    id: 'OBV_BEAR_DIV', category: 'DIVERGENCE', direction: 'SHORT',
    defaultValue: 0, description: 'OBV顶背离做空',
    compatibleCategories: ['PRICE_POSITION', 'PATTERN', 'DIVERGENCE', 'FILTER']
  },

  // === 支撑阻力类 ===
  'NEAR_HIGH': {
    id: 'NEAR_HIGH', category: 'SUPPORT_RESIST', direction: 'SHORT',
    defaultValue: 0.2, description: '接近日高做空',
    compatibleCategories: ['OSCILLATOR', 'PATTERN', 'FILTER']
  },
  'NEAR_LOW': {
    id: 'NEAR_LOW', category: 'SUPPORT_RESIST', direction: 'LONG',
    defaultValue: 0.2, description: '接近日低做多',
    compatibleCategories: ['OSCILLATOR', 'PATTERN', 'FILTER']
  },

  // === 过滤类 (不产生信号，只用于确认) ===
  // 注: 行业标准 - >2x 为极端 spike, >1.5x 为强确认
  // BTC 实测 25%ile=0.38, 75%ile=1.26，使用 1.5x 更合理
  'VOL_SPIKE': {
    id: 'VOL_SPIKE', category: 'FILTER', direction: 'NONE',
    defaultValue: 1.5, description: '放量确认 (>1.5x平均)',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'MOMENTUM', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
  'VOL_SHRINK': {
    id: 'VOL_SHRINK', category: 'FILTER', direction: 'NONE',
    defaultValue: 0.5, description: '缩量确认 (<0.5x平均)',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'MOMENTUM', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
  'ATR_HIGH': {
    id: 'ATR_HIGH', category: 'FILTER', direction: 'NONE',
    defaultValue: 1.5, description: '高波动确认',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'MOMENTUM', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
  'ATR_LOW': {
    id: 'ATR_LOW', category: 'FILTER', direction: 'NONE',
    defaultValue: 0.7, description: '低波动确认',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'MOMENTUM', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
  'BB_SQUEEZE': {
    id: 'BB_SQUEEZE', category: 'FILTER', direction: 'NONE',
    defaultValue: 0.15, description: 'BB收窄确认 (宽度<0.15%)',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'MOMENTUM', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
  'ADX_STRONG_TREND': {
    id: 'ADX_STRONG_TREND', category: 'FILTER', direction: 'NONE',
    defaultValue: 25, description: 'ADX强趋势确认',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'MOMENTUM', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
  'ADX_WEAK_TREND': {
    id: 'ADX_WEAK_TREND', category: 'FILTER', direction: 'NONE',
    defaultValue: 20, description: 'ADX弱趋势确认',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'MOMENTUM', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
  'PSAR_BULLISH': {
    id: 'PSAR_BULLISH', category: 'FILTER', direction: 'NONE',
    defaultValue: 0, description: 'SAR看多确认',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
  'PSAR_BEARISH': {
    id: 'PSAR_BEARISH', category: 'FILTER', direction: 'NONE',
    defaultValue: 0, description: 'SAR看空确认',
    compatibleCategories: ['OSCILLATOR', 'PRICE_POSITION', 'PATTERN', 'DIVERGENCE', 'SUPPORT_RESIST']
  },
};

// ============================================================
// 组合生成器
// ============================================================

export interface FactorCombination {
  factors: string[];       // 因子ID列表
  direction: 'LONG' | 'SHORT';  // 组合方向
  description: string;     // 组合描述
  level: number;           // 因子数量
}

/**
 * 检查两个因子是否可以组合
 */
function canCombine(factor1: string, factor2: string): boolean {
  const meta1 = FACTOR_META[factor1];
  const meta2 = FACTOR_META[factor2];
  if (!meta1 || !meta2) return false;
  
  // 1. 方向必须兼容
  if (meta1.direction !== 'NONE' && meta2.direction !== 'NONE' && 
      meta1.direction !== 'BOTH' && meta2.direction !== 'BOTH') {
    if (meta1.direction !== meta2.direction) return false;
  }
  
  // 2. 类别必须互补 (至少一方允许与对方类别组合)
  const cat1Compatible = meta1.compatibleCategories.includes(meta2.category);
  const cat2Compatible = meta2.compatibleCategories.includes(meta1.category);
  
  return cat1Compatible || cat2Compatible;
}

/**
 * 获取组合方向
 */
function getCombinationDirection(factors: string[]): 'LONG' | 'SHORT' | null {
  let direction: 'LONG' | 'SHORT' | null = null;
  
  for (const f of factors) {
    const meta = FACTOR_META[f];
    if (!meta) continue;
    
    if (meta.direction === 'LONG' || meta.direction === 'SHORT') {
      if (direction === null) {
        direction = meta.direction;
      } else if (direction !== meta.direction) {
        return null; // 方向冲突
      }
    }
  }
  
  return direction;
}

/**
 * 生成所有有效的2因子组合
 */
export function generateDualCombinations(
  mainFactors: string[],
  filterFactors: string[]
): FactorCombination[] {
  const combinations: FactorCombination[] = [];
  
  // 1. 主因子 + 主因子 (不同类别)
  for (let i = 0; i < mainFactors.length; i++) {
    for (let j = i + 1; j < mainFactors.length; j++) {
      const f1 = mainFactors[i];
      const f2 = mainFactors[j];
      
      if (!canCombine(f1, f2)) continue;
      
      // 确保不是同类因子 (避免 RSI + CCI 这种同类重复)
      const meta1 = FACTOR_META[f1];
      const meta2 = FACTOR_META[f2];
      if (meta1.category === meta2.category && meta1.category !== 'DIVERGENCE') continue;
      
      const dir = getCombinationDirection([f1, f2]);
      if (!dir) continue;
      
      combinations.push({
        factors: [f1, f2],
        direction: dir,
        description: `${meta1.description} + ${meta2.description}`,
        level: 2
      });
    }
  }
  
  // 2. 主因子 + 过滤因子
  for (const main of mainFactors) {
    for (const filter of filterFactors) {
      if (!canCombine(main, filter)) continue;
      
      const metaMain = FACTOR_META[main];
      const metaFilter = FACTOR_META[filter];
      
      // 方向性过滤器需要方向匹配
      if (filter === 'PSAR_BULLISH' && metaMain.direction === 'SHORT') continue;
      if (filter === 'PSAR_BEARISH' && metaMain.direction === 'LONG') continue;
      
      const dir = getCombinationDirection([main]);
      if (!dir) continue;
      
      combinations.push({
        factors: [main, filter],
        direction: dir,
        description: `${metaMain.description} + ${metaFilter.description}`,
        level: 2
      });
    }
  }
  
  return combinations;
}

/**
 * 生成所有有效的3因子组合
 */
export function generateTripleCombinations(
  mainFactors: string[],
  filterFactors: string[]
): FactorCombination[] {
  const combinations: FactorCombination[] = [];
  
  // 1. 主因子 + 主因子 + 过滤因子
  for (let i = 0; i < mainFactors.length; i++) {
    for (let j = i + 1; j < mainFactors.length; j++) {
      const f1 = mainFactors[i];
      const f2 = mainFactors[j];
      
      if (!canCombine(f1, f2)) continue;
      
      const meta1 = FACTOR_META[f1];
      const meta2 = FACTOR_META[f2];
      if (meta1.category === meta2.category && meta1.category !== 'DIVERGENCE') continue;
      
      const baseDir = getCombinationDirection([f1, f2]);
      if (!baseDir) continue;
      
      for (const filter of filterFactors) {
        if (!canCombine(f1, filter) && !canCombine(f2, filter)) continue;
        
        // 方向性过滤器检查
        if (filter === 'PSAR_BULLISH' && baseDir === 'SHORT') continue;
        if (filter === 'PSAR_BEARISH' && baseDir === 'LONG') continue;
        
        const metaFilter = FACTOR_META[filter];
        
        combinations.push({
          factors: [f1, f2, filter],
          direction: baseDir,
          description: `${meta1.description} + ${meta2.description} + ${metaFilter.description}`,
          level: 3
        });
      }
    }
  }
  
  // 2. 主因子 + 过滤因子 + 过滤因子
  for (const main of mainFactors) {
    for (let i = 0; i < filterFactors.length; i++) {
      for (let j = i + 1; j < filterFactors.length; j++) {
        const f1 = filterFactors[i];
        const f2 = filterFactors[j];
        
        if (!canCombine(main, f1) || !canCombine(main, f2)) continue;
        
        const metaMain = FACTOR_META[main];
        const metaF1 = FACTOR_META[f1];
        const metaF2 = FACTOR_META[f2];
        
        const dir = getCombinationDirection([main]);
        if (!dir) continue;
        
        // 过滤因子方向检查
        if ((f1 === 'PSAR_BULLISH' || f2 === 'PSAR_BULLISH') && dir === 'SHORT') continue;
        if ((f1 === 'PSAR_BEARISH' || f2 === 'PSAR_BEARISH') && dir === 'LONG') continue;
        
        combinations.push({
          factors: [main, f1, f2],
          direction: dir,
          description: `${metaMain.description} + ${metaF1.description} + ${metaF2.description}`,
          level: 3
        });
      }
    }
  }
  
  return combinations;
}

/**
 * 生成4因子组合 (2主 + 2过滤)
 */
export function generateQuadCombinations(
  mainFactors: string[],
  filterFactors: string[]
): FactorCombination[] {
  const combinations: FactorCombination[] = [];
  
  // 2主因子 + 2过滤因子
  for (let i = 0; i < mainFactors.length; i++) {
    for (let j = i + 1; j < mainFactors.length; j++) {
      const m1 = mainFactors[i];
      const m2 = mainFactors[j];
      
      if (!canCombine(m1, m2)) continue;
      
      const metaM1 = FACTOR_META[m1];
      const metaM2 = FACTOR_META[m2];
      if (metaM1.category === metaM2.category && metaM1.category !== 'DIVERGENCE') continue;
      
      const baseDir = getCombinationDirection([m1, m2]);
      if (!baseDir) continue;
      
      for (let k = 0; k < filterFactors.length; k++) {
        for (let l = k + 1; l < filterFactors.length; l++) {
          const f1 = filterFactors[k];
          const f2 = filterFactors[l];
          
          if (!canCombine(m1, f1) && !canCombine(m2, f1)) continue;
          if (!canCombine(m1, f2) && !canCombine(m2, f2)) continue;
          
          // 方向性过滤器检查
          if ((f1 === 'PSAR_BULLISH' || f2 === 'PSAR_BULLISH') && baseDir === 'SHORT') continue;
          if ((f1 === 'PSAR_BEARISH' || f2 === 'PSAR_BEARISH') && baseDir === 'LONG') continue;
          
          const metaF1 = FACTOR_META[f1];
          const metaF2 = FACTOR_META[f2];
          
          combinations.push({
            factors: [m1, m2, f1, f2],
            direction: baseDir,
            description: `${metaM1.description} + ${metaM2.description} + ${metaF1.description} + ${metaF2.description}`,
            level: 4
          });
        }
      }
    }
  }
  
  return combinations;
}

/**
 * 获取按类别分组的因子
 */
export function getFactorsByCategory(): {
  mainFactors: string[];
  filterFactors: string[];
} {
  const mainFactors: string[] = [];
  const filterFactors: string[] = [];
  
  for (const [id, meta] of Object.entries(FACTOR_META)) {
    if (meta.category === 'FILTER') {
      filterFactors.push(id);
    } else {
      mainFactors.push(id);
    }
  }
  
  return { mainFactors, filterFactors };
}

/**
 * 智能组合生成入口
 * 根据指定的层级生成所有有效组合
 */
export function generateCombinations(
  maxLevel: number = 3,
  enabledFactors?: string[]
): FactorCombination[] {
  let { mainFactors, filterFactors } = getFactorsByCategory();
  
  // 如果指定了启用的因子，则过滤
  if (enabledFactors && enabledFactors.length > 0) {
    mainFactors = mainFactors.filter(f => enabledFactors.includes(f));
    filterFactors = filterFactors.filter(f => enabledFactors.includes(f));
  }
  
  const all: FactorCombination[] = [];
  
  // 单因子 (level 1)
  for (const f of mainFactors) {
    const meta = FACTOR_META[f];
    if (meta.direction === 'LONG' || meta.direction === 'SHORT') {
      all.push({
        factors: [f],
        direction: meta.direction,
        description: meta.description,
        level: 1
      });
    }
  }
  
  // 双因子 (level 2)
  if (maxLevel >= 2) {
    all.push(...generateDualCombinations(mainFactors, filterFactors));
  }
  
  // 三因子 (level 3)
  if (maxLevel >= 3) {
    all.push(...generateTripleCombinations(mainFactors, filterFactors));
  }
  
  // 四因子 (level 4)
  if (maxLevel >= 4) {
    all.push(...generateQuadCombinations(mainFactors, filterFactors));
  }

  // 同一因子不得在一个组合中出现两次 (含挖矿侧不同阈值档展开后的自组合,
  // 如「放量(2)+放量(1.5)」「ATR_HIGH/ATR_HIGH」— 这类组合语义上不成立)
  const deduped = all.filter(c => new Set(c.factors).size === c.factors.length);
  if (deduped.length !== all.length) {
    log.warn(`[FactorCombinator] Dropped ${all.length - deduped.length} self-combined combos`);
  }

  log.info(`[FactorCombinator] Generated ${deduped.length} combinations (max level: ${maxLevel})`);

  return deduped;
}

// ============================================================
// 导出单例
// ============================================================

export const factorCombinator = {
  FACTOR_META,
  canCombine,
  getCombinationDirection,
  generateCombinations,
  generateDualCombinations,
  generateTripleCombinations,
  generateQuadCombinations,
  getFactorsByCategory,
};
