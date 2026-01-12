/**
 * ETH 因子组合网格搜索 - 3个月回测
 * 测试多因子组合，找出高胜率策略
 */

import ccxt from 'ccxt';
import { RSI, BollingerBands, EMA, ATR, MACD, SMA } from 'technicalindicators';

const CONFIG = {
  symbol: 'ETH/USDT',
  lookbackDays: 90,
  minSignals: 20, // 组合策略信号较少，降低阈值
  minWinRate: 60, // 只输出 60% 以上的组合
};

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface ComboResult {
  id: string;
  name: string;
  direction: 'long' | 'short';
  factors: string[];
  wins: number;
  losses: number;
  total: number;
  winRate: number;
}

type Session = 'asia' | 'europe' | 'us' | 'late';

interface MarketContext {
  price: number;
  open: number;
  high: number;
  low: number;
  close: number;
  // RSI
  rsi: number;
  // 动量
  mom3: number;
  mom5: number;
  mom10: number;
  mom20: number;
  // 布林带
  bbUpper: number | null;
  bbLower: number | null;
  bbMiddle: number | null;
  bbWidth: number;
  bbPosition: number; // -1 下轨, 0 中轨, 1 上轨
  // EMA
  ema20: number | null;
  ema50: number | null;
  priceVsEma20: number; // 价格相对 EMA20 的偏离百分比
  // ATR
  atr: number;
  atrSpike: boolean;
  // 成交量
  volRatio: number;
  volSpike: boolean;
  // K线形态
  doji: boolean;
  hammer: boolean;
  shootingStar: boolean;
  bigGreen: boolean;
  bigRed: boolean;
  // MACD
  macdHist: number;
  macdHistUp: boolean;
  macdCrossUp: boolean;
  macdCrossDown: boolean;
  // 时段
  session: Session;
  // 趋势
  trend: 'up' | 'down' | 'sideways';
}

// 因子定义
interface Factor {
  id: string;
  name: string;
  check: (ctx: MarketContext) => boolean;
}

// 做多因子
const LONG_FACTORS: Factor[] = [
  // RSI 因子
  { id: 'rsi_oversold', name: 'RSI<30', check: (ctx) => ctx.rsi < 30 },
  { id: 'rsi_deep_oversold', name: 'RSI<25', check: (ctx) => ctx.rsi < 25 },
  { id: 'rsi_recovering', name: 'RSI30-40回升', check: (ctx) => ctx.rsi >= 30 && ctx.rsi < 40 },
  
  // 布林带因子
  { id: 'bb_below_lower', name: 'BB下轨下', check: (ctx) => ctx.bbLower !== null && ctx.price < ctx.bbLower },
  { id: 'bb_touch_lower', name: 'BB触下轨', check: (ctx) => ctx.bbLower !== null && ctx.price <= ctx.bbLower * 1.002 },
  { id: 'bb_squeeze', name: 'BB收窄<2%', check: (ctx) => ctx.bbWidth < 2 },
  
  // 动量因子
  { id: 'mom5_neg', name: '5期动量<-0.3%', check: (ctx) => ctx.mom5 < -0.3 },
  { id: 'mom5_deep_neg', name: '5期动量<-0.5%', check: (ctx) => ctx.mom5 < -0.5 },
  { id: 'mom10_neg', name: '10期动量<-0.5%', check: (ctx) => ctx.mom10 < -0.5 },
  { id: 'mom10_deep_neg', name: '10期动量<-1%', check: (ctx) => ctx.mom10 < -1 },
  
  // EMA 因子
  { id: 'below_ema20', name: '低于EMA20', check: (ctx) => ctx.ema20 !== null && ctx.price < ctx.ema20 },
  { id: 'deep_below_ema20', name: '低于EMA20>0.5%', check: (ctx) => ctx.priceVsEma20 < -0.5 },
  
  // 成交量因子
  { id: 'low_vol', name: '缩量<0.6', check: (ctx) => ctx.volRatio < 0.6 },
  { id: 'vol_spike_down', name: '放量下跌', check: (ctx) => ctx.volSpike && ctx.mom5 < -0.3 },
  
  // K线形态
  { id: 'doji', name: 'Doji', check: (ctx) => ctx.doji },
  { id: 'hammer', name: '锤子线', check: (ctx) => ctx.hammer },
  { id: 'big_red', name: '大阴线', check: (ctx) => ctx.bigRed },
  
  // MACD 因子
  { id: 'macd_cross_up', name: 'MACD金叉', check: (ctx) => ctx.macdCrossUp },
  { id: 'macd_hist_up', name: 'MACD柱上升', check: (ctx) => ctx.macdHist < 0 && ctx.macdHistUp },
  
  // ATR 因子
  { id: 'atr_spike', name: 'ATR放大', check: (ctx) => ctx.atrSpike },
  
  // 趋势因子
  { id: 'downtrend', name: '下跌趋势', check: (ctx) => ctx.trend === 'down' },
  { id: 'sideways', name: '震荡', check: (ctx) => ctx.trend === 'sideways' },
  
  // 时段因子
  { id: 'late_session', name: '晚盘', check: (ctx) => ctx.session === 'late' },
  { id: 'asia_session', name: '亚盘', check: (ctx) => ctx.session === 'asia' },
  { id: 'europe_session', name: '欧盘', check: (ctx) => ctx.session === 'europe' },
];

