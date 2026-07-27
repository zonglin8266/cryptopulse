/**
 * 分行情回测脚本
 * 
 * 思路：
 * 1. 先划分行情类型 (震荡/单边上涨/单边下跌)
 * 2. 在每种行情下测试不同策略
 * 3. 找出每种行情的最优策略
 */

import ccxt from 'ccxt';
import { RSI, BollingerBands, MACD, EMA, ATR, SMA } from 'technicalindicators';

// ============================================================
// 配置
// ============================================================

const CONFIG = {
  symbol: 'BTC/USDT',
  timeframe: '5m',
  lookbackDays: 90,  // 3个月
};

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
    console.log(`   已获取 ${allCandles.length} / ${totalBarsNeeded} 根 K 线...`);
    
    if (ohlcv.length < 1500) break;
    await new Promise(r => setTimeout(r, 100));
  }

  console.log(`✅ 总共获取 ${allCandles.length} 根 K 线\n`);
  return allCandles;
}

// ============================================================
// 指标计算 (预先计算所有)
// ============================================================

interface Indicators {
  rsi: (number | null)[];
  bbUpper: (number | null)[];
  bbLower: (number | null)[];
  bbMiddle: (number | null)[];
  bbWidth: (number | null)[];     // BB宽度 (波动率)
  cvd: number[];
  macdHist: (number | null)[];    // MACD柱状图
  ema20: (number | null)[];       // EMA20
  ema50: (number | null)[];       // EMA50
  atr: (number | null)[];         // ATR
  volRatio: number[];             // 成交量比率 (vs MA)
  trend: ('up' | 'down' | 'side')[];  // 趋势判断
  priceChange: number[];          // K线涨跌幅
}

function calculateAllIndicators(candles: Candle[]): Indicators {
  console.log('📊 计算指标...');
  
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  const volumes = candles.map(c => c.volume);
  
  // RSI
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const rsi: (number | null)[] = new Array(closes.length - rsiValues.length).fill(null).concat(rsiValues);
  
  // Bollinger
  const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbOffset = closes.length - bbValues.length;
  const bbUpper: (number | null)[] = new Array(bbOffset).fill(null).concat(bbValues.map(b => b.upper));
  const bbLower: (number | null)[] = new Array(bbOffset).fill(null).concat(bbValues.map(b => b.lower));
  const bbMiddle: (number | null)[] = new Array(bbOffset).fill(null).concat(bbValues.map(b => b.middle));
  const bbWidth: (number | null)[] = new Array(bbOffset).fill(null).concat(
    bbValues.map(b => (b.upper - b.lower) / b.middle * 100)  // 波动率%
  );
  
  // MACD
  const macdValues = MACD.calculate({
    values: closes,
    fastPeriod: 12,
    slowPeriod: 26,
    signalPeriod: 9,
    SimpleMAOscillator: false,
    SimpleMASignal: false,
  });
  const macdOffset = closes.length - macdValues.length;
  const macdHist: (number | null)[] = new Array(macdOffset).fill(null).concat(
    macdValues.map(m => m.histogram ?? null)
  );
  
  // EMA 20 & 50
  const ema20Values = EMA.calculate({ values: closes, period: 20 });
  const ema50Values = EMA.calculate({ values: closes, period: 50 });
  const ema20: (number | null)[] = new Array(closes.length - ema20Values.length).fill(null).concat(ema20Values);
  const ema50: (number | null)[] = new Array(closes.length - ema50Values.length).fill(null).concat(ema50Values);
  
  // ATR
  const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const atr: (number | null)[] = new Array(closes.length - atrValues.length).fill(null).concat(atrValues);
  
  // 成交量 MA
  const volSMA = SMA.calculate({ values: volumes, period: 20 });
  const volSMAArr: (number | null)[] = new Array(volumes.length - volSMA.length).fill(null).concat(volSMA);
  
  // 成交量比率
  const volRatio: number[] = volumes.map((v, i) => {
    const ma = volSMAArr[i];
    return ma ? v / ma : 1;
  });
  
  // CVD
  const cvd: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    let sum = 0;
    const lookback = Math.min(10, i);
    for (let j = i - lookback; j <= i; j++) {
      const c = candles[j];
      sum += c.close > c.open ? c.volume : -c.volume;
    }
    cvd.push(lookback > 0 ? sum / lookback : 0);
  }
  
  // 趋势判断: EMA20 vs EMA50
  const trend: ('up' | 'down' | 'side')[] = closes.map((_, i) => {
    const e20 = ema20[i];
    const e50 = ema50[i];
    if (!e20 || !e50) return 'side';
    const diff = (e20 - e50) / e50 * 100;
    if (diff > 0.3) return 'up';
    if (diff < -0.3) return 'down';
    return 'side';
  });
  
  // K线涨跌幅
  const priceChange: number[] = candles.map(c => (c.close - c.open) / c.open * 100);
  
  console.log('✅ 指标计算完成\n');
  return { rsi, bbUpper, bbLower, bbMiddle, bbWidth, cvd, macdHist, ema20, ema50, atr, volRatio, trend, priceChange };
}

