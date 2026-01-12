/**
 * 最终整合策略验证
 * 
 * 整合所有发现的高胜率规则：
 * 
 * ⭐ 顺向高胜率 (>65%):
 * 1. 晚间 + 缩量超跌 → 做多 (100%)
 * 2. 美盘 + 超涨回调 → 做空 (73.7%)
 * 3. 晚间 + CVD强涨 → 做空 (68%)
 * 4. 美盘 + 缩量超涨 → 做空 (65.3%)
 * 5. 晚间 + RSI超买 → 做空 (65%)
 * 6. 欧盘 + CVD强涨 → 做空 (64.4%)
 * 7. 美盘 + CVD强涨 → 做空 (61.1%)
 * 
 * 🔄 反向高胜率:
 * 8. 欧盘 + RSI超卖 → 反向做空 (60.7%)
 * 9. 欧盘 + 缩量超涨 → 反向做多 (58.8%)
 * 
 * ❌ 避免:
 * - 亚盘整体
 * - 北京11:00, 17:00, 9:00
 */

import ccxt from 'ccxt';
import { RSI, MACD } from 'technicalindicators';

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
  session: string;
  hour: number;
  tier: 'S' | 'A' | 'B';  // S=超高胜率, A=高胜率, B=中高胜率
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

function calculateCVD(candles: Candle[]): number[] {
  const cvd: number[] = [];
  let cumulative = 0;
  for (const c of candles) {
    const delta = c.close > c.open ? c.volume : c.close < c.open ? -c.volume : 0;
    cumulative += delta;
    cvd.push(cumulative);
  }
  return cvd;
}

function getVolumeSpike(candles: Candle[], i: number): number {
  const current = candles[i].volume;
  let sum = 0;
  for (let j = i - 20; j < i; j++) sum += candles[j]?.volume || 0;
  return sum > 0 ? current / (sum / 20) : 1;
}