// 做空因子
const SHORT_FACTORS: Factor[] = [
  // RSI 因子
  { id: 'rsi_overbought', name: 'RSI>70', check: (ctx) => ctx.rsi > 70 },
  { id: 'rsi_deep_overbought', name: 'RSI>75', check: (ctx) => ctx.rsi > 75 },
  { id: 'rsi_high', name: 'RSI65-70', check: (ctx) => ctx.rsi >= 65 && ctx.rsi < 70 },
  
  // 布林带因子
  { id: 'bb_above_upper', name: 'BB上轨上', check: (ctx) => ctx.bbUpper !== null && ctx.price > ctx.bbUpper },
  { id: 'bb_touch_upper', name: 'BB触上轨', check: (ctx) => ctx.bbUpper !== null && ctx.price >= ctx.bbUpper * 0.998 },
  { id: 'bb_squeeze', name: 'BB收窄<2%', check: (ctx) => ctx.bbWidth < 2 },
  
  // 动量因子
  { id: 'mom5_pos', name: '5期动量>0.3%', check: (ctx) => ctx.mom5 > 0.3 },
  { id: 'mom5_strong_pos', name: '5期动量>0.5%', check: (ctx) => ctx.mom5 > 0.5 },
  { id: 'mom10_pos', name: '10期动量>0.5%', check: (ctx) => ctx.mom10 > 0.5 },
  { id: 'mom10_strong_pos', name: '10期动量>1%', check: (ctx) => ctx.mom10 > 1 },
  { id: 'mom20_strong_pos', name: '20期动量>1.5%', check: (ctx) => ctx.mom20 > 1.5 },
  
  // EMA 因子
  { id: 'above_ema20', name: '高于EMA20', check: (ctx) => ctx.ema20 !== null && ctx.price > ctx.ema20 },
  { id: 'deep_above_ema20', name: '高于EMA20>0.5%', check: (ctx) => ctx.priceVsEma20 > 0.5 },
  
  // 成交量因子
  { id: 'high_vol', name: '放量>1.5', check: (ctx) => ctx.volRatio > 1.5 },
  { id: 'vol_spike_up', name: '放量上涨', check: (ctx) => ctx.volSpike && ctx.mom5 > 0.3 },
  
  // K线形态
  { id: 'doji', name: 'Doji', check: (ctx) => ctx.doji },
  { id: 'shooting_star', name: '射击星', check: (ctx) => ctx.shootingStar },
  { id: 'big_green', name: '大阳线', check: (ctx) => ctx.bigGreen },
  
  // MACD 因子
  { id: 'macd_cross_down', name: 'MACD死叉', check: (ctx) => ctx.macdCrossDown },
  { id: 'macd_hist_down', name: 'MACD柱下降', check: (ctx) => ctx.macdHist > 0 && !ctx.macdHistUp },
  
  // ATR 因子
  { id: 'atr_spike', name: 'ATR放大', check: (ctx) => ctx.atrSpike },
  
  // 趋势因子
  { id: 'uptrend', name: '上涨趋势', check: (ctx) => ctx.trend === 'up' },
  { id: 'sideways', name: '震荡', check: (ctx) => ctx.trend === 'sideways' },
  
  // 时段因子
  { id: 'us_session', name: '美盘', check: (ctx) => ctx.session === 'us' },
  { id: 'europe_session', name: '欧盘', check: (ctx) => ctx.session === 'europe' },
  { id: 'late_session', name: '晚盘', check: (ctx) => ctx.session === 'late' },
];

