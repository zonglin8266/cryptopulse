/**
 * 整合所有高胜率因子的最终策略
 * 
 * 高胜率因子汇总：
 * 1. CVD强涨做空 (58.49%) - 318个/月
 * 2. MACD强负区做多 (59.4%) - 128个/月
 * 3. 超涨回调做空 (84.2%) - 19个/月
 * 4. 波动放大做多 (77.3%) - 22个/月
 * 5. 射击星做空 (66.7%) - 18个/月
 * 6. 缩量超涨做空 (57.2%) - 145个/月
 * 7. 缩量超跌做多 (57.3%) - 110个/月
 */

import ccxt from 'ccxt';
import { MACD, ATR } from 'technicalindicators';

const CONFIG = {
  symbol: 'BTC/USDT',
  timeframe: '5m',
  lookbackDays: 30,
  holdingPeriod: 6,
  cooldownBars: 2,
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
  confidence: 'high' | 'medium';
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

// CVD 计算
function calculateCVD(candles: Candle[]): number[] {
  const cvd: number[] = [];
  let cumulative = 0;
  
  for (const candle of candles) {
    let delta: number;
    if (candle.close > candle.open) {
      delta = candle.volume;
    } else if (candle.close < candle.open) {
      delta = -candle.volume;
    } else {
      const range = candle.high - candle.low;
      delta = range > 0 ? candle.volume * ((candle.close - candle.low) / range * 2 - 1) : 0;
    }
    cumulative += delta;
    cvd.push(cumulative);
  }
  
  return cvd;
}

// 成交量异常
function getVolumeSpike(candles: Candle[], i: number, lookback = 20): number {
  const current = candles[i].volume;
  let sum = 0;
  for (let j = i - lookback; j < i; j++) {
    sum += candles[j]?.volume || 0;
  }
  const avg = sum / lookback;
  return avg > 0 ? current / avg : 1;
}

// 射击星形态
function isShootingStar(candle: Candle): boolean {
  const body = Math.abs(candle.close - candle.open);
  const range = candle.high - candle.low;
  const upperShadow = candle.high - Math.max(candle.open, candle.close);
  const lowerShadow = Math.min(candle.open, candle.close) - candle.low;
  
  return upperShadow > body * 2 && lowerShadow < body * 0.5 && body > 0 && candle.close < candle.open;
}

function generateSignals(candles: Candle[]): Signal[] {
  console.log('📊 整合高胜率因子生成信号...\n');
  
  const closes = candles.map(c => c.close);
  
  // MACD
  const macdValues = MACD.calculate({
    values: closes,
    fastPeriod: 12,
    slowPeriod: 26,
    signalPeriod: 9,
    SimpleMAOscillator: false,
    SimpleMASignal: false,
  });
  const macdOffset = closes.length - macdValues.length;
  
  // ATR
  const atrValues = ATR.calculate({
    high: candles.map(c => c.high),
    low: candles.map(c => c.low),
    close: closes,
    period: 14,
  });
  const atrOffset = closes.length - atrValues.length;
  
  // CVD
  const cvdValues = calculateCVD(candles);
  
  const signals: Signal[] = [];
  let lastSignalIdx = -CONFIG.cooldownBars - 1;
  
  for (let i = 35; i < candles.length - CONFIG.holdingPeriod; i++) {
    if (i - lastSignalIdx < CONFIG.cooldownBars) continue;
    
    const candle = candles[i];
    
    // 计算各指标
    const price10Ago = candles[i - 10]?.close || candle.close;
    const momentum = ((candle.close - price10Ago) / price10Ago) * 100;
    
    const cvdNow = cvdValues[i];
    const cvd10Ago = cvdValues[i - 10] || cvdNow;
    const cvdChange = cvdNow - cvd10Ago;
    const cvdChangePercent = Math.abs(cvd10Ago) > 0 ? (cvdChange / Math.abs(cvd10Ago)) * 100 : 0;
    
    const macdIdx = i - macdOffset;
    const macd = macdIdx >= 0 ? macdValues[macdIdx] : null;
    const macdPrev = macdIdx > 0 ? macdValues[macdIdx - 1] : null;
    const histogram = macd?.histogram || 0;
    const histogramTrend = macd && macdPrev && macd.histogram !== undefined && macdPrev.histogram !== undefined
      ? (macd.histogram > macdPrev.histogram ? 'up' : 'down')
      : 'flat';
    
    const atrIdx = i - atrOffset;
    const atrNow = atrIdx >= 0 ? atrValues[atrIdx] : 0;
    const atr5Ago = atrIdx >= 5 ? atrValues[atrIdx - 5] : atrNow;
    const atrChange = atr5Ago > 0 ? (atrNow - atr5Ago) / atr5Ago * 100 : 0;
    
    const volumeSpike = getVolumeSpike(candles, i);
    const shootingStar = isShootingStar(candle);
    
    let direction: 'long' | 'short' | null = null;
    let strategy = '';
    let confidence: 'high' | 'medium' = 'medium';
    
    // === 高置信度策略 (>65%胜率) ===
    
    // 1. 超涨回调做空 (84.2%)
    if (momentum > 1.0) {
      direction = 'short';
      strategy = '超涨回调_做空';
      confidence = 'high';
    }
    // 2. 波动放大做多 (77.3%) - ATR放大30%+ 且 价格下跌
    else if (atrChange > 30 && momentum < -0.3) {
      direction = 'long';
      strategy = '波动放大_做多';
      confidence = 'high';
    }
    // 3. 射击星做空 (66.7%)
    else if (shootingStar && momentum > 0.2) {
      direction = 'short';
      strategy = '射击星_做空';
      confidence = 'high';
    }
    
    // === 中置信度策略 (55-65%胜率) ===
    
    // 4. CVD强涨做空 (58.49%)
    else if (cvdChange > 0 && cvdChangePercent >= 5) {
      direction = 'short';
      strategy = 'CVD强涨_做空';
      confidence = 'medium';
    }
    // 5. MACD强负区做多 (59.4%)
    else if (histogram < -50 && histogramTrend === 'up') {
      direction = 'long';
      strategy = 'MACD强负区_做多';
      confidence = 'medium';
    }
    // 6. 缩量超涨做空 (57.2%)
    else if (volumeSpike < 0.5 && momentum > 0.3) {
      direction = 'short';
      strategy = '缩量超涨_做空';
      confidence = 'medium';
    }
    // 7. 缩量超跌做多 (57.3%)
    else if (volumeSpike < 0.5 && momentum < -0.3) {
      direction = 'long';
      strategy = '缩量超跌_做多';
      confidence = 'medium';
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
        confidence,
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
  console.log('📊 最终整合策略回测结果');
  console.log('='.repeat(70));
  
  const wins = signals.filter(s => s.win).length;
  const winRate = (wins / signals.length) * 100;
  const expectedReturn = (winRate / 100) * 0.8 - (1 - winRate / 100);
  
  console.log(`\n📈 总体统计:`);
  console.log(`   信号数: ${signals.length}`);
  console.log(`   胜率: ${winRate.toFixed(2)}%`);
  console.log(`   期望收益: ${(expectedReturn * 100).toFixed(1)}%`);
  
  // 按置信度分类
  console.log(`\n🎯 按置信度分类:`);
  for (const conf of ['high', 'medium'] as const) {
    const group = signals.filter(s => s.confidence === conf);
    if (group.length > 0) {
      const groupWins = group.filter(s => s.win).length;
      const groupWinRate = (groupWins / group.length * 100).toFixed(1);
      const exp = (parseFloat(groupWinRate) / 100) * 0.8 - (1 - parseFloat(groupWinRate) / 100);
      const emoji = parseFloat(groupWinRate) >= 55.56 ? '✅' : '❌';
      const label = conf === 'high' ? '高置信度(>65%)' : '中置信度(55-65%)';
      console.log(`   ${emoji} ${label}: ${group.length}个, 胜率${groupWinRate}%, 期望${(exp*100).toFixed(1)}%`);
    }
  }
  
  // 按策略统计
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
    console.log(`   信号数: ${longSignals.length}, 胜率: ${(longWins/longSignals.length*100).toFixed(2)}%`);
  }
  
  console.log(`\n🔴 做空信号:`);
  if (shortSignals.length > 0) {
    const shortWins = shortSignals.filter(s => s.win).length;
    console.log(`   信号数: ${shortSignals.length}, 胜率: ${(shortWins/shortSignals.length*100).toFixed(2)}%`);
  }
  
  // 只看高置信度
  console.log(`\n⭐ 只交易高置信度信号:`);
  const highConf = signals.filter(s => s.confidence === 'high');
  if (highConf.length > 0) {
    const highWins = highConf.filter(s => s.win).length;
    const highWinRate = (highWins / highConf.length * 100);
    const highExp = (highWinRate / 100) * 0.8 - (1 - highWinRate / 100);
    console.log(`   信号数: ${highConf.length} (每天约${(highConf.length/30).toFixed(1)}个)`);
    console.log(`   胜率: ${highWinRate.toFixed(2)}%`);
    console.log(`   期望收益: ${(highExp * 100).toFixed(1)}%`);
  }
  
  console.log('\n' + '='.repeat(70));
}

async function main() {
  console.log('🚀 整合高胜率因子的最终策略\n');
  
  const candles = await fetchData();
  const signals = generateSignals(candles);
  
  if (signals.length === 0) {
    console.log('⚠️ 没有生成任何信号');
    return;
  }
  
  analyzeResults(signals);
}

main().catch(console.error);
