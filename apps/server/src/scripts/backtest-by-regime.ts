/**
 * 分行情回测脚本
 * 
 * 思路：
 * 1. 先划分行情类型 (震荡/单边上涨/单边下跌)
 * 2. 在每种行情下测试不同策略
 * 3. 找出每种行情的最优策略
 */

import ccxt from 'ccxt';
import { RSI, BollingerBands, EMA, SMA } from 'technicalindicators';

// ============================================================
// 配置
// ============================================================

const CONFIG = {
  symbol: 'BTC/USDT',
  timeframe: '5m',
  lookbackDays: 90,
};

// 行情类型
type MarketRegime = 'BULLISH' | 'BEARISH' | 'SIDEWAYS';

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

// ============================================================
// 数据获取
// ============================================================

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
// 行情判断 (用滚动窗口)
// ============================================================

function detectRegime(candles: Candle[], index: number, lookback: number = 60): MarketRegime {
  // 需要足够数据
  if (index < lookback) return 'SIDEWAYS';
  
  // 取最近 lookback 根K线
  const recentCandles = candles.slice(index - lookback, index);
  const closes = recentCandles.map(c => c.close);
  
  // 计算价格变化
  const startPrice = closes[0];
  const endPrice = closes[closes.length - 1];
  const changePercent = ((endPrice - startPrice) / startPrice) * 100;
  
  // 计算波动率 (用标准差/均值)
  const mean = closes.reduce((a, b) => a + b, 0) / closes.length;
  const variance = closes.reduce((sum, c) => sum + Math.pow(c - mean, 2), 0) / closes.length;
  const stdDev = Math.sqrt(variance);
  const volatility = (stdDev / mean) * 100;
  
  // 计算趋势强度 (线性回归斜率)
  let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0;
  for (let i = 0; i < closes.length; i++) {
    sumX += i;
    sumY += closes[i];
    sumXY += i * closes[i];
    sumX2 += i * i;
  }
  const n = closes.length;
  const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
  const slopePercent = (slope / mean) * 100 * lookback;  // 归一化斜率
  
  // 判断行情类型
  // 单边上涨: 涨幅 > 2% 且斜率明显正
  // 单边下跌: 跌幅 > 2% 且斜率明显负
  // 震荡: 其他情况
  
  if (changePercent > 1.5 && slopePercent > 0.5) {
    return 'BULLISH';
  } else if (changePercent < -1.5 && slopePercent < -0.5) {
    return 'BEARISH';
  } else {
    return 'SIDEWAYS';
  }
}

// ============================================================
// 指标计算
// ============================================================

interface Indicators {
  rsi: (number | null)[];
  bbUpper: (number | null)[];
  bbLower: (number | null)[];
  bbMiddle: (number | null)[];
  ema20: (number | null)[];
  ema50: (number | null)[];
  regime: MarketRegime[];  // 每根K线的行情类型
}

function calculateIndicators(candles: Candle[]): Indicators {
  console.log('📊 计算指标和行情类型...');
  
  const closes = candles.map(c => c.close);
  
  // RSI
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const rsi: (number | null)[] = new Array(closes.length - rsiValues.length).fill(null).concat(rsiValues);
  
  // Bollinger
  const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbOffset = closes.length - bbValues.length;
  const bbUpper: (number | null)[] = new Array(bbOffset).fill(null).concat(bbValues.map(b => b.upper));
  const bbLower: (number | null)[] = new Array(bbOffset).fill(null).concat(bbValues.map(b => b.lower));
  const bbMiddle: (number | null)[] = new Array(bbOffset).fill(null).concat(bbValues.map(b => b.middle));
  
  // EMA
  const ema20Values = EMA.calculate({ values: closes, period: 20 });
  const ema50Values = EMA.calculate({ values: closes, period: 50 });
  const ema20: (number | null)[] = new Array(closes.length - ema20Values.length).fill(null).concat(ema20Values);
  const ema50: (number | null)[] = new Array(closes.length - ema50Values.length).fill(null).concat(ema50Values);
  
  // 判断每根K线的行情类型
  const regime: MarketRegime[] = candles.map((_, i) => detectRegime(candles, i, 60));
  
  // 统计各行情数量
  const bullishCount = regime.filter(r => r === 'BULLISH').length;
  const bearishCount = regime.filter(r => r === 'BEARISH').length;
  const sidewaysCount = regime.filter(r => r === 'SIDEWAYS').length;
  
  console.log(`   上涨行情: ${bullishCount} 根 (${(bullishCount/candles.length*100).toFixed(1)}%)`);
  console.log(`   下跌行情: ${bearishCount} 根 (${(bearishCount/candles.length*100).toFixed(1)}%)`);
  console.log(`   震荡行情: ${sidewaysCount} 根 (${(sidewaysCount/candles.length*100).toFixed(1)}%)`);
  console.log('✅ 指标计算完成\n');
  
  return { rsi, bbUpper, bbLower, bbMiddle, ema20, ema50, regime };
}

