/**
 * ETH 7 天回测
 * 
 * 使用和服务器 RegimeService 一致的指标法行情判断
 * - 基于 1H K线计算指标
 * - 使用分位数阈值
 * - 支持行情因子过滤
 */

import * as ccxt from 'ccxt';
import { RSI, BollingerBands, EMA, ATR } from 'technicalindicators';
import { ETH_ELITE_STRATEGIES } from '../config/eth-strategies.js';

// ============================================================
// 配置
// ============================================================

const CONFIG = {
  symbol: 'ETH/USDT:USDT',
  days: 7,
  holdingBars: 2,        // 持仓 2 根 10m K线 = 20 分钟
  cooldownBars: 3,       // 同策略冷却 3 根 = 30 分钟
  minTradesPerRegime: 5, // 最小样本量
};

// 服务器 RegimeService 使用的配置
const REGIME_CONFIG = {
  lookbackDaysForQuantile: 14,
  highVolPct: 0.75,
  trendUpPct: 0.55,
  trendDownPct: 0.45,
};

type MarketRegime = 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'VOLATILE';
type Session = 'asia' | 'europe' | 'us' | 'late';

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
  strategyId: string;
  session: Session;
  regime: MarketRegime;
  exitPrice: number;
  win: boolean;
  factors: string[];
}

// ============================================================
// 工具函数
// ============================================================

function getSession(timestamp: number): Session {
  const hour = new Date(timestamp).getUTCHours();
  if (hour >= 0 && hour < 8) return 'asia';
  if (hour >= 8 && hour < 14) return 'europe';
  if (hour >= 14 && hour < 21) return 'us';
  return 'late';
}

function quantile(arr: number[], p: number): number {
  const sorted = [...arr].filter(n => Number.isFinite(n)).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lower = Math.floor(idx);
  const upper = Math.ceil(idx);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (idx - lower);
}

function momentumSeries(closes: number[], period: number): number[] {
  const out: number[] = [];
  for (let i = period; i < closes.length; i++) {
    const v = (closes[i] - closes[i - period]) / closes[i - period];
    out.push(v);
  }
  return out;
}

function kerSeries(closes: number[], period: number): number[] {
  const out: number[] = [];
  for (let i = period; i < closes.length; i++) {
    let sumChange = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sumChange += Math.abs(closes[j] - closes[j - 1]);
    }
    const direction = Math.abs(closes[i] - closes[i - period]);
    out.push(sumChange > 0 ? direction / sumChange : 0);
  }
  return out;
}

// ============================================================
// 行情判断 (与服务器 RegimeService.analyzeRegimeIndicator 一致)
// ============================================================

function calculateRegimeFromIndicators(
  klines1H: Candle[],
  currentIdx: number
): MarketRegime {
  // 需要足够的历史数据
  const lookback = REGIME_CONFIG.lookbackDaysForQuantile * 24;
  if (currentIdx < lookback + 50) return 'SIDEWAYS';
  
  // 获取到当前位置的数据
  const relevantKlines = klines1H.slice(0, currentIdx + 1);
  const closes = relevantKlines.map(k => k.close);
  const highs = relevantKlines.map(k => k.high);
  const lows = relevantKlines.map(k => k.low);
  
  // 计算指标序列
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
    m20: m20Series[m20Series.length - 1] || 0,
    ema20: ema20Series[ema20Series.length - 1] || closes[closes.length - 1],
    ema50: ema50Series[ema50Series.length - 1] || closes[closes.length - 1],
    ker: kerArr[kerArr.length - 1] || 0,
    rATR: rATRSeries[rATRSeries.length - 1] || 0,
    bbw: bbwSeries[bbwSeries.length - 1] || 0,
  };
  
  // 判断趋势
  const bullCond = now.m20 >= thr.m20_up && now.ema20 > now.ema50 && now.ker >= thr.ker_trend;
  const bearCond = now.m20 <= thr.m20_down && now.ema20 < now.ema50 && now.ker >= thr.ker_trend;
  
  let candidate: MarketRegime = 'SIDEWAYS';
  if (bullCond) candidate = 'BULLISH';
  else if (bearCond) candidate = 'BEARISH';
  
  // 高波动检测
  const volHigh = (now.rATR >= thr.ratr_high) || (now.bbw >= thr.bbw_high);
  
  // 高波动且无方向 → VOLATILE
  if (volHigh && candidate === 'SIDEWAYS') {
    return 'VOLATILE';
  }
  
  return candidate;
}

