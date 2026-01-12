/**
 * 结合 DeepSeek 大模型的回测脚本
 * 
 * 流程：
 * 1. 获取历史数据，划分为多个时间段
 * 2. 判断每个时间段的行情类型
 * 3. 根据行情类型选择对应策略生成信号
 * 4. 让大模型决定是否执行每个信号
 * 5. 统计最终胜率
 */

import ccxt from 'ccxt';
import { RSI, BollingerBands, MACD, EMA } from 'technicalindicators';
import OpenAI from 'openai';
import * as dotenv from 'dotenv';

dotenv.config();

// ============================================================
// 配置
// ============================================================

const CONFIG = {
  symbol: 'BTC/USDT',
  timeframe: '5m',
  lookbackDays: 30,  // 测试30天
  segmentHours: 4,   // 每4小时为一个行情段
};

const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY;

const openai = new OpenAI({
  apiKey: DEEPSEEK_API_KEY,
  baseURL: 'https://api.deepseek.com',
});

type MarketRegime = 'BULLISH' | 'BEARISH' | 'SIDEWAYS';

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface TimeSegment {
  startTime: number;
  endTime: number;
  candles: Candle[];
  regime?: MarketRegime;
  priceChange: number;
  high: number;
  low: number;
  volatility: number;
}