// ============================================================
// 策略定义
// ============================================================

interface Strategy {
  name: string;
  // 返回: 'long' | 'short' | 'none'
  signal: (params: SignalParams) => 'long' | 'short' | 'none';
}

interface SignalParams {
  price: number;
  rsi: number | null;
  bbUpper: number | null;
  bbLower: number | null;
  bbMiddle: number | null;
  ema20: number | null;
  ema50: number | null;
  prevClose: number;
  regime: MarketRegime;
}

// 震荡行情策略
const SIDEWAYS_STRATEGIES: Strategy[] = [
  {
    name: '高抛低吸_RSI',
    signal: (p) => {
      if (p.rsi === null) return 'none';
      if (p.rsi < 30) return 'long';
      if (p.rsi > 70) return 'short';
      return 'none';
    },
  },
  {
    name: '高抛低吸_BB',
    signal: (p) => {
      if (!p.bbLower || !p.bbUpper) return 'none';
      if (p.price < p.bbLower) return 'long';
      if (p.price > p.bbUpper) return 'short';
      return 'none';
    },
  },
  {
    name: '高抛低吸_RSI+BB',
    signal: (p) => {
      if (p.rsi === null || !p.bbLower || !p.bbUpper) return 'none';
      if (p.rsi < 35 && p.price < p.bbLower) return 'long';
      if (p.rsi > 65 && p.price > p.bbUpper) return 'short';
      return 'none';
    },
  },
  {
    name: '均线回归',
    signal: (p) => {
      if (!p.bbMiddle) return 'none';
      const distFromMid = (p.price - p.bbMiddle) / p.bbMiddle * 100;
      if (distFromMid < -1) return 'long';  // 低于中轨1%
      if (distFromMid > 1) return 'short';  // 高于中轨1%
      return 'none';
    },
  },
];

// 上涨行情策略
const BULLISH_STRATEGIES: Strategy[] = [
  {
    name: '顺势做多_任意',
    signal: () => 'long',  // 上涨趋势中只做多
  },
  {
    name: '回调做多_RSI',
    signal: (p) => {
      if (p.rsi === null) return 'none';
      if (p.rsi < 40) return 'long';  // 回调到RSI<40做多
      return 'none';
    },
  },
  {
    name: '回调做多_BB中轨',
    signal: (p) => {
      if (!p.bbMiddle) return 'none';
      if (p.price < p.bbMiddle) return 'long';  // 回调到中轨下方做多
      return 'none';
    },
  },
  {
    name: '回调做多_EMA20',
    signal: (p) => {
      if (!p.ema20) return 'none';
      if (p.price < p.ema20 * 1.002) return 'long';  // 接近EMA20做多
      return 'none';
    },
  },
  {
    name: '突破做多',
    signal: (p) => {
      if (!p.bbUpper) return 'none';
      if (p.price > p.bbUpper) return 'long';  // 突破上轨做多
      return 'none';
    },
  },
];

