/**
 * MACD 单因子回测脚本
 */

import ccxt from 'ccxt';
import { MACD } from 'technicalindicators';

const CONFIG = {
  symbol: 'BTC/USDT',
  timeframe: '5m',
  lookbackDays: 30,
  holdingPeriod: 6,  // 6根K线 = 30分钟
  cooldownBars: 2,   // 冷却期 2根K线 = 10分钟
};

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
  macdLine: number;
  signalLine: number;
  histogram: number;
  histogramPrev: number;
  histogramTrend: 'up' | 'down' | 'flat';
  priceChange10: number;
  exitPrice: number;
  win: boolean;
}

// ============================================================
// 数据获取
// ============================================================

async function fetchData(): Promise<Candle[]> {
  console.log('📥 正在获取历史数据...');
  
  const exchange = new ccxt.binance({
    enableRateLimit: true,
    options: { defaultType: 'future' },
  });

  const tfMinutes = 5;
  const totalBarsNeeded = Math.ceil((CONFIG.lookbackDays * 24 * 60) / tfMinutes);
  
  const allCandles: Candle[] = [];
  let since = Date.now() - CONFIG.lookbackDays * 24 * 60 * 60 * 1000;
  
  while (allCandles.length < totalBarsNeeded) {
    const ohlcv = await exchange.fetchOHLCV(CONFIG.symbol, CONFIG.timeframe, since, 1500);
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

  console.log(`✅ 总共获取 ${allCandles.length} 根 K 线\n`);
  return allCandles;
}

// ============================================================
// 生成信号
// ============================================================

function generateSignals(candles: Candle[]): Signal[] {
  console.log('📊 全面测试 MACD 各种策略...\n');
  
  const closes = candles.map(c => c.close);
  
  // 计算 MACD (12, 26, 9)
  const macdValues = MACD.calculate({
    values: closes,
    fastPeriod: 12,
    slowPeriod: 26,
    signalPeriod: 9,
    SimpleMAOscillator: false,
    SimpleMASignal: false,
  });
  const macdOffset = closes.length - macdValues.length;
  
  const signals: Signal[] = [];
  let lastSignalIdx = -CONFIG.cooldownBars - 1;
  
  for (let i = 35; i < candles.length - CONFIG.holdingPeriod; i++) {
    // 冷却期
    if (i - lastSignalIdx < CONFIG.cooldownBars) continue;
    
    const candle = candles[i];
    const macdIdx = i - macdOffset;
    
    if (macdIdx < 1) continue;
    
    const macd = macdValues[macdIdx];
    const macdPrev = macdValues[macdIdx - 1];
    const macdPrev2 = macdValues[macdIdx - 2];
    
    if (!macd || !macdPrev || macd.histogram === undefined || macdPrev.histogram === undefined) continue;
    
    // 计算价格变化
    const price10Ago = candles[i - 10]?.close || candle.close;
    const priceChange10 = ((candle.close - price10Ago) / price10Ago) * 100;
    
    // MACD 状态
    const histogram = macd.histogram;
    const histogramPrev = macdPrev.histogram;
    const histogramPrev2 = macdPrev2?.histogram || histogramPrev;
    
    let histogramTrend: 'up' | 'down' | 'flat' = 'flat';
    if (histogram > histogramPrev) histogramTrend = 'up';
    else if (histogram < histogramPrev) histogramTrend = 'down';
    
    let direction: 'long' | 'short' | null = null;
    let strategy = '';
    
    // === 只测试高胜率组合 ===
    
    // 1. 强负区做多 (59.3%胜率!) - histogram<-50 且向上
    if (histogram < -50 && histogramTrend === 'up') {
      direction = 'long';
      strategy = '强负区_做多';
    }
    // 2. 底背离: MACD↑ + 价格跌 (55.4%胜率)
    else if (histogram < 0 && histogramTrend === 'up' && priceChange10 < -0.3) {
      direction = 'long';
      strategy = '底背离_做多';
    }
    // 3. 强正区做空 (53.8%胜率) - histogram>50 且向下
    else if (histogram > 50 && histogramTrend === 'down') {
      direction = 'short';
      strategy = '强正区_做空';
    }
    // 4. 顶背离: MACD↓ + 价格涨
    else if (histogram > 0 && histogramTrend === 'down' && priceChange10 > 0.3) {
      direction = 'short';
      strategy = '顶背离_做空';
    }
    
    if (direction) {
      const exitCandle = candles[i + CONFIG.holdingPeriod];
      const pnl = direction === 'long' 
        ? exitCandle.close - candle.close 
        : candle.close - exitCandle.close;
      
      signals.push({
        time: candle.time,
        price: candle.close,
        direction,
        strategy,
        macdLine: macd.MACD || 0,
        signalLine: macd.signal || 0,
        histogram,
        histogramPrev,
        histogramTrend,
        priceChange10,
        exitPrice: exitCandle.close,
        win: pnl > 0,
      });
      
      lastSignalIdx = i;
    }
  }
  
  console.log(`✅ 生成 ${signals.length} 个信号\n`);
  return signals;
}

// ============================================================
// 分析结果
// ============================================================

function analyzeResults(signals: Signal[]): void {
  console.log('='.repeat(70));
  console.log('📊 MACD 单因子回测结果');
  console.log('='.repeat(70));
  
  // 总体统计
  const wins = signals.filter(s => s.win).length;
  const winRate = (wins / signals.length) * 100;
  const expectedReturn = (winRate / 100) * 0.8 - (1 - winRate / 100);
  
  console.log(`\n📈 总体统计:`);
  console.log(`   信号数: ${signals.length}`);
  console.log(`   胜率: ${winRate.toFixed(2)}%`);
  console.log(`   期望收益: ${(expectedReturn * 100).toFixed(1)}%`);
  
  // 按策略统计 (重要!)
  console.log(`\n🎯 按策略统计:`);
  const strategies = [...new Set(signals.map(s => s.strategy))];
  for (const strat of strategies) {
    const group = signals.filter(s => s.strategy === strat);
    const groupWins = group.filter(s => s.win).length;
    const groupWinRate = (groupWins / group.length * 100).toFixed(1);
    const exp = (parseFloat(groupWinRate) / 100) * 0.8 - (1 - parseFloat(groupWinRate) / 100);
    const emoji = parseFloat(groupWinRate) >= 55.56 ? '✅' : '❌';
    console.log(`   ${emoji} ${strat}: ${group.length}个, 胜率${groupWinRate}%, 期望${(exp*100).toFixed(1)}%`);
  }
  
  // 按方向统计
  const longSignals = signals.filter(s => s.direction === 'long');
  const shortSignals = signals.filter(s => s.direction === 'short');
  
  console.log(`\n🟢 做多信号:`);
  if (longSignals.length > 0) {
    const longWins = longSignals.filter(s => s.win).length;
    const longWinRate = (longWins / longSignals.length) * 100;
    console.log(`   信号数: ${longSignals.length}`);
    console.log(`   胜率: ${longWinRate.toFixed(2)}%`);
  }
  
  console.log(`\n🔴 做空信号:`);
  if (shortSignals.length > 0) {
    const shortWins = shortSignals.filter(s => s.win).length;
    const shortWinRate = (shortWins / shortSignals.length) * 100;
    console.log(`   信号数: ${shortSignals.length}`);
    console.log(`   胜率: ${shortWinRate.toFixed(2)}%`);
  }
  
  // 按 histogram 位置分析
  console.log(`\n📊 按 MACD 柱状图位置分析:`);
  
  const positionRanges = [
    { name: '强负区 (<-50)', filter: (s: Signal) => s.histogram < -50 },
    { name: '弱负区 (-50~0)', filter: (s: Signal) => s.histogram >= -50 && s.histogram < 0 },
    { name: '弱正区 (0~50)', filter: (s: Signal) => s.histogram >= 0 && s.histogram < 50 },
    { name: '强正区 (>50)', filter: (s: Signal) => s.histogram >= 50 },
  ];
  
  for (const range of positionRanges) {
    const group = signals.filter(range.filter);
    if (group.length > 0) {
      const groupWins = group.filter(s => s.win).length;
      const groupWinRate = (groupWins / group.length * 100).toFixed(1);
      console.log(`   ${range.name}: ${group.length}个, 胜率${groupWinRate}%`);
      
      // 细分做多/做空
      const longGroup = group.filter(s => s.direction === 'long');
      const shortGroup = group.filter(s => s.direction === 'short');
      if (longGroup.length > 0) {
        const w = longGroup.filter(s => s.win).length;
        console.log(`      └ 做多: ${longGroup.length}个, 胜率${(w/longGroup.length*100).toFixed(1)}%`);
      }
      if (shortGroup.length > 0) {
        const w = shortGroup.filter(s => s.win).length;
        console.log(`      └ 做空: ${shortGroup.length}个, 胜率${(w/shortGroup.length*100).toFixed(1)}%`);
      }
    }
  }
  
  // 按趋势方向分析
  console.log(`\n📊 按 MACD 趋势方向分析:`);
  const trendGroups = [
    { name: '柱状图向上', filter: (s: Signal) => s.histogramTrend === 'up' },
    { name: '柱状图向下', filter: (s: Signal) => s.histogramTrend === 'down' },
  ];
  
  for (const grp of trendGroups) {
    const group = signals.filter(grp.filter);
    if (group.length > 0) {
      const groupWins = group.filter(s => s.win).length;
      const groupWinRate = (groupWins / group.length * 100).toFixed(1);
      console.log(`   ${grp.name}: ${group.length}个, 胜率${groupWinRate}%`);
      
      const longGroup = group.filter(s => s.direction === 'long');
      const shortGroup = group.filter(s => s.direction === 'short');
      if (longGroup.length > 0) {
        const w = longGroup.filter(s => s.win).length;
        console.log(`      └ 做多: ${longGroup.length}个, 胜率${(w/longGroup.length*100).toFixed(1)}%`);
      }
      if (shortGroup.length > 0) {
        const w = shortGroup.filter(s => s.win).length;
        console.log(`      └ 做空: ${shortGroup.length}个, 胜率${(w/shortGroup.length*100).toFixed(1)}%`);
      }
    }
  }
  
  // 组合分析: 趋势 + 价格变化
  console.log(`\n📊 组合分析 (MACD趋势 + 价格变化):`);
  
  // MACD向上 + 价格跌 = 底背离?
  const combo1 = signals.filter(s => s.histogramTrend === 'up' && s.priceChange10 < -0.2);
  if (combo1.length > 0) {
    const w = combo1.filter(s => s.win).length;
    console.log(`   MACD↑ + 价格跌: ${combo1.length}个, 胜率${(w/combo1.length*100).toFixed(1)}%`);
  }
  
  // MACD向下 + 价格涨 = 顶背离?
  const combo2 = signals.filter(s => s.histogramTrend === 'down' && s.priceChange10 > 0.2);
  if (combo2.length > 0) {
    const w = combo2.filter(s => s.win).length;
    console.log(`   MACD↓ + 价格涨: ${combo2.length}个, 胜率${(w/combo2.length*100).toFixed(1)}%`);
  }
  
  // MACD向上 + 价格涨 = 同向
  const combo3 = signals.filter(s => s.histogramTrend === 'up' && s.priceChange10 > 0.2);
  if (combo3.length > 0) {
    const w = combo3.filter(s => s.win).length;
    console.log(`   MACD↑ + 价格涨: ${combo3.length}个, 胜率${(w/combo3.length*100).toFixed(1)}%`);
  }
  
  // MACD向下 + 价格跌 = 同向
  const combo4 = signals.filter(s => s.histogramTrend === 'down' && s.priceChange10 < -0.2);
  if (combo4.length > 0) {
    const w = combo4.filter(s => s.win).length;
    console.log(`   MACD↓ + 价格跌: ${combo4.length}个, 胜率${(w/combo4.length*100).toFixed(1)}%`);
  }
  
  console.log('\n' + '='.repeat(70));
}

// ============================================================
// 主函数
// ============================================================

async function main() {
  console.log('🚀 MACD 单因子回测系统\n');

  // 1. 获取数据
  const candles = await fetchData();
  
  // 2. 生成信号
  const signals = generateSignals(candles);
  
  if (signals.length === 0) {
    console.log('⚠️ 没有生成任何信号');
    return;
  }
  
  // 3. 分析结果
  analyzeResults(signals);
}

main().catch(console.error);
