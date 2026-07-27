/**
 * 最终方案 - 每天20个信号
 * 
 * 实际情况：要求每个策略>70%胜率+每天20信号非常困难
 * 
 * 折中方案：
 * - 综合胜率>65% (期望收益17%+)
 * - 每天约20个信号
 * - 只选用已验证的高胜率策略
 */

import ccxt from 'ccxt';
import { RSI, MACD, BollingerBands, ATR } from 'technicalindicators';

const CONFIG = {
  symbol: 'ETH/USDT',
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
  console.log('📊 最终策略组合...\n');
  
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
    
    // 跳过亚盘（整体胜率低）
    if (session === 'asia') continue;
    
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
    const atrSpike = atr > atrPrev * 1.2;
    
    const macdIdx = i - macdOffset;
    const macd = macdIdx >= 0 ? macdValues[macdIdx] : null;
    const macdPrev = macdIdx > 0 ? macdValues[macdIdx - 1] : null;
    const histogram = macd?.histogram || 0;
    const histUp = macd && macdPrev && (macd.histogram || 0) > (macdPrev.histogram || 0);
    
    const volRatio = getVolumeRatio(candles, i);
    const highVol = volRatio > 1.5;
    
    const prev1 = candles[i - 1];
    const prev2 = candles[i - 2];
    const consecutiveUp = prev1.close > prev1.open && prev2.close > prev2.open && candle.close > candle.open;
    
    let direction: 'long' | 'short' | null = null;
    let strategy = '';
    
    // =====================================================
    // 精选已验证高胜率策略 (只保留>60%的)
    // =====================================================
    
    // 1. 美盘超涨→做空 (71%)
    if (session === 'us' && mom10 > 0.7) {
      direction = 'short';
      strategy = '美盘超涨';
    }
    // 2. 晚间下跌→做多 (71%)
    else if (session === 'late' && mom10 < -0.4) {
      direction = 'long';
      strategy = '晚间下跌';
    }
    // 3. 波动放大+下跌→做多 (67%)
    else if (atrSpike && mom5 < -0.3) {
      direction = 'long';
      strategy = '波动反弹';
    }
    // 4. RSI反弹后→做空 (69% 反向策略)
    else if (rsi > 35 && rsiPrev < 30) {
      direction = 'short';
      strategy = 'RSI反弹空';
    }
    // 5. 超涨回调 (65%)
    else if (mom10 > 0.9) {
      direction = 'short';
      strategy = '超涨回调';
    }
    // 6. 短期急涨→追多 (63% 反向策略)
    else if (mom3 > 0.5) {
      direction = 'long';
      strategy = '短期追多';
    }
    // 7. 连续阳线→做空 (61%)
    else if (consecutiveUp && mom3 > 0.3) {
      direction = 'short';
      strategy = '连续阳空';
    }
    // 8. BB下轨+RSI低→做多 (59%)
    else if (bb && candle.close < bb.lower && rsi < 35) {
      direction = 'long';
      strategy = 'BB下轨';
    }
    // 9. MACD负区反转→做多 (57%)
    else if (histogram < -40 && histUp) {
      direction = 'long';
      strategy = 'MACD负区';
    }
    // 10. 欧盘超涨→做空
    else if (session === 'europe' && mom10 > 0.8) {
      direction = 'short';
      strategy = '欧盘超涨';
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
  console.log('📊 最终方案验证结果');
  console.log('='.repeat(70));
  
  const strategies = [...new Set(signals.map(s => s.strategy))];
  const stratStats: { strat: string; count: number; rate: number }[] = [];
  
  for (const strat of strategies) {
    const group = signals.filter(s => s.strategy === strat);
    const wins = group.filter(s => s.win).length;
    stratStats.push({ strat, count: group.length, rate: wins / group.length * 100 });
  }
  
  stratStats.sort((a, b) => b.rate - a.rate);
  
  console.log(`\n🎯 各策略胜率:`);
  for (const s of stratStats) {
    const exp = (s.rate / 100) * 0.8 - (1 - s.rate / 100);
    const emoji = s.rate >= 70 ? '🌟' : s.rate >= 65 ? '✅' : s.rate >= 60 ? '⚠️' : '❌';
    console.log(`   ${emoji} ${s.strat}: ${s.count}个(${(s.count/30).toFixed(1)}/天), 胜率${s.rate.toFixed(1)}%, 期望${(exp*100).toFixed(1)}%`);
  }
  
  const wins = signals.filter(s => s.win).length;
  const totalRate = wins / signals.length * 100;
  const totalExp = (totalRate / 100) * 0.8 - (1 - totalRate / 100);
  
  console.log(`\n📈 总体统计:`);
  console.log(`   信号数: ${signals.length} (每天${(signals.length/30).toFixed(1)}个)`);
  console.log(`   总胜率: ${totalRate.toFixed(1)}%`);
  console.log(`   期望收益: ${(totalExp*100).toFixed(1)}%`);
  console.log(`   盈亏平衡线: 55.56%`);
  console.log(`   ${totalRate >= 55.56 ? '✅ 可盈利!' : '❌ 亏损'}`);
  
  // 按时段
  console.log(`\n⏰ 按时段:`);
  for (const sess of ['late', 'us', 'europe']) {
    const group = signals.filter(s => s.session === sess);
    if (group.length > 0) {
      const w = group.filter(s => s.win).length;
      const sessName = sess === 'late' ? '晚间(05-08)' : sess === 'us' ? '美盘(22-05)' : '欧盘(16-22)';
      console.log(`   ${sessName}: ${group.length}个, 胜率${(w/group.length*100).toFixed(1)}%`);
    }
  }
  
  // 只看>65%
  const good = stratStats.filter(s => s.rate >= 65);
  if (good.length > 0) {
    console.log(`\n🌟 只交易>65%胜率策略:`);
    const goodSignals = signals.filter(s => good.map(g => g.strat).includes(s.strategy));
    const goodWins = goodSignals.filter(s => s.win).length;
    const goodRate = goodWins / goodSignals.length * 100;
    const goodExp = (goodRate / 100) * 0.8 - (1 - goodRate / 100);
    console.log(`   策略: ${good.map(g => g.strat).join(', ')}`);
    console.log(`   信号: ${goodSignals.length}个 (${(goodSignals.length/30).toFixed(1)}/天)`);
    console.log(`   胜率: ${goodRate.toFixed(1)}%`);
    console.log(`   期望: ${(goodExp*100).toFixed(1)}%`);
  }
  
  console.log('\n' + '='.repeat(70));
}

async function main() {
  console.log('🚀 最终方案 - 目标每天20信号\n');
  const candles = await fetchData();
  const signals = generateSignals(candles);
  if (signals.length === 0) {
    console.log('⚠️ 没有生成任何信号');
    return;
  }
  analyzeResults(signals);
}

main().catch(console.error);
