/**
 * 时间因子回测脚本
 * 
 * 测试不同时段的胜率差异
 * - 亚洲时段: 00:00-08:00 UTC (北京8:00-16:00)
 * - 欧洲时段: 08:00-14:00 UTC (北京16:00-22:00)
 * - 美国时段: 14:00-21:00 UTC (北京22:00-05:00)
 * - 晚间时段: 21:00-00:00 UTC (北京05:00-08:00)
 */

import ccxt from 'ccxt';
import { RSI, MACD, ATR } from 'technicalindicators';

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

// CVD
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

// 成交量异常
function getVolumeSpike(candles: Candle[], i: number): number {
  const current = candles[i].volume;
  let sum = 0;
  for (let j = i - 20; j < i; j++) sum += candles[j]?.volume || 0;
  return sum > 0 ? current / (sum / 20) : 1;
}

function generateSignals(candles: Candle[]): Signal[] {
  console.log('📊 测试时间因子 + 各策略组合...\n');
  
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
  
  for (let i = 30; i < candles.length - CONFIG.holdingPeriod; i++) {
    if (i - lastSignalIdx < CONFIG.cooldownBars) continue;
    
    const candle = candles[i];
    const { session, hour } = getSession(candle.time);
    
    // 指标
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
    
    const volumeSpike = getVolumeSpike(candles, i);
    
    let direction: 'long' | 'short' | null = null;
    let strategy = '';
    
    // === 各种策略 ===
    
    // 1. 超涨回调做空
    if (momentum > 1.0) {
      direction = 'short';
      strategy = '超涨回调';
    }
    // 2. 超跌反弹做多
    else if (momentum < -1.0) {
      direction = 'long';
      strategy = '超跌反弹';
    }
    // 3. CVD强涨做空
    else if (cvdChange > 0 && cvdChangePercent >= 5) {
      direction = 'short';
      strategy = 'CVD强涨';
    }
    // 4. MACD强负区做多
    else if (histogram < -50 && histogramUp) {
      direction = 'long';
      strategy = 'MACD负区';
    }
    // 5. 缩量超跌做多
    else if (volumeSpike < 0.5 && momentum < -0.3) {
      direction = 'long';
      strategy = '缩量超跌';
    }
    // 6. 缩量超涨做空
    else if (volumeSpike < 0.5 && momentum > 0.3) {
      direction = 'short';
      strategy = '缩量超涨';
    }
    // 7. RSI超卖做多
    else if (rsi < 30) {
      direction = 'long';
      strategy = 'RSI超卖';
    }
    // 8. RSI超买做空
    else if (rsi > 70) {
      direction = 'short';
      strategy = 'RSI超买';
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
  console.log('📊 时间因子分析结果');
  console.log('='.repeat(70));
  
  const wins = signals.filter(s => s.win).length;
  const winRate = (wins / signals.length) * 100;
  
  console.log(`\n📈 总体: ${signals.length}个信号, 胜率${winRate.toFixed(1)}%`);
  
  // 按时段统计
  console.log(`\n🕐 按交易时段统计:`);
  const sessions = ['asia', 'europe', 'us', 'late'];
  const sessionNames: Record<string, string> = {
    asia: '亚洲(00-08 UTC / 北京08-16)',
    europe: '欧洲(08-14 UTC / 北京16-22)',
    us: '美国(14-21 UTC / 北京22-05)',
    late: '晚间(21-00 UTC / 北京05-08)',
  };
  
  for (const sess of sessions) {
    const group = signals.filter(s => s.session === sess);
    if (group.length > 0) {
      const groupWins = group.filter(s => s.win).length;
      const groupWinRate = (groupWins / group.length * 100).toFixed(1);
      const exp = (parseFloat(groupWinRate) / 100) * 0.8 - (1 - parseFloat(groupWinRate) / 100);
      const emoji = parseFloat(groupWinRate) >= 55.56 ? '✅' : '❌';
      console.log(`   ${emoji} ${sessionNames[sess]}: ${group.length}个, 胜率${groupWinRate}%, 期望${(exp*100).toFixed(1)}%`);
      
      // 细分方向
      const long = group.filter(s => s.direction === 'long');
      const short = group.filter(s => s.direction === 'short');
      if (long.length > 0) {
        const w = long.filter(s => s.win).length;
        console.log(`      └ 做多: ${long.length}个, 胜率${(w/long.length*100).toFixed(1)}%`);
      }
      if (short.length > 0) {
        const w = short.filter(s => s.win).length;
        console.log(`      └ 做空: ${short.length}个, 胜率${(w/short.length*100).toFixed(1)}%`);
      }
    }
  }
  
  // 按小时统计
  console.log(`\n🕐 按小时统计 (UTC):`);
  const hourStats: { hour: number; count: number; wins: number }[] = [];
  for (let h = 0; h < 24; h++) {
    const group = signals.filter(s => s.hour === h);
    if (group.length > 0) {
      hourStats.push({
        hour: h,
        count: group.length,
        wins: group.filter(s => s.win).length,
      });
    }
  }
  
  // 排序并显示最好和最差的时段
  hourStats.sort((a, b) => (b.wins / b.count) - (a.wins / a.count));
  
  console.log('   最佳时段:');
  for (let i = 0; i < Math.min(5, hourStats.length); i++) {
    const s = hourStats[i];
    const rate = (s.wins / s.count * 100).toFixed(1);
    const beijing = (s.hour + 8) % 24;
    console.log(`      ${s.hour}:00 UTC (北京${beijing}:00): ${s.count}个, 胜率${rate}%`);
  }
  
  console.log('   最差时段:');
  for (let i = hourStats.length - 1; i >= Math.max(0, hourStats.length - 3); i--) {
    const s = hourStats[i];
    const rate = (s.wins / s.count * 100).toFixed(1);
    const beijing = (s.hour + 8) % 24;
    console.log(`      ${s.hour}:00 UTC (北京${beijing}:00): ${s.count}个, 胜率${rate}%`);
  }
  
  // 按策略+时段组合
  console.log(`\n🎯 策略 × 时段组合 (找高胜率):`);
  const strategies = [...new Set(signals.map(s => s.strategy))];
  
  const combos: { combo: string; count: number; rate: number }[] = [];
  
  for (const strat of strategies) {
    for (const sess of sessions) {
      const group = signals.filter(s => s.strategy === strat && s.session === sess);
      if (group.length >= 10) {  // 至少10个样本
        const wins = group.filter(s => s.win).length;
        const rate = wins / group.length * 100;
        combos.push({ combo: `${strat}_${sess}`, count: group.length, rate });
      }
    }
  }
  
  combos.sort((a, b) => b.rate - a.rate);
  
  console.log('   高胜率组合 (>60%):');
  for (const c of combos.filter(c => c.rate >= 60)) {
    const exp = (c.rate / 100) * 0.8 - (1 - c.rate / 100);
    console.log(`      ✅ ${c.combo}: ${c.count}个, 胜率${c.rate.toFixed(1)}%, 期望${(exp*100).toFixed(1)}%`);
  }
  
  console.log('   低胜率组合 (<50%) - 反向操作胜率:');
  for (const c of combos.filter(c => c.rate < 50)) {
    const reverseRate = 100 - c.rate;
    const reverseExp = (reverseRate / 100) * 0.8 - (1 - reverseRate / 100);
    const emoji = reverseRate >= 55.56 ? '✅' : '❌';
    console.log(`      ${emoji} ${c.combo} 反向: ${c.count}个, 胜率${reverseRate.toFixed(1)}%, 期望${(reverseExp*100).toFixed(1)}%`);
  }
  
  // 统计所有 >65% 胜率的组合 (包括反向)
  console.log('\n⭐ 所有高胜率组合 (>65%):');
  const allHighWinRate: { combo: string; count: number; rate: number; reverse: boolean }[] = [];
  
  for (const c of combos) {
    if (c.rate >= 65) {
      allHighWinRate.push({ ...c, reverse: false });
    }
    if (100 - c.rate >= 65) {
      allHighWinRate.push({ combo: c.combo + '_反向', count: c.count, rate: 100 - c.rate, reverse: true });
    }
  }
  
  allHighWinRate.sort((a, b) => b.rate - a.rate);
  
  let totalSignals = 0;
  let totalWins = 0;
  
  for (const c of allHighWinRate) {
    const exp = (c.rate / 100) * 0.8 - (1 - c.rate / 100);
    console.log(`   ✅ ${c.combo}: ${c.count}个, 胜率${c.rate.toFixed(1)}%, 期望${(exp*100).toFixed(1)}%`);
    totalSignals += c.count;
    totalWins += Math.round(c.count * c.rate / 100);
  }
  
  if (totalSignals > 0) {
    const combinedRate = (totalWins / totalSignals) * 100;
    const combinedExp = (combinedRate / 100) * 0.8 - (1 - combinedRate / 100);
    console.log(`\n   🎯 综合统计: ${totalSignals}个信号, 加权胜率${combinedRate.toFixed(1)}%, 期望${(combinedExp*100).toFixed(1)}%`);
  }
  
  console.log('\n' + '='.repeat(70));
}

async function main() {
  console.log('🚀 时间因子回测系统\n');
  
  const candles = await fetchData();
  const signals = generateSignals(candles);
  
  if (signals.length === 0) {
    console.log('⚠️ 没有生成任何信号');
    return;
  }
  
  analyzeResults(signals);
}

main().catch(console.error);
