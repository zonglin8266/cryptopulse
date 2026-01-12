/**
 * 行情判断方法研究
 * 
 * 核心问题:
 * 1. 用什么周期判断行情？(5m/15m/30m/1h)
 * 2. 用什么指标判断？(动量/MA/ATR/综合)
 * 3. 回看多少根K线？(10/20/50根)
 * 4. 行情判断的准确性如何验证？
 * 
 * 测试方法:
 * 使用不同的行情判断方法,验证策略在该行情下的实际胜率
 * 好的行情判断 = 策略在对应行情下的胜率显著高于其他行情
 */

import ccxt from 'ccxt';
import { RSI, ATR, EMA } from 'technicalindicators';

const CONFIG = {
  symbol: 'BTC/USDT',
  lookbackDays: 30,
  holdingPeriod: 6,  // 5m K线, 30分钟
};

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

type MarketRegime = 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'VOLATILE';

// ============================================================
// 多种行情判断方法
// ============================================================

interface RegimeDetector {
  name: string;
  timeframe: string;
  lookback: number;
  detect: (candles: Candle[], i: number) => MarketRegime;
}

// 方法1: 5分钟K线 + 20周期动量
function detectBy5m20Mom(candles: Candle[], i: number): MarketRegime {
  const price = candles[i].close;
  const price20 = candles[i - 20]?.close || price;
  const mom = ((price - price20) / price20) * 100;
  
  if (mom > 1) return 'BULLISH';
  if (mom < -1) return 'BEARISH';
  return 'SIDEWAYS';
}

// 方法2: 5分钟K线 + 50周期动量 (更长期)
function detectBy5m50Mom(candles: Candle[], i: number): MarketRegime {
  if (i < 50) return 'SIDEWAYS';
  const price = candles[i].close;
  const price50 = candles[i - 50]?.close || price;
  const mom = ((price - price50) / price50) * 100;
  
  if (mom > 1.5) return 'BULLISH';
  if (mom < -1.5) return 'BEARISH';
  return 'SIDEWAYS';
}

// 方法3: EMA趋势判断 (价格vs EMA20)
function detectByEMA(candles: Candle[], i: number, emaValues: number[], emaOffset: number): MarketRegime {
  const emaIdx = i - emaOffset;
  if (emaIdx < 5) return 'SIDEWAYS';
  
  const price = candles[i].close;
  const ema = emaValues[emaIdx];
  const emaPrev5 = emaValues[emaIdx - 5];
  
  const deviation = ((price - ema) / ema) * 100;
  const emaTrend = ((ema - emaPrev5) / emaPrev5) * 100;
  
  // 价格显著高于EMA且EMA上升
  if (deviation > 0.5 && emaTrend > 0.2) return 'BULLISH';
  // 价格显著低于EMA且EMA下降
  if (deviation < -0.5 && emaTrend < -0.2) return 'BEARISH';
  return 'SIDEWAYS';
}

// 方法4: ATR波动率判断
function detectByATR(
  candles: Candle[], 
  i: number, 
  atrValues: number[], 
  atrOffset: number
): MarketRegime {
  const atrIdx = i - atrOffset;
  if (atrIdx < 10) return 'SIDEWAYS';
  
  const atr = atrValues[atrIdx];
  // 计算ATR的10周期平均
  let atrSum = 0;
  for (let j = atrIdx - 10; j < atrIdx; j++) {
    atrSum += atrValues[j] || 0;
  }
  const atrAvg = atrSum / 10;
  
  // ATR突增50%以上 = VOLATILE
  if (atr > atrAvg * 1.5) return 'VOLATILE';
  
  // 结合动量判断趋势
  const price = candles[i].close;
  const price20 = candles[i - 20]?.close || price;
  const mom = ((price - price20) / price20) * 100;
  
  if (mom > 1) return 'BULLISH';
  if (mom < -1) return 'BEARISH';
  return 'SIDEWAYS';
}

