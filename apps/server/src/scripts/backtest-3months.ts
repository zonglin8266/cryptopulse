/**
 * 3个月完整回测脚本
 * 
 * - 支持 BTC 和 ETH
 * - 使用配置文件中的策略
 * - 使用与服务器 RegimeService 相同的指标法判断行情
 * - 结果存入 LanceDB
 * - 可选 AI 决策
 * 
 * 用法: 
 *   npx tsx src/scripts/backtest-3months.ts              # 回测并存储到 LanceDB
 *   npx tsx src/scripts/backtest-3months.ts --with-ai    # 带AI决策
 */

import ccxt from 'ccxt';
import * as lancedb from '@lancedb/lancedb';
import { RSI, MACD, BollingerBands, ATR, EMA } from 'technicalindicators';
import { BTC_ELITE_STRATEGIES, type BtcStrategyConfig } from '../config/btc-strategies.js';
import { ETH_ELITE_STRATEGIES, type EthStrategyConfig } from '../config/eth-strategies.js';
import { REGIME_CONFIG } from '../config/regime.js';
import dayjs from 'dayjs';

// ============================================================
// 配置
// ============================================================

const CONFIG = {
  symbols: ['BTCUSDT', 'ETHUSDT'],
  sourceTimeframe: '5m',   // Binance 数据源 (5分钟)
  targetTimeframe: '10m',  // 目标周期 (10分钟 = 2根5m)
  lookbackDays: 90,        // 3个月
  holdingPeriodMinutes: 10, // 10分钟到期
  cooldownMinutes: 5,      // 5分钟冷却
  withAI: process.argv.includes('--with-ai'),
};

const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY;
const DB_PATH = './data/trades';
const TABLE_NAME = 'trade_decisions';
const VECTOR_DIMENSIONS = 8;

// ============================================================
// 类型定义
// ============================================================

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface BacktestSignal {
  time: number;
  symbol: string;
  price: number;
  direction: 'CALL' | 'PUT';
  strategyId: string;
  strategyName: string;
  session: string;
  regime: string;
  rsi: number;
  bbPosition: string;
  cvd: number;
  exitPrice: number;
  result: 'WIN' | 'LOSS';
}

interface VectorRecord {
  id: string;
  vector: number[];
  timestamp: number;
  symbol: string;
  duration: string;
  direction: string;
  signalType: string;
  entryPrice: number;
  exitPrice: number;
  result: string;
  regime: string;
  rsi: number;
  cvd: number;
  bollingerPosition: string;
  aiApproved: number;
  aiConfidence: number;
  aiReason: string;
  reviewSummary: string;
  reviewLessons: string;
  textSummary: string;
  strategyId: string;
  session: string;
}

// ============================================================
// 工具函数
// ============================================================

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * 获取时段
 * - asia: UTC 0:00-8:00 (亚洲早盘)
 * - europe: UTC 8:00-13:00 (欧洲盘)
 * - us: UTC 13:00-20:00 (美国白天)
 * - late: UTC 20:00-24:00 (晚盘)
 */
function getSession(timestamp: number): 'asia' | 'europe' | 'us' | 'late' {
  const hour = new Date(timestamp).getUTCHours();
  if (hour >= 0 && hour < 8) return 'asia';
  if (hour >= 8 && hour < 13) return 'europe';
  if (hour >= 13 && hour < 20) return 'us';
  return 'late'; // UTC 20:00-24:00
}

// ============================================================
// 指标法 Regime 计算 (复制自 RegimeService)
// ============================================================

interface RegimeCache {
  klines1h: Candle[];
  lastRegime: string;
}

const regimeCache: Map<string, RegimeCache> = new Map();

/**
 * 计算动量序列
 */
function momentumSeries(closes: number[], period: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < period) { out.push(NaN); continue; }
    const v = (closes[i] - closes[i - period]) / closes[i - period];
    out.push(v);
  }
  return out.filter((_, i) => i >= period);
}

/**
 * 计算 KER (效率比) 序列
 */
