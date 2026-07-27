/**
 * 1 天回测脚本 - BTC 和 ETH
 * 使用各自的因子组合策略进行回测
 */

import ccxt from 'ccxt';
import { RSI, BollingerBands, EMA, ATR } from 'technicalindicators';
import { BTC_ELITE_STRATEGIES, type BtcStrategyConfig as BtcFactorStrategy } from '../config/btc-strategies.js';

// 别名兼容
const BTC_FACTOR_STRATEGIES = BTC_ELITE_STRATEGIES;
import { ETH_ELITE_STRATEGIES, type EthStrategyConfig } from '../config/eth-strategies.js';

// 配置
const CONFIG = {
  lookbackDays: 1,  // 回测 1 天
  holdingBars: 2,   // 10m K线，2根 = 20分钟持仓
  cooldownBars: 1,  // 冷却 1 根 K线
};

// 行情类型
type Regime = 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'VOLATILE';

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface Signal {
  time: number;
  price: number;
  direction: 'long' | 'short';
  strategy: string;
  session: string;
  exitPrice: number;
  win: boolean;
  factors: string[];
}

// 获取历史数据
async function fetchData(symbol: string, timeframe: string, days: number): Promise<Candle[]> {
  console.log(`📥 获取 ${symbol} ${timeframe} 历史数据 (${days} 天)...`);
  
  const exchange = new ccxt.binance({
    enableRateLimit: true,
    options: { defaultType: 'future' },
  });

  const tfMinutes = timeframe === '10m' ? 10 : parseInt(timeframe);
  const totalBarsNeeded = Math.ceil((days * 24 * 60) / tfMinutes) + 50; // 额外50根用于指标计算
  
  const allCandles: Candle[] = [];
  let since = Date.now() - (days + 1) * 24 * 60 * 60 * 1000; // 多取1天
  
  // Binance 不支持 10m，需要用 5m 聚合
  const fetchTf = timeframe === '10m' ? '5m' : timeframe;
  
  while (allCandles.length < totalBarsNeeded * (timeframe === '10m' ? 2 : 1)) {
    const ohlcv = await exchange.fetchOHLCV(`${symbol}/USDT`, fetchTf, since, 1500);
    if (ohlcv.length === 0) break;
    
    for (const bar of ohlcv) {
      allCandles.push({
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
    await new Promise(r => setTimeout(r, 100));
  }
  
  // 如果是 10m，需要聚合 5m K线
  if (timeframe === '10m') {
    const aggregated: Candle[] = [];
    for (let i = 0; i < allCandles.length - 1; i += 2) {
      const c1 = allCandles[i];
      const c2 = allCandles[i + 1];
      if (!c2) break;
      aggregated.push({
        time: c1.time,
        open: c1.open,
        high: Math.max(c1.high, c2.high),
        low: Math.min(c1.low, c2.low),
        close: c2.close,
        volume: c1.volume + c2.volume,
      });
    }
    console.log(`✅ 聚合得到 ${aggregated.length} 根 10m K线\n`);
    return aggregated;
  }
  
  console.log(`✅ 获取 ${allCandles.length} 根 K线\n`);
  return allCandles;
}

// 获取交易时段
function getSession(timestamp: number): string {
  const hour = new Date(timestamp).getUTCHours();
  if (hour >= 0 && hour < 8) return 'asia';
  if (hour >= 8 && hour < 14) return 'europe';
  if (hour >= 14 && hour < 21) return 'us';
  return 'late';
}

// 计算成交量比率
function getVolumeRatio(candles: Candle[], i: number): number {
  const current = candles[i].volume;
  let sum = 0;
  for (let j = i - 20; j < i; j++) sum += candles[j]?.volume || 0;
  return sum > 0 ? current / (sum / 20) : 1;
}

/**
 * 计算行情状态 (Regime)
 * 基于 EMA 方向、价格位置、动量和波动率
 */
function calculateRegime(
  candles: Candle[],
  i: number,
  ema20: number,
  ema50: number | null,
  bbWidth: number,
  atr: number,
  avgAtr: number
): Regime {
  const price = candles[i].close;
  const price20 = candles[i - 20]?.close || price;
  const price50 = candles[i - 50]?.close || price;
  
  // 20期动量
  const mom20 = ((price - price20) / price20) * 100;
  
  // EMA 方向
  const emaUp = ema50 ? ema20 > ema50 : mom20 > 0;
  const emaDown = ema50 ? ema20 < ema50 : mom20 < 0;
  
  // 波动率判断 (ATR 大于平均 1.5 倍 = 高波动)
  const isVolatile = atr > avgAtr * 1.5;
  
  // BB 宽度判断 (>3% = 宽, <1.5% = 窄)
  const isWide = bbWidth > 3;
  const isNarrow = bbWidth < 1.5;
  
  // 价格位置
  const aboveEma = price > ema20;
  const belowEma = price < ema20;
  
  // 判断行情
  if (isVolatile || isWide) {
    return 'VOLATILE';
  }
  
  if (Math.abs(mom20) < 1 && isNarrow) {
    return 'SIDEWAYS';
  }
  
  if (emaUp && aboveEma && mom20 > 0.5) {
    return 'BULLISH';
  }
  
  if (emaDown && belowEma && mom20 < -0.5) {
    return 'BEARISH';
  }
  
  // 默认震荡
  return 'SIDEWAYS';
}

// 因子检查函数
function checkFactor(factor: string, ctx: any): boolean {
  switch (factor) {
    // RSI 因子
    case 'rsi_overbought': return ctx.rsi > 70;
    case 'rsi_oversold': return ctx.rsi < 30;
    case 'rsi_high': return ctx.rsi >= 65 && ctx.rsi <= 70;
    case 'rsi_low': return ctx.rsi >= 30 && ctx.rsi <= 35;
    case 'rsi_recovering': return ctx.rsi >= 30 && ctx.rsi <= 40 && ctx.rsiPrev < ctx.rsi;
    
    // 动量因子
    case 'mom5_pos': return ctx.mom5 > 0.3;
    case 'mom5_neg': return ctx.mom5 < -0.3;
    case 'mom5_strong_pos': return ctx.mom5 > 0.5;
    case 'mom5_deep_neg': return ctx.mom5 < -0.5;
    case 'mom10_pos': return ctx.mom10 > 0.5;
    case 'mom10_neg': return ctx.mom10 < -0.5;
    case 'mom10_deep_neg': return ctx.mom10 < -1.0;
    
    // EMA 因子
    case 'above_ema20': return ctx.price > ctx.ema20;
    case 'below_ema20': return ctx.price < ctx.ema20;
    case 'deep_above_ema20': return ctx.emaDeviation > 0.5;
    case 'deep_below_ema20': return ctx.emaDeviation < -0.5;
    
    // BB 因子
    case 'bb_touch_upper': return ctx.price >= ctx.bbUpper * 0.998;
    case 'bb_touch_lower': return ctx.price <= ctx.bbLower * 1.002;
    case 'bb_above_upper': return ctx.price > ctx.bbUpper;
    case 'bb_below_lower': return ctx.price < ctx.bbLower;
    case 'bb_squeeze': return ctx.bbWidth < 2;
    
    // 成交量因子
    case 'high_vol': return ctx.volRatio > 1.5;
    case 'low_vol': return ctx.volRatio < 0.6;
    case 'vol_spike_up': return ctx.volRatio > 1.5 && ctx.isBullish;
    case 'vol_spike_down': return ctx.volRatio > 1.5 && ctx.isBearish;
    
    // K线形态
    case 'doji': return ctx.isDoji;
    case 'hammer': return ctx.isHammer;
    case 'shooting_star': return ctx.isShootingStar;
    case 'bullish': return ctx.isBullish;
    case 'bearish': return ctx.isBearish;
    case 'uptrend': return ctx.mom10 > 0.3;
    case 'downtrend': return ctx.mom10 < -0.3;
    
    // 时段因子
    case 'asia_session': return ctx.session === 'asia';
    case 'europe_session': return ctx.session === 'europe';
    case 'us_session': return ctx.session === 'us';
    case 'late_session': return ctx.session === 'late';
    
    // 市场状态 (真实行情判断)
    case 'sideways': return ctx.regime === 'SIDEWAYS';
    case 'volatile': return ctx.regime === 'VOLATILE';
    case 'bullish_regime': return ctx.regime === 'BULLISH';
    case 'bearish_regime': return ctx.regime === 'BEARISH';
    
    default: return false;
  }
}

// BTC 回测
function backtestBTC(candles: Candle[]): Signal[] {
  console.log('📊 回测 BTC 因子策略...\n');
  
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
  // 计算指标
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const rsiOffset = closes.length - rsiValues.length;
  
  const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbOffset = closes.length - bbValues.length;
  
  const ema20Values = EMA.calculate({ values: closes, period: 20 });
  const ema20Offset = closes.length - ema20Values.length;
  
  const ema50Values = EMA.calculate({ values: closes, period: 50 });
  const ema50Offset = closes.length - ema50Values.length;
  
  const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const atrOffset = closes.length - atrValues.length;
  
  // 计算平均 ATR (用于行情判断)
  const avgAtr = atrValues.length > 20 
    ? atrValues.slice(-20).reduce((a, b) => a + b, 0) / 20 
    : atrValues[atrValues.length - 1] || 0;
  
  const signals: Signal[] = [];
  let lastSignalIdx = -CONFIG.cooldownBars - 1;
  const enabledStrategies = BTC_FACTOR_STRATEGIES.filter(s => s.enabled);
  
  // 只回测最后1天的数据
  const oneDayBars = Math.ceil(24 * 60 / 10); // 10m K线，1天144根
  const startIdx = Math.max(30, candles.length - oneDayBars - CONFIG.holdingBars);
  
  for (let i = startIdx; i < candles.length - CONFIG.holdingBars; i++) {
    if (i - lastSignalIdx < CONFIG.cooldownBars) continue;
    
    const candle = candles[i];
    const session = getSession(candle.time);
    
    // 构建市场上下文
    const rsiIdx = i - rsiOffset;
    const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50;
    const rsiPrev = rsiIdx > 0 ? rsiValues[rsiIdx - 1] : 50;
    
    const bbIdx = i - bbOffset;
    const bb = bbIdx >= 0 ? bbValues[bbIdx] : null;
    const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;
    
    const ema20Idx = i - ema20Offset;
    const ema20 = ema20Idx >= 0 ? ema20Values[ema20Idx] : candle.close;
    
    const ema50Idx = i - ema50Offset;
    const ema50 = ema50Idx >= 0 ? ema50Values[ema50Idx] : null;
    
    const atrIdx = i - atrOffset;
    const atr = atrIdx >= 0 ? atrValues[atrIdx] : 0;
    const atrPrev = atrIdx > 0 ? atrValues[atrIdx - 1] : atr;
    
    // 计算行情状态
    const regime = calculateRegime(candles, i, ema20, ema50, bbWidth, atr, avgAtr);
    
    const price5 = candles[i - 5]?.close || candle.close;
    const price10 = candles[i - 10]?.close || candle.close;
    const mom5 = ((candle.close - price5) / price5) * 100;
    const mom10 = ((candle.close - price10) / price10) * 100;
    
    const volRatio = getVolumeRatio(candles, i);
    const body = Math.abs(candle.close - candle.open);
    const totalRange = candle.high - candle.low;
    const upperWick = candle.high - Math.max(candle.close, candle.open);
    const lowerWick = Math.min(candle.close, candle.open) - candle.low;
    
    const ctx = {
      price: candle.close,
      rsi,
      rsiPrev,
      bbUpper: bb?.upper || candle.close,
      bbLower: bb?.lower || candle.close,
      bbMiddle: bb?.middle || candle.close,
      bbWidth,
      ema20,
      emaDeviation: ((candle.close - ema20) / ema20) * 100,
      mom5,
      mom10,
      volRatio,
      isBullish: candle.close > candle.open,
      isBearish: candle.close < candle.open,
      isDoji: body < totalRange * 0.1 && totalRange > 0,
      isHammer: lowerWick > body * 2 && upperWick < body * 0.5,
      isShootingStar: upperWick > body * 2 && lowerWick < body * 0.5,
      atrSpike: atr > atrPrev * 1.2,
      session,
      regime,  // 行情状态
    };
    
    // 检查每个策略
    for (const strategy of enabledStrategies) {
      const allFactorsMatch = strategy.factors.every(f => checkFactor(f, ctx));
      
      if (allFactorsMatch) {
        const exitCandle = candles[i + CONFIG.holdingBars];
        const exitPrice = exitCandle.close;
        const win = strategy.direction === 'long' 
          ? exitPrice > candle.close 
          : exitPrice < candle.close;
        
        signals.push({
          time: candle.time,
          price: candle.close,
          direction: strategy.direction,
          strategy: strategy.name,
          session,
          exitPrice,
          win,
          factors: strategy.factors,
        });
        
        lastSignalIdx = i;
        break; // 每根K线只触发一个信号
      }
    }
  }
  
  return signals;
}

// ETH 回测
function backtestETH(candles: Candle[]): Signal[] {
  console.log('📊 回测 ETH 因子策略...\n');
  
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
  // 计算指标
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const rsiOffset = closes.length - rsiValues.length;
  
  const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbOffset = closes.length - bbValues.length;
  
  const ema20Values = EMA.calculate({ values: closes, period: 20 });
  const ema20Offset = closes.length - ema20Values.length;
  
  const ema50Values = EMA.calculate({ values: closes, period: 50 });
  const ema50Offset = closes.length - ema50Values.length;
  
  const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const atrOffset = closes.length - atrValues.length;
  
  // 计算平均 ATR
  const avgAtr = atrValues.length > 20 
    ? atrValues.slice(-20).reduce((a, b) => a + b, 0) / 20 
    : atrValues[atrValues.length - 1] || 0;
  
  const signals: Signal[] = [];
  let lastSignalIdx = -CONFIG.cooldownBars - 1;
  const enabledStrategies = ETH_ELITE_STRATEGIES.filter(s => s.enabled);
  
  // 只回测最后1天的数据
  const oneDayBars = Math.ceil(24 * 60 / 10);
  const startIdx = Math.max(30, candles.length - oneDayBars - CONFIG.holdingBars);
  
  for (let i = startIdx; i < candles.length - CONFIG.holdingBars; i++) {
    if (i - lastSignalIdx < CONFIG.cooldownBars) continue;
    
    const candle = candles[i];
    const session = getSession(candle.time);
    
    // 构建市场上下文
    const rsiIdx = i - rsiOffset;
    const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50;
    const rsiPrev = rsiIdx > 0 ? rsiValues[rsiIdx - 1] : 50;
    
    const bbIdx = i - bbOffset;
    const bb = bbIdx >= 0 ? bbValues[bbIdx] : null;
    const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;
    
    const ema20Idx = i - ema20Offset;
    const ema20 = ema20Idx >= 0 ? ema20Values[ema20Idx] : candle.close;
    
    const ema50Idx = i - ema50Offset;
    const ema50 = ema50Idx >= 0 ? ema50Values[ema50Idx] : null;
    
    const atrIdx = i - atrOffset;
    const atr = atrIdx >= 0 ? atrValues[atrIdx] : 0;
    const atrPrev = atrIdx > 0 ? atrValues[atrIdx - 1] : atr;
    
    // 计算行情状态
    const regime = calculateRegime(candles, i, ema20, ema50, bbWidth, atr, avgAtr);
    
    const price5 = candles[i - 5]?.close || candle.close;
    const price10 = candles[i - 10]?.close || candle.close;
    const mom5 = ((candle.close - price5) / price5) * 100;
    const mom10 = ((candle.close - price10) / price10) * 100;
    
    const volRatio = getVolumeRatio(candles, i);
    const body = Math.abs(candle.close - candle.open);
    const totalRange = candle.high - candle.low;
    const upperWick = candle.high - Math.max(candle.close, candle.open);
    const lowerWick = Math.min(candle.close, candle.open) - candle.low;
    
    const ctx = {
      price: candle.close,
      rsi,
      rsiPrev,
      bbUpper: bb?.upper || candle.close,
      bbLower: bb?.lower || candle.close,
      bbMiddle: bb?.middle || candle.close,
      bbWidth,
      ema20,
      emaDeviation: ((candle.close - ema20) / ema20) * 100,
      mom5,
      mom10,
      volRatio,
      isBullish: candle.close > candle.open,
      isBearish: candle.close < candle.open,
      isDoji: body < totalRange * 0.1 && totalRange > 0,
      isHammer: lowerWick > body * 2 && upperWick < body * 0.5,
      isShootingStar: upperWick > body * 2 && lowerWick < body * 0.5,
      atrSpike: atr > atrPrev * 1.2,
      session,
      regime,  // 行情状态
    };
    
    // 检查每个策略
    for (const strategy of enabledStrategies) {
      // 检查时段
      if (strategy.sessions.length > 0 && !strategy.sessions.includes(session as any)) {
        continue;
      }
      
      const allFactorsMatch = strategy.factors.every(f => checkFactor(f, ctx));
      
      if (allFactorsMatch) {
        const exitCandle = candles[i + CONFIG.holdingBars];
        const exitPrice = exitCandle.close;
        const win = strategy.direction === 'long' 
          ? exitPrice > candle.close 
          : exitPrice < candle.close;
        
        signals.push({
          time: candle.time,
          price: candle.close,
          direction: strategy.direction,
          strategy: strategy.name,
          session,
          exitPrice,
          win,
          factors: strategy.factors,
        });
        
        lastSignalIdx = i;
        break;
      }
    }
  }
  
  return signals;
}

// 打印统计
function printStats(symbol: string, signals: Signal[]) {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`${symbol} 回测结果 (1 天)`);
  console.log('='.repeat(60));
  
  if (signals.length === 0) {
    console.log('❌ 无信号\n');
    return;
  }
  
  const wins = signals.filter(s => s.win).length;
  const losses = signals.length - wins;
  const winRate = ((wins / signals.length) * 100).toFixed(1);
  
  console.log(`总信号: ${signals.length}`);
  console.log(`胜: ${wins} | 负: ${losses}`);
  console.log(`胜率: ${winRate}%`);
  
  // 按方向统计
  const longSignals = signals.filter(s => s.direction === 'long');
  const shortSignals = signals.filter(s => s.direction === 'short');
  
  if (longSignals.length > 0) {
    const longWins = longSignals.filter(s => s.win).length;
    console.log(`做多: ${longSignals.length} 笔, 胜率 ${((longWins / longSignals.length) * 100).toFixed(1)}%`);
  }
  
  if (shortSignals.length > 0) {
    const shortWins = shortSignals.filter(s => s.win).length;
    console.log(`做空: ${shortSignals.length} 笔, 胜率 ${((shortWins / shortSignals.length) * 100).toFixed(1)}%`);
  }
  
  // 按策略统计
  console.log('\n按策略统计:');
  const strategyMap = new Map<string, { wins: number; total: number }>();
  for (const sig of signals) {
    const stat = strategyMap.get(sig.strategy) || { wins: 0, total: 0 };
    stat.total++;
    if (sig.win) stat.wins++;
    strategyMap.set(sig.strategy, stat);
  }
  
  const sortedStrategies = [...strategyMap.entries()].sort((a, b) => {
    const wrA = a[1].wins / a[1].total;
    const wrB = b[1].wins / b[1].total;
    return wrB - wrA;
  });
  
  for (const [name, stat] of sortedStrategies) {
    const wr = ((stat.wins / stat.total) * 100).toFixed(0);
    const status = stat.wins / stat.total >= 0.6 ? '✅' : '❌';
    console.log(`  ${status} ${name}: ${stat.total} 笔, ${wr}% 胜率`);
  }
  
  // 打印最近信号
  console.log('\n最近 5 笔交易:');
  const recent = signals.slice(-5);
  for (const sig of recent) {
    const time = new Date(sig.time).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
    const result = sig.win ? '✅' : '❌';
    const dir = sig.direction === 'long' ? '📈多' : '📉空';
    console.log(`  ${result} ${time} ${dir} $${sig.price.toFixed(2)} → $${sig.exitPrice.toFixed(2)} | ${sig.strategy}`);
  }
}

// 主函数
async function main() {
  console.log('═'.repeat(60));
  console.log('  BTC & ETH 1 天回测');
  console.log('═'.repeat(60));
  console.log(`回测天数: ${CONFIG.lookbackDays}`);
  console.log(`持仓周期: ${CONFIG.holdingBars} 根 10m K线 (${CONFIG.holdingBars * 10} 分钟)`);
  console.log(`BTC 策略数: ${BTC_FACTOR_STRATEGIES.filter(s => s.enabled).length}`);
  console.log(`ETH 策略数: ${ETH_ELITE_STRATEGIES.filter(s => s.enabled).length}`);
  console.log('═'.repeat(60) + '\n');
  
  try {
    // 获取 BTC 数据并回测
    const btcCandles = await fetchData('BTC', '10m', CONFIG.lookbackDays + 1);
    const btcSignals = backtestBTC(btcCandles);
    printStats('BTCUSDT', btcSignals);
    
    // 获取 ETH 数据并回测
    const ethCandles = await fetchData('ETH', '10m', CONFIG.lookbackDays + 1);
    const ethSignals = backtestETH(ethCandles);
    printStats('ETHUSDT', ethSignals);
    
    // 汇总
    console.log('\n' + '═'.repeat(60));
    console.log('汇总');
    console.log('═'.repeat(60));
    const allSignals = [...btcSignals, ...ethSignals];
    const totalWins = allSignals.filter(s => s.win).length;
    const totalWinRate = allSignals.length > 0 
      ? ((totalWins / allSignals.length) * 100).toFixed(1) 
      : '0';
    console.log(`总信号: ${allSignals.length} (BTC: ${btcSignals.length}, ETH: ${ethSignals.length})`);
    console.log(`综合胜率: ${totalWinRate}%`);
    console.log('═'.repeat(60));
    
  } catch (error) {
    console.error('❌ 回测失败:', error);
  }
}

main();
