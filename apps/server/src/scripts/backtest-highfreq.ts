/**
 * 高频版整合策略
 * 
 * 目标：每天20+信号，同时保持胜率>55.56%
 * 
 * 策略思路：
 * 1. 保留所有已验证的高胜率策略
 * 2. 放宽参数门槛
 * 3. 增加更多中等胜率策略
 * 4. 减少冷却时间
 * 5. 允许部分亚盘交易（筛选后）
 */

import ccxt from 'ccxt';
import { RSI, MACD, BollingerBands } from 'technicalindicators';

const CONFIG = {
  symbol: 'BTC/USDT',
  timeframe: '5m',
  lookbackDays: 30,
  holdingPeriod: 6,
  cooldownBars: 1,  // 减少冷却时间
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

function getSession(timestamp: number): { session: string; hour: number; beijingHour: number } {
  const hour = new Date(timestamp).getUTCHours();
  const beijingHour = (hour + 8) % 24;
  
  let session: string;
  if (hour >= 0 && hour < 8) session = 'asia';
  else if (hour >= 8 && hour < 14) session = 'europe';
  else if (hour >= 14 && hour < 21) session = 'us';
  else session = 'late';
  
  return { session, hour, beijingHour };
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
  console.log('📊 应用高频整合策略...\n');
  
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
  
  // Bollinger Bands
  const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbOffset = closes.length - bbValues.length;
  
  // CVD
  const cvdValues = calculateCVD(candles);
  
  const signals: Signal[] = [];
  let lastSignalIdx = -CONFIG.cooldownBars - 1;
  
  // 最差的小时 (UTC) - 只避免最差的
  const worstHours = [3];  // 北京11:00
  
  for (let i = 30; i < candles.length - CONFIG.holdingPeriod; i++) {
    if (i - lastSignalIdx < CONFIG.cooldownBars) continue;
    
    const candle = candles[i];
    const { session, hour, beijingHour } = getSession(candle.time);
    
    // 只避免最差时段
    if (worstHours.includes(hour)) continue;
    
    // 计算指标
    const price10Ago = candles[i - 10]?.close || candle.close;
    const price5Ago = candles[i - 5]?.close || candle.close;
    const momentum10 = ((candle.close - price10Ago) / price10Ago) * 100;
    const momentum5 = ((candle.close - price5Ago) / price5Ago) * 100;
    
    const rsiIdx = i - rsiOffset;
    const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50;
    
    const macdIdx = i - macdOffset;
    const macd = macdIdx >= 0 ? macdValues[macdIdx] : null;
    const macdPrev = macdIdx > 0 ? macdValues[macdIdx - 1] : null;
    const histogram = macd?.histogram || 0;
    const histogramUp = macd && macdPrev && macd.histogram !== undefined && macdPrev.histogram !== undefined
      && macd.histogram > macdPrev.histogram;
    const histogramDown = macd && macdPrev && macd.histogram !== undefined && macdPrev.histogram !== undefined
      && macd.histogram < macdPrev.histogram;
    
    const bbIdx = i - bbOffset;
    const bb = bbIdx >= 0 ? bbValues[bbIdx] : null;
    const belowLower = bb && candle.close < bb.lower;
    const aboveUpper = bb && candle.close > bb.upper;
    
    const cvdNow = cvdValues[i];
    const cvd10Ago = cvdValues[i - 10] || cvdNow;
    const cvdChange = cvdNow - cvd10Ago;
    const cvdUp = cvdChange > 0;
    const cvdDown = cvdChange < 0;
    
    const volumeSpike = getVolumeSpike(candles, i);
    const lowVolume = volumeSpike < 0.7;  // 放宽
    const highVolume = volumeSpike > 1.5;
    
    let direction: 'long' | 'short' | null = null;
    let strategy = '';
    
    // =====================================================
    // 核心策略 (已验证高胜率)
    // =====================================================
    
    // 1. 超涨回调→做空 (全时段，放宽到0.8%)
    if (momentum10 > 0.8) {
      direction = 'short';
      strategy = '超涨回调';
    }
    // 2. 超跌反弹→做多 (非亚盘，放宽到-0.8%)
    else if (session !== 'asia' && momentum10 < -0.8) {
      direction = 'long';
      strategy = '超跌反弹';
    }
    // 3. CVD上涨→做空 (CVD反向策略)
    else if (cvdUp && (session === 'late' || session === 'europe' || session === 'us')) {
      direction = 'short';
      strategy = 'CVD反向空';
    }
    // 4. RSI超买→做空
    else if (rsi > 65 && session !== 'asia') {
      direction = 'short';
      strategy = 'RSI超买';
    }
    // 5. RSI超卖→做多 (仅美盘和晚间)
    else if (rsi < 35 && (session === 'us' || session === 'late')) {
      direction = 'long';
      strategy = 'RSI超卖';
    }
    // 6. 布林下轨→做多
    else if (belowLower && session !== 'asia') {
      direction = 'long';
      strategy = 'BB下轨';
    }
    // 7. 布林上轨→做空
    else if (aboveUpper) {
      direction = 'short';
      strategy = 'BB上轨';
    }
    // 8. MACD负区向上→做多
    else if (histogram < -30 && histogramUp && session !== 'asia') {
      direction = 'long';
      strategy = 'MACD负区';
    }
    // 9. MACD正区向下→做空
    else if (histogram > 30 && histogramDown) {
      direction = 'short';
      strategy = 'MACD正区';
    }
    // 10. 缩量超涨→做空
    else if (lowVolume && momentum5 > 0.2) {
      direction = 'short';
      strategy = '缩量超涨';
    }
    // 11. 缩量超跌→做多 (非亚盘)
    else if (lowVolume && momentum5 < -0.2 && session !== 'asia') {
      direction = 'long';
      strategy = '缩量超跌';
    }
    // 12. 放量突破向上后回调做空
    else if (highVolume && momentum5 > 0.3) {
      direction = 'short';
      strategy = '放量回调';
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
  console.log('📊 高频策略验证结果');
  console.log('='.repeat(70));
  
  const wins = signals.filter(s => s.win).length;
  const winRate = (wins / signals.length) * 100;
  const expectedReturn = (winRate / 100) * 0.8 - (1 - winRate / 100);
  
  console.log(`\n📈 总体统计:`);
  console.log(`   信号数: ${signals.length} (每天约${(signals.length/30).toFixed(1)}个)`);
  console.log(`   胜率: ${winRate.toFixed(2)}%`);
  console.log(`   期望收益: ${(expectedReturn * 100).toFixed(1)}%`);
  console.log(`   盈亏平衡线: 55.56%`);
  console.log(`   ${winRate >= 55.56 ? '✅ 超过盈亏平衡线!' : '❌ 低于盈亏平衡线'}`);
  
  // 按策略统计
  console.log(`\n🎯 按策略统计:`);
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
    console.log(`   ${emoji} ${s.strat}: ${s.count}个(${(s.count/30).toFixed(1)}/天), 胜率${s.rate.toFixed(1)}%, 期望${(exp*100).toFixed(1)}%`);
  }
  
  // 按时段统计
  console.log(`\n⏰ 按时段统计:`);
  for (const sess of ['late', 'us', 'europe', 'asia']) {
    const group = signals.filter(s => s.session === sess);
    if (group.length > 0) {
      const groupWins = group.filter(s => s.win).length;
      const groupWinRate = groupWins / group.length * 100;
      const sessName = sess === 'late' ? '晚间(05-08)' : sess === 'us' ? '美盘(22-05)' : sess === 'europe' ? '欧盘(16-22)' : '亚盘(08-16)';
      const emoji = groupWinRate >= 55.56 ? '✅' : '❌';
      console.log(`   ${emoji} ${sessName}: ${group.length}个, 胜率${groupWinRate.toFixed(1)}%`);
    }
  }
  
  // 按方向统计
  const longSignals = signals.filter(s => s.direction === 'long');
  const shortSignals = signals.filter(s => s.direction === 'short');
  
  console.log(`\n📊 按方向统计:`);
  if (longSignals.length > 0) {
    const longWins = longSignals.filter(s => s.win).length;
    const longRate = longWins/longSignals.length*100;
    console.log(`   ${longRate >= 55.56 ? '✅' : '❌'} 做多: ${longSignals.length}个, 胜率${longRate.toFixed(1)}%`);
  }
  if (shortSignals.length > 0) {
    const shortWins = shortSignals.filter(s => s.win).length;
    const shortRate = shortWins/shortSignals.length*100;
    console.log(`   ${shortRate >= 55.56 ? '✅' : '❌'} 做空: ${shortSignals.length}个, 胜率${shortRate.toFixed(1)}%`);
  }
  
  // 筛选掉低胜率策略后的结果
  console.log(`\n🔍 剔除低胜率策略后:`);
  const goodStrategies = stratStats.filter(s => s.rate >= 55.56).map(s => s.strat);
  const goodSignals = signals.filter(s => goodStrategies.includes(s.strategy));
  if (goodSignals.length > 0) {
    const goodWins = goodSignals.filter(s => s.win).length;
    const goodWinRate = (goodWins / goodSignals.length) * 100;
    const goodExp = (goodWinRate / 100) * 0.8 - (1 - goodWinRate / 100);
    console.log(`   保留策略: ${goodStrategies.join(', ')}`);
    console.log(`   信号数: ${goodSignals.length} (每天约${(goodSignals.length/30).toFixed(1)}个)`);
    console.log(`   胜率: ${goodWinRate.toFixed(2)}%`);
    console.log(`   期望收益: ${(goodExp * 100).toFixed(1)}%`);
  }
  
  console.log('\n' + '='.repeat(70));
}

async function main() {
  console.log('🚀 高频策略验证 (目标: 每天20+信号)\n');
  
  const candles = await fetchData();
  const signals = generateSignals(candles);
  
  if (signals.length === 0) {
    console.log('⚠️ 没有生成任何信号');
    return;
  }
  
  analyzeResults(signals);
}

main().catch(console.error);