// ============================================================
// 策略测试
// ============================================================

// 策略配置
interface StrategyConfig {
  name: string;
  minScore: number;              // 最低得分
  direction: 'both' | 'long' | 'short';  // 方向
  requireTrendAlign?: boolean;   // 要求趋势一致
  requireMacdAlign?: boolean;    // 要求MACD一致
  requireVolSpike?: boolean;     // 要求成交量放大
  maxBBWidth?: number;           // 最大波动率 (排除剧烈波动)
  minBBWidth?: number;           // 最小波动率 (排除横盘)
  requireBBTouch?: boolean;      // 要求触及布林带
  requireRSIExtreme?: boolean;   // 要求RSI极端
  requirePriceReversal?: boolean;// 要求K线反转
}

const STRATEGIES: StrategyConfig[] = [
  // === 基础策略 (低阈值增加信号) ===
  { name: '基础策略', minScore: 1.5, direction: 'both' },
  { name: '基础_做多', minScore: 1.5, direction: 'long' },
  { name: '基础_做空', minScore: 1.5, direction: 'short' },
  
  // === 中等得分 ===
  { name: '得分>=2', minScore: 2, direction: 'both' },
  { name: '得分>=2_做多', minScore: 2, direction: 'long' },
  { name: '得分>=2_做空', minScore: 2, direction: 'short' },
  { name: '得分>=2.5', minScore: 2.5, direction: 'both' },
  { name: '得分>=2.5_做多', minScore: 2.5, direction: 'long' },
  { name: '得分>=2.5_做空', minScore: 2.5, direction: 'short' },
  { name: '得分>=3', minScore: 3, direction: 'both' },
  { name: '得分>=3_做多', minScore: 3, direction: 'long' },
  { name: '得分>=3_做空', minScore: 3, direction: 'short' },
  
  // === 趋势跟随 ===
  { name: '趋势跟随', minScore: 1.5, direction: 'both', requireTrendAlign: true },
  { name: '趋势跟随_做多', minScore: 1.5, direction: 'long', requireTrendAlign: true },
  { name: '趋势跟随_做空', minScore: 1.5, direction: 'short', requireTrendAlign: true },
  
  // === MACD确认 ===
  { name: 'MACD确认', minScore: 1.5, direction: 'both', requireMacdAlign: true },
  { name: 'MACD确认_做多', minScore: 1.5, direction: 'long', requireMacdAlign: true },
  { name: 'MACD确认_做空', minScore: 1.5, direction: 'short', requireMacdAlign: true },
  
  // === 放量 ===
  { name: '放量', minScore: 1.5, direction: 'both', requireVolSpike: true },
  { name: '放量_做多', minScore: 1.5, direction: 'long', requireVolSpike: true },
  { name: '放量_做空', minScore: 1.5, direction: 'short', requireVolSpike: true },
  
  // === BB触及 ===
  { name: 'BB触及', minScore: 1.5, direction: 'both', requireBBTouch: true },
  { name: 'BB触及_做多', minScore: 1.5, direction: 'long', requireBBTouch: true },
  { name: 'BB触及_做空', minScore: 1.5, direction: 'short', requireBBTouch: true },
  
  // === RSI极端 ===
  { name: 'RSI极端', minScore: 1.5, direction: 'both', requireRSIExtreme: true },
  { name: 'RSI极端_做多', minScore: 1.5, direction: 'long', requireRSIExtreme: true },
  { name: 'RSI极端_做空', minScore: 1.5, direction: 'short', requireRSIExtreme: true },
  
  // === K线反转 ===
  { name: 'K线反转', minScore: 1.5, direction: 'both', requirePriceReversal: true },
  { name: 'K线反转_做多', minScore: 1.5, direction: 'long', requirePriceReversal: true },
  { name: 'K线反转_做空', minScore: 1.5, direction: 'short', requirePriceReversal: true },
  
  // === 组合: 趋势 + MACD ===
  { name: '趋势+MACD', minScore: 1.5, direction: 'both', requireTrendAlign: true, requireMacdAlign: true },
  { name: '趋势+MACD_做多', minScore: 1.5, direction: 'long', requireTrendAlign: true, requireMacdAlign: true },
  { name: '趋势+MACD_做空', minScore: 1.5, direction: 'short', requireTrendAlign: true, requireMacdAlign: true },
  
  // === 组合: 趋势 + 放量 ===
  { name: '趋势+放量', minScore: 1.5, direction: 'both', requireTrendAlign: true, requireVolSpike: true },
  { name: '趋势+放量_做多', minScore: 1.5, direction: 'long', requireTrendAlign: true, requireVolSpike: true },
  { name: '趋势+放量_做空', minScore: 1.5, direction: 'short', requireTrendAlign: true, requireVolSpike: true },
  
  // === 组合: BB + K线反转 ===
  { name: 'BB+K线反转', minScore: 1.5, direction: 'both', requireBBTouch: true, requirePriceReversal: true },
  { name: 'BB+K线反转_做多', minScore: 1.5, direction: 'long', requireBBTouch: true, requirePriceReversal: true },
  { name: 'BB+K线反转_做空', minScore: 1.5, direction: 'short', requireBBTouch: true, requirePriceReversal: true },
  
  // === 组合: RSI + BB ===
  { name: 'RSI+BB', minScore: 1.5, direction: 'both', requireRSIExtreme: true, requireBBTouch: true },
  { name: 'RSI+BB_做多', minScore: 1.5, direction: 'long', requireRSIExtreme: true, requireBBTouch: true },
  { name: 'RSI+BB_做空', minScore: 1.5, direction: 'short', requireRSIExtreme: true, requireBBTouch: true },
  
  // === 组合: MACD + 放量 ===
  { name: 'MACD+放量', minScore: 1.5, direction: 'both', requireMacdAlign: true, requireVolSpike: true },
  { name: 'MACD+放量_做多', minScore: 1.5, direction: 'long', requireMacdAlign: true, requireVolSpike: true },
  { name: 'MACD+放量_做空', minScore: 1.5, direction: 'short', requireMacdAlign: true, requireVolSpike: true },
  
  // === 三重确认 ===
  { name: '趋势+MACD+放量', minScore: 1.5, direction: 'both', requireTrendAlign: true, requireMacdAlign: true, requireVolSpike: true },
  { name: 'RSI+BB+K线反转', minScore: 1.5, direction: 'both', requireRSIExtreme: true, requireBBTouch: true, requirePriceReversal: true },
  
  // === 高得分策略 ===
  { name: '高得分>=3.5', minScore: 3.5, direction: 'both' },
  { name: '高得分>=3.5_做多', minScore: 3.5, direction: 'long' },
  { name: '高得分>=3.5_做空', minScore: 3.5, direction: 'short' },
  { name: '高得分>=4', minScore: 4, direction: 'both' },
  { name: '高得分>=4_做多', minScore: 4, direction: 'long' },
  { name: '高得分>=4_做空', minScore: 4, direction: 'short' },
];