function kerSeries(closes: number[], period: number): number[] {
  const out: number[] = [];
  const abs = Math.abs;
  for (let i = 0; i < closes.length; i++) {
    if (i < period) { out.push(NaN); continue; }
    const change = abs(closes[i] - closes[i - period]);
    let volatility = 0;
    for (let j = i - period + 1; j <= i; j++) volatility += abs(closes[j] - closes[j - 1]);
    out.push(volatility === 0 ? 0 : change / volatility);
  }
  return out.filter((_, i) => i >= period);
}

/**
 * 计算分位数
 */
function quantile(arr: number[], p: number): number {
  if (!arr.length) return 0;
  const sorted = [...arr].filter(n => Number.isFinite(n)).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

/**
 * 基于 1h K线的指标法 regime 计算
 * 逻辑复制自 RegimeService.analyzeRegimeIndicator()
 */
function calculateRegimeFromKlines(klines1h: Candle[]): string {
  if (klines1h.length < 60) return 'SIDEWAYS';
  
  const closes = klines1h.map(k => k.close);
  const highs = klines1h.map(k => k.high);
  const lows = klines1h.map(k => k.low);
  
  // 计算特征序列
  const m20Series = momentumSeries(closes, 20);
  const ema20Series = EMA.calculate({ values: closes, period: 20 });
  const ema50Series = EMA.calculate({ values: closes, period: 50 });
  const kerArr = kerSeries(closes, 20);
  const atrArr = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const rATRSeries = atrArr.map((atr, i) => atr / closes[i + (closes.length - atrArr.length)]);
  const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbwSeries = bbArr.map(bb => (bb.upper - bb.lower) / (bb.middle || 1));
  
  // 分位数阈值
  const thr = {
    m20_up: quantile(m20Series, REGIME_CONFIG.trendUpPct),
    m20_down: quantile(m20Series, REGIME_CONFIG.trendDownPct),
    ker_trend: quantile(kerArr, REGIME_CONFIG.trendUpPct),
    ratr_high: quantile(rATRSeries, REGIME_CONFIG.highVolPct),
    bbw_high: quantile(bbwSeries, REGIME_CONFIG.highVolPct),
  };
  
  // 当前值
  const now = {
    m20: m20Series[m20Series.length - 1],
    ema20: ema20Series[ema20Series.length - 1],
    ema50: ema50Series[ema50Series.length - 1],
    ker: kerArr[kerArr.length - 1],
    rATR: rATRSeries[rATRSeries.length - 1],
    bbw: bbwSeries[bbwSeries.length - 1],
  };
  
  // 判断方向
  const bullCond = now.m20 >= thr.m20_up && now.ema20 > now.ema50 && now.ker >= thr.ker_trend;
  const bearCond = now.m20 <= thr.m20_down && now.ema20 < now.ema50 && now.ker >= thr.ker_trend;
  
  let regime = 'SIDEWAYS';
  if (bullCond) regime = 'BULLISH';
  else if (bearCond) regime = 'BEARISH';
  
  // 高波动检测
  const volHigh = (now.rATR >= thr.ratr_high) || (now.bbw >= thr.bbw_high);
  if (volHigh && regime === 'SIDEWAYS') {
    regime = 'VOLATILE';
  }
  
  return regime;
}

/**
 * 获取某个时间点的行情状态
 * 基于该时间点之前的 1h K线数据计算
 */
function getRegime(klines1h: Candle[], targetTime: number): string {
  // 筛选目标时间之前的 1h K线
  const relevantKlines = klines1h.filter(k => k.time <= targetTime);
  if (relevantKlines.length < 60) return 'SIDEWAYS';
  
  // 取最近 200 根计算
  const lookback = relevantKlines.slice(-200);
  return calculateRegimeFromKlines(lookback);
}

function buildFeatureVector(direction: string, regime: string, rsi: number): number[] {
  const vector = new Array(VECTOR_DIMENSIONS).fill(0);
  
  // RSI 归一化
  vector[0] = rsi / 100;
  
  // CVD 符号 (回测无法获取，设为0)
  vector[1] = 0;
  
  // BB位置
  vector[2] = 0;
  
  // 方向
  vector[3] = direction === 'CALL' ? 1 : -1;
  
  // 市场状态 one-hot
  const regimeMap: Record<string, number> = { BULLISH: 4, BEARISH: 5, SIDEWAYS: 6, VOLATILE: 7 };
  const regimeIdx = regimeMap[regime] || 6;
  vector[regimeIdx] = 1;
  
  return vector;
}

// ============================================================
// 数据获取
// ============================================================

// 将 5m K线聚合为 10m
function aggregate5mTo10m(candles5m: Candle[]): Candle[] {
  const candles10m: Candle[] = [];
  
  for (let i = 0; i < candles5m.length - 1; i += 2) {
    const c1 = candles5m[i];
    const c2 = candles5m[i + 1];
    if (!c1 || !c2) break;
    
    // 确保是连续的10分钟周期
    if (c2.time - c1.time !== 5 * 60 * 1000) continue;
    
    candles10m.push({
      time: c1.time,
      open: c1.open,
      high: Math.max(c1.high, c2.high),
      low: Math.min(c1.low, c2.low),
      close: c2.close,
      volume: c1.volume + c2.volume,
    });
  }
  
  return candles10m;
}

/**
 * 获取 1h K线数据 (用于 Regime 计算)
 */
async function fetch1hCandles(symbol: string, exchange: ccxt.binance): Promise<Candle[]> {
  console.log(`   📥 获取 ${symbol} 1h K线 (Regime计算用)...`);
  
  const allCandles1h: Candle[] = [];
  // 回溯稍多一些天数，确保分位数计算有足够数据
  let since = Date.now() - (CONFIG.lookbackDays + 30) * 24 * 60 * 60 * 1000;
  const targetCount = (CONFIG.lookbackDays + 30) * 24; // 1h K线数量
  
  const ccxtSymbol = symbol.replace('USDT', '/USDT');
  
  while (allCandles1h.length < targetCount) {
    try {
      const ohlcv = await exchange.fetchOHLCV(ccxtSymbol, '1h', since, 1500);
      if (ohlcv.length === 0) break;
      
      for (const bar of ohlcv) {
        allCandles1h.push({
          time: bar[0] as number,
          open: bar[1] as number,
          high: bar[2] as number,
          low: bar[3] as number,
          close: bar[4] as number,
          volume: bar[5] as number,
        });
      }
      
      since = ohlcv[ohlcv.length - 1][0] as number + 1;
      if (ohlcv.length < 1500) break;
      await sleep(100);
    } catch (e: any) {
      console.log(`\n   ⚠️ 1h API 错误: ${e.message}, 重试...`);
      await sleep(1000);
    }
  }
  
  console.log(`   ✅ ${symbol} 获取 ${allCandles1h.length} 根 1h K线`);
  return allCandles1h;
}

interface FetchResult {
  candles10m: Candle[];
  candles1h: Candle[];
}

async function fetchCandles(symbol: string): Promise<FetchResult> {
  console.log(`📥 获取 ${symbol} 历史数据 (${CONFIG.lookbackDays} 天)...`);
  
  const exchange = new ccxt.binance({
    enableRateLimit: true,
    options: { defaultType: 'future' },
  });

  // 1. 获取 5m K线并聚合为 10m
  const allCandles5m: Candle[] = [];
  let since = Date.now() - CONFIG.lookbackDays * 24 * 60 * 60 * 1000;
  const targetCount5m = CONFIG.lookbackDays * 24 * 12; // 5分钟K线数量
  
  const ccxtSymbol = symbol.replace('USDT', '/USDT');
  
  while (allCandles5m.length < targetCount5m) {
    try {
      const ohlcv = await exchange.fetchOHLCV(ccxtSymbol, CONFIG.sourceTimeframe, since, 1500);
      if (ohlcv.length === 0) break;
      
      for (const bar of ohlcv) {
        allCandles5m.push({
          time: bar[0] as number,
          open: bar[1] as number,
          high: bar[2] as number,
          low: bar[3] as number,
          close: bar[4] as number,
          volume: bar[5] as number,
        });
      }
      
      since = ohlcv[ohlcv.length - 1][0] as number + 1;
      if (ohlcv.length < 1500) break;
      await sleep(100);
      
      const progress = Math.min(100, Math.round(allCandles5m.length / targetCount5m * 100));
      process.stdout.write(`\r   5m 进度: ${progress}% (${allCandles5m.length}/${targetCount5m})`);
    } catch (e: any) {
      console.log(`\n   ⚠️ API 错误: ${e.message}, 重试...`);
      await sleep(1000);
    }
  }
  
  console.log(''); // 换行
  
  // 2. 聚合为 10m K线
  const candles10m = aggregate5mTo10m(allCandles5m);
  console.log(`   ✅ ${symbol} ${allCandles5m.length} 根 5m → ${candles10m.length} 根 10m`);
  
  // 3. 获取 1h K线 (Regime 计算用)
  const candles1h = await fetch1hCandles(symbol, exchange);
  
  console.log('');
  return { candles10m, candles1h };
}

// ============================================================
// 策略匹配
// ============================================================

function matchStrategies(
  symbol: string,
  candles: Candle[],
  klines1h: Candle[],
  i: number,
  indicators: {
    rsi: number;
    bb: { upper: number; lower: number; middle: number } | null;
    bbWidth: number;
    mom5: number;
    mom10: number;
    volRatio: number;
    ema20: number;
    atr: number;
    macdHist: number;
  }
): { strategyId: string; strategyName: string; direction: 'CALL' | 'PUT'; regime: string } | null {
  const candle = candles[i];
  const session = getSession(candle.time);
  const regime = getRegime(klines1h, candle.time); // 使用 1h K线计算 regime
  const price = candle.close;
  
  // 选择策略配置
  const strategies = symbol === 'BTCUSDT' ? BTC_ELITE_STRATEGIES : ETH_ELITE_STRATEGIES;
  
  // K线形态
  const body = Math.abs(candle.close - candle.open);
  const totalRange = candle.high - candle.low;
  const doji = body < totalRange * 0.1 && totalRange > 0;
  const hammer = candle.close > candle.open && 
    (Math.min(candle.close, candle.open) - candle.low) > body * 2;
  
  // EMA 位置
  const emaDiff = indicators.ema20 > 0 ? (price - indicators.ema20) / indicators.ema20 * 100 : 0;
  const deepAboveEma = emaDiff > 0.5;
  const deepBelowEma = emaDiff < -0.5;
  const aboveEma = price > indicators.ema20;
  const belowEma = price < indicators.ema20;
  
  // BB 位置
  const bbAboveUpper = indicators.bb && price > indicators.bb.upper;
  const bbBelowLower = indicators.bb && price < indicators.bb.lower;
  const bbTouchUpper = indicators.bb && price >= indicators.bb.upper * 0.998;
  const bbTouchLower = indicators.bb && price <= indicators.bb.lower * 1.002;
  
  // 趋势判断
  const price5 = candles[i - 5]?.close || price;
  const uptrend = price > price5 * 1.002;
  const downtrend = price < price5 * 0.998;
  
  // 遍历策略
  for (const strategy of strategies) {
    if (!strategy.enabled) continue;
    if (!strategy.id) continue; // 跳过没有 id 的策略
    
    const factors = strategy.factors;
    let match = true;
    
    // 时段检查 - 策略必须匹配当前时段
    const strategySession = strategy.sessions[0];
    if (strategySession !== session) continue;
    
    // 检查每个因子
    for (const factor of factors) {
      // 行情检查
      if (factor === 'bullish_regime' && regime !== 'BULLISH') match = false;
      if (factor === 'bearish_regime' && regime !== 'BEARISH') match = false;
      if (factor === 'sideways' && regime !== 'SIDEWAYS') match = false;
      if (factor === 'volatile' && regime !== 'VOLATILE') match = false;
      
      // 时段因子检查 (如果在 factors 中明确指定)
      if (factor === 'asia_session' && session !== 'asia') match = false;
      if (factor === 'europe_session' && session !== 'europe') match = false;
      if (factor === 'us_session' && session !== 'us') match = false;
      if (factor === 'late_session' && session !== 'late') match = false;
      
      // BB 检查
      if (factor === 'bb_above_upper' && !bbAboveUpper) match = false;
      if (factor === 'bb_below_lower' && !bbBelowLower) match = false;
      if (factor === 'bb_touch_upper' && !bbTouchUpper) match = false;
      if (factor === 'bb_touch_lower' && !bbTouchLower) match = false;
      
      // EMA 检查
      if (factor === 'deep_above_ema20' && !deepAboveEma) match = false;
      if (factor === 'deep_below_ema20' && !deepBelowEma) match = false;
      
      // 趋势检查
      if (factor === 'uptrend' && !uptrend) match = false;
      if (factor === 'downtrend' && !downtrend) match = false;
      
      // 动量检查
      if (factor === 'mom5_pos' && indicators.mom5 <= 0.3) match = false;
      if (factor === 'mom5_neg' && indicators.mom5 >= -0.3) match = false;
      if (factor === 'mom5_strong_pos' && indicators.mom5 <= 0.5) match = false;
      if (factor === 'mom5_deep_neg' && indicators.mom5 >= -0.5) match = false;
      if (factor === 'mom10_pos' && indicators.mom10 <= 0.5) match = false;
      if (factor === 'mom10_neg' && indicators.mom10 >= -0.5) match = false;
      
      // 成交量检查
      if (factor === 'vol_spike_up' && indicators.volRatio <= 1.5) match = false; // 放量上涨
      if (factor === 'vol_spike_down' && indicators.volRatio <= 1.5) match = false; // 放量下跌
      if (factor === 'low_volume' && indicators.volRatio >= 0.7) match = false; // 缩量
      
      // RSI 检查
      if (factor === 'rsi_high' && (indicators.rsi < 60 || indicators.rsi > 70)) match = false;
      if (factor === 'rsi_low' && (indicators.rsi < 30 || indicators.rsi > 40)) match = false;
      if (factor === 'rsi_recovering' && (indicators.rsi < 30 || indicators.rsi > 40)) match = false; // RSI回升区间
      if (factor === 'rsi_overbought' && indicators.rsi <= 70) match = false;
      if (factor === 'rsi_oversold' && indicators.rsi >= 30) match = false;
      
      // K线形态
      if (factor === 'doji' && !doji) match = false;
      if (factor === 'hammer' && !hammer) match = false;
      
      // 如果已经不匹配，提前退出
      if (!match) break;
    }
    
    if (match) {
      return {
        strategyId: strategy.id,
        strategyName: strategy.name,
        direction: strategy.direction === 'long' ? 'CALL' : 'PUT',
        regime,
      };
    }
  }
  
  return null;
}

// ============================================================
// 回测主逻辑
// ============================================================

async function runBacktest(symbol: string, candles10m: Candle[], klines1h: Candle[]): Promise<BacktestSignal[]> {
  console.log(`📊 ${symbol} 策略回测中...`);
  
  const candles = candles10m; // 为了兼容性
  
  const signals: BacktestSignal[] = [];
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
  // 计算指标
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const rsiOffset = closes.length - rsiValues.length;
  
  const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbOffset = closes.length - bbValues.length;
  
  const ema20Values = EMA.calculate({ values: closes, period: 20 });
  const emaOffset = closes.length - ema20Values.length;
  
  const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const atrOffset = closes.length - atrValues.length;
  
  const macdValues = MACD.calculate({
    values: closes, fastPeriod: 12, slowPeriod: 26, signalPeriod: 9,
    SimpleMAOscillator: false, SimpleMASignal: false,
  });
  const macdOffset = closes.length - macdValues.length;
  
  // 冷却控制
  const cooldownBars = CONFIG.cooldownMinutes / 10; // 10分钟K线
  let lastSignalIdx = -cooldownBars - 1;
  
  for (let i = 30; i < candles.length - 1; i++) {
    if (i - lastSignalIdx < cooldownBars) continue;
    
    const candle = candles[i];
    
    // 获取指标值
    const rsiIdx = i - rsiOffset;
    const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50;
    
    const bbIdx = i - bbOffset;
    const bb = bbIdx >= 0 ? bbValues[bbIdx] : null;
    const bbWidth = bb ? (bb.upper - bb.lower) / bb.middle * 100 : 0;
    
    const emaIdx = i - emaOffset;
    const ema20 = emaIdx >= 0 ? ema20Values[emaIdx] : candle.close;
    
    const atrIdx = i - atrOffset;
    const atr = atrIdx >= 0 ? atrValues[atrIdx] : 0;
    
    const macdIdx = i - macdOffset;
    const macdHist = macdIdx >= 0 ? (macdValues[macdIdx]?.histogram || 0) : 0;
    
    // 动量
    const mom5 = i >= 5 ? (candle.close - candles[i - 5].close) / candles[i - 5].close * 100 : 0;
    const mom10 = i >= 10 ? (candle.close - candles[i - 10].close) / candles[i - 10].close * 100 : 0;
    
    // 成交量比
    let volSum = 0;
    for (let j = i - 20; j < i; j++) volSum += candles[j]?.volume || 0;
    const volRatio = volSum > 0 ? candle.volume / (volSum / 20) : 1;
    
    // 匹配策略
    const matchResult = matchStrategies(symbol, candles, klines1h, i, {
      rsi, bb, bbWidth, mom5, mom10, volRatio, ema20, atr, macdHist,
    });
    
    if (!matchResult) continue;
    
    const { regime } = matchResult;
    
    // 获取出场价格 (下一根K线收盘)
    const exitCandle = candles[i + 1];
    if (!exitCandle) continue;
    
    const exitPrice = exitCandle.close;
    const isWin = matchResult.direction === 'CALL' 
      ? exitPrice > candle.close 
      : exitPrice < candle.close;
    
    // BB 位置
    let bbPosition = 'middle';
    if (bb) {
      if (candle.close > bb.upper) bbPosition = 'above_upper';
      else if (candle.close < bb.lower) bbPosition = 'below_lower';
    }
    
    signals.push({
      time: candle.time,
      symbol,
      price: candle.close,
      direction: matchResult.direction,
      strategyId: matchResult.strategyId,
      strategyName: matchResult.strategyName,
      session: getSession(candle.time),
      regime, // 使用 matchStrategies 返回的 regime
      rsi,
      bbPosition,
      cvd: 0,
      exitPrice,
      result: isWin ? 'WIN' : 'LOSS',
    });
    
    lastSignalIdx = i;
  }
  
  // 统计
  const wins = signals.filter(s => s.result === 'WIN').length;
  const winRate = signals.length > 0 ? (wins / signals.length * 100).toFixed(1) : '0';
  console.log(`✅ ${symbol}: ${signals.length} 信号, 胜率 ${winRate}%\n`);
  
  return signals;
}

// ============================================================
// AI 决策 (可选)
// ============================================================

async function callDeepSeek(systemPrompt: string, userPrompt: string): Promise<string> {
  if (!DEEPSEEK_API_KEY) return '{"approved":true,"confidence":70,"reason":"AI未启用"}';
  
  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${DEEPSEEK_API_KEY}`,
    },
    body: JSON.stringify({
      model: 'deepseek-chat',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.3,
      max_tokens: 200,
    }),
  });

  if (!response.ok) throw new Error(`API error: ${response.status}`);
  const data = await response.json() as any;
  return data.choices[0]?.message?.content || '';
}

// ============================================================
// 存储到 LanceDB
// ============================================================

async function saveToLanceDB(signals: BacktestSignal[]): Promise<void> {
  console.log(`💾 存储 ${signals.length} 条记录到 LanceDB...`);
  
  const db = await lancedb.connect(DB_PATH);
  
  // 检查表是否存在
  let table: any;
  try {
    table = await db.openTable(TABLE_NAME);
    console.log('   已打开现有表');
  } catch {
    // 创建新表
    const initRecord: VectorRecord = {
      id: 'init',
      vector: new Array(VECTOR_DIMENSIONS).fill(0),
      timestamp: 0,
      symbol: 'INIT',
      duration: '10m',
      direction: 'CALL',
      signalType: 'CALL',
      entryPrice: 0,
      exitPrice: 0,
      result: 'PENDING',
      regime: 'SIDEWAYS',
      rsi: 50,
      cvd: 0,
      bollingerPosition: 'middle',
      aiApproved: 1,
      aiConfidence: 50,
      aiReason: 'init',
      reviewSummary: '',
      reviewLessons: '',
      textSummary: 'init',
      strategyId: 'init',
      session: 'init',
    };
    table = await db.createTable(TABLE_NAME, [initRecord]);
    console.log('   创建新表');
  }
  
  // 批量插入
  const batchSize = 100;
  let inserted = 0;
  
  for (let i = 0; i < signals.length; i += batchSize) {
    const batch = signals.slice(i, i + batchSize);
    const records: VectorRecord[] = batch.map(s => ({
      id: `${s.symbol}-10m-${s.time}`,
      vector: buildFeatureVector(s.direction, s.regime, s.rsi),
      timestamp: s.time,
      symbol: s.symbol,
      duration: '10m',
      direction: s.direction,
      signalType: s.direction,
      entryPrice: s.price,
      exitPrice: s.exitPrice,
      result: s.result,
      regime: s.regime,
      rsi: s.rsi,
      cvd: s.cvd,
      bollingerPosition: s.bbPosition,
      aiApproved: 1, // 回测默认通过
      aiConfidence: 70,
      aiReason: `回测策略: ${s.strategyName}`,
      reviewSummary: s.result === 'WIN' ? '策略命中' : '策略未命中',
      reviewLessons: '',
      textSummary: `${s.symbol} 10m ${s.direction} @ $${s.price.toFixed(2)} | ${s.strategyName} | ${s.regime} | RSI: ${s.rsi.toFixed(0)} | ${s.result}`,
      strategyId: s.strategyId,
      session: s.session,
    }));
    
    await table.add(records);
    inserted += batch.length;
    process.stdout.write(`\r   已插入: ${inserted}/${signals.length}`);
  }
  
  console.log(`\n✅ 存储完成\n`);
}

// ============================================================
// 主函数
// ============================================================

async function main() {
  console.log('═══════════════════════════════════════════════════════');
  console.log('  📊 3个月完整回测 (使用服务器RegimeService指标法)');
  console.log(`  配置: ${CONFIG.lookbackDays}天 | ${CONFIG.symbols.join(', ')} | ${CONFIG.targetTimeframe}`);
  console.log(`  AI决策: ${CONFIG.withAI ? '启用' : '禁用'}`);
  console.log('═══════════════════════════════════════════════════════\n');
  
  const allSignals: BacktestSignal[] = [];
  
  for (const symbol of CONFIG.symbols) {
    const { candles10m, candles1h } = await fetchCandles(symbol);
    const signals = await runBacktest(symbol, candles10m, candles1h);
    allSignals.push(...signals);
  }
  
  // 按时间排序
  allSignals.sort((a, b) => a.time - b.time);
  
  // 汇总统计
  console.log('═══════════════════════════════════════════════════════');
  console.log('  📈 回测汇总');
  console.log('═══════════════════════════════════════════════════════');
  
  const totalWins = allSignals.filter(s => s.result === 'WIN').length;
  const totalLosses = allSignals.filter(s => s.result === 'LOSS').length;
  console.log(`\n总信号数: ${allSignals.length}`);
  console.log(`胜: ${totalWins} | 负: ${totalLosses}`);
  console.log(`总胜率: ${(totalWins / allSignals.length * 100).toFixed(1)}%`);
  
  // 按策略统计
  const byStrategy = new Map<string, { wins: number; losses: number }>();
  for (const s of allSignals) {
    const key = s.strategyId;
    const curr = byStrategy.get(key) || { wins: 0, losses: 0 };
    if (s.result === 'WIN') curr.wins++;
    else curr.losses++;
    byStrategy.set(key, curr);
  }
  
  console.log('\n策略统计 (按胜率排序):');
  const sorted = Array.from(byStrategy.entries())
    .map(([id, data]) => ({
      id,
      ...data,
      total: data.wins + data.losses,
      winRate: data.wins / (data.wins + data.losses) * 100,
    }))
    .sort((a, b) => b.winRate - a.winRate);
  
  for (const s of sorted.slice(0, 20)) {
    const bar = '█'.repeat(Math.round(s.winRate / 5));
    console.log(`  ${s.id.padEnd(35)} ${s.winRate.toFixed(1).padStart(5)}% ${bar} (${s.total})`);
  }
  
  // 存储到 LanceDB
  await saveToLanceDB(allSignals);
  
  console.log('\n═══════════════════════════════════════════════════════');
  console.log('  ✅ 回测完成！');
  console.log('  运行 curl -X POST http://localhost:3005/api/trades/reload');
  console.log('  然后在前端点击"加载回测数据"查看');
  console.log('═══════════════════════════════════════════════════════\n');
}

main().catch(console.error);
