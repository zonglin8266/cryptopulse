/**
 * 小众因子回测脚本
 * 
 * 测试：
 * 1. 成交量异常 (Volume Spike)
 * 2. K线形态 (Candlestick Patterns)
 * 3. 波动率变化 (ATR)
 * 4. 价格动量 (Momentum)
 * 5. 时间因子 (Trading Session)
 */

import ccxt from 'ccxt';
import { ATR } from 'technicalindicators';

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
  factor: string;
  value: number;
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

// ============================================================
// 因子计算函数
// ============================================================

// 1. 成交量异常: 当前成交量 vs 过去N根均值
function getVolumeSpike(candles: Candle[], i: number, lookback = 20): number {
  const current = candles[i].volume;
  let sum = 0;
  for (let j = i - lookback; j < i; j++) {
    sum += candles[j]?.volume || 0;
  }
  const avg = sum / lookback;
  return avg > 0 ? current / avg : 1;
}

// 2. K线形态识别
function getCandlePattern(candle: Candle, prev: Candle): string {
  const body = Math.abs(candle.close - candle.open);
  const range = candle.high - candle.low;
  const upperShadow = candle.high - Math.max(candle.open, candle.close);
  const lowerShadow = Math.min(candle.open, candle.close) - candle.low;
  
  const prevBody = Math.abs(prev.close - prev.open);
  const isBullish = candle.close > candle.open;
  const isPrevBullish = prev.close > prev.open;
  
  // 十字星: 实体很小
  if (body < range * 0.1 && range > 0) {
    return 'doji';
  }
  
  // 锤子线: 下影线长，上影线短，实体小
  if (lowerShadow > body * 2 && upperShadow < body * 0.5 && body > 0) {
    return isBullish ? 'hammer' : 'hanging_man';
  }
  
  // 倒锤子: 上影线长
  if (upperShadow > body * 2 && lowerShadow < body * 0.5 && body > 0) {
    return isBullish ? 'inverted_hammer' : 'shooting_star';
  }
  
  // 吞没形态
  if (body > prevBody * 1.5) {
    if (isBullish && !isPrevBullish && candle.close > prev.open && candle.open < prev.close) {
      return 'bullish_engulfing';
    }
    if (!isBullish && isPrevBullish && candle.close < prev.open && candle.open > prev.close) {
      return 'bearish_engulfing';
    }
  }
  
  // 大阳线/大阴线
  if (body > range * 0.7) {
    return isBullish ? 'big_bullish' : 'big_bearish';
  }
  
  return 'normal';
}

// 3. 波动率变化
function getATRChange(atrValues: number[], i: number, atrOffset: number): { atr: number; change: number } {
  const idx = i - atrOffset;
  if (idx < 5) return { atr: 0, change: 0 };
  
  const current = atrValues[idx];
  const prev5 = atrValues[idx - 5];
  
  return {
    atr: current,
    change: prev5 > 0 ? (current - prev5) / prev5 * 100 : 0,
  };
}

// 4. 价格动量
function getMomentum(candles: Candle[], i: number, lookback = 10): number {
  const current = candles[i].close;
  const past = candles[i - lookback]?.close || current;
  return ((current - past) / past) * 100;
}

// 5. 交易时段 (UTC时间)
function getTradingSession(timestamp: number): string {
  const hour = new Date(timestamp).getUTCHours();
  
  if (hour >= 0 && hour < 8) return 'asia';      // 亚洲时段 00:00-08:00 UTC
  if (hour >= 8 && hour < 14) return 'europe';   // 欧洲时段 08:00-14:00 UTC
  if (hour >= 14 && hour < 21) return 'us';      // 美国时段 14:00-21:00 UTC
  return 'late';                                  // 晚间时段 21:00-00:00 UTC
}

// ============================================================
// 生成信号
// ============================================================

