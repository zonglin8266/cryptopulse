/**
 * 优化版高频策略 V2
 * 
 * 根据V1测试结果优化:
 * - 移除CVD反向空 (50.9%胜率，拖累整体)
 * - 移除超跌反弹、放量回调、MACD正区、缩量超涨 (都低于55.56%)
 * - 保留: 超涨回调、RSI超买、缩量超跌、BB上轨、BB下轨、RSI超卖、MACD负区
 * - 增加更多高胜率策略变体
 * 
 * 目标: 每天20+信号，胜率>57%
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

function getVolumeSpike(candles: Candle[], i: number): number {
  const current = candles[i].volume;
  let sum = 0;
  for (let j = i - 20; j < i; j++) sum += candles[j]?.volume || 0;
  return sum > 0 ? current / (sum / 20) : 1;
}

function generateSignals(candles: Candle[]): Signal[] {
  console.log('📊 应用优化版高频策略...\n');
  
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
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
  
  // ATR
  const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const atrOffset = closes.length - atrValues.length;
  
  const signals: Signal[] = [];
  let lastSignalIdx = -CONFIG.cooldownBars - 1;
  
  for (let i = 30; i < candles.length - CONFIG.holdingPeriod; i++) {
    if (i - lastSignalIdx < CONFIG.cooldownBars) continue;
    
    const candle = candles[i];
    const { session, hour } = getSession(candle.time);
    
    // 计算指标
    const price10Ago = candles[i - 10]?.close || candle.close;
    const price5Ago = candles[i - 5]?.close || candle.close;
    const price3Ago = candles[i - 3]?.close || candle.close;
    const momentum10 = ((candle.close - price10Ago) / price10Ago) * 100;
    const momentum5 = ((candle.close - price5Ago) / price5Ago) * 100;
    const momentum3 = ((candle.close - price3Ago) / price3Ago) * 100;
    
    const rsiIdx = i - rsiOffset;
    const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50;
    const rsiPrev = rsiIdx > 0 ? rsiValues[rsiIdx - 1] : 50;
    
    const macdIdx = i - macdOffset;
    const macd = macdIdx >= 0 ? macdValues[macdIdx] : null;
    const macdPrev = macdIdx > 0 ? macdValues[macdIdx - 1] : null;
    const histogram = macd?.histogram || 0;
    const histogramUp = macd && macdPrev && macd.histogram !== undefined && macdPrev.histogram !== undefined
      && macd.histogram > macdPrev.histogram;
    
    const bbIdx = i - bbOffset;
    const bb = bbIdx >= 0 ? bbValues[bbIdx] : null;
    const belowLower = bb && candle.close < bb.lower;
    const aboveUpper = bb && candle.close > bb.upper;
    const nearLower = bb && candle.close < bb.lower + (bb.middle - bb.lower) * 0.2;
    const nearUpper = bb && candle.close > bb.upper - (bb.upper - bb.middle) * 0.2;
    
    const atrIdx = i - atrOffset;
    const atr = atrIdx >= 0 ? atrValues[atrIdx] : 0;
    const atrPrev = atrIdx > 0 ? atrValues[atrIdx - 1] : atr;
    const atrSpike = atr > atrPrev * 1.3;
    
    const volumeSpike = getVolumeSpike(candles, i);
    const lowVolume = volumeSpike < 0.7;
    
    // K线形态
    const bodySize = Math.abs(candle.close - candle.open);
    const upperWick = candle.high - Math.max(candle.close, candle.open);
    const lowerWick = Math.min(candle.close, candle.open) - candle.low;
    const isShootingStar = upperWick > bodySize * 2 && lowerWick < bodySize * 0.5;
    const isHammer = lowerWick > bodySize * 2 && upperWick < bodySize * 0.5;
    
    let direction: 'long' | 'short' | null = null;
    let strategy = '';
    
    // =====================================================
    // 已验证高胜率策略 (按优先级排序)
    // =====================================================
    
    // 1. 超涨回调→做空 (65.1%) - 全时段
    if (momentum10 > 0.8) {
      direction = 'short';
      strategy = '超涨回调';
    }
    // 2. RSI超买→做空 (65.0%) - 非亚盘
    else if (rsi > 70 && session !== 'asia') {
      direction = 'short';
      strategy = 'RSI超买';
    }
    // 3. 缩量超跌→做多 (64.4%) - 非亚盘
    else if (lowVolume && momentum5 < -0.2 && session !== 'asia') {
      direction = 'long';
      strategy = '缩量超跌';
    }
    // 4. BB上轨→做空 (63.8%) - 全时段
    else if (aboveUpper) {
      direction = 'short';
      strategy = 'BB上轨';
    }
    // 5. BB下轨→做多 (60.0%) - 非亚盘
    else if (belowLower && session !== 'asia') {
      direction = 'long';
      strategy = 'BB下轨';
    }
    // 6. RSI超卖→做多 (59.9%) - 美盘+晚间
    else if (rsi < 30 && (session === 'us' || session === 'late')) {
      direction = 'long';
      strategy = 'RSI超卖';
    }
    // 7. MACD负区向上→做多 (55.8%) - 非亚盘
    else if (histogram < -30 && histogramUp && session !== 'asia') {
      direction = 'long';
      strategy = 'MACD负区';
    }
    
    // =====================================================
    // 新增策略 (扩展信号量)
    // =====================================================
    
    // 8. 射击星形态→做空 (66.7% 历史测试)
    else if (isShootingStar && momentum5 > 0.1) {
      direction = 'short';
      strategy = '射击星';
    }
    // 9. 锤子线形态→做多 (非亚盘)
    else if (isHammer && momentum5 < -0.1 && session !== 'asia') {
      direction = 'long';
      strategy = '锤子线';
    }
    // 10. 波动放大+下跌→做多 (77.3% 历史测试) - 非亚盘
    else if (atrSpike && momentum5 < -0.3 && session !== 'asia') {
      direction = 'long';
      strategy = '波动反转多';
    }
    // 11. 波动放大+上涨→做空
    else if (atrSpike && momentum5 > 0.3) {
      direction = 'short';
      strategy = '波动反转空';
    }
    // 12. RSI从超买回落→做空
    else if (rsi < 65 && rsiPrev > 70) {
      direction = 'short';
      strategy = 'RSI回落';
    }
    // 13. RSI从超卖反弹→做多 (非亚盘)
    else if (rsi > 35 && rsiPrev < 30 && session !== 'asia') {
      direction = 'long';
      strategy = 'RSI反弹';
    }
    // 14. 接近BB下轨+RSI低→做多 (非亚盘)
    else if (nearLower && rsi < 40 && session !== 'asia') {
      direction = 'long';
      strategy = 'BB+RSI多';
    }
    // 15. 接近BB上轨+RSI高→做空
    else if (nearUpper && rsi > 60) {
      direction = 'short';
      strategy = 'BB+RSI空';
    }
    // 16. 短期超涨→做空 (3根K线涨幅>0.5%)
    else if (momentum3 > 0.5) {
      direction = 'short';
      strategy = '短期超涨';
    }
    // 17. 短期超跌→做多 (非亚盘，3根K线跌幅>0.5%)
    else if (momentum3 < -0.5 && session !== 'asia') {
      direction = 'long';
      strategy = '短期超跌';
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
  console.log('📊 优化版高频策略V2验证结果');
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
  console.log(`\n🎯 按策略统计 (按胜率排序):`);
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
      console.log(`   ${emoji} ${sessName}: ${group.length}个(${(group.length/30).toFixed(1)}/天), 胜率${groupWinRate.toFixed(1)}%`);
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
  console.log(`\n🔍 剔除低胜率(<55.56%)策略后:`);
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
  
  // 只看>57%胜率的策略
  console.log(`\n⭐ 只保留>57%胜率策略:`);
  const betterStrategies = stratStats.filter(s => s.rate >= 57).map(s => s.strat);
  const betterSignals = signals.filter(s => betterStrategies.includes(s.strategy));
  if (betterSignals.length > 0) {
    const betterWins = betterSignals.filter(s => s.win).length;
    const betterWinRate = (betterWins / betterSignals.length) * 100;
    const betterExp = (betterWinRate / 100) * 0.8 - (1 - betterWinRate / 100);
    console.log(`   保留策略: ${betterStrategies.join(', ')}`);
    console.log(`   信号数: ${betterSignals.length} (每天约${(betterSignals.length/30).toFixed(1)}个)`);
    console.log(`   胜率: ${betterWinRate.toFixed(2)}%`);
    console.log(`   期望收益: ${(betterExp * 100).toFixed(1)}%`);
  }
  
  console.log('\n' + '='.repeat(70));
}

async function main() {
  console.log('🚀 优化版高频策略V2 (目标: 每天20+信号, 胜率>57%)\n');
  
  const candles = await fetchData();
  const signals = generateSignals(candles);
  
  if (signals.length === 0) {
    console.log('⚠️ 没有生成任何信号');
    return;
  }
  
  analyzeResults(signals);
}

main().catch(console.error);