function generateSignals(candles: Candle[]): Signal[] {
  console.log('📊 应用最终整合策略...\n');
  
  const closes = candles.map(c => c.close);
  
  // RSI
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const rsiOffset = closes.length - rsiValues.length;
  
  // MACD
  const macdValues = MACD.calculate({
    values: closes, fastPeriod: 12, slowPeriod: 26, signalPeriod: 9,
    SimpleMAOscillator: false, SimpleMASignal: false,
  });
  const macdOffset = closes.length - macdValues.length;
  
  // CVD
  const cvdValues = calculateCVD(candles);
  
  const signals: Signal[] = [];
  let lastSignalIdx = -CONFIG.cooldownBars - 1;
  
  // 避免的小时 (UTC)
  const avoidHours = [3, 9, 1];  // 北京11:00, 17:00, 9:00
  
  for (let i = 30; i < candles.length - CONFIG.holdingPeriod; i++) {
    if (i - lastSignalIdx < CONFIG.cooldownBars) continue;
    
    const candle = candles[i];
    const { session, hour } = getSession(candle.time);
    
    // 避免低胜率时段
    if (avoidHours.includes(hour)) continue;
    
    // 计算指标
    const price10Ago = candles[i - 10]?.close || candle.close;
    const momentum = ((candle.close - price10Ago) / price10Ago) * 100;
    
    const rsiIdx = i - rsiOffset;
    const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50;
    
    const macdIdx = i - macdOffset;
    const macd = macdIdx >= 0 ? macdValues[macdIdx] : null;
    const macdPrev = macdIdx > 0 ? macdValues[macdIdx - 1] : null;
    const histogram = macd?.histogram || 0;
    const histogramUp = macd && macdPrev && macd.histogram !== undefined && macdPrev.histogram !== undefined
      && macd.histogram > macdPrev.histogram;
    
    const cvdNow = cvdValues[i];
    const cvd10Ago = cvdValues[i - 10] || cvdNow;
    const cvdChange = cvdNow - cvd10Ago;
    const cvdChangePercent = Math.abs(cvd10Ago) > 0 ? (cvdChange / Math.abs(cvd10Ago)) * 100 : 0;
    const cvdStrong = cvdChange > 0 && cvdChangePercent >= 5;
    
    const volumeSpike = getVolumeSpike(candles, i);
    const lowVolume = volumeSpike < 0.5;
    
    let direction: 'long' | 'short' | null = null;
    let strategy = '';
    let tier: 'S' | 'A' | 'B' = 'B';
    
    // =====================================================
    // S级策略 (胜率>70%)
    // =====================================================
    
    // 1. 晚间 + 缩量超跌 → 做多 (100%)
    if (session === 'late' && lowVolume && momentum < -0.3) {
      direction = 'long';
      strategy = 'S_晚间缩量超跌';
      tier = 'S';
    }
    // 2. 美盘 + 超涨回调 → 做空 (73.7%)
    else if (session === 'us' && momentum > 1.0) {
      direction = 'short';
      strategy = 'S_美盘超涨回调';
      tier = 'S';
    }
    
    // =====================================================
    // A级策略 (胜率65-70%)
    // =====================================================
    
    // 3. 晚间 + CVD强涨 → 做空 (68%)
    else if (session === 'late' && cvdStrong) {
      direction = 'short';
      strategy = 'A_晚间CVD强涨';
      tier = 'A';
    }
    // 4. 美盘 + 缩量超涨 → 做空 (65.3%)
    else if (session === 'us' && lowVolume && momentum > 0.3) {
      direction = 'short';
      strategy = 'A_美盘缩量超涨';
      tier = 'A';
    }
    // 5. 晚间 + RSI超买 → 做空 (65%)
    else if (session === 'late' && rsi > 70) {
      direction = 'short';
      strategy = 'A_晚间RSI超买';
      tier = 'A';
    }
    
    // =====================================================
    // B级策略 (胜率60-65%)
    // =====================================================
    
    // 6. 欧盘 + CVD强涨 → 做空 (64.4%)
    else if (session === 'europe' && cvdStrong) {
      direction = 'short';
      strategy = 'B_欧盘CVD强涨';
      tier = 'B';
    }
    // 7. 美盘 + CVD强涨 → 做空 (61.1%)
    else if (session === 'us' && cvdStrong) {
      direction = 'short';
      strategy = 'B_美盘CVD强涨';
      tier = 'B';
    }
    // 8. 欧盘 + RSI超卖 → 反向做空 (60.7%)
    else if (session === 'europe' && rsi < 30) {
      direction = 'short';  // 反向！
      strategy = 'B_欧盘RSI超卖反向';
      tier = 'B';
    }
    // 9. 美盘 + MACD强负区 → 做多 (59.6%)
    else if (session === 'us' && histogram < -50 && histogramUp) {
      direction = 'long';
      strategy = 'B_美盘MACD负区';
      tier = 'B';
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
        hour,
        tier,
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
  console.log('📊 最终整合策略验证结果');
  console.log('='.repeat(70));
  
  const wins = signals.filter(s => s.win).length;
  const winRate = (wins / signals.length) * 100;
  const expectedReturn = (winRate / 100) * 0.8 - (1 - winRate / 100);
  
  console.log(`\n📈 总体统计:`);
  console.log(`   信号数: ${signals.length} (每天约${(signals.length/30).toFixed(1)}个)`);
  console.log(`   胜率: ${winRate.toFixed(2)}%`);
  console.log(`   期望收益: ${(expectedReturn * 100).toFixed(1)}%`);
  
  // 按等级统计
  console.log(`\n🏆 按策略等级统计:`);
  for (const tier of ['S', 'A', 'B'] as const) {
    const group = signals.filter(s => s.tier === tier);
    if (group.length > 0) {
      const groupWins = group.filter(s => s.win).length;
      const groupWinRate = (groupWins / group.length * 100).toFixed(1);
      const exp = (parseFloat(groupWinRate) / 100) * 0.8 - (1 - parseFloat(groupWinRate) / 100);
      const tierName = tier === 'S' ? 'S级(>70%)' : tier === 'A' ? 'A级(65-70%)' : 'B级(60-65%)';
      const emoji = parseFloat(groupWinRate) >= 60 ? '✅' : '❌';
      console.log(`   ${emoji} ${tierName}: ${group.length}个, 胜率${groupWinRate}%, 期望${(exp*100).toFixed(1)}%`);
    }
  }
  
  // 按策略统计
  console.log(`\n🎯 按具体策略统计:`);
  const strategies = [...new Set(signals.map(s => s.strategy))];
  const stratStats: { strat: string; count: number; rate: number }[] = [];
  
  for (const strat of strategies) {
    const group = signals.filter(s => s.strategy === strat);
    const groupWins = group.filter(s => s.win).length;
    const groupWinRate = groupWins / group.length * 100;
    stratStats.push({ strat, count: group.length, rate: groupWinRate });
  }
  
  stratStats.sort((a, b) => b.rate - a.rate);
  
  for (const s of stratStats) {
    const exp = (s.rate / 100) * 0.8 - (1 - s.rate / 100);
    const emoji = s.rate >= 55.56 ? '✅' : '❌';
    console.log(`   ${emoji} ${s.strat}: ${s.count}个, 胜率${s.rate.toFixed(1)}%, 期望${(exp*100).toFixed(1)}%`);
  }
  
  // 按方向统计
  const longSignals = signals.filter(s => s.direction === 'long');
  const shortSignals = signals.filter(s => s.direction === 'short');
  
  console.log(`\n📊 按方向统计:`);
  if (longSignals.length > 0) {
    const longWins = longSignals.filter(s => s.win).length;
    console.log(`   🟢 做多: ${longSignals.length}个, 胜率${(longWins/longSignals.length*100).toFixed(1)}%`);
  }
  if (shortSignals.length > 0) {
    const shortWins = shortSignals.filter(s => s.win).length;
    console.log(`   🔴 做空: ${shortSignals.length}个, 胜率${(shortWins/shortSignals.length*100).toFixed(1)}%`);
  }
  
  // 只看S+A级
  console.log(`\n⭐ 只交易S+A级策略:`);
  const saSignals = signals.filter(s => s.tier === 'S' || s.tier === 'A');
  if (saSignals.length > 0) {
    const saWins = saSignals.filter(s => s.win).length;
    const saWinRate = (saWins / saSignals.length) * 100;
    const saExp = (saWinRate / 100) * 0.8 - (1 - saWinRate / 100);
    console.log(`   信号数: ${saSignals.length} (每天约${(saSignals.length/30).toFixed(1)}个)`);
    console.log(`   胜率: ${saWinRate.toFixed(2)}%`);
    console.log(`   期望收益: ${(saExp * 100).toFixed(1)}%`);
  }
  
  // 只看S级
  console.log(`\n🌟 只交易S级策略:`);
  const sSignals = signals.filter(s => s.tier === 'S');
  if (sSignals.length > 0) {
    const sWins = sSignals.filter(s => s.win).length;
    const sWinRate = (sWins / sSignals.length) * 100;
    const sExp = (sWinRate / 100) * 0.8 - (1 - sWinRate / 100);
    console.log(`   信号数: ${sSignals.length} (每天约${(sSignals.length/30).toFixed(1)}个)`);
    console.log(`   胜率: ${sWinRate.toFixed(2)}%`);
    console.log(`   期望收益: ${(sExp * 100).toFixed(1)}%`);
  }
  
  console.log('\n' + '='.repeat(70));
  
  // 打印最终规则摘要
  console.log('\n📋 最终交易规则摘要:');
  console.log('');
  console.log('🟢 做多(CALL):');
  console.log('   • 晚间(北京05-08) + 缩量 + 超跌 → S级');
  console.log('   • 美盘(北京22-05) + MACD强负区向上 → B级');
  console.log('');
  console.log('🔴 做空(PUT):');
  console.log('   • 美盘(北京22-05) + 超涨>1% → S级');
  console.log('   • 晚间(北京05-08) + CVD强涨>5% → A级');
  console.log('   • 美盘(北京22-05) + 缩量 + 超涨 → A级');
  console.log('   • 晚间(北京05-08) + RSI>70 → A级');
  console.log('   • 欧盘(北京16-22) + CVD强涨>5% → B级');
  console.log('   • 美盘(北京22-05) + CVD强涨>5% → B级');
  console.log('   • 欧盘(北京16-22) + RSI<30 (反向!) → B级');
  console.log('');
  console.log('❌ 避免:');
  console.log('   • 亚盘(北京08-16) 整体');
  console.log('   • 北京11:00, 17:00, 9:00');
  console.log('');
}

async function main() {
  console.log('🚀 最终整合策略验证\n');
  
  const candles = await fetchData();
  const signals = generateSignals(candles);
  
  if (signals.length === 0) {
    console.log('⚠️ 没有生成任何信号');
    return;
  }
  
  analyzeResults(signals);
}

main().catch(console.error);