// ============================================================
// 因子检查
// ============================================================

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
    
    // 行情因子 - 策略必须匹配当前行情
    case 'sideways': return ctx.regime === 'SIDEWAYS';
    case 'volatile': return ctx.regime === 'VOLATILE';
    case 'bullish_regime': return ctx.regime === 'BULLISH';
    case 'bearish_regime': return ctx.regime === 'BEARISH';
    
    // MACD
    case 'macd_hist_up': return ctx.macdHistUp;
    
    default: return true; // 未知因子默认通过
  }
}

function getVolumeRatio(candles: Candle[], index: number): number {
  const lookback = 20;
  if (index < lookback) return 1;
  
  const volumes = candles.slice(index - lookback, index).map(c => c.volume);
  const avgVol = volumes.reduce((a, b) => a + b, 0) / volumes.length;
  return avgVol > 0 ? candles[index].volume / avgVol : 1;
}

// ============================================================
// 主回测逻辑
// ============================================================

async function main() {
  console.log('═'.repeat(100));
  console.log('  ETH 7 天回测 (使用服务器行情判断)');
  console.log('═'.repeat(100));
  console.log(`回测天数: ${CONFIG.days}`);
  console.log(`持仓周期: ${CONFIG.holdingBars} 根 10m K线 (${CONFIG.holdingBars * 10} 分钟)`);
  console.log(`策略数: ${ETH_ELITE_STRATEGIES.length}`);
  console.log('═'.repeat(100));
  
  const exchange = new ccxt.binance({
    enableRateLimit: true,
    options: { defaultType: 'future' },
  });
  
  // 获取数据
  console.log('\n📥 获取历史数据...');
  
  // 获取 1H K线用于行情判断 (需要更长历史)
  const since1H = Date.now() - (CONFIG.days + REGIME_CONFIG.lookbackDaysForQuantile + 5) * 24 * 60 * 60 * 1000;
  const klines1H: Candle[] = [];
  let cursor1H = since1H;
  while (cursor1H < Date.now()) {
    const batch = await exchange.fetchOHLCV(CONFIG.symbol, '1h', cursor1H, 1000);
    if (batch.length === 0) break;
    for (const k of batch) {
      klines1H.push({
        time: k[0] as number,
        open: k[1] as number,
        high: k[2] as number,
        low: k[3] as number,
        close: k[4] as number,
        volume: k[5] as number,
      });
    }
    cursor1H = (batch[batch.length - 1][0] as number) + 1;
    if (batch.length < 1000) break;
  }
  console.log(`   1H K线: ${klines1H.length} 根`);
  
  // 获取 1m K线用于聚合 10m
  const since1m = Date.now() - (CONFIG.days + 1) * 24 * 60 * 60 * 1000;
  const klines1m: Candle[] = [];
  let cursor1m = since1m;
  while (cursor1m < Date.now()) {
    const batch = await exchange.fetchOHLCV(CONFIG.symbol, '1m', cursor1m, 1000);
    if (batch.length === 0) break;
    for (const k of batch) {
      klines1m.push({
        time: k[0] as number,
        open: k[1] as number,
        high: k[2] as number,
        low: k[3] as number,
        close: k[4] as number,
        volume: k[5] as number,
      });
    }
    cursor1m = (batch[batch.length - 1][0] as number) + 1;
    if (batch.length < 1000) break;
  }
  console.log(`   1m K线: ${klines1m.length} 根`);
  
  // 聚合 10m K线
  const klines10m: Candle[] = [];
  const grouped = new Map<number, Candle[]>();
  for (const candle of klines1m) {
    const tenMinPeriod = Math.floor(candle.time / 600000) * 600000;
    if (!grouped.has(tenMinPeriod)) {
      grouped.set(tenMinPeriod, []);
    }
    grouped.get(tenMinPeriod)!.push(candle);
  }
  
  const sortedPeriods = [...grouped.keys()].sort((a, b) => a - b);
  for (const period of sortedPeriods) {
    const candles = grouped.get(period)!;
    if (candles.length < 10) continue; // 跳过不完整的
    klines10m.push({
      time: period,
      open: candles[0].open,
      high: Math.max(...candles.map(c => c.high)),
      low: Math.min(...candles.map(c => c.low)),
      close: candles[candles.length - 1].close,
      volume: candles.reduce((sum, c) => sum + c.volume, 0),
    });
  }
  console.log(`   10m K线: ${klines10m.length} 根 (聚合)\n`);
  
  // 回测
  console.log('📊 回测中...\n');
  
  const signals: Signal[] = [];
  const strategies = ETH_ELITE_STRATEGIES;
  const lastSignalTime = new Map<string, number>();
  
  // 计算 10m 指标
  const closes10m = klines10m.map(c => c.close);
  const rsiValues = RSI.calculate({ values: closes10m, period: 14 });
  const rsiOffset = closes10m.length - rsiValues.length;
  const bbValues = BollingerBands.calculate({ values: closes10m, period: 20, stdDev: 2 });
  const bbOffset = closes10m.length - bbValues.length;
  const ema20Values = EMA.calculate({ values: closes10m, period: 20 });
  const ema20Offset = closes10m.length - ema20Values.length;
  
  // 只回测最近 7 天
  const sevenDaysAgo = Date.now() - CONFIG.days * 24 * 60 * 60 * 1000;
  const startIdx = klines10m.findIndex(k => k.time >= sevenDaysAgo);
  
  // 行情缓存 (每小时更新一次)
  let cachedRegime: MarketRegime = 'SIDEWAYS';
  let lastRegimeHour = -1;
  
  for (let i = Math.max(startIdx, 60); i < klines10m.length - CONFIG.holdingBars; i++) {
    const candle = klines10m[i];
    const session = getSession(candle.time);
    
    // 每小时更新行情判断
    const currentHour = Math.floor(candle.time / 3600000);
    if (currentHour !== lastRegimeHour) {
      // 找到对应的 1H K线索引
      const hourIdx = klines1H.findIndex(k => k.time > candle.time) - 1;
      if (hourIdx >= 0) {
        cachedRegime = calculateRegimeFromIndicators(klines1H, hourIdx);
      }
      lastRegimeHour = currentHour;
    }
    
    const regime = cachedRegime;
    
    // 构建市场上下文
    const rsiIdx = i - rsiOffset;
    const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50;
    const rsiPrev = rsiIdx > 0 ? rsiValues[rsiIdx - 1] : 50;
    
    const bbIdx = i - bbOffset;
    const bb = bbIdx >= 0 ? bbValues[bbIdx] : null;
    const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;
    
    const ema20Idx = i - ema20Offset;
    const ema20 = ema20Idx >= 0 ? ema20Values[ema20Idx] : candle.close;
    
    const price5 = klines10m[i - 5]?.close || candle.close;
    const price10 = klines10m[i - 10]?.close || candle.close;
    const mom5 = ((candle.close - price5) / price5) * 100;
    const mom10 = ((candle.close - price10) / price10) * 100;
    
    const volRatio = getVolumeRatio(klines10m, i);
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
      macdHistUp: false, // 简化
      session,
      regime,
    };
    
  // 检查每个策略
    for (const strategy of strategies) {
      // 跳过禁用的策略
      if (!strategy.enabled) continue;
      
      // 冷却检查
      const lastTime = lastSignalTime.get(strategy.id) || 0;
      if (i - lastTime < CONFIG.cooldownBars) continue;
      
      // 时段检查
      if (strategy.sessions.length > 0 && !strategy.sessions.includes(session as any)) {
        continue;
      }
      
      // 因子检查 (包括行情因子)
      const allFactorsMatch = strategy.factors.every(f => checkFactor(f, ctx));
      
      if (allFactorsMatch) {
        const exitCandle = klines10m[i + CONFIG.holdingBars];
        const exitPrice = exitCandle.close;
        const win = strategy.direction === 'long' 
          ? exitPrice > candle.close 
          : exitPrice < candle.close;
        
        signals.push({
          time: candle.time,
          price: candle.close,
          direction: strategy.direction,
          strategy: strategy.name,
          strategyId: strategy.id,
          session,
          regime,
          exitPrice,
          win,
          factors: strategy.factors,
        });
        
        lastSignalTime.set(strategy.id, i);
      }
    }
  }
  
  // 统计结果
  console.log('═'.repeat(100));
  console.log('  回测结果');
  console.log('═'.repeat(100));
  
  const totalSignals = signals.length;
  const totalWins = signals.filter(s => s.win).length;
  const totalWinRate = totalSignals > 0 ? (totalWins / totalSignals * 100).toFixed(1) : '0';
  
  console.log(`\n📊 总体统计:`);
  console.log(`   信号数: ${totalSignals}`);
  console.log(`   胜场: ${totalWins}`);
  console.log(`   败场: ${totalSignals - totalWins}`);
  console.log(`   胜率: ${totalWinRate}%`);
  
  // 按行情统计
  console.log(`\n📈 按行情统计:`);
  const regimeStats: Record<MarketRegime, { total: number; wins: number }> = {
    BULLISH: { total: 0, wins: 0 },
    BEARISH: { total: 0, wins: 0 },
    SIDEWAYS: { total: 0, wins: 0 },
    VOLATILE: { total: 0, wins: 0 },
  };
  for (const sig of signals) {
    regimeStats[sig.regime].total++;
    if (sig.win) regimeStats[sig.regime].wins++;
  }
  for (const [regime, stats] of Object.entries(regimeStats)) {
    const winRate = stats.total > 0 ? (stats.wins / stats.total * 100).toFixed(1) : '0';
    console.log(`   ${regime}: ${stats.total}笔, 胜率 ${winRate}%`);
  }
  
  // 按时段统计
  console.log(`\n🕐 按时段统计:`);
  const sessionStats: Record<Session, { total: number; wins: number }> = {
    asia: { total: 0, wins: 0 },
    europe: { total: 0, wins: 0 },
    us: { total: 0, wins: 0 },
    late: { total: 0, wins: 0 },
  };
  for (const sig of signals) {
    sessionStats[sig.session].total++;
    if (sig.win) sessionStats[sig.session].wins++;
  }
  for (const [session, stats] of Object.entries(sessionStats)) {
    const winRate = stats.total > 0 ? (stats.wins / stats.total * 100).toFixed(1) : '0';
    console.log(`   ${session}: ${stats.total}笔, 胜率 ${winRate}%`);
  }
  
  // 按方向统计
  console.log(`\n↕️ 按方向统计:`);
  const longSignals = signals.filter(s => s.direction === 'long');
  const shortSignals = signals.filter(s => s.direction === 'short');
  const longWins = longSignals.filter(s => s.win).length;
  const shortWins = shortSignals.filter(s => s.win).length;
  console.log(`   做多: ${longSignals.length}笔, 胜率 ${longSignals.length > 0 ? (longWins / longSignals.length * 100).toFixed(1) : 0}%`);
  console.log(`   做空: ${shortSignals.length}笔, 胜率 ${shortSignals.length > 0 ? (shortWins / shortSignals.length * 100).toFixed(1) : 0}%`);
  
  // 按策略统计 (只显示有交易的)
  console.log(`\n📋 策略详情 (按胜率排序):`);
  console.log('-'.repeat(100));
  
  const strategyStats = new Map<string, { name: string; total: number; wins: number; direction: string }>();
  for (const sig of signals) {
    const stats = strategyStats.get(sig.strategyId) || { name: sig.strategy, total: 0, wins: 0, direction: sig.direction };
    stats.total++;
    if (sig.win) stats.wins++;
    strategyStats.set(sig.strategyId, stats);
  }
  
  const sortedStrategies = [...strategyStats.entries()]
    .map(([id, stats]) => ({ id, ...stats, winRate: stats.total > 0 ? stats.wins / stats.total * 100 : 0 }))
    .sort((a, b) => b.winRate - a.winRate);
  
  for (const s of sortedStrategies) {
    const dir = s.direction === 'long' ? '📈' : '📉';
    console.log(`${dir} ${s.name}: ${s.total}笔, 胜率 ${s.winRate.toFixed(1)}%`);
  }
  
  // 最近信号
  console.log(`\n🔔 最近 10 笔信号:`);
  console.log('-'.repeat(100));
  const recentSignals = signals.slice(-10);
  for (const sig of recentSignals) {
    const time = new Date(sig.time).toISOString().replace('T', ' ').slice(0, 16);
    const result = sig.win ? '✅' : '❌';
    const dir = sig.direction === 'long' ? '📈' : '📉';
    console.log(`${time} | ${dir} ${sig.strategy} | ${sig.regime} | ${result}`);
  }
  
  console.log('\n' + '═'.repeat(100));
}

main().catch(console.error);