// 多因子评分系统
interface SignalAnalysis {
  score: number;           // 综合得分 (正=做多, 负=做空)
  direction: 'long' | 'short' | 'none';
  rsiExtreme: boolean;     // RSI 是否极端
  bbTouch: boolean;        // 是否触及 BB
  trendAlign: boolean;     // 趋势是否一致
  macdAlign: boolean;      // MACD 是否一致
  volSpike: boolean;       // 是否放量
  priceReversal: boolean;  // K线是否反转
}

function analyzeSignal(
  i: number,
  candles: Candle[],
  ind: Indicators
): SignalAnalysis {
  const price = candles[i].close;
  const rsi = ind.rsi[i];
  const bbUpper = ind.bbUpper[i];
  const bbLower = ind.bbLower[i];
  const bbMiddle = ind.bbMiddle[i];
  const cvd = ind.cvd[i];
  const macdHist = ind.macdHist[i];
  const trend = ind.trend[i];
  const volRatio = ind.volRatio[i];
  const priceChange = ind.priceChange[i];
  const prevPriceChange = i > 0 ? ind.priceChange[i - 1] : 0;
  
  let score = 0;
  
  // === RSI 评分 ===
  let rsiExtreme = false;
  if (rsi !== null) {
    if (rsi < 25) { score += 2; rsiExtreme = true; }       // 极度超卖
    else if (rsi < 30) { score += 1.5; rsiExtreme = true; } // 超卖
    else if (rsi < 40) { score += 0.5; }                    // 偏低
    else if (rsi > 75) { score -= 2; rsiExtreme = true; }   // 极度超买
    else if (rsi > 70) { score -= 1.5; rsiExtreme = true; } // 超买
    else if (rsi > 60) { score -= 0.5; }                    // 偏高
  }
  
  // === 布林带评分 ===
  let bbTouch = false;
  if (bbUpper !== null && bbLower !== null && bbMiddle !== null) {
    if (price < bbLower) { score += 2; bbTouch = true; }      // 触及下轨
    else if (price > bbUpper) { score -= 2; bbTouch = true; } // 触及上轨
    else if (price < bbMiddle) { score += 0.5; }              // 中轨下方
    else { score -= 0.5; }                                    // 中轨上方
  }
  
  // === CVD 评分 ===
  if (cvd > 50) score += 1;
  else if (cvd > 0) score += 0.5;
  else if (cvd < -50) score -= 1;
  else if (cvd < 0) score -= 0.5;
  
  // === MACD 评分 ===
  let macdAlign = false;
  if (macdHist !== null) {
    if (macdHist > 0) { score += 0.5; macdAlign = true; }
    else if (macdHist < 0) { score -= 0.5; macdAlign = true; }
  }
  
  // === 趋势评分 ===
  let trendAlign = false;
  if (trend === 'up') { score += 1; trendAlign = true; }
  else if (trend === 'down') { score -= 1; trendAlign = true; }
  
  // === 成交量评分 ===
  const volSpike = volRatio > 1.5;  // 放量1.5倍
  
  // === K线反转评分 ===
  // 前一根跌，这根涨 = 看多反转
  // 前一根涨，这根跌 = 看空反转
  let priceReversal = false;
  if (prevPriceChange < -0.1 && priceChange > 0.1) {
    score += 1;  // 看多反转
    priceReversal = true;
  } else if (prevPriceChange > 0.1 && priceChange < -0.1) {
    score -= 1;  // 看空反转
    priceReversal = true;
  }
  
  // 确定方向 (降低阈值增加信号)
  let direction: 'long' | 'short' | 'none' = 'none';
  if (score >= 1.5) direction = 'long';
  else if (score <= -1.5) direction = 'short';
  
  return {
    score: Math.abs(score),
    direction,
    rsiExtreme,
    bbTouch,
    trendAlign: direction === 'long' ? trend === 'up' : direction === 'short' ? trend === 'down' : false,
    macdAlign: direction === 'long' ? (macdHist ?? 0) > 0 : direction === 'short' ? (macdHist ?? 0) < 0 : false,
    volSpike,
    priceReversal,
  };
}