function getSession(timestamp: number): Session {
  const hour = new Date(timestamp).getUTCHours();
  if (hour >= 0 && hour < 8) return 'asia';
  if (hour >= 8 && hour < 14) return 'europe';
  if (hour >= 14 && hour < 21) return 'us';
  return 'late';
}

async function fetchData(): Promise<Candle[]> {
  console.log(`📥 正在获取 ${CONFIG.symbol} 1m 历史数据 (${CONFIG.lookbackDays} 天)...`);
  
  const exchange = new ccxt.binance({
    enableRateLimit: true,
    options: { defaultType: 'future' },
  });

  const totalBarsNeeded = CONFIG.lookbackDays * 24 * 60 + 100;
  const allCandles: Candle[] = [];
  let since = Date.now() - (CONFIG.lookbackDays + 1) * 24 * 60 * 60 * 1000;
  
  while (allCandles.length < totalBarsNeeded) {
    const ohlcv = await exchange.fetchOHLCV(CONFIG.symbol, '1m', since, 1500);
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
    
    if (allCandles.length % 10000 === 0) {
      console.log(`  已获取 ${allCandles.length} 根 K 线...`);
    }
  }

  console.log(`✅ 总共获取 ${allCandles.length} 根 1m K 线`);
  
  const aggregated = aggregate10m(allCandles);
  console.log(`✅ 聚合为 ${aggregated.length} 根 10m K 线\n`);
  
  return aggregated;
}

function aggregate10m(m1Candles: Candle[]): Candle[] {
  const result: Candle[] = [];
  const grouped = new Map<number, Candle[]>();
  
  for (const candle of m1Candles) {
    const period = Math.floor(candle.time / (10 * 60 * 1000)) * (10 * 60 * 1000);
    if (!grouped.has(period)) {
      grouped.set(period, []);
    }
    grouped.get(period)!.push(candle);
  }
  
  for (const [time, candles] of grouped.entries()) {
    if (candles.length < 5) continue;
    result.push({
      time,
      open: candles[0].open,
      high: Math.max(...candles.map(c => c.high)),
      low: Math.min(...candles.map(c => c.low)),
      close: candles[candles.length - 1].close,
      volume: candles.reduce((sum, c) => sum + c.volume, 0),
    });
  }
  
  return result.sort((a, b) => a.time - b.time);
}

// 预计算所有指标
function precomputeIndicators(candles: Candle[]) {
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const ema20Values = EMA.calculate({ values: closes, period: 20 });
  const ema50Values = EMA.calculate({ values: closes, period: 50 });
  const sma20Values = SMA.calculate({ values: closes, period: 20 });
  const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const macdValues = MACD.calculate({
    values: closes,
    fastPeriod: 12,
    slowPeriod: 26,
    signalPeriod: 9,
    SimpleMAOscillator: false,
    SimpleMASignal: false,
  });
  
  return {
    rsi: rsiValues,
    rsiOffset: closes.length - rsiValues.length,
    bb: bbValues,
    bbOffset: closes.length - bbValues.length,
    ema20: ema20Values,
    ema20Offset: closes.length - ema20Values.length,
    ema50: ema50Values,
    ema50Offset: closes.length - ema50Values.length,
    sma20: sma20Values,
    sma20Offset: closes.length - sma20Values.length,
    atr: atrValues,
    atrOffset: closes.length - atrValues.length,
    macd: macdValues,
    macdOffset: closes.length - macdValues.length,
  };
}