// 下跌行情策略
const BEARISH_STRATEGIES: Strategy[] = [
  {
    name: '顺势做空_任意',
    signal: () => 'short',  // 下跌趋势中只做空
  },
  {
    name: '反弹做空_RSI',
    signal: (p) => {
      if (p.rsi === null) return 'none';
      if (p.rsi > 60) return 'short';  // 反弹到RSI>60做空
      return 'none';
    },
  },
  {
    name: '反弹做空_BB中轨',
    signal: (p) => {
      if (!p.bbMiddle) return 'none';
      if (p.price > p.bbMiddle) return 'short';  // 反弹到中轨上方做空
      return 'none';
    },
  },
  {
    name: '反弹做空_EMA20',
    signal: (p) => {
      if (!p.ema20) return 'none';
      if (p.price > p.ema20 * 0.998) return 'short';  // 接近EMA20做空
      return 'none';
    },
  },
  {
    name: '跌破做空',
    signal: (p) => {
      if (!p.bbLower) return 'none';
      if (p.price < p.bbLower) return 'short';  // 跌破下轨做空
      return 'none';
    },
  },
];

// ============================================================
// 回测逻辑
// ============================================================

interface BacktestResult {
  strategyName: string;
  regime: MarketRegime;
  signals: number;
  wins: number;
  winRate: number;
  expectedReturn: number;  // 二元期权期望收益
}

function runBacktest(
  candles: Candle[],
  indicators: Indicators,
  strategy: Strategy,
  targetRegime: MarketRegime,
  holdingPeriod: number
): BacktestResult {
  let signals = 0;
  let wins = 0;
  let lastSignalIdx = -2;

  for (let i = 60; i < candles.length - holdingPeriod; i++) {
    // 只在目标行情下交易
    if (indicators.regime[i] !== targetRegime) continue;
    
    // 冷却期
    if (i - lastSignalIdx < 1) continue;

    const params: SignalParams = {
      price: candles[i].close,
      rsi: indicators.rsi[i],
      bbUpper: indicators.bbUpper[i],
      bbLower: indicators.bbLower[i],
      bbMiddle: indicators.bbMiddle[i],
      ema20: indicators.ema20[i],
      ema50: indicators.ema50[i],
      prevClose: candles[i - 1].close,
      regime: indicators.regime[i],
    };

    const direction = strategy.signal(params);
    if (direction === 'none') continue;

    // 计算结果
    const entry = candles[i].close;
    const exit = candles[i + holdingPeriod].close;
    const pnl = direction === 'long' ? exit - entry : entry - exit;
    
    signals++;
    if (pnl > 0) wins++;
    lastSignalIdx = i;
  }

  const winRate = signals > 0 ? (wins / signals) * 100 : 0;
  const expectedReturn = (winRate / 100) * 0.8 - (1 - winRate / 100);

  return {
    strategyName: strategy.name,
    regime: targetRegime,
    signals,
    wins,
    winRate,
    expectedReturn: expectedReturn * 100,
  };
}

// ============================================================
// 主函数
// ============================================================