function runBacktest(
  candles: Candle[],
  indicators: Indicators,
  strategy: StrategyConfig,
  holdingPeriod: number
): { signals: number; wins: number; winRate: number } {
  let signals = 0;
  let wins = 0;
  let lastSignalIdx = -2;

  for (let i = 50; i < candles.length - holdingPeriod; i++) {
    // 冷却期
    if (i - lastSignalIdx < 1) continue;

    const analysis = analyzeSignal(i, candles, indicators);
    
    // 无方向信号
    if (analysis.direction === 'none') continue;
    
    // 得分不足
    if (analysis.score < strategy.minScore) continue;
    
    // 方向筛选
    if (strategy.direction === 'long' && analysis.direction !== 'long') continue;
    if (strategy.direction === 'short' && analysis.direction !== 'short') continue;
    
    // 趋势一致筛选
    if (strategy.requireTrendAlign && !analysis.trendAlign) continue;
    
    // MACD一致筛选
    if (strategy.requireMacdAlign && !analysis.macdAlign) continue;
    
    // 放量筛选
    if (strategy.requireVolSpike && !analysis.volSpike) continue;
    
    // BB触及筛选
    if (strategy.requireBBTouch && !analysis.bbTouch) continue;
    
    // RSI极端筛选
    if (strategy.requireRSIExtreme && !analysis.rsiExtreme) continue;
    
    // K线反转筛选
    if (strategy.requirePriceReversal && !analysis.priceReversal) continue;

    // 计算结果
    const entry = candles[i].close;
    const exit = candles[i + holdingPeriod].close;
    const pnl = analysis.direction === 'long' ? exit - entry : entry - exit;
    
    signals++;
    if (pnl > 0) wins++;
    lastSignalIdx = i;
  }

  return {
    signals,
    wins,
    winRate: signals > 0 ? (wins / signals) * 100 : 0,
  };
}