// 构建市场上下文
function buildContext(candles: Candle[], i: number, indicators: ReturnType<typeof precomputeIndicators>): MarketContext {
  const candle = candles[i];
  
  // 动量
  const price3 = candles[i - 3]?.close || candle.close;
  const price5 = candles[i - 5]?.close || candle.close;
  const price10 = candles[i - 10]?.close || candle.close;
  const price20 = candles[i - 20]?.close || candle.close;
  const mom3 = ((candle.close - price3) / price3) * 100;
  const mom5 = ((candle.close - price5) / price5) * 100;
  const mom10 = ((candle.close - price10) / price10) * 100;
  const mom20 = ((candle.close - price20) / price20) * 100;
  
  // RSI
  const rsiIdx = i - indicators.rsiOffset;
  const rsi = rsiIdx >= 0 ? indicators.rsi[rsiIdx] : 50;
  
  // 布林带
  const bbIdx = i - indicators.bbOffset;
  const bb = bbIdx >= 0 ? indicators.bb[bbIdx] : null;
  const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 5;
  let bbPosition = 0;
  if (bb) {
    if (candle.close > bb.upper) bbPosition = 1;
    else if (candle.close < bb.lower) bbPosition = -1;
  }
  
  // EMA
  const ema20Idx = i - indicators.ema20Offset;
  const ema20 = ema20Idx >= 0 ? indicators.ema20[ema20Idx] : null;
  const ema50Idx = i - indicators.ema50Offset;
  const ema50 = ema50Idx >= 0 ? indicators.ema50[ema50Idx] : null;
  const priceVsEma20 = ema20 ? ((candle.close - ema20) / ema20) * 100 : 0;
  
  // ATR
  const atrIdx = i - indicators.atrOffset;
  const atr = atrIdx >= 0 ? indicators.atr[atrIdx] : 0;
  const atrPrev = atrIdx > 0 ? indicators.atr[atrIdx - 1] : atr;
  const atrSpike = atr > atrPrev * 1.3;
  
  // 成交量
  let volSum = 0;
  for (let j = i - 20; j < i; j++) volSum += candles[j]?.volume || 0;
  const avgVol = volSum / 20;
  const volRatio = avgVol > 0 ? candle.volume / avgVol : 1;
  const volSpike = volRatio > 1.8;
  
  // K线形态
  const body = Math.abs(candle.close - candle.open);
  const range = candle.high - candle.low;
  const upperWick = candle.high - Math.max(candle.close, candle.open);
  const lowerWick = Math.min(candle.close, candle.open) - candle.low;
  const doji = range > 0 && body / range < 0.1;
  const hammer = lowerWick > body * 2.5 && upperWick < body * 0.3 && body > 0;
  const shootingStar = upperWick > body * 2.5 && lowerWick < body * 0.3 && body > 0;
  const bigGreen = candle.close > candle.open && body / candle.open > 0.005;
  const bigRed = candle.close < candle.open && body / candle.open > 0.005;
  
  // MACD
  const macdIdx = i - indicators.macdOffset;
  const macd = macdIdx >= 0 ? indicators.macd[macdIdx] : null;
  const macdPrev = macdIdx > 0 ? indicators.macd[macdIdx - 1] : null;
  const macdHist = macd?.histogram || 0;
  const macdHistUp = macd && macdPrev ? (macd.histogram || 0) > (macdPrev.histogram || 0) : false;
  const macdCrossUp = macdPrev && macd && (macdPrev.histogram || 0) < 0 && (macd.histogram || 0) >= 0;
  const macdCrossDown = macdPrev && macd && (macdPrev.histogram || 0) > 0 && (macd.histogram || 0) <= 0;
  
  // 趋势判断 (基于 EMA20 斜率)
  let trend: 'up' | 'down' | 'sideways' = 'sideways';
  if (ema20Idx > 5) {
    const ema20_5ago = indicators.ema20[ema20Idx - 5];
    const emaTrend = ((ema20! - ema20_5ago) / ema20_5ago) * 100;
    if (emaTrend > 0.2) trend = 'up';
    else if (emaTrend < -0.2) trend = 'down';
  }
  
  return {
    price: candle.close,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    rsi,
    mom3,
    mom5,
    mom10,
    mom20,
    bbUpper: bb?.upper || null,
    bbLower: bb?.lower || null,
    bbMiddle: bb?.middle || null,
    bbWidth,
    bbPosition,
    ema20,
    ema50,
    priceVsEma20,
    atr,
    atrSpike,
    volRatio,
    volSpike,
    doji,
    hammer,
    shootingStar,
    bigGreen,
    bigRed,
    macdHist,
    macdHistUp,
    macdCrossUp,
    macdCrossDown,
    session: getSession(candle.time),
    trend,
  };
}