async function main() {
  console.log('🚀 分行情回测 - 寻找各行情最优策略\n');
  console.log('二元期权: 赢 +80%, 输 -100%');
  console.log('盈亏平衡点: 55.56%\n');

  const candles = await fetchData();
  const indicators = calculateIndicators(candles);

  const holdingPeriods = [
    { bars: 2, name: '10分钟' },
    { bars: 6, name: '30分钟' },
  ];

  const allResults: BacktestResult[] = [];

  // 测试震荡行情策略
  console.log('='.repeat(70));
  console.log('📊 震荡行情 (SIDEWAYS) 策略测试');
  console.log('='.repeat(70));
  for (const hp of holdingPeriods) {
    console.log(`\n持仓: ${hp.name}`);
    for (const strategy of SIDEWAYS_STRATEGIES) {
      const result = runBacktest(candles, indicators, strategy, 'SIDEWAYS', hp.bars);
      allResults.push(result);
      const emoji = result.winRate >= 70 ? '🌟' : result.winRate >= 60 ? '✅' : result.winRate >= 55.56 ? '🟡' : '❌';
      console.log(`${emoji} ${strategy.name.padEnd(18)} | 信号: ${String(result.signals).padStart(4)} | 胜率: ${result.winRate.toFixed(1).padStart(5)}% | 期望: ${result.expectedReturn >= 0 ? '+' : ''}${result.expectedReturn.toFixed(1)}%`);
    }
  }

  // 测试上涨行情策略
  console.log('\n' + '='.repeat(70));
  console.log('📈 上涨行情 (BULLISH) 策略测试');
  console.log('='.repeat(70));
  for (const hp of holdingPeriods) {
    console.log(`\n持仓: ${hp.name}`);
    for (const strategy of BULLISH_STRATEGIES) {
      const result = runBacktest(candles, indicators, strategy, 'BULLISH', hp.bars);
      allResults.push(result);
      const emoji = result.winRate >= 70 ? '🌟' : result.winRate >= 60 ? '✅' : result.winRate >= 55.56 ? '🟡' : '❌';
      console.log(`${emoji} ${strategy.name.padEnd(18)} | 信号: ${String(result.signals).padStart(4)} | 胜率: ${result.winRate.toFixed(1).padStart(5)}% | 期望: ${result.expectedReturn >= 0 ? '+' : ''}${result.expectedReturn.toFixed(1)}%`);
    }
  }

  // 测试下跌行情策略
  console.log('\n' + '='.repeat(70));
  console.log('📉 下跌行情 (BEARISH) 策略测试');
  console.log('='.repeat(70));
  for (const hp of holdingPeriods) {
    console.log(`\n持仓: ${hp.name}`);
    for (const strategy of BEARISH_STRATEGIES) {
      const result = runBacktest(candles, indicators, strategy, 'BEARISH', hp.bars);
      allResults.push(result);
      const emoji = result.winRate >= 70 ? '🌟' : result.winRate >= 60 ? '✅' : result.winRate >= 55.56 ? '🟡' : '❌';
      console.log(`${emoji} ${strategy.name.padEnd(18)} | 信号: ${String(result.signals).padStart(4)} | 胜率: ${result.winRate.toFixed(1).padStart(5)}% | 期望: ${result.expectedReturn >= 0 ? '+' : ''}${result.expectedReturn.toFixed(1)}%`);
    }
  }

  // 总结各行情最优策略
  console.log('\n' + '#'.repeat(70));
  console.log('🏆 各行情最优策略 (信号数 >= 100)');
  console.log('#'.repeat(70));

  for (const regime of ['SIDEWAYS', 'BULLISH', 'BEARISH'] as MarketRegime[]) {
    const regimeResults = allResults
      .filter(r => r.regime === regime && r.signals >= 100)
      .sort((a, b) => b.winRate - a.winRate);
    
    const regimeEmoji = regime === 'BULLISH' ? '📈' : regime === 'BEARISH' ? '📉' : '📊';
    const regimeName = regime === 'BULLISH' ? '上涨' : regime === 'BEARISH' ? '下跌' : '震荡';
    
    console.log(`\n${regimeEmoji} ${regimeName}行情 TOP 3:`);
    regimeResults.slice(0, 3).forEach((r, i) => {
      const emoji = r.winRate >= 70 ? '🌟' : r.winRate >= 60 ? '✅' : '🟡';
      console.log(`   ${emoji} ${i + 1}. ${r.strategyName} | 信号: ${r.signals} | 胜率: ${r.winRate.toFixed(1)}% | 期望: ${r.expectedReturn >= 0 ? '+' : ''}${r.expectedReturn.toFixed(1)}%`);
    });
  }

  // 找出所有70%+的策略
  const high70 = allResults.filter(r => r.winRate >= 70 && r.signals >= 50);
  if (high70.length > 0) {
    console.log(`\n🌟 找到 ${high70.length} 个 70%+ 胜率策略!`);
    high70.forEach(r => {
      console.log(`   - ${r.regime}: ${r.strategyName} (${r.signals}信号, ${r.winRate.toFixed(1)}%)`);
    });
  } else {
    console.log('\n⚠️ 未找到 70%+ 胜率策略');
  }
}

main().catch(console.error);