// ============================================================
// 主函数
// ============================================================

async function main() {
  console.log('🚀 CryptoPulse 策略优化 - 寻找 70%+ 胜率\n');
  console.log('二元期权: 赢 +80%, 输 -100%');
  console.log('盈亏平衡点: 55.56%\n');

  const candles = await fetchData();
  const indicators = calculateAllIndicators(candles);

  const holdingPeriods = [
    { bars: 2, name: '10分钟' },
    { bars: 6, name: '30分钟' },
  ];

  interface Result {
    strategy: string;
    holding: string;
    signals: number;
    winRate: number;
    expected: number;
  }

  const allResults: Result[] = [];

  for (const hp of holdingPeriods) {
    console.log(`${'='.repeat(70)}`);
    console.log(`📊 持仓周期: ${hp.name}`);
    console.log('='.repeat(70));

    for (const strategy of STRATEGIES) {
      const result = runBacktest(candles, indicators, strategy, hp.bars);
      const expected = (result.winRate / 100) * 0.8 - (1 - result.winRate / 100);
      
      allResults.push({
        strategy: strategy.name,
        holding: hp.name,
        signals: result.signals,
        winRate: result.winRate,
        expected: expected * 100,
      });

      const emoji = result.winRate >= 70 ? '🌟' : result.winRate >= 60 ? '✅' : result.winRate >= 55.56 ? '🟡' : '❌';
      console.log(
        `${emoji} ${strategy.name.padEnd(20)} | ` +
        `信号: ${String(result.signals).padStart(4)} | ` +
        `胜率: ${result.winRate.toFixed(1).padStart(5)}% | ` +
        `期望: ${expected >= 0 ? '+' : ''}${(expected * 100).toFixed(1).padStart(5)}%`
      );
    }
    console.log();
  }

  // 排名
  console.log('#'.repeat(70));
  console.log('🏆 最佳策略排名 (信号数 >= 20)');
  console.log('#'.repeat(70) + '\n');

  const sorted = allResults
    .filter(r => r.signals >= 900)  // 至少900个信号
    .sort((a, b) => b.winRate - a.winRate)
    .slice(0, 20);

  console.log('排名 | 策略                 | 持仓   | 信号数 | 胜率    | 期望');
  console.log('-'.repeat(70));

  sorted.forEach((r, i) => {
    const emoji = r.winRate >= 70 ? '🌟' : r.winRate >= 60 ? '✅' : '🟡';
    console.log(
      `${emoji} ${String(i + 1).padStart(2)}  | ` +
      `${r.strategy.padEnd(20)} | ` +
      `${r.holding.padEnd(5)} | ` +
      `${String(r.signals).padStart(5)} | ` +
      `${r.winRate.toFixed(1).padStart(5)}% | ` +
      `${r.expected >= 0 ? '+' : ''}${r.expected.toFixed(1)}%`
    );
  });

  const high70 = sorted.filter(r => r.winRate >= 70);
  if (high70.length > 0) {
    console.log(`\n🌟 找到 ${high70.length} 个 70%+ 胜率策略!`);
  } else {
    console.log('\n⚠️ 未找到 70%+ 胜率策略');
    console.log('建议: 需要增加更多筛选条件或调整策略参数');
  }
}

main().catch(console.error);
