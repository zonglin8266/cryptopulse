/**
 * 扩展精英策略V2
 * 
 * 基于V1发现的高胜率规则，增加更多组合变体：
 * - 波动放大跌 (75%)
 * - 美盘超涨 (73.3%)
 * - 晚间下跌 (72.7%)
 * - 强超涨回调 (70.2%)
 * 
 * 目标：扩展到每天20个信号，保持>65%胜率
 */

import ccxt from 'ccxt';
import { RSI, MACD, BollingerBands, ATR, EMA } from 'technicalindicators';

const CONFIG = {
  symbol: 'BTC/USDT',
  timeframe: '5m',
  lookbackDays: 30,
  holdingPeriod: 6,
  cooldownBars: 1,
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
  session: string;
  exitPrice: number;
  win: boolean;
}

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

function getSession(timestamp: number): { session: string; hour: number } {
  const hour = new Date(timestamp).getUTCHours();
  let session: string;
  if (hour >= 0 && hour < 8) session = 'asia';
  else if (hour >= 8 && hour < 14) session = 'europe';
  else if (hour >= 14 && hour < 21) session = 'us';
  else session = 'late';
  return { session, hour };
}

function getVolumeRatio(candles: Candle[], i: number): number {
  const current = candles[i].volume;
  let sum = 0;
  for (let j = i - 20; j < i; j++) sum += candles[j]?.volume || 0;
  return sum > 0 ? current / (sum / 20) : 1;
}