interface Signal {
  time: number;
  price: number;
  direction: 'long' | 'short';
  regime: MarketRegime;
  strategy: string;
  rsi: number | null;
  bbPosition: string;
  priceChange5: number;   // 过5根K线的价格变化%
  priceChange10: number;  // 过10根K线的价格变化%
  macdHistogram: number;  // MACD柱状图
  macdTrend: 'up' | 'down' | 'flat'; // MACD趋势
  cvd: number;            // 累积成交量差
  cvdTrend: 'bullish' | 'bearish' | 'neutral'; // CVD趋势
  exitPrice?: number;
  win?: boolean;
  aiApproved?: boolean;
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
// 划分时间段
// ============================================================

function splitIntoSegments(candles: Candle[]): TimeSegment[] {
  const segmentMs = CONFIG.segmentHours * 60 * 60 * 1000;
  const segments: TimeSegment[] = [];
  
  let currentSegment: Candle[] = [];
  let segmentStart = candles[0].time;
  
  for (const candle of candles) {
    if (candle.time - segmentStart >= segmentMs && currentSegment.length > 0) {
      const closes = currentSegment.map(c => c.close);
      const highs = currentSegment.map(c => c.high);
      const lows = currentSegment.map(c => c.low);
      
      const startPrice = currentSegment[0].open;
      const endPrice = currentSegment[currentSegment.length - 1].close;
      const priceChange = ((endPrice - startPrice) / startPrice) * 100;
      
      const high = Math.max(...highs);
      const low = Math.min(...lows);
      const mean = closes.reduce((a, b) => a + b, 0) / closes.length;
      const volatility = ((high - low) / mean) * 100;
      
      segments.push({
        startTime: segmentStart,
        endTime: currentSegment[currentSegment.length - 1].time,
        candles: [...currentSegment],
        priceChange,
        high,
        low,
        volatility,
      });
      
      currentSegment = [];
      segmentStart = candle.time;
    }
    currentSegment.push(candle);
  }
  
  // 最后一段
  if (currentSegment.length > 0) {
    const closes = currentSegment.map(c => c.close);
    const highs = currentSegment.map(c => c.high);
    const lows = currentSegment.map(c => c.low);
    
    const startPrice = currentSegment[0].open;
    const endPrice = currentSegment[currentSegment.length - 1].close;
    const priceChange = ((endPrice - startPrice) / startPrice) * 100;
    
    const high = Math.max(...highs);
    const low = Math.min(...lows);
    const mean = closes.reduce((a, b) => a + b, 0) / closes.length;
    const volatility = ((high - low) / mean) * 100;
    
    segments.push({
      startTime: segmentStart,
      endTime: currentSegment[currentSegment.length - 1].time,
      candles: [...currentSegment],
      priceChange,
      high,
      low,
      volatility,
    });
  }
  
  return segments;
}

// ============================================================
// 判断行情类型（规则判断，快速）
// ============================================================

function classifyRegime(segments: TimeSegment[]): void {
  console.log('📊 判断各时间段行情类型...\n');
  
  for (const seg of segments) {
    if (seg.priceChange > 1) seg.regime = 'BULLISH';
    else if (seg.priceChange < -1) seg.regime = 'BEARISH';
    else seg.regime = 'SIDEWAYS';
  }
  
  const bullish = segments.filter(s => s.regime === 'BULLISH').length;
  const bearish = segments.filter(s => s.regime === 'BEARISH').length;
  const sideways = segments.filter(s => s.regime === 'SIDEWAYS').length;
  
  console.log(`✅ 行情判断完成: 上涨${bullish}段, 下跌${bearish}段, 震荡${sideways}段\n`);
}

// ============================================================
// 生成信号
// ============================================================

// ============================================================
// 计算 CVD (累积成交量差)
// ============================================================

function calculateCVD(candles: Candle[]): number[] {
  /*
   * CVD 简化计算方法:
   * 每根K线的delta = (close > open) ? volume : -volume
   * 如果close=open，用(close-low)/(high-low)来估算买卖比例
   */
  const cvd: number[] = [];
  let cumulative = 0;
  
  for (const candle of candles) {
    let delta: number;
    if (candle.close > candle.open) {
      // 阳线: 买盘主导
      delta = candle.volume;
    } else if (candle.close < candle.open) {
      // 阴线: 卖盘主导
      delta = -candle.volume;
    } else {
      // 十字星: 根据位置估算
      const range = candle.high - candle.low;
      if (range > 0) {
        const ratio = (candle.close - candle.low) / range; // 0-1
        delta = candle.volume * (ratio * 2 - 1); // -volume ~ +volume
      } else {
        delta = 0;
      }
    }
    cumulative += delta;
    cvd.push(cumulative);
  }
  
  return cvd;
}

function generateSignals(
  candles: Candle[],
  segments: TimeSegment[],
  holdingPeriod: number
): Signal[] {
  console.log('📊 使用 RSI + BB + MACD + CVD 多因子生成信号...');
  
  /*
   * 多因子策略:
   * 
   * 1. RSI: 超买超卖
   * 2. BB: 价格位置
   * 3. MACD: 趋势方向和动能
   * 4. CVD: 资金流向 (买盘/卖盘主导)
   * 
   * 做多条件: RSI低 + MACD向上/金叉 + CVD上升
   * 做空条件: RSI高 + MACD向下/死叉 + CVD下降
   */
  
  const closes = candles.map(c => c.close);
  
  // RSI
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const rsi: (number | null)[] = new Array(closes.length - rsiValues.length).fill(null).concat(rsiValues);
  
  // 布林带
  const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbOffset = closes.length - bbValues.length;
  
  // MACD (12, 26, 9)
  const macdValues = MACD.calculate({
    values: closes,
    fastPeriod: 12,
    slowPeriod: 26,
    signalPeriod: 9,
    SimpleMAOscillator: false,
    SimpleMASignal: false,
  });
  const macdOffset = closes.length - macdValues.length;
  
  // CVD
  const cvdValues = calculateCVD(candles);
  
  const signals: Signal[] = [];
  let lastSignalTime = 0;
  
  for (let i = 30; i < candles.length - holdingPeriod; i++) {
    const candle = candles[i];
    
    // 冷却期 10分钟 (减少信号数量)
    if (candle.time - lastSignalTime < 10 * 60 * 1000) continue;
    
    const currentRsi = rsi[i];
    if (currentRsi === null) continue;
    
    // BB
    const bbIdx = i - bbOffset;
    const bb = bbIdx >= 0 ? bbValues[bbIdx] : null;
    
    // MACD
    const macdIdx = i - macdOffset;
    const macd = macdIdx >= 0 ? macdValues[macdIdx] : null;
    const macdPrev = macdIdx > 0 ? macdValues[macdIdx - 1] : null;
    
    // CVD 趋势 (对比10根K线前)
    const cvdNow = cvdValues[i];
    const cvd10Ago = cvdValues[i - 10] || cvdNow;
    const cvdChange = cvdNow - cvd10Ago;
    
    // 计算价格变化
    const price5Ago = candles[i - 5]?.close || candle.close;
    const price10Ago = candles[i - 10]?.close || candle.close;
    const priceChange5 = ((candle.close - price5Ago) / price5Ago) * 100;
    const priceChange10 = ((candle.close - price10Ago) / price10Ago) * 100;
    
    // BB位置
    let bbPosition = 'middle';
    if (bb) {
      if (candle.close < bb.lower) bbPosition = 'below_lower';
      else if (candle.close > bb.upper) bbPosition = 'above_upper';
    }
    
    // MACD状态
    let macdHistogram = 0;
    let macdTrend: 'up' | 'down' | 'flat' = 'flat';
    if (macd && macd.histogram !== undefined && macdPrev && macdPrev.histogram !== undefined) {
      macdHistogram = macd.histogram;
      if (macd.histogram > macdPrev.histogram) macdTrend = 'up';
      else if (macd.histogram < macdPrev.histogram) macdTrend = 'down';
    }
    
    // CVD状态
    let cvdTrend: 'bullish' | 'bearish' | 'neutral' = 'neutral';
    const cvdThreshold = Math.abs(cvd10Ago) * 0.05; // 5%变化阈值
    if (cvdChange > cvdThreshold) cvdTrend = 'bullish';
    else if (cvdChange < -cvdThreshold) cvdTrend = 'bearish';
    
    let direction: 'long' | 'short' | null = null;
    let strategy = '';
    
    // ========== 做多信号 (放宽条件，至少满足2个因子) ==========
    
    // 强做多: RSI<35 + MACD向上 + CVD看涨 (3因子)
    if (currentRsi < 35 && macdTrend === 'up' && cvdTrend === 'bullish') {
      direction = 'long';
      strategy = '强做多_3因子';
    }
    // 做多: RSI<35 + (MACD向上 或 CVD看涨) (2因子)
    else if (currentRsi < 35 && (macdTrend === 'up' || cvdTrend === 'bullish')) {
      direction = 'long';
      strategy = '做多_RSI低+动能';
    }
    // 做多: RSI<40 + BB下轨 (2因子)
    else if (currentRsi < 40 && bbPosition === 'below_lower') {
      direction = 'long';
      strategy = '做多_RSI+BB下';
    }
    // 做多: RSI<45 + 价格大跌>0.5% + CVD看涨 (抄底)
    else if (currentRsi < 45 && priceChange10 < -0.5 && cvdTrend === 'bullish') {
      direction = 'long';
      strategy = '做多_抄底+CVD↑';
    }
    // 做多: RSI<50 + 价格大跌>0.5% + MACD向上
    else if (currentRsi < 50 && priceChange10 < -0.5 && macdTrend === 'up') {
      direction = 'long';
      strategy = '做多_抄底+MACD↑';
    }
    // 做多: MACD金叉 (histogram从负变正) + RSI不高
    else if (macd && macdPrev && macd.histogram !== undefined && macdPrev.histogram !== undefined) {
      if (macdPrev.histogram < 0 && macd.histogram > 0 && currentRsi < 55) {
        direction = 'long';
        strategy = '做多_MACD金叉';
      }
    }
    // 做多: CVD看涨 + 价格在BB中轨下方 + RSI不高
    else if (cvdTrend === 'bullish' && bb && candle.close < bb.middle && currentRsi < 50) {
      direction = 'long';
      strategy = '做多_CVD↑+BB中下';
    }
    
    // ========== 做空信号 (放宽条件，至少满足2个因子) ==========
    
    // 强做空: RSI>65 + MACD向下 + CVD看跌 (3因子)
    if (!direction && currentRsi > 65 && macdTrend === 'down' && cvdTrend === 'bearish') {
      direction = 'short';
      strategy = '强做空_3因子';
    }
    // 做空: RSI>65 + (MACD向下 或 CVD看跌) (2因子)
    else if (!direction && currentRsi > 65 && (macdTrend === 'down' || cvdTrend === 'bearish')) {
      direction = 'short';
      strategy = '做空_RSI高+动能';
    }
    // 做空: RSI>60 + BB上轨 (2因子)
    else if (!direction && currentRsi > 60 && bbPosition === 'above_upper') {
      direction = 'short';
      strategy = '做空_RSI+BB上';
    }
    // 做空: RSI>55 + 价格大涨>0.5% + CVD看跌 (逃顶)
    else if (!direction && currentRsi > 55 && priceChange10 > 0.5 && cvdTrend === 'bearish') {
      direction = 'short';
      strategy = '做空_逃顶+CVD↓';
    }
    // 做空: RSI>50 + 价格大涨>0.5% + MACD向下
    else if (!direction && currentRsi > 50 && priceChange10 > 0.5 && macdTrend === 'down') {
      direction = 'short';
      strategy = '做空_逃顶+MACD↓';
    }
    // 做空: MACD死叉 (histogram从正变负) + RSI不低
    else if (!direction && macd && macdPrev && macd.histogram !== undefined && macdPrev.histogram !== undefined) {
      if (macdPrev.histogram > 0 && macd.histogram < 0 && currentRsi > 45) {
        direction = 'short';
        strategy = '做空_MACD死叉';
      }
    }
    // 做空: CVD看跌 + 价格在BB中轨上方 + RSI不低
    else if (!direction && cvdTrend === 'bearish' && bb && candle.close > bb.middle && currentRsi > 50) {
      direction = 'short';
      strategy = '做空_CVD↓+BB中上';
    }
    
    if (direction) {
      const exitCandle = candles[i + holdingPeriod];
      const pnl = direction === 'long' 
        ? exitCandle.close - candle.close 
        : candle.close - exitCandle.close;
      
      signals.push({
        time: candle.time,
        price: candle.close,
        direction,
        regime: 'SIDEWAYS',
        strategy,
        rsi: currentRsi,
        bbPosition,
        priceChange5,
        priceChange10,
        macdHistogram,
        macdTrend,
        cvd: cvdChange,
        cvdTrend,
        exitPrice: exitCandle.close,
        win: pnl > 0,
      });
      
      lastSignalTime = candle.time;
    }
  }
  
  console.log(`✅ 生成 ${signals.length} 个信号\n`);
  return signals;
}

// ============================================================
// AI分析信号结果，总结规律
// ============================================================

async function analyzeResultsWithAI(signals: Signal[]): Promise<string> {
  console.log('🤖 让AI分析已知结果，总结规律...\n');
  
  // 准备数据：随机抽取100个信号给AI分析
  const sampleSize = Math.min(100, signals.length);
  const sample = [...signals].sort(() => Math.random() - 0.5).slice(0, sampleSize);
  
  const signalData = sample.map((sig, idx) => {
    const dir = sig.direction === 'long' ? '做多' : '做空';
    const result = sig.win ? '赢' : '亏';
    const trend10 = sig.priceChange10 >= 0 ? `+${sig.priceChange10.toFixed(2)}%` : `${sig.priceChange10.toFixed(2)}%`;
    const macd = sig.macdTrend === 'up' ? 'MACD↑' : sig.macdTrend === 'down' ? 'MACD↓' : 'MACD→';
    const cvd = sig.cvdTrend === 'bullish' ? 'CVD↑' : sig.cvdTrend === 'bearish' ? 'CVD↓' : 'CVD→';
    return `${idx + 1}. ${dir} | RSI:${sig.rsi?.toFixed(0)} | ${macd} | ${cvd} | 50分:${trend10} | 结果:${result}`;
  }).join('\n');

  const prompt = `你是量化交易专家。以下是BTC交易信号的历史数据，包含实际结果（赢/亏）。

${signalData}

请分析这些数据，找出胜率高的信号特征：
1. RSI在什么范围时做多/做空胜率更高？
2. BB位置如何影响胜率？
3. 短期走势如何影响胜率？
4. 什么组合条件下胜率最高？

请给出具体的筛选规则，格式为：
- 做多条件: RSI<X 且 ...
- 做空条件: RSI>X 且 ...
- 应该避免的情况: ...`;

  try {
    const response = await openai.chat.completions.create({
      model: 'deepseek-chat',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.3,
    });

    const analysis = response.choices[0]?.message?.content || '';
    console.log('='.repeat(70));
    console.log('📊 AI分析结果:');
    console.log('='.repeat(70));
    console.log(analysis);
    console.log('='.repeat(70) + '\n');
    
    return analysis;
    
  } catch (error) {
    console.error('AI分析失败:', error);
    return '';
  }
}

// ============================================================
// 基于规则筛选信号（根据AI分析结果手动定义）
// ============================================================

function filterSignalsByRules(signals: Signal[]): void {
  console.log('📝 应用筛选规则...\n');
  
  for (const sig of signals) {
    let approved = true;
    
    if (sig.direction === 'long') {
      // 做多筛选规则
      // 规则1: RSI越低越好
      if (sig.rsi !== null && sig.rsi > 40) {
        approved = false;
      }
      // 规则2: 短期已经跌了很多，反弹概率大
      if (sig.priceChange10 > 0) {
        approved = false; // 如果50分钟内还在涨，不应该做多
      }
    } else {
      // 做空筛选规则
      if (sig.rsi !== null && sig.rsi < 60) {
        approved = false;
      }
      if (sig.priceChange10 < 0) {
        approved = false; // 如果50分钟内还在跌，不应该做空
      }
    }
    
    sig.aiApproved = approved;
  }
  
  const approved = signals.filter(s => s.aiApproved).length;
  const rejected = signals.filter(s => !s.aiApproved).length;
  console.log(`✅ 规则筛选完成: 通过${approved}个, 拒绝${rejected}个\n`);
}

// ============================================================
// 统计结果
// ============================================================

function printResults(signals: Signal[]): void {
  console.log('='.repeat(70));
  console.log('📊 回测结果统计');
  console.log('='.repeat(70));
  
  // 全部信号统计
  const allWins = signals.filter(s => s.win).length;
  const allWinRate = (allWins / signals.length) * 100;
  const allExpected = (allWinRate / 100) * 0.8 - (1 - allWinRate / 100);
  
  console.log(`\n📈 全部信号 (不考虑AI筛选):`);
  console.log(`   总信号: ${signals.length}`);
  console.log(`   胜率: ${allWinRate.toFixed(2)}%`);
  console.log(`   期望收益: ${(allExpected * 100).toFixed(1)}%`);
  
  // AI筛选后统计
  const approvedSignals = signals.filter(s => s.aiApproved);
  if (approvedSignals.length > 0) {
    const approvedWins = approvedSignals.filter(s => s.win).length;
    const approvedWinRate = (approvedWins / approvedSignals.length) * 100;
    const expectedReturn = (approvedWinRate / 100) * 0.8 - (1 - approvedWinRate / 100);
    
    console.log(`\n🤖 AI筛选后信号:`);
    console.log(`   总信号: ${approvedSignals.length}`);
    console.log(`   胜率: ${approvedWinRate.toFixed(2)}%`);
    console.log(`   期望收益: ${(expectedReturn * 100).toFixed(1)}%`);
    
    // 按行情类型统计
    console.log(`\n📋 按行情类型统计 (AI筛选后):`);
    for (const regime of ['SIDEWAYS', 'BULLISH', 'BEARISH'] as MarketRegime[]) {
      const regimeSignals = approvedSignals.filter(s => s.regime === regime);
      if (regimeSignals.length > 0) {
        const wins = regimeSignals.filter(s => s.win).length;
        const winRate = (wins / regimeSignals.length) * 100;
        const emoji = regime === 'BULLISH' ? '📈' : regime === 'BEARISH' ? '📉' : '📊';
        const name = regime === 'BULLISH' ? '上涨' : regime === 'BEARISH' ? '下跌' : '震荡';
        console.log(`   ${emoji} ${name}: ${regimeSignals.length}信号, ${winRate.toFixed(1)}%胜率`);
      }
    }
  }
  
  // AI拒绝信号统计
  const rejectedSignals = signals.filter(s => s.aiApproved === false);
  if (rejectedSignals.length > 0) {
    const rejectedWins = rejectedSignals.filter(s => s.win).length;
    const rejectedWinRate = (rejectedWins / rejectedSignals.length) * 100;
    
    console.log(`\n❌ AI拒绝的信号 (验证AI判断):`);
    console.log(`   总信号: ${rejectedSignals.length}`);
    console.log(`   胜率: ${rejectedWinRate.toFixed(2)}%`);
    console.log(`   (如果低于通过信号胜率，说明AI筛选有效)`);
  }
  
  console.log('\n' + '='.repeat(70));
}

// ============================================================
// 输出详细信号数据供分析
// ============================================================

function analyzeSignalPatterns(signals: Signal[]): void {
  console.log('\n' + '='.repeat(70));
  console.log('🔍 信号模式分析');
  console.log('='.repeat(70));
  
  // 按方向分组
  const longSignals = signals.filter(s => s.direction === 'long');
  const shortSignals = signals.filter(s => s.direction === 'short');
  
  console.log(`\n🟢 做多信号分析 (共${longSignals.length}个):`);
  analyzeGroup(longSignals, 'long');
  
  console.log(`\n🔴 做空信号分析 (共${shortSignals.length}个):`);
  analyzeGroup(shortSignals, 'short');
}

function analyzeGroup(signals: Signal[], direction: string): void {
  if (signals.length === 0) return;
  
  const wins = signals.filter(s => s.win);
  const losses = signals.filter(s => !s.win);
  
  console.log(`   胜: ${wins.length}, 负: ${losses.length}, 胜率: ${(wins.length / signals.length * 100).toFixed(1)}%`);
  
  // 按策略分析
  console.log('   --- 按策略统计 ---');
  const strategies = [...new Set(signals.map(s => s.strategy))];
  for (const strat of strategies) {
    const group = signals.filter(s => s.strategy === strat);
    const groupWins = group.filter(s => s.win).length;
    const winRate = (groupWins / group.length * 100).toFixed(1);
    console.log(`   ${strat}: ${group.length}个, 胜率${winRate}%`);
  }
  
  // MACD分析
  console.log('   --- MACD趋势 ---');
  const macdGroups = [
    { name: 'MACD↑', filter: (s: Signal) => s.macdTrend === 'up' },
    { name: 'MACD↓', filter: (s: Signal) => s.macdTrend === 'down' },
    { name: 'MACD→', filter: (s: Signal) => s.macdTrend === 'flat' },
  ];
  for (const grp of macdGroups) {
    const group = signals.filter(grp.filter);
    if (group.length > 0) {
      const groupWins = group.filter(s => s.win).length;
      const winRate = (groupWins / group.length * 100).toFixed(1);
      console.log(`   ${grp.name}: ${group.length}个, 胜率${winRate}%`);
    }
  }
  
  // CVD分析
  console.log('   --- CVD趋势 ---');
  const cvdGroups = [
    { name: 'CVD↑(买盘)', filter: (s: Signal) => s.cvdTrend === 'bullish' },
    { name: 'CVD↓(卖盘)', filter: (s: Signal) => s.cvdTrend === 'bearish' },
    { name: 'CVD→(平衡)', filter: (s: Signal) => s.cvdTrend === 'neutral' },
  ];
  for (const grp of cvdGroups) {
    const group = signals.filter(grp.filter);
    if (group.length > 0) {
      const groupWins = group.filter(s => s.win).length;
      const winRate = (groupWins / group.length * 100).toFixed(1);
      console.log(`   ${grp.name}: ${group.length}个, 胜率${winRate}%`);
    }
  }
  
  // 多因子组合
  console.log('   --- 多因子组合 ---');
  if (direction === 'long') {
    const combo1 = signals.filter(s => s.macdTrend === 'up' && s.cvdTrend === 'bullish');
    if (combo1.length > 0) {
      const w = combo1.filter(s => s.win).length;
      console.log(`   MACD↑ + CVD↑: ${combo1.length}个, 胜率${(w/combo1.length*100).toFixed(1)}%`);
    }
    const combo2 = signals.filter(s => s.macdTrend === 'up' && s.cvdTrend !== 'bullish');
    if (combo2.length > 0) {
      const w = combo2.filter(s => s.win).length;
      console.log(`   MACD↑ + CVD非↑: ${combo2.length}个, 胜率${(w/combo2.length*100).toFixed(1)}%`);
    }
  } else {
    const combo1 = signals.filter(s => s.macdTrend === 'down' && s.cvdTrend === 'bearish');
    if (combo1.length > 0) {
      const w = combo1.filter(s => s.win).length;
      console.log(`   MACD↓ + CVD↓: ${combo1.length}个, 胜率${(w/combo1.length*100).toFixed(1)}%`);
    }
    const combo2 = signals.filter(s => s.macdTrend === 'down' && s.cvdTrend !== 'bearish');
    if (combo2.length > 0) {
      const w = combo2.filter(s => s.win).length;
      console.log(`   MACD↓ + CVD非↓: ${combo2.length}个, 胜率${(w/combo2.length*100).toFixed(1)}%`);
    }
  }
}

// ============================================================
// 基于分析结果的筛选规则
// ============================================================

function applyFilterRules(signals: Signal[]): void {
  console.log('\n📝 应用筛选规则 (V2 - 基于30天数据优化)...\n');
  
  /*
   * 筛选规则 V2 (基于30天数据分析):
   * 
   * 做多筛选 (30天整体65.7%):
   * - ✅ RSI 30-35: 67.6% | RSI 40-45: 83.3%
   * - ✅ 50分走势平稳: 71.7% | 跌>0.5%: 67.0%
   * - ✅ 核心: 避免跌0.2-0.5%区间(61.3%)
   * 
   * 做空筛选 (30天整体66.0%):
   * - ✅ 50分涨>0.5%: 70.8% 最好!
   * - ✅ RSI<=70 + 50分涨>0.3%: 78.7% 最佳组合!
   * - ❌ 避免: 50分走势平稳(57.1%)
   */
  
  for (const sig of signals) {
    let approved = false;
    
    if (sig.direction === 'long') {
      const rsi = sig.rsi || 0;
      const trend = sig.priceChange10;
      
      // 规则1: 50分钟走势平稳时 (71.7%)
      if (trend >= -0.2 && trend <= 0.2) {
        approved = true;
      }
      // 规则2: 跌>0.5% 且 RSI>=30 (67.0% * 更高RSI加成)
      else if (trend < -0.5 && rsi >= 30) {
        approved = true;
      }
      // 规则3: RSI 40-45范围 (83.3%但样本少，保留)
      else if (rsi >= 40 && rsi < 45) {
        approved = true;
      }
      // 避免: 跌0.2-0.5%区间 (61.3%较低)
      
    } else {
      const rsi = sig.rsi || 100;
      const trend = sig.priceChange10;
      
      // 规则1: RSI<=70 + 50分涨>0.3% (78.7% 最佳组合!)
      if (rsi <= 70 && trend > 0.3) {
        approved = true;
      }
      // 规则2: 50分钟涨>0.5% (70.8%)
      else if (trend > 0.5) {
        approved = true;
      }
      // 规则3: RSI>70 + 50分涨>0.3% (65.3%)
      else if (rsi > 70 && trend > 0.3) {
        approved = true;
      }
      // 避免: 50分钟走势平稳 (57.1%)
    }
    
    sig.aiApproved = approved;
  }
  
  const approved = signals.filter(s => s.aiApproved).length;
  const rejected = signals.filter(s => !s.aiApproved).length;
  console.log(`✅ 规则筛选完成: 通过${approved}个, 拒绝${rejected}个`);
}

// ============================================================
// AI二次验证：对通过规则筛选的信号再让大模型判断
// ============================================================

async function aiSecondaryFilter(signals: Signal[]): Promise<void> {
  // 只对通过规则筛选的信号进行AI验证
  const ruleApproved = signals.filter(s => s.aiApproved);
  
  console.log(`\n🤖 AI二次验证 (对${ruleApproved.length}个通过规则的信号)...\n`);
  
  const batchSize = 20;
  
  for (let i = 0; i < ruleApproved.length; i += batchSize) {
    const batch = ruleApproved.slice(i, i + batchSize);
    
    const signalDescriptions = batch.map((sig, idx) => {
      const dir = sig.direction === 'long' ? '做多' : '做空';
      const trend5 = sig.priceChange5 >= 0 ? `+${sig.priceChange5.toFixed(2)}%` : `${sig.priceChange5.toFixed(2)}%`;
      const trend10 = sig.priceChange10 >= 0 ? `+${sig.priceChange10.toFixed(2)}%` : `${sig.priceChange10.toFixed(2)}%`;
      return `${i + idx + 1}. ${dir} | RSI:${sig.rsi?.toFixed(0)} | BB:${sig.bbPosition} | 25分走势:${trend5} | 50分走势:${trend10}`;
    }).join('\n');

    const prompt = `你是BTC二元期权交易专家。根据以下历史数据分析得出的规律，判断信号是否应该执行。

=== 历史数据分析得出的胜率规律 ===

做多信号规律:
- RSI 30-35范围胜率最高(68.9%), RSI<25和RSI 25-30胜率较低(65%)
- RSI 40-45范围胜率非常高(80%)
- 50分钟走势平稳(-0.2%~+0.2%)时胜率高(70.5%)
- 50分钟跌>0.5%时胜率高(70.2%)
- ❗避免: 50分钟跌0.2-0.5%范围胜率低(61.3%)
- ❗避免: RSI 35-40范围胜率低(46.7%)

做空信号规律:
- RSI<=70 + 50分涨>0.3% 胜率最高(73.2%)
- 50分钟涨>0.5%时胜率高(71.4%)
- RSI>70 + 50分涨>0.3% 胜率较高(68.4%)
- ❗避免: 50分钟走势平稳时胜率低(58.1%)
- ❗避免: RSI 65-70范围胜率较低(61.6%)

=== 待判断信号 ===
${signalDescriptions}

请根据上述规律判断每个信号:
- 如果符合高胜率条件 → true
- 如果符合应避免的条件 → false
- 如果不确定 → true (默认执行)

返回JSON: [{"signal": 数字, "approved": true/false}]`;

    try {
      const response = await openai.chat.completions.create({
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.1,
      });

      const content = response.choices[0]?.message?.content || '';
      
      const jsonMatch = content.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        const results = JSON.parse(jsonMatch[0]);
        for (const result of results) {
          // 找到对应的信号并更新
          const batchIdx = result.signal - i - 1;
          if (batchIdx >= 0 && batchIdx < batch.length) {
            // 如果AI拒绝，则标记为未通过
            if (!result.approved) {
              batch[batchIdx].aiApproved = false;
            }
          }
        }
      }
      
      console.log(`   批次 ${Math.floor(i / batchSize) + 1}/${Math.ceil(ruleApproved.length / batchSize)} 完成`);
      await new Promise(r => setTimeout(r, 300));
      
    } catch (error) {
      console.error(`批次处理失败:`, error);
    }
  }
  