function generateSignals(candles: Candle[]): Signal[] {
  console.log('📊 测试多种小众因子...\n');
  
  // 计算 ATR
  const atrValues = ATR.calculate({
    high: candles.map(c => c.high),
    low: candles.map(c => c.low),
    close: candles.map(c => c.close),
    period: 14,
  });
  const atrOffset = candles.length - atrValues.length;
  
  const signals: Signal[] = [];
  let lastSignalIdx = -CONFIG.cooldownBars - 1;
  
  for (let i = 25; i < candles.length - CONFIG.holdingPeriod; i++) {
    if (i - lastSignalIdx < CONFIG.cooldownBars) continue;
    
    const candle = candles[i];
    const prev = candles[i - 1];
    
    // 计算各因子
    const volumeSpike = getVolumeSpike(candles, i);
    const pattern = getCandlePattern(candle, prev);
    const { atr, change: atrChange } = getATRChange(atrValues, i, atrOffset);
    const momentum = getMomentum(candles, i);
    const session = getTradingSession(candle.time);
    
    let direction: 'long' | 'short' | null = null;
    let strategy = '';
    let factor = '';
    let value = 0;
    
    // === 成交量异常策略 ===
    // 放量 + 阳线 → 做多 (突破信号)
    if (volumeSpike > 2 && candle.close > candle.open) {
      direction = 'long';
      strategy = '放量阳线_做多';
      factor = 'volume';
      value = volumeSpike;
    }
    // 放量 + 阴线 → 做空 (崩盘信号)
    else if (volumeSpike > 2 && candle.close < candle.open) {
      direction = 'short';
      strategy = '放量阴线_做空';
      factor = 'volume';
      value = volumeSpike;
    }
    // 缩量 (反向: 量能耗尽)
    else if (volumeSpike < 0.5) {
      // 缩量后反转
      if (momentum < -0.3) {
        direction = 'long';
        strategy = '缩量超跌_做多';
        factor = 'volume';
        value = volumeSpike;
      } else if (momentum > 0.3) {
        direction = 'short';
        strategy = '缩量超涨_做空';
        factor = 'volume';
        value = volumeSpike;
      }
    }
    
    // === K线形态策略 ===
    if (!direction) {
      if (pattern === 'hammer' && momentum < -0.2) {
        direction = 'long';
        strategy = '锤子线_做多';
        factor = 'pattern';
        value = 1;
      }
      else if (pattern === 'shooting_star' && momentum > 0.2) {
        direction = 'short';
        strategy = '射击星_做空';
        factor = 'pattern';
        value = 1;
      }
      else if (pattern === 'bullish_engulfing') {
        direction = 'long';
        strategy = '看涨吞没_做多';
        factor = 'pattern';
        value = 1;
      }
      else if (pattern === 'bearish_engulfing') {
        direction = 'short';
        strategy = '看跌吞没_做空';
        factor = 'pattern';
        value = 1;
      }
      else if (pattern === 'doji' && momentum < -0.5) {
        direction = 'long';
        strategy = '十字星底_做多';
        factor = 'pattern';
        value = 1;
      }
      else if (pattern === 'doji' && momentum > 0.5) {
        direction = 'short';
        strategy = '十字星顶_做空';
        factor = 'pattern';
        value = 1;
      }
    }
    
    // === 波动率策略 ===
    if (!direction && atr > 0) {
      // 波动率急剧放大 + 方向
      if (atrChange > 30 && momentum > 0.3) {
        direction = 'short';  // 波动率放大后反转
        strategy = '波动放大_做空';
        factor = 'atr';
        value = atrChange;
      }
      else if (atrChange > 30 && momentum < -0.3) {
        direction = 'long';
        strategy = '波动放大_做多';
        factor = 'atr';
        value = atrChange;
      }
      // 波动率收缩 (等待突破)
      else if (atrChange < -20 && Math.abs(momentum) < 0.1) {
        // 波动率收缩 + 价格平稳 → 等待
        // 不产生信号，但可以记录
      }
    }
    
    // === 动量极值策略 ===
    if (!direction) {
      // 超跌反弹
      if (momentum < -1.0) {
        direction = 'long';
        strategy = '超跌反弹_做多';
        factor = 'momentum';
        value = momentum;
      }
      // 超涨回调
      else if (momentum > 1.0) {
        direction = 'short';
        strategy = '超涨回调_做空';
        factor = 'momentum';
        value = momentum;
      }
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
        factor,
        value,
        exitPrice: exitCandle.close,
        win: pnl > 0,
      });
      
      lastSignalIdx = i;
    }
  }
  
  console.log(`✅ 生成 ${signals.length} 个信号\n`);
  return signals;
}

// ============================================================
// 分析结果
// ============================================================

function analyzeResults(signals: Signal[]): void {
  console.log('='.repeat(70));
  console.log('📊 小众因子回测结果');
  console.log('='.repeat(70));
  
  const wins = signals.filter(s => s.win).length;
  const winRate = (wins / signals.length) * 100;
  const expectedReturn = (winRate / 100) * 0.8 - (1 - winRate / 100);
  
  console.log(`\n📈 总体统计:`);
  console.log(`   信号数: ${signals.length}`);
  console.log(`   胜率: ${winRate.toFixed(2)}%`);
  console.log(`   期望收益: ${(expectedReturn * 100).toFixed(1)}%`);
  
  // 按因子分类
  console.log(`\n🎯 按因子分类:`);
  const factors = [...new Set(signals.map(s => s.factor))];
  for (const factor of factors) {
    const group = signals.filter(s => s.factor === factor);
    const groupWins = group.filter(s => s.win).length;
    const groupWinRate = (groupWins / group.length * 100).toFixed(1);
    const exp = (parseFloat(groupWinRate) / 100) * 0.8 - (1 - parseFloat(groupWinRate) / 100);
    const emoji = parseFloat(groupWinRate) >= 55.56 ? '✅' : '❌';
    console.log(`   ${emoji} ${factor}: ${group.length}个, 胜率${groupWinRate}%, 期望${(exp*100).toFixed(1)}%`);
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
  
  console.log('\n' + '='.repeat(70));
}

async function main() {
  console.log('🚀 小众因子回测系统\n');
  
  const candles = await fetchData();
  const signals = generateSignals(candles);
  
  if (signals.length === 0) {
    console.log('⚠️ 没有生成任何信号');
    return;
  }
  
  analyzeResults(signals);
}

main().catch(console.error);