function generateSignals(candles: Candle[]): Signal[] {
  console.log('📊 扩展精英策略V2...\n');
  
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
  // 指标
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const rsiOffset = closes.length - rsiValues.length;
  
  const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbOffset = closes.length - bbValues.length;
  
  const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const atrOffset = closes.length - atrValues.length;
  
  const macdValues = MACD.calculate({
    values: closes, fastPeriod: 12, slowPeriod: 26, signalPeriod: 9,
    SimpleMAOscillator: false, SimpleMASignal: false,
  });
  const macdOffset = closes.length - macdValues.length;
  
  const ema20 = EMA.calculate({ values: closes, period: 20 });
  const emaOffset = closes.length - ema20.length;
  
  const signals: Signal[] = [];
  let lastSignalIdx = -CONFIG.cooldownBars - 1;
  
  for (let i = 30; i < candles.length - CONFIG.holdingPeriod; i++) {
    if (i - lastSignalIdx < CONFIG.cooldownBars) continue;
    
    const candle = candles[i];
    const { session, hour } = getSession(candle.time);
    
    // 动量计算
    const price3 = candles[i - 3]?.close || candle.close;
    const price5 = candles[i - 5]?.close || candle.close;
    const price10 = candles[i - 10]?.close || candle.close;
    const price20 = candles[i - 20]?.close || candle.close;
    const mom3 = ((candle.close - price3) / price3) * 100;
    const mom5 = ((candle.close - price5) / price5) * 100;
    const mom10 = ((candle.close - price10) / price10) * 100;
    const mom20 = ((candle.close - price20) / price20) * 100;
    
    // RSI
    const rsiIdx = i - rsiOffset;
    const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50;
    const rsiPrev = rsiIdx > 0 ? rsiValues[rsiIdx - 1] : 50;
    
    // BB
    const bbIdx = i - bbOffset;
    const bb = bbIdx >= 0 ? bbValues[bbIdx] : null;
    const bbWidth = bb ? (bb.upper - bb.lower) / bb.middle * 100 : 0;
    
    // ATR
    const atrIdx = i - atrOffset;
    const atr = atrIdx >= 0 ? atrValues[atrIdx] : 0;
    const atrPrev = atrIdx > 0 ? atrValues[atrIdx - 1] : atr;
    const atrSpike = atr > atrPrev * 1.2;
    
    // MACD
    const macdIdx = i - macdOffset;
    const macd = macdIdx >= 0 ? macdValues[macdIdx] : null;
    const macdPrev = macdIdx > 0 ? macdValues[macdIdx - 1] : null;
    const histogram = macd?.histogram || 0;
    const histUp = macd && macdPrev && (macd.histogram || 0) > (macdPrev.histogram || 0);
    const histDown = macd && macdPrev && (macd.histogram || 0) < (macdPrev.histogram || 0);
    
    // EMA
    const emaIdx = i - emaOffset;
    const ema = emaIdx >= 0 ? ema20[emaIdx] : candle.close;
    const aboveEma = candle.close > ema;
    const belowEma = candle.close < ema;
    
    // 成交量
    const volRatio = getVolumeRatio(candles, i);
    const lowVol = volRatio < 0.6;
    const highVol = volRatio > 1.5;
    const veryHighVol = volRatio > 2.0;
    
    // K线形态
    const body = Math.abs(candle.close - candle.open);
    const totalRange = candle.high - candle.low;
    const upperWick = candle.high - Math.max(candle.close, candle.open);
    const lowerWick = Math.min(candle.close, candle.open) - candle.low;
    const isBullish = candle.close > candle.open;
    const isBearish = candle.close < candle.open;
    const bigBody = body > totalRange * 0.7;
    const doji = body < totalRange * 0.1 && totalRange > 0;
    
    // 连续K线判断
    const prev1 = candles[i - 1];
    const prev2 = candles[i - 2];
    const consecutiveUp = prev1.close > prev1.open && prev2.close > prev2.open && isBullish;
    const consecutiveDown = prev1.close < prev1.open && prev2.close < prev2.open && isBearish;
    
    let direction: 'long' | 'short' | null = null;
    let strategy = '';
    
    // =====================================================
    // 已验证高胜率核心策略 (>70%)
    // =====================================================
    
    // 1. 强超涨回调 (70.2%) - 放宽到1.0%
    if (mom10 > 1.0) {
      direction = 'short';
      strategy = '超涨回调';
    }
    // 2. 美盘超涨 (73.3%) - 放宽到0.7%
    else if (session === 'us' && mom10 > 0.7) {
      direction = 'short';
      strategy = '美盘超涨';
    }
    // 3. 晚间下跌 (72.7%) - 放宽到-0.4%
    else if (session === 'late' && mom10 < -0.4) {
      direction = 'long';
      strategy = '晚间下跌';
    }
    // 4. 波动放大+下跌 (75%) - 非亚盘
    else if (atrSpike && mom5 < -0.3 && session !== 'asia') {
      direction = 'long';
      strategy = '波动反转多';
    }
    
    // =====================================================
    // 扩展策略 - 基于高胜率规则的变体
    // =====================================================
    
    // 5. 欧盘超涨 (类似美盘)
    else if (session === 'europe' && mom10 > 0.8) {
      direction = 'short';
      strategy = '欧盘超涨';
    }
    // 6. 放量超涨 (68.4%)
    else if (highVol && mom5 > 0.4) {
      direction = 'short';
      strategy = '放量超涨';
    }
    // 7. RSI极超卖反弹 (68.2%) - 美盘+晚间
    else if (rsi < 28 && (session === 'us' || session === 'late')) {
      direction = 'long';
      strategy = 'RSI超卖';
    }
    // 8. 连续3阳后做空
    else if (consecutiveUp && mom3 > 0.3) {
      direction = 'short';
      strategy = '连续阳线';
    }
    // 9. 连续3阴后做多 (非亚盘)
    else if (consecutiveDown && mom3 < -0.3 && session !== 'asia') {
      direction = 'long';
      strategy = '连续阴线';
    }
    // 10. BB上轨+RSI高+上涨趋势
    else if (bb && candle.close > bb.upper && rsi > 68 && mom5 > 0.2) {
      direction = 'short';
      strategy = 'BB+RSI空';
    }
    // 11. BB下轨+RSI低+下跌趋势 (非亚盘)
    else if (bb && candle.close < bb.lower && rsi < 32 && mom5 < -0.2 && session !== 'asia') {
      direction = 'long';
      strategy = 'BB+RSI多';
    }
    // 12. MACD负区反转 (63.6%)
    else if (histogram < -40 && histUp && session !== 'asia') {
      direction = 'long';
      strategy = 'MACD负区';
    }
    // 13. MACD正区反转
    else if (histogram > 40 && histDown) {
      direction = 'short';
      strategy = 'MACD正区';
    }
    // 14. 放量大阳后回调
    else if (veryHighVol && bigBody && isBullish && mom3 > 0.4) {
      direction = 'short';
      strategy = '放量大阳';
    }
    // 15. 放量大阴后反弹 (非亚盘)
    else if (veryHighVol && bigBody && isBearish && mom3 < -0.4 && session !== 'asia') {
      direction = 'long';
      strategy = '放量大阴';
    }
    // 16. BB收窄+突破上轨
    else if (bb && bbWidth < 2 && candle.close > bb.upper) {
      direction = 'short';
      strategy = 'BB收窄空';
    }
    // 17. BB收窄+突破下轨 (非亚盘)
    else if (bb && bbWidth < 2 && candle.close < bb.lower && session !== 'asia') {
      direction = 'long';
      strategy = 'BB收窄多';
    }
    // 18. RSI从超买回落
    else if (rsi < 68 && rsiPrev > 72) {
      direction = 'short';
      strategy = 'RSI回落';
    }
    // 19. RSI从超卖反弹 (非亚盘)
    else if (rsi > 32 && rsiPrev < 28 && session !== 'asia') {
      direction = 'long';
      strategy = 'RSI反弹';
    }
    // 20. 晚间RSI超买
    else if (session === 'late' && rsi > 72) {
      direction = 'short';
      strategy = '晚间RSI高';
    }
    // 21. 美盘RSI超卖
    else if (session === 'us' && rsi < 30) {
      direction = 'long';
      strategy = '美盘RSI低';
    }
    // 22. 短期急涨 (>0.5% in 3根K线)
    else if (mom3 > 0.5) {
      direction = 'short';
      strategy = '短期急涨';
    }
    // 23. 短期急跌 (非亚盘)
    else if (mom3 < -0.5 && session !== 'asia') {
      direction = 'long';
      strategy = '短期急跌';
    }
    // 24. 20周期超涨
    else if (mom20 > 1.5) {
      direction = 'short';
      strategy = '长周期涨';
    }
    // 25. 20周期超跌 (非亚盘)
    else if (mom20 < -1.5 && session !== 'asia') {
      direction = 'long';
      strategy = '长周期跌';
    }
    // 26. Doji+上涨趋势后做空
    else if (doji && mom5 > 0.3) {
      direction = 'short';
      strategy = 'Doji空';
    }
    // 27. Doji+下跌趋势后做多 (非亚盘)
    else if (doji && mom5 < -0.3 && session !== 'asia') {
      direction = 'long';
      strategy = 'Doji多';
    }
    // 28. 低于EMA20且RSI低 (非亚盘)
    else if (belowEma && rsi < 40 && mom5 < -0.2 && session !== 'asia') {
      direction = 'long';
      strategy = 'EMA下多';
    }
    // 29. 高于EMA20且RSI高
    else if (aboveEma && rsi > 60 && mom5 > 0.2) {
      direction = 'short';
      strategy = 'EMA上空';
    }
    // 30. 缩量+下跌 (非亚盘)
    else if (lowVol && mom5 < -0.3 && session !== 'asia') {
      direction = 'long';
      strategy = '缩量跌';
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
        session,
        exitPrice: exitCandle.close,
        win: pnl > 0,
      });
      
      lastSignalIdx = i;
    }
  }
  
  console.log(`✅ 生成 ${signals.length} 个信号\n`);
  return signals;
}