// 方法5: 综合方法 (动量 + EMA + ATR)
function detectComprehensive(
  candles: Candle[],
  i: number,
  emaValues: number[],
  emaOffset: number,
  atrValues: number[],
  atrOffset: number
): MarketRegime {
  const price = candles[i].close;
  
  // ATR判断波动
  const atrIdx = i - atrOffset;
  if (atrIdx >= 10) {
    const atr = atrValues[atrIdx];
    let atrSum = 0;
    for (let j = atrIdx - 10; j < atrIdx; j++) atrSum += atrValues[j] || 0;
    if (atr > (atrSum / 10) * 1.5) return 'VOLATILE';
  }
  
  // EMA趋势
  const emaIdx = i - emaOffset;
  const ema = emaIdx >= 0 ? emaValues[emaIdx] : price;
  const emaDeviation = ((price - ema) / ema) * 100;
  
  // 动量
  const price20 = candles[i - 20]?.close || price;
  const mom20 = ((price - price20) / price20) * 100;
  
  // 综合打分
  let score = 0;
  if (mom20 > 0.5) score += 1;
  if (mom20 > 1) score += 1;
  if (mom20 < -0.5) score -= 1;
  if (mom20 < -1) score -= 1;
  if (emaDeviation > 0.3) score += 1;
  if (emaDeviation < -0.3) score -= 1;
  
  if (score >= 2) return 'BULLISH';
  if (score <= -2) return 'BEARISH';
  return 'SIDEWAYS';
}

// ============================================================
// 数据获取和测试
// ============================================================

