/**
 * 策略×行情 回测分析
 * 
 * 测试每个策略在不同市场行情下的胜率:
 * - BULLISH (上涨趋势): 20周期涨幅 > 1%
 * - BEARISH (下跌趋势): 20周期跌幅 > 1%
 * - SIDEWAYS (震荡): 20周期波动 < 0.5%
 * - VOLATILE (剧烈波动): ATR突增 > 1.5倍
 * 
 * 目标: 找出每个策略最适合的行情
 */

import ccxt from 'ccxt';
import { RSI, ATR } from 'technicalindicators';

const CONFIG = {
  symbol: 'BTC/USDT',
  timeframe: '5m',
  lookbackDays: parseInt(process.env.LOOKBACK_DAYS || '30', 10),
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

type MarketRegime = 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'VOLATILE';

interface Signal {
  time: number;
  price: number;
  direction: 'long' | 'short';
  strategy: string;
  session: string;
  regime: MarketRegime;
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

/**
 * 判断市场行情
 */
function getRegime(
  candles: Candle[],
  i: number,
  atrValues: number[],
  atrOffset: number
): MarketRegime {
  const currentPrice = candles[i].close;
  const price20Ago = candles[i - 20]?.close || currentPrice;
  const mom20 = ((currentPrice - price20Ago) / price20Ago) * 100;
  
  // ATR判断波动
  const atrIdx = i - atrOffset;
  const atr = atrIdx >= 0 ? atrValues[atrIdx] : 0;
  const atrPrev = atrIdx > 5 ? atrValues[atrIdx - 5] : atr;
  const atrSpike = atr > atrPrev * 1.5;
  
  // 计算近20根K线的波动范围
  let highest = 0;
  let lowest = Infinity;
  for (let j = i - 20; j <= i; j++) {
    if (candles[j]) {
      highest = Math.max(highest, candles[j].high);
      lowest = Math.min(lowest, candles[j].low);
    }
  }
  const range = ((highest - lowest) / lowest) * 100;
  
  // 判断行情
  if (atrSpike && range > 2) {
    return 'VOLATILE';
  }
  if (mom20 > 1) {
    return 'BULLISH';
  }
  if (mom20 < -1) {
    return 'BEARISH';
  }
  return 'SIDEWAYS';
}

function generateSignals(candles: Candle[]): Signal[] {
  console.log('📊 分析策略×行情组合...\n');
  
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const rsiOffset = closes.length - rsiValues.length;
  
  const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const atrOffset = closes.length - atrValues.length;
  
  const signals: Signal[] = [];
  let lastSignalIdx = -CONFIG.cooldownBars - 1;
  
  for (let i = 30; i < candles.length - CONFIG.holdingPeriod; i++) {
    if (i - lastSignalIdx < CONFIG.cooldownBars) continue;
    
    const candle = candles[i];
    const session = getSession(candle.time);
    
    // 跳过亚盘
    if (session === 'asia') continue;
    
    // 获取当前行情
    const regime = getRegime(candles, i, atrValues, atrOffset);
    
    // 计算指标
    const price10Ago = candles[i - 10]?.close || candle.close;
    const mom10 = ((candle.close - price10Ago) / price10Ago) * 100;
    
    const rsiIdx = i - rsiOffset;
    const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50;
    const rsiPrev = rsiIdx > 0 ? rsiValues[rsiIdx - 1] : 50;
    
    const atrIdx = i - atrOffset;
    const atr = atrIdx >= 0 ? atrValues[atrIdx] : 0;
    const atrPrev = atrIdx > 0 ? atrValues[atrIdx - 1] : atr;
    const atrSpike = atr > atrPrev * 1.2;
    
    const price5Ago = candles[i - 5]?.close || candle.close;
    const mom5 = ((candle.close - price5Ago) / price5Ago) * 100;
    
    let direction: 'long' | 'short' | null = null;
    let strategy = '';
    
    // =====================================================
    // 所有策略 (不区分行情,后面统计)
    // =====================================================
    
    // 1. 超涨回调 → PUT
    if (mom10 > 0.9) {
      direction = 'short';
      strategy = '超涨回调';
    }
    // 2. 美盘超涨 → PUT
    else if (session === 'us' && mom10 > 0.7) {
      direction = 'short';
      strategy = '美盘超涨';
    }
    // 3. 晚间下跌 → CALL
    else if (session === 'late' && mom10 < -0.4) {
      direction = 'long';
      strategy = '晚间下跌';
    }
    // 4. 波动反弹 → CALL
    else if (atrSpike && mom5 < -0.3) {
      direction = 'long';
      strategy = '波动反弹';
    }
    // 5. RSI反弹空 → PUT
    else if (rsi > 35 && rsiPrev < 30) {
      direction = 'short';
      strategy = 'RSI反弹空';
    }
    // 6. 短期追多 → CALL (反向策略)
    else if (mom5 > 0.5) {
      direction = 'long';
      strategy = '短期追多';
    }
    // 7. RSI超买 → PUT
    else if (rsi > 70) {
      direction = 'short';
      strategy = 'RSI超买';
    }
    // 8. RSI超卖 → CALL
    else if (rsi < 30 && (session === 'us' || session === 'late')) {
      direction = 'long';
      strategy = 'RSI超卖';
    }
    // 9. 欧盘超涨 → PUT
    else if (session === 'europe' && mom10 > 0.8) {
      direction = 'short';
      strategy = '欧盘超涨';
    }
    // 10. 晚间RSI高 → PUT
    else if (session === 'late' && rsi > 70) {
      direction = 'short';
      strategy = '晚间RSI高';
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
        regime,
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
  console.log('='.repeat(80));
  console.log('📊 策略×行情 胜率分析');
  console.log('='.repeat(80));
  
  // 统计各行情分布
  console.log('\n📈 行情分布:');
  const regimes: MarketRegime[] = ['BULLISH', 'BEARISH', 'SIDEWAYS', 'VOLATILE'];
  for (const regime of regimes) {
    const count = signals.filter(s => s.regime === regime).length;
    const pct = (count / signals.length * 100).toFixed(1);
    console.log(`   ${regime}: ${count}个 (${pct}%)`);
  }
  
  // 获取所有策略
  const strategies = [...new Set(signals.map(s => s.strategy))];
  
  // 构建策略×行情矩阵
  console.log('\n' + '='.repeat(80));
  console.log('🎯 策略×行情 胜率矩阵 (只显示信号数>=5的组合):');
  console.log('='.repeat(80));
  console.log('');
  console.log('策略'.padEnd(12) + regimes.map(r => r.padStart(12)).join('') + '    最佳行情');
  console.log('-'.repeat(80));
  
  const bestCombos: Array<{
    strategy: string;
    regime: MarketRegime;
    count: number;
    winRate: number;
  }> = [];
  
  for (const strat of strategies) {
    const row: string[] = [strat.padEnd(12)];
    let bestRegime: MarketRegime = 'SIDEWAYS';
    let bestRate = 0;
    
    for (const regime of regimes) {
      const group = signals.filter(s => s.strategy === strat && s.regime === regime);
      if (group.length >= 5) {
        const wins = group.filter(s => s.win).length;
        const rate = wins / group.length * 100;
        const emoji = rate >= 70 ? '🌟' : rate >= 60 ? '✅' : rate >= 55.56 ? '' : '❌';
        row.push(`${emoji}${rate.toFixed(0)}%(${group.length})`.padStart(12));
        
        if (rate > bestRate) {
          bestRate = rate;
          bestRegime = regime;
        }
        
        if (rate >= 65) {
          bestCombos.push({ strategy: strat, regime, count: group.length, winRate: rate });
        }
      } else {
        row.push('-'.padStart(12));
      }
    }
    
    row.push(`   ${bestRegime}`);
    console.log(row.join(''));
  }
  
  // 输出高胜率组合
  console.log('\n' + '='.repeat(80));
  console.log('🌟 高胜率组合 (>65%):');
  console.log('='.repeat(80));
  
  bestCombos.sort((a, b) => b.winRate - a.winRate);
  
  for (const combo of bestCombos) {
    const exp = (combo.winRate / 100) * 0.8 - (1 - combo.winRate / 100);
    console.log(`   🎯 ${combo.strategy} + ${combo.regime}: ${combo.count}个, 胜率${combo.winRate.toFixed(1)}%, 期望${(exp*100).toFixed(1)}%`);
  }
  
  // 汇总最佳组合
  if (bestCombos.length > 0) {
    const bestSignals = signals.filter(s => 
      bestCombos.some(c => c.strategy === s.strategy && c.regime === s.regime)
    );
    const bestWins = bestSignals.filter(s => s.win).length;
    const bestRate = bestWins / bestSignals.length * 100;
    const bestExp = (bestRate / 100) * 0.8 - (1 - bestRate / 100);
    
    console.log(`\n📈 只交易高胜率组合:`);
    console.log(`   组合数: ${bestCombos.length}个`);
    console.log(`   信号数: ${bestSignals.length}个 (每天${(bestSignals.length/30).toFixed(1)}个)`);
    console.log(`   综合胜率: ${bestRate.toFixed(1)}%`);
    console.log(`   期望收益: ${(bestExp*100).toFixed(1)}%`);
  }
  
  // 输出策略规则建议
  console.log('\n' + '='.repeat(80));
  console.log('📋 策略规则建议 (只在对应行情使用):');
  console.log('='.repeat(80));
  
  for (const combo of bestCombos) {
    const dir = signals.find(s => s.strategy === combo.strategy)?.direction;
    const dirText = dir === 'long' ? 'CALL(做多)' : 'PUT(做空)';
    console.log(`\n   ✅ ${combo.strategy}:`);
    console.log(`      行情: ${combo.regime}`);
    console.log(`      方向: ${dirText}`);
    console.log(`      胜率: ${combo.winRate.toFixed(1)}%`);
  }
  
  console.log('\n' + '='.repeat(80));
}

async function main() {
  console.log('🚀 策略×行情 回测分析\n');
  
  const candles = await fetchData();
  const signals = generateSignals(candles);
  
  if (signals.length === 0) {
    console.log('⚠️ 没有生成任何信号');
    return;
  }
  
  analyzeResults(signals);
}

main().catch(console.error);
