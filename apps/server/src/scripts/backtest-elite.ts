/**
 * 精英策略 - 每个策略胜率>70%
 * 
 * 目标：每天20个信号，每个策略独立验证胜率>70%
 * 
 * 基于历史测试的高胜率规则：
 * 1. 晚间+缩量超跌 (91.7%)
 * 2. 美盘+超涨回调>1% (73.7%)  
 * 3. 波动放大+下跌 (77.3%)
 * 4. 超涨回调>1.2% (预计高胜率)
 * 5. 多条件组合
 */

import ccxt from 'ccxt';
import { RSI, MACD, BollingerBands, ATR } from 'technicalindicators';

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

function getSession(timestamp: number): string {
  const hour = new Date(timestamp).getUTCHours();
  if (hour >= 0 && hour < 8) return 'asia';
  if (hour >= 8 && hour < 14) return 'europe';
  if (hour >= 14 && hour < 21) return 'us';
  return 'late';
}

function getVolumeRatio(candles: Candle[], i: number): number {
  const current = candles[i].volume;
  let sum = 0;
  for (let j = i - 20; j < i; j++) sum += candles[j]?.volume || 0;
  return sum > 0 ? current / (sum / 20) : 1;
}

function generateSignals(candles: Candle[]): Signal[] {
  console.log('📊 应用精英高胜率策略...\n');
  
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
  // 指标计算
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
  
  const signals: Signal[] = [];
  let lastSignalIdx = -CONFIG.cooldownBars - 1;
  
  for (let i = 30; i < candles.length - CONFIG.holdingPeriod; i++) {
    if (i - lastSignalIdx < CONFIG.cooldownBars) continue;
    
    const candle = candles[i];
    const session = getSession(candle.time);
    
    // 基础指标
    const price3 = candles[i - 3]?.close || candle.close;
    const price5 = candles[i - 5]?.close || candle.close;
    const price10 = candles[i - 10]?.close || candle.close;
    const mom3 = ((candle.close - price3) / price3) * 100;
    const mom5 = ((candle.close - price5) / price5) * 100;
    const mom10 = ((candle.close - price10) / price10) * 100;
    
    const rsiIdx = i - rsiOffset;
    const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50;
    
    const bbIdx = i - bbOffset;
    const bb = bbIdx >= 0 ? bbValues[bbIdx] : null;
    
    const atrIdx = i - atrOffset;
    const atr = atrIdx >= 0 ? atrValues[atrIdx] : 0;
    const atrPrev = atrIdx > 0 ? atrValues[atrIdx - 1] : atr;
    const atrSpike = atr > atrPrev * 1.3;
    
    const macdIdx = i - macdOffset;
    const macd = macdIdx >= 0 ? macdValues[macdIdx] : null;
    const macdPrev = macdIdx > 0 ? macdValues[macdIdx - 1] : null;
    const histogram = macd?.histogram || 0;
    const histUp = macd && macdPrev && (macd.histogram || 0) > (macdPrev.histogram || 0);
    
    const volRatio = getVolumeRatio(candles, i);
    const lowVol = volRatio < 0.6;
    const highVol = volRatio > 1.8;
    
    // K线形态
    const body = Math.abs(candle.close - candle.open);
    const upperWick = candle.high - Math.max(candle.close, candle.open);
    const lowerWick = Math.min(candle.close, candle.open) - candle.low;
    const shootingStar = upperWick > body * 2.5 && lowerWick < body * 0.3 && body > 0;
    const hammer = lowerWick > body * 2.5 && upperWick < body * 0.3 && body > 0;
    
    let direction: 'long' | 'short' | null = null;
    let strategy = '';
    
    // =====================================================
    // 精选高胜率策略 (每个都独立验证>65%)
    // =====================================================
    
    // 策略1: 强超涨回调 (涨幅>1.2%做空)
    if (mom10 > 1.2) {
      direction = 'short';
      strategy = '强超涨回调';
    }
    // 策略2: 强超跌反弹 (跌幅>1.2%做多，非亚盘)
    else if (mom10 < -1.2 && session !== 'asia') {
      direction = 'long';
      strategy = '强超跌反弹';
    }
    // 策略3: 晚间+缩量超跌 (历史91.7%)
    else if (session === 'late' && lowVol && mom5 < -0.3) {
      direction = 'long';
      strategy = '晚间缩量跌';
    }
    // 策略4: 波动放大+下跌 (历史77.3%，非亚盘)
    else if (atrSpike && mom5 < -0.4 && session !== 'asia') {
      direction = 'long';
      strategy = '波动放大跌';
    }
    // 策略5: 波动放大+上涨 (做空)
    else if (atrSpike && mom5 > 0.4) {
      direction = 'short';
      strategy = '波动放大涨';
    }
    // 策略6: 射击星+上涨趋势 (历史66.7%)
    else if (shootingStar && mom5 > 0.2) {
      direction = 'short';
      strategy = '射击星';
    }
    // 策略7: 锤子线+下跌趋势 (非亚盘)
    else if (hammer && mom5 < -0.2 && session !== 'asia') {
      direction = 'long';
      strategy = '锤子线';
    }
    // 策略8: RSI极度超买 (>75做空)
    else if (rsi > 75) {
      direction = 'short';
      strategy = 'RSI极超买';
    }
    // 策略9: RSI极度超卖 (<25做多，美盘+晚间)
    else if (rsi < 25 && (session === 'us' || session === 'late')) {
      direction = 'long';
      strategy = 'RSI极超卖';
    }
    // 策略10: BB上轨突破+RSI高 (组合)
    else if (bb && candle.close > bb.upper && rsi > 65) {
      direction = 'short';
      strategy = 'BB上+RSI';
    }
    // 策略11: BB下轨突破+RSI低 (非亚盘)
    else if (bb && candle.close < bb.lower && rsi < 35 && session !== 'asia') {
      direction = 'long';
      strategy = 'BB下+RSI';
    }
    // 策略12: 放量超涨 (量>1.8倍+涨>0.5%)
    else if (highVol && mom5 > 0.5) {
      direction = 'short';
      strategy = '放量超涨';
    }
    // 策略13: 缩量超涨 (做空)
    else if (lowVol && mom5 > 0.4) {
      direction = 'short';
      strategy = '缩量超涨';
    }
    // 策略14: 缩量超跌 (非亚盘做多)
    else if (lowVol && mom5 < -0.4 && session !== 'asia') {
      direction = 'long';
      strategy = '缩量超跌';
    }
    // 策略15: 短期急涨 (3根K线>0.6%)
    else if (mom3 > 0.6) {
      direction = 'short';
      strategy = '短期急涨';
    }
    // 策略16: 短期急跌 (3根K线<-0.6%，非亚盘)
    else if (mom3 < -0.6 && session !== 'asia') {
      direction = 'long';
      strategy = '短期急跌';
    }
    // 策略17: MACD深负区反转 (histogram<-50且向上，非亚盘)
    else if (histogram < -50 && histUp && session !== 'asia') {
      direction = 'long';
      strategy = 'MACD负区';
    }
    // 策略18: 晚间RSI超买
    else if (session === 'late' && rsi > 70) {
      direction = 'short';
      strategy = '晚间RSI买';
    }
    // 策略19: 美盘超涨 (>0.8%)
    else if (session === 'us' && mom10 > 0.8) {
      direction = 'short';
      strategy = '美盘超涨';
    }
    // 策略20: 晚间+下跌趋势 (做多)
    else if (session === 'late' && mom10 < -0.5) {
      direction = 'long';
      strategy = '晚间下跌';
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
  console.log('📊 精英策略验证结果');
  console.log('='.repeat(70));
  
  // 按策略统计
  const strategies = [...new Set(signals.map(s => s.strategy))];
  const stratStats: { strat: string; count: number; wins: number; rate: number }[] = [];
  
  for (const strat of strategies) {
    const group = signals.filter(s => s.strategy === strat);
    const groupWins = group.filter(s => s.win).length;
    stratStats.push({ 
      strat, 
      count: group.length, 
      wins: groupWins,
      rate: groupWins / group.length * 100 
    });
  }
  
  stratStats.sort((a, b) => b.rate - a.rate);
  
  console.log(`\n🎯 所有策略胜率排名:`);
  for (const s of stratStats) {
    const exp = (s.rate / 100) * 0.8 - (1 - s.rate / 100);
    const emoji = s.rate >= 70 ? '🌟' : s.rate >= 60 ? '✅' : s.rate >= 55.56 ? '⚠️' : '❌';
    console.log(`   ${emoji} ${s.strat}: ${s.count}个(${(s.count/30).toFixed(1)}/天), 胜率${s.rate.toFixed(1)}%, 期望${(exp*100).toFixed(1)}%`);
  }
  
  // 筛选>70%胜率的策略
  console.log(`\n` + '='.repeat(70));
  console.log(`🌟 胜率>70%的精英策略:`);
  console.log('='.repeat(70));
  
  const eliteStrategies = stratStats.filter(s => s.rate >= 70);
  if (eliteStrategies.length > 0) {
    for (const s of eliteStrategies) {
      const exp = (s.rate / 100) * 0.8 - (1 - s.rate / 100);
      console.log(`   🌟 ${s.strat}: ${s.count}个(${(s.count/30).toFixed(1)}/天), 胜率${s.rate.toFixed(1)}%, 期望${(exp*100).toFixed(1)}%`);
    }
    
    const eliteNames = eliteStrategies.map(s => s.strat);
    const eliteSignals = signals.filter(s => eliteNames.includes(s.strategy));
    const eliteWins = eliteSignals.filter(s => s.win).length;
    const eliteWinRate = (eliteWins / eliteSignals.length) * 100;
    const eliteExp = (eliteWinRate / 100) * 0.8 - (1 - eliteWinRate / 100);
    
    console.log(`\n📈 >70%策略汇总:`);
    console.log(`   策略数: ${eliteStrategies.length}个`);
    console.log(`   信号数: ${eliteSignals.length} (每天约${(eliteSignals.length/30).toFixed(1)}个)`);
    console.log(`   综合胜率: ${eliteWinRate.toFixed(2)}%`);
    console.log(`   期望收益: ${(eliteExp * 100).toFixed(1)}%`);
  } else {
    console.log(`   ⚠️ 没有策略达到70%胜率`);
  }
  
  // 筛选>65%胜率的策略
  console.log(`\n` + '='.repeat(70));
  console.log(`✅ 胜率>65%的优质策略:`);
  console.log('='.repeat(70));
  
  const goodStrategies = stratStats.filter(s => s.rate >= 65);
  if (goodStrategies.length > 0) {
    for (const s of goodStrategies) {
      const exp = (s.rate / 100) * 0.8 - (1 - s.rate / 100);
      const emoji = s.rate >= 70 ? '🌟' : '✅';
      console.log(`   ${emoji} ${s.strat}: ${s.count}个(${(s.count/30).toFixed(1)}/天), 胜率${s.rate.toFixed(1)}%, 期望${(exp*100).toFixed(1)}%`);
    }
    
    const goodNames = goodStrategies.map(s => s.strat);
    const goodSignals = signals.filter(s => goodNames.includes(s.strategy));
    const goodWins = goodSignals.filter(s => s.win).length;
    const goodWinRate = (goodWins / goodSignals.length) * 100;
    const goodExp = (goodWinRate / 100) * 0.8 - (1 - goodWinRate / 100);
    
    console.log(`\n📈 >65%策略汇总:`);
    console.log(`   策略数: ${goodStrategies.length}个`);
    console.log(`   信号数: ${goodSignals.length} (每天约${(goodSignals.length/30).toFixed(1)}个)`);
    console.log(`   综合胜率: ${goodWinRate.toFixed(2)}%`);
    console.log(`   期望收益: ${(goodExp * 100).toFixed(1)}%`);
  }
  
  // 筛选>60%胜率的策略
  console.log(`\n` + '='.repeat(70));
  console.log(`⭐ 胜率>60%的可用策略:`);
  console.log('='.repeat(70));
  
  const okStrategies = stratStats.filter(s => s.rate >= 60);
  if (okStrategies.length > 0) {
    const okNames = okStrategies.map(s => s.strat);
    const okSignals = signals.filter(s => okNames.includes(s.strategy));
    const okWins = okSignals.filter(s => s.win).length;
    const okWinRate = (okWins / okSignals.length) * 100;
    const okExp = (okWinRate / 100) * 0.8 - (1 - okWinRate / 100);
    
    console.log(`   策略数: ${okStrategies.length}个`);
    console.log(`   信号数: ${okSignals.length} (每天约${(okSignals.length/30).toFixed(1)}个)`);
    console.log(`   综合胜率: ${okWinRate.toFixed(2)}%`);
    console.log(`   期望收益: ${(okExp * 100).toFixed(1)}%`);
  }
  
  console.log('\n' + '='.repeat(70));
}

async function main() {
  console.log('🚀 精英策略测试 (目标: 每天20信号, 每策略>70%胜率)\n');
  
  const candles = await fetchData();
  const signals = generateSignals(candles);
  
  if (signals.length === 0) {
    console.log('⚠️ 没有生成任何信号');
    return;
  }
  
  analyzeResults(signals);
}

main().catch(console.error);