async function fetchMultiTFData(): Promise<{
  candles5m: Candle[];
  candles15m: Candle[];
  candles30m: Candle[];
  candles1h: Candle[];
}> {
  console.log('📥 获取多周期数据...\n');
  
  const exchange = new ccxt.binance({
    enableRateLimit: true,
    options: { defaultType: 'future' },
  });

  // 分批获取数据
  async function fetchTF(tf: string, targetCount: number): Promise<Candle[]> {
    const allCandles: Candle[] = [];
    let since = Date.now() - CONFIG.lookbackDays * 24 * 60 * 60 * 1000;
    
    while (allCandles.length < targetCount) {
      const ohlcv = await exchange.fetchOHLCV(CONFIG.symbol, tf, since, 1500);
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
    
    return allCandles;
  }
  
  // 依次获取各周期数据
  console.log('   获取5m数据...');
  const candles5m = await fetchTF('5m', 8640);
  console.log(`   5m: ${candles5m.length} bars`);
  
  console.log('   获取15m数据...');
  const candles15m = await fetchTF('15m', 2880);
  console.log(`   15m: ${candles15m.length} bars`);
  
  console.log('   获取30m数据...');
  const candles30m = await fetchTF('30m', 1440);
  console.log(`   30m: ${candles30m.length} bars`);
  
  console.log('   获取1h数据...');
  const candles1h = await fetchTF('1h', 720);
  console.log(`   1h: ${candles1h.length} bars`);
  
  return { candles5m, candles15m, candles30m, candles1h };
}

// 将高周期行情映射到5分钟K线
function mapRegimeToCandles(
  candles5m: Candle[],
  regimeCandles: Candle[],
  detectFn: (candles: Candle[], i: number) => MarketRegime
): Map<number, MarketRegime> {
  const regimeMap = new Map<number, MarketRegime>();
  
  for (let i = 50; i < regimeCandles.length; i++) {
    const regime = detectFn(regimeCandles, i);
    const startTime = regimeCandles[i].time;
    const endTime = regimeCandles[i + 1]?.time || startTime + 60 * 60 * 1000;
    
    // 找到对应的5分钟K线
    for (const c5m of candles5m) {
      if (c5m.time >= startTime && c5m.time < endTime) {
        regimeMap.set(c5m.time, regime);
      }
    }
  }
  
  return regimeMap;
}

// 测试某种行情判断方法的效果
function testRegimeMethod(
  candles5m: Candle[],
  regimeMap: Map<number, MarketRegime>,
  methodName: string
): void {
  console.log(`\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
  console.log(`📊 测试: ${methodName}`);
  console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
  
  // 生成信号并按行情分类
  const results: {
    regime: MarketRegime;
    strategy: string;
    direction: string;
    win: boolean;
  }[] = [];
  
  const closes = candles5m.map(c => c.close);
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const rsiOffset = closes.length - rsiValues.length;
  
  let lastSignalIdx = -2;
  
  for (let i = 30; i < candles5m.length - CONFIG.holdingPeriod; i++) {
    if (i - lastSignalIdx < 2) continue;
    
    const candle = candles5m[i];
    const hour = new Date(candle.time).getUTCHours();
    if (hour >= 0 && hour < 8) continue;  // 跳过亚盘
    
    const regime = regimeMap.get(candle.time);
    if (!regime) continue;
    
    const price = candle.close;
    const price10 = candles5m[i - 10]?.close || price;
    const price5 = candles5m[i - 5]?.close || price;
    const mom10 = ((price - price10) / price10) * 100;
    const mom5 = ((price - price5) / price5) * 100;
    
    const rsiIdx = i - rsiOffset;
    const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50;
    const rsiPrev = rsiIdx > 0 ? rsiValues[rsiIdx - 1] : 50;
    
    let direction: 'long' | 'short' | null = null;
    let strategy = '';
    
    // 测试各策略
    if (mom10 > 0.9) {
      direction = 'short';
      strategy = '超涨回调';
    } else if (mom10 < -0.4 && hour >= 21) {  // 晚间
      direction = 'long';
      strategy = '晚间下跌';
    } else if (hour >= 14 && hour < 21 && mom10 > 0.7) {  // 美盘
      direction = 'short';
      strategy = '美盘超涨';
    } else if (rsi > 35 && rsiPrev < 30) {
      direction = 'short';
      strategy = 'RSI反弹空';
    } else if (mom5 > 0.5) {
      direction = 'long';
      strategy = '短期追多';
    }
    
    if (direction) {
      const exitCandle = candles5m[i + CONFIG.holdingPeriod];
      const pnl = direction === 'long'
        ? exitCandle.close - candle.close
        : candle.close - exitCandle.close;
      
      results.push({
        regime,
        strategy,
        direction,
        win: pnl > 0,
      });
      
      lastSignalIdx = i;
    }
  }
  
  // 统计行情分布
  const regimes: MarketRegime[] = ['BULLISH', 'BEARISH', 'SIDEWAYS', 'VOLATILE'];
  console.log('\n行情分布:');
  for (const r of regimes) {
    const count = results.filter(x => x.regime === r).length;
    console.log(`   ${r}: ${count}个 (${(count/results.length*100).toFixed(1)}%)`);
  }
  
  // 统计策略×行情胜率
  const strategies = [...new Set(results.map(r => r.strategy))];
  
  console.log('\n策略×行情胜率矩阵:');
  console.log('策略'.padEnd(12) + regimes.map(r => r.padStart(12)).join(''));
  console.log('-'.repeat(60));
  
  const goodCombos: Array<{ strategy: string; regime: MarketRegime; rate: number; count: number }> = [];
  
  for (const strat of strategies) {
    const row = [strat.padEnd(12)];
    for (const regime of regimes) {
      const group = results.filter(r => r.strategy === strat && r.regime === regime);
      if (group.length >= 5) {
        const wins = group.filter(r => r.win).length;
        const rate = wins / group.length * 100;
        const emoji = rate >= 70 ? '🌟' : rate >= 60 ? '✅' : '';
        row.push(`${emoji}${rate.toFixed(0)}%(${group.length})`.padStart(12));
        
        if (rate >= 65) {
          goodCombos.push({ strategy: strat, regime, rate, count: group.length });
        }
      } else {
        row.push('-'.padStart(12));
      }
    }
    console.log(row.join(''));
  }
  
  // 汇总高胜率组合
  if (goodCombos.length > 0) {
    goodCombos.sort((a, b) => b.rate - a.rate);
    
    const goodResults = results.filter(r =>
      goodCombos.some(c => c.strategy === r.strategy && c.regime === r.regime)
    );
    const goodWins = goodResults.filter(r => r.win).length;
    const goodRate = goodWins / goodResults.length * 100;
    
    console.log(`\n✅ 高胜率组合(>65%)汇总:`);
    console.log(`   组合数: ${goodCombos.length}`);
    console.log(`   信号数: ${goodResults.length} (${(goodResults.length/30).toFixed(1)}/天)`);
    console.log(`   综合胜率: ${goodRate.toFixed(1)}%`);
    console.log(`   期望收益: ${((goodRate/100)*0.8 - (1-goodRate/100))*100}%.toFixed(1)%`);
  }
}

async function main() {
  console.log('🚀 行情判断方法研究\n');
  console.log('目标: 找出最准确的行情判断方法\n');
  
  const data = await fetchMultiTFData();
  
  // 计算各种指标
  const closes5m = data.candles5m.map(c => c.close);
  const highs5m = data.candles5m.map(c => c.high);
  const lows5m = data.candles5m.map(c => c.low);
  
  const ema20_5m = EMA.calculate({ values: closes5m, period: 20 });
  const emaOffset5m = closes5m.length - ema20_5m.length;
  
  const atr_5m = ATR.calculate({ high: highs5m, low: lows5m, close: closes5m, period: 14 });
  const atrOffset5m = closes5m.length - atr_5m.length;
  
  // 方法1: 5分钟 + 20周期动量
  console.log('\n' + '='.repeat(60));
  console.log('方法1: 5分钟K线 + 20周期动量 (快速响应)');
  console.log('='.repeat(60));
  
  const regime5m20 = new Map<number, MarketRegime>();
  for (let i = 30; i < data.candles5m.length; i++) {
    regime5m20.set(data.candles5m[i].time, detectBy5m20Mom(data.candles5m, i));
  }
  testRegimeMethod(data.candles5m, regime5m20, '5m + 20周期动量');
  
  // 方法2: 15分钟K线判断
  console.log('\n' + '='.repeat(60));
  console.log('方法2: 15分钟K线 + 20周期动量 (中期趋势)');
  console.log('='.repeat(60));
  
  const regime15m = mapRegimeToCandles(
    data.candles5m,
    data.candles15m,
    (candles, i) => {
      const price = candles[i].close;
      const price20 = candles[i - 20]?.close || price;
      const mom = ((price - price20) / price20) * 100;
      if (mom > 1.5) return 'BULLISH';
      if (mom < -1.5) return 'BEARISH';
      return 'SIDEWAYS';
    }
  );
  testRegimeMethod(data.candles5m, regime15m, '15m + 20周期动量');
  
  // 方法3: 30分钟K线判断
  console.log('\n' + '='.repeat(60));
  console.log('方法3: 30分钟K线 + 20周期动量 (稳定趋势)');
  console.log('='.repeat(60));
  
  const regime30m = mapRegimeToCandles(
    data.candles5m,
    data.candles30m,
    (candles, i) => {
      const price = candles[i].close;
      const price20 = candles[i - 20]?.close || price;
      const mom = ((price - price20) / price20) * 100;
      if (mom > 2) return 'BULLISH';
      if (mom < -2) return 'BEARISH';
      return 'SIDEWAYS';
    }
  );
  testRegimeMethod(data.candles5m, regime30m, '30m + 20周期动量');
  
  // 方法4: 1小时K线判断
  console.log('\n' + '='.repeat(60));
  console.log('方法4: 1小时K线 + 20周期动量 (长期趋势)');
  console.log('='.repeat(60));
  
  const regime1h = mapRegimeToCandles(
    data.candles5m,
    data.candles1h,
    (candles, i) => {
      const price = candles[i].close;
      const price20 = candles[i - 20]?.close || price;
      const mom = ((price - price20) / price20) * 100;
      if (mom > 2.5) return 'BULLISH';
      if (mom < -2.5) return 'BEARISH';
      return 'SIDEWAYS';
    }
  );
  testRegimeMethod(data.candles5m, regime1h, '1h + 20周期动量');
  
  // 方法5: 5分钟综合方法
  console.log('\n' + '='.repeat(60));
  console.log('方法5: 5分钟综合方法 (动量+EMA+ATR)');
  console.log('='.repeat(60));
  
  const regimeComprehensive = new Map<number, MarketRegime>();
  for (let i = 50; i < data.candles5m.length; i++) {
    regimeComprehensive.set(
      data.candles5m[i].time,
      detectComprehensive(data.candles5m, i, ema20_5m, emaOffset5m, atr_5m, atrOffset5m)
    );
  }
  testRegimeMethod(data.candles5m, regimeComprehensive, '5m综合方法');
  
  console.log('\n' + '='.repeat(60));
  console.log('📋 结论');
  console.log('='.repeat(60));
  console.log('对比各方法的高胜率组合数量和综合胜率,选择最优方法');
}

main().catch(console.error);
