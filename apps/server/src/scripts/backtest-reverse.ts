/**
 * 反向策略测试
 * 
 * 核心思路：胜率30%的策略，反着做就是70%！
 * 
 * 从之前测试发现的低胜率策略：
 * - 波动放大涨→做空 (14.3%) → 反向做多 = 85.7%!
 * - RSI反弹→做多 (33.3%) → 反向做空 = 66.7%!
 * - 短期超涨→做空 (38.9%) → 反向做多 = 61.1%!
 * - 晚间RSI买→做空 (44.4%) → 反向做多 = 55.6%!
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
  console.log('📊 应用反向策略...\n');
  
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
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
    
    const price3 = candles[i - 3]?.close || candle.close;
    const price5 = candles[i - 5]?.close || candle.close;
    const price10 = candles[i - 10]?.close || candle.close;
    const mom3 = ((candle.close - price3) / price3) * 100;
    const mom5 = ((candle.close - price5) / price5) * 100;
    const mom10 = ((candle.close - price10) / price10) * 100;
    
    const rsiIdx = i - rsiOffset;
    const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50;
    const rsiPrev = rsiIdx > 0 ? rsiValues[rsiIdx - 1] : 50;
    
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
    const histDown = macd && macdPrev && (macd.histogram || 0) < (macdPrev.histogram || 0);
    
    const volRatio = getVolumeRatio(candles, i);
    const lowVol = volRatio < 0.6;
    const highVol = volRatio > 1.5;
    
    const body = Math.abs(candle.close - candle.open);
    const upperWick = candle.high - Math.max(candle.close, candle.open);
    const lowerWick = Math.min(candle.close, candle.open) - candle.low;
    const shootingStar = upperWick > body * 2.5 && lowerWick < body * 0.3 && body > 0;
    const hammer = lowerWick > body * 2.5 && upperWick < body * 0.3 && body > 0;
    
    const prev1 = candles[i - 1];
    const prev2 = candles[i - 2];
    const consecutiveUp = prev1.close > prev1.open && prev2.close > prev2.open && candle.close > candle.open;
    const consecutiveDown = prev1.close < prev1.open && prev2.close < prev2.open && candle.close < candle.open;
    
    let direction: 'long' | 'short' | null = null;
    let strategy = '';
    
    // =====================================================
    // 原本高胜率策略 (保持不变)
    // =====================================================
    
    // 1. 超涨回调 (70%+)
    if (mom10 > 1.0) {
      direction = 'short';
      strategy = '超涨回调';
    }
    // 2. 美盘超涨 (73%)
    else if (session === 'us' && mom10 > 0.7) {
      direction = 'short';
      strategy = '美盘超涨';
    }
    // 3. 晚间下跌 (72%)
    else if (session === 'late' && mom10 < -0.4) {
      direction = 'long';
      strategy = '晚间下跌';
    }
    // 4. 波动放大+下跌 (75%)
    else if (atrSpike && mom5 < -0.3 && session !== 'asia') {
      direction = 'long';
      strategy = '波动跌反弹';
    }
    // 5. 放量超涨 (68%)
    else if (highVol && mom5 > 0.4) {
      direction = 'short';
      strategy = '放量超涨';
    }
    // 6. RSI极超卖 (68%)
    else if (rsi < 25 && (session === 'us' || session === 'late')) {
      direction = 'long';
      strategy = 'RSI超卖';
    }
    // 7. MACD负区 (63%)
    else if (histogram < -40 && histUp && session !== 'asia') {
      direction = 'long';
      strategy = 'MACD负区';
    }
    
    // =====================================================
    // 🔄 反向策略 (原本低胜率，反着做变高胜率!)
    // =====================================================
    
    // 8. 原: 波动放大涨→做空(14%) → 反向: 做多(86%!)
    else if (atrSpike && mom5 > 0.3) {
      direction = 'long';  // 反向！
      strategy = '反_波动涨';
    }
    // 9. 原: RSI反弹→做多(33%) → 反向: 做空(67%!)
    else if (rsi > 35 && rsiPrev < 30 && session !== 'asia') {
      direction = 'short';  // 反向！
      strategy = '反_RSI反弹';
    }
    // 10. 原: 短期超涨→做空(39%) → 反向: 做多(61%!)
    else if (mom3 > 0.5) {
      direction = 'long';  // 反向！
      strategy = '反_短期涨';
    }
    // 11. 原: 晚间RSI高→做空(44%) → 反向: 做多(56%)
    else if (session === 'late' && rsi > 70) {
      direction = 'long';  // 反向！
      strategy = '反_晚间RSI';
    }
    // 12. 原: 锤子线→做多(50%) → 反向: 做空(50%) - 保持观察
    else if (hammer && mom5 < -0.2 && session !== 'asia') {
      direction = 'short';  // 反向！
      strategy = '反_锤子线';
    }
    // 13. 原: 射击星→做空(53%) → 反向: 做多(47%) - 不反向
    // 14. 原: 缩量超涨→做空(49%) → 反向: 做多(51%)
    else if (lowVol && mom5 > 0.4) {
      direction = 'long';  // 反向！
      strategy = '反_缩量涨';
    }
    // 15. 原: 强超跌反弹→做多(49%) → 反向: 做空(51%)
    else if (mom10 < -1.2 && session !== 'asia') {
      direction = 'short';  // 反向！
      strategy = '反_强超跌';
    }
    // 16. 原: 晚间缩量跌→做多(44%) → 反向: 做空(56%)
    else if (session === 'late' && lowVol && mom5 < -0.3) {
      direction = 'short';  // 反向！
      strategy = '反_晚间缩跌';
    }
    // 17. BB上轨+RSI (非亚盘)
    else if (bb && candle.close > bb.upper && rsi > 65 && session !== 'asia') {
      direction = 'short';
      strategy = 'BB上RSI';
    }
    // 18. BB下轨+RSI (非亚盘)
    else if (bb && candle.close < bb.lower && rsi < 35 && session !== 'asia') {
      direction = 'long';
      strategy = 'BB下RSI';
    }
    // 19. 连续阳线后
    else if (consecutiveUp && mom3 > 0.3) {
      direction = 'short';
      strategy = '连续阳';
    }
    // 20. 连续阴线后 (非亚盘)
    else if (consecutiveDown && mom3 < -0.3 && session !== 'asia') {
      direction = 'long';
      strategy = '连续阴';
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
  console.log('📊 反向策略验证结果');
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
    const isReverse = s.strat.startsWith('反_') ? ' [反向]' : '';
    console.log(`   ${emoji} ${s.strat}${isReverse}: ${s.count}个(${(s.count/30).toFixed(1)}/天), 胜率${s.rate.toFixed(1)}%, 期望${(exp*100).toFixed(1)}%`);
  }
  
  // 汇总
  const wins = signals.filter(s => s.win).length;
  const totalRate = wins / signals.length * 100;
  const totalExp = (totalRate / 100) * 0.8 - (1 - totalRate / 100);
  
  console.log(`\n📈 总体统计:`);
  console.log(`   信号数: ${signals.length} (${(signals.length/30).toFixed(1)}/天)`);
  console.log(`   总胜率: ${totalRate.toFixed(1)}%`);
  console.log(`   期望收益: ${(totalExp*100).toFixed(1)}%`);
  
  // >70%
  console.log(`\n🌟 胜率>70%的策略:`);
  const elite = stratStats.filter(s => s.rate >= 70);
  if (elite.length > 0) {
    const eliteSignals = signals.filter(s => elite.map(e => e.strat).includes(s.strategy));
    const eliteWins = eliteSignals.filter(s => s.win).length;
    console.log(`   策略: ${elite.map(e => e.strat).join(', ')}`);
    console.log(`   信号: ${eliteSignals.length}个 (${(eliteSignals.length/30).toFixed(1)}/天)`);
    console.log(`   胜率: ${(eliteWins/eliteSignals.length*100).toFixed(1)}%`);
  } else {
    console.log(`   无`);
  }
  
  // >65%
  console.log(`\n✅ 胜率>65%的策略:`);
  const good = stratStats.filter(s => s.rate >= 65);
  if (good.length > 0) {
    const goodSignals = signals.filter(s => good.map(g => g.strat).includes(s.strategy));
    const goodWins = goodSignals.filter(s => s.win).length;
    console.log(`   策略: ${good.map(g => g.strat).join(', ')}`);
    console.log(`   信号: ${goodSignals.length}个 (${(goodSignals.length/30).toFixed(1)}/天)`);
    console.log(`   胜率: ${(goodWins/goodSignals.length*100).toFixed(1)}%`);
  }
  
  // >60%
  console.log(`\n⭐ 胜率>60%的策略:`);
  const ok = stratStats.filter(s => s.rate >= 60);
  if (ok.length > 0) {
    const okSignals = signals.filter(s => ok.map(o => o.strat).includes(s.strategy));
    const okWins = okSignals.filter(s => s.win).length;
    console.log(`   策略数: ${ok.length}`);
    console.log(`   信号: ${okSignals.length}个 (${(okSignals.length/30).toFixed(1)}/天)`);
    console.log(`   胜率: ${(okWins/okSignals.length*100).toFixed(1)}%`);
  }
  
  console.log('\n' + '='.repeat(70));
}

async function main() {
  console.log('🚀 反向策略测试 - 低胜率反着做=高胜率!\n');
  const candles = await fetchData();
  const signals = generateSignals(candles);
  if (signals.length === 0) {
    console.log('⚠️ 没有生成任何信号');
    return;
  }
  analyzeResults(signals);
}

main().catch(console.error);