// 测试因子组合
function testCombo(
  candles: Candle[],
  indicators: ReturnType<typeof precomputeIndicators>,
  factors: Factor[],
  direction: 'long' | 'short'
): ComboResult {
  let wins = 0;
  let losses = 0;
  let lastSignalIdx = -6;
  
  for (let i = 55; i < candles.length - 1; i++) {
    if (i - lastSignalIdx < 5) continue;
    
    const ctx = buildContext(candles, i, indicators);
    
    // 所有因子必须同时满足
    const allMatch = factors.every(f => f.check(ctx));
    if (!allMatch) continue;
    
    const exitCandle = candles[i + 1];
    const win = direction === 'long'
      ? exitCandle.close > candles[i].close
      : exitCandle.close < candles[i].close;
    
    if (win) wins++;
    else losses++;
    
    lastSignalIdx = i;
  }
  
  const total = wins + losses;
  return {
    id: factors.map(f => f.id).join('+'),
    name: factors.map(f => f.name).join(' + '),
    direction,
    factors: factors.map(f => f.id),
    wins,
    losses,
    total,
    winRate: total > 0 ? (wins / total) * 100 : 0,
  };
}

// 生成所有 2 因子和 3 因子组合
function generateCombos(factors: Factor[], maxSize: number): Factor[][] {
  const combos: Factor[][] = [];
  
  // 2 因子组合
  for (let i = 0; i < factors.length; i++) {
    for (let j = i + 1; j < factors.length; j++) {
      combos.push([factors[i], factors[j]]);
    }
  }
  
  // 3 因子组合
  if (maxSize >= 3) {
    for (let i = 0; i < factors.length; i++) {
      for (let j = i + 1; j < factors.length; j++) {
        for (let k = j + 1; k < factors.length; k++) {
          combos.push([factors[i], factors[j], factors[k]]);
        }
      }
    }
  }
  
  return combos;
}