  const finalApproved = signals.filter(s => s.aiApproved).length;
  const aiRejected = ruleApproved.length - finalApproved;
  console.log(`\n✅ AI二次验证完成: 最终通过${finalApproved}个, AI拒绝${aiRejected}个`);
}

// ============================================================
// 主函数
// ============================================================

async function main() {
  console.log('🚀 信号模式分析系统 (V3: 规则+AI双重筛选)\n');

  // 1. 获取数据
  const candles = await fetchData();
  
  // 2. 划分时间段
  const segments = splitIntoSegments(candles);
  console.log(`📅 划分为 ${segments.length} 个时间段 (每段${CONFIG.segmentHours}小时)\n`);
  
  // 3. 判断行情
  classifyRegime(segments);
  
  // 4. 生成信号 (30分钟持仓 = 6根K线)
  const signals = generateSignals(candles, segments, 6);
  
  if (signals.length === 0) {
    console.log('⚠️ 没有生成任何信号');
    return;
  }
  
  // 5. 分析信号模式
  analyzeSignalPatterns(signals);
  
  // 6. 应用规则筛选
  applyFilterRules(signals);
  
  // 记录规则筛选结果
  const ruleApproved = signals.filter(s => s.aiApproved);
  const ruleApprovedWins = ruleApproved.filter(s => s.win).length;
  const ruleWinRate = (ruleApprovedWins / ruleApproved.length) * 100;
  
  // 7. AI二次验证
  await aiSecondaryFilter(signals);
  
  // 8. 统计最终结果
  console.log('\n' + '='.repeat(70));
  console.log('📊 最终结果对比');
  console.log('='.repeat(70));
  
  const allWins = signals.filter(s => s.win).length;
  const allWinRate = (allWins / signals.length) * 100;
  console.log(`\n原始信号: ${signals.length}个, 胜率${allWinRate.toFixed(1)}%`);
  console.log(`规则筛选后: ${ruleApproved.length}个, 胜率${ruleWinRate.toFixed(1)}%`);
  
  const finalApproved = signals.filter(s => s.aiApproved);
  if (finalApproved.length > 0) {
    const finalWins = finalApproved.filter(s => s.win).length;
    const finalWinRate = (finalWins / finalApproved.length) * 100;
    const expectedReturn = (finalWinRate / 100) * 0.8 - (1 - finalWinRate / 100);
    console.log(`🎯 规则+AI筛选后: ${finalApproved.length}个, 胜率${finalWinRate.toFixed(1)}%, 期望收益${(expectedReturn*100).toFixed(1)}%`);
    
    // 分方向统计
    const longApproved = finalApproved.filter(s => s.direction === 'long');
    const shortApproved = finalApproved.filter(s => s.direction === 'short');
    if (longApproved.length > 0) {
      const w = longApproved.filter(s => s.win).length;
      console.log(`   🟢 做多: ${longApproved.length}个, 胜率${(w/longApproved.length*100).toFixed(1)}%`);
    }
    if (shortApproved.length > 0) {
      const w = shortApproved.filter(s => s.win).length;
      console.log(`   🔴 做空: ${shortApproved.length}个, 胜率${(w/shortApproved.length*100).toFixed(1)}%`);
    }
  }
  
  // AI拒绝的信号胜率
  const aiRejected = ruleApproved.filter(s => !s.aiApproved);
  if (aiRejected.length > 0) {
    const aiRejectedWins = aiRejected.filter(s => s.win).length;
    const aiRejectedWinRate = (aiRejectedWins / aiRejected.length) * 100;
    console.log(`\nAI拒绝的信号: ${aiRejected.length}个, 胜率${aiRejectedWinRate.toFixed(1)}% (应低于最终通过)`);
  }
  
  console.log('\n' + '='.repeat(70));
}

main().catch(console.error);