function analyzeResults(signals: Signal[]): void {
  console.log('='.repeat(70));
  console.log('📊 扩展精英策略V2验证结果');
  console.log('='.repeat(70));
  
  const strategies = [...new Set(signals.map(s => s.strategy))];
  const stratStats: { strat: string; count: number; rate: number }[] = [];
  
  for (const strat of strategies) {
    const group = signals.filter(s => s.strategy === strat);
    const wins = group.filter(s => s.win).length;
    stratStats.push({ strat, count: group.length, rate: wins / group.length * 100 });
  }
  
  stratStats.sort((a, b) => b.rate - a.rate);
  
  console.log(`\n🎯 所有策略胜率排名:`);
  for (const s of stratStats) {
    const exp = (s.rate / 100) * 0.8 - (1 - s.rate / 100);
    const emoji = s.rate >= 70 ? '🌟' : s.rate >= 65 ? '✅' : s.rate >= 60 ? '⚠️' : '❌';
    console.log(`   ${emoji} ${s.strat}: ${s.count}个(${(s.count/30).toFixed(1)}/天), 胜率${s.rate.toFixed(1)}%, 期望${(exp*100).toFixed(1)}%`);
  }
  
  // >70% 策略
  console.log(`\n` + '='.repeat(70));
  console.log(`🌟 胜率>70%的策略:`);
  const elite = stratStats.filter(s => s.rate >= 70);
  if (elite.length > 0) {
    const eliteSignals = signals.filter(s => elite.map(e => e.strat).includes(s.strategy));
    const eliteWins = eliteSignals.filter(s => s.win).length;
    const eliteRate = eliteWins / eliteSignals.length * 100;
    console.log(`   策略: ${elite.map(e => e.strat).join(', ')}`);
    console.log(`   信号: ${eliteSignals.length}个 (${(eliteSignals.length/30).toFixed(1)}/天)`);
    console.log(`   胜率: ${eliteRate.toFixed(1)}%`);
  }
  
  // >65% 策略
  console.log(`\n` + '='.repeat(70));
  console.log(`✅ 胜率>65%的策略:`);
  const good = stratStats.filter(s => s.rate >= 65);
  if (good.length > 0) {
    const goodSignals = signals.filter(s => good.map(g => g.strat).includes(s.strategy));
    const goodWins = goodSignals.filter(s => s.win).length;
    const goodRate = goodWins / goodSignals.length * 100;
    console.log(`   策略: ${good.map(g => g.strat).join(', ')}`);
    console.log(`   信号: ${goodSignals.length}个 (${(goodSignals.length/30).toFixed(1)}/天)`);
    console.log(`   胜率: ${goodRate.toFixed(1)}%`);
  }
  
  // >60% 策略
  console.log(`\n` + '='.repeat(70));
  console.log(`⭐ 胜率>60%的策略:`);
  const ok = stratStats.filter(s => s.rate >= 60);
  if (ok.length > 0) {
    const okSignals = signals.filter(s => ok.map(o => o.strat).includes(s.strategy));
    const okWins = okSignals.filter(s => s.win).length;
    const okRate = okWins / okSignals.length * 100;
    console.log(`   策略数: ${ok.length}`);
    console.log(`   信号: ${okSignals.length}个 (${(okSignals.length/30).toFixed(1)}/天)`);
    console.log(`   胜率: ${okRate.toFixed(1)}%`);
  }
  
  console.log('\n' + '='.repeat(70));
}

async function main() {
  console.log('🚀 扩展精英策略V2\n');
  const candles = await fetchData();
  const signals = generateSignals(candles);
  if (signals.length === 0) {
    console.log('⚠️ 没有生成任何信号');
    return;
  }
  analyzeResults(signals);
}

main().catch(console.error);