async function main() {
  console.log(`\n${'═'.repeat(70)}`);
  console.log(`  ETH 因子组合网格搜索 (${CONFIG.lookbackDays} 天)`);
  console.log(`${'═'.repeat(70)}\n`);
  
  try {
    const candles = await fetchData();
    const indicators = precomputeIndicators(candles);
    
    const longCombos = generateCombos(LONG_FACTORS, 3);
    const shortCombos = generateCombos(SHORT_FACTORS, 3);
    
    console.log(`📊 测试做多组合: ${longCombos.length} 个`);
    console.log(`📊 测试做空组合: ${shortCombos.length} 个`);
    console.log(`📊 总计: ${longCombos.length + shortCombos.length} 个组合\n`);
    
    const allResults: ComboResult[] = [];
    let tested = 0;
    const totalCombos = longCombos.length + shortCombos.length;
    
    // 测试做多组合
    console.log('测试做多组合...');
    for (const combo of longCombos) {
      const result = testCombo(candles, indicators, combo, 'long');
      if (result.total >= CONFIG.minSignals && result.winRate >= CONFIG.minWinRate) {
        allResults.push(result);
      }
      tested++;
      if (tested % 500 === 0) {
        console.log(`  进度: ${tested}/${totalCombos} (${((tested/totalCombos)*100).toFixed(1)}%)`);
      }
    }
    
    // 测试做空组合
    console.log('测试做空组合...');
    for (const combo of shortCombos) {
      const result = testCombo(candles, indicators, combo, 'short');
      if (result.total >= CONFIG.minSignals && result.winRate >= CONFIG.minWinRate) {
        allResults.push(result);
      }
      tested++;
      if (tested % 500 === 0) {
        console.log(`  进度: ${tested}/${totalCombos} (${((tested/totalCombos)*100).toFixed(1)}%)`);
      }
    }
    
    // 按胜率排序
    allResults.sort((a, b) => b.winRate - a.winRate);
    
    // 输出结果
    console.log(`\n${'═'.repeat(70)}`);
    console.log(`  🏆 高胜率因子组合 (胜率 >= ${CONFIG.minWinRate}%, 信号 >= ${CONFIG.minSignals})`);
    console.log(`${'═'.repeat(70)}`);
    console.log(`  找到 ${allResults.length} 个高胜率组合\n`);
    
    // 输出前 20 个
    const top20 = allResults.slice(0, 20);
    for (let i = 0; i < top20.length; i++) {
      const r = top20[i];
      const emoji = r.winRate >= 70 ? '🥇' : r.winRate >= 65 ? '🥈' : '🥉';
      console.log(`  ${i + 1}. ${emoji} [${r.direction.toUpperCase()}] ${r.name}`);
      console.log(`     胜率: ${r.winRate.toFixed(1)}% | 信号: ${r.total} | 胜/负: ${r.wins}/${r.losses}`);
    }
    
    // 分类统计
    const longResults = allResults.filter(r => r.direction === 'long');
    const shortResults = allResults.filter(r => r.direction === 'short');
    
    console.log(`\n${'═'.repeat(70)}`);
    console.log(`  📊 分类统计`);
    console.log(`${'═'.repeat(70)}`);
    console.log(`  高胜率做多组合: ${longResults.length} 个`);
    console.log(`  高胜率做空组合: ${shortResults.length} 个`);
    
    // 输出最优做多组合
    if (longResults.length > 0) {
      console.log(`\n  === 最优做多组合 TOP 10 ===`);
      for (let i = 0; i < Math.min(10, longResults.length); i++) {
        const r = longResults[i];
        console.log(`  ${i + 1}. ${r.name}`);
        console.log(`     胜率: ${r.winRate.toFixed(1)}% | 信号: ${r.total}`);
      }
    }
    
    // 输出最优做空组合
    if (shortResults.length > 0) {
      console.log(`\n  === 最优做空组合 TOP 10 ===`);
      for (let i = 0; i < Math.min(10, shortResults.length); i++) {
        const r = shortResults[i];
        console.log(`  ${i + 1}. ${r.name}`);
        console.log(`     胜率: ${r.winRate.toFixed(1)}% | 信号: ${r.total}`);
      }
    }
    
    // 输出可用的策略配置
    console.log(`\n${'═'.repeat(70)}`);
    console.log(`  📋 推荐 ETH 策略配置 (前 12 个)`);
    console.log(`${'═'.repeat(70)}\n`);
    
    const top12 = allResults.slice(0, 12);
    console.log(`export const ETH_ELITE_COMBOS = [`);
    for (const r of top12) {
      console.log(`  {`);
      console.log(`    id: 'ETH_${r.id.toUpperCase().replace(/\+/g, '_')}',`);
      console.log(`    name: '${r.name}',`);
      console.log(`    direction: '${r.direction}',`);
      console.log(`    factors: [${r.factors.map(f => `'${f}'`).join(', ')}],`);
      console.log(`    holdingPeriod: '10m',`);
      console.log(`    historicalWinRate: ${r.winRate.toFixed(1)},`);
      console.log(`    signalCount: ${r.total},`);
      console.log(`    enabled: true,`);
      console.log(`  },`);
    }
    console.log(`];`);
    
    console.log(`\n${'═'.repeat(70)}\n`);
    
  } catch (error) {
    console.error('回测失败:', error);
  }
}

main();
