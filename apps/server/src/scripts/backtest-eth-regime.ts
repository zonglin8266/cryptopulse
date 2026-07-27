/**
 * ETH 策略按行情分类回测脚本
 * 分析每个策略在不同行情 (BULLISH/BEARISH/SIDEWAYS/VOLATILE) 下的表现
 * 用于确定每个策略最适合的行情类型
 */

import ccxt from 'ccxt';
import { RSI, BollingerBands, EMA, ATR } from 'technicalindicators';
import { ETH_ELITE_STRATEGIES, type EthStrategyConfig } from '../config/eth-strategies.js';

// 配置
const CONFIG = {
  lookbackDays: 90,  // 回测 90 天 (3个月)
  holdingBars: 2,    // 10m K线，2根 = 20分钟持仓
  cooldownBars: 1,   // 冷却 1 根 K线
  minTradesPerRegime: 10, // 每种行情最少交易数，少于此数不统计
};

// 行情类型
type Regime = 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'VOLATILE';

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
  strategyId: string;
  session: string;
  regime: Regime;
  exitPrice: number;
  win: boolean;
  factors: string[];
}

// 策略行情分析结果
interface StrategyRegimeAnalysis {
  strategyId: string;
  strategyName: string;
  direction: 'long' | 'short';
  factors: string[];
  overallWinRate: number;
  overallTrades: number;
  regimeStats: {
    [key in Regime]: {
      trades: number;
      wins: number;
      winRate: number;
    };
  };
  bestRegime: Regime | null;
  bestRegimeWinRate: number;
  currentFactors: string[];
  suggestedRegimeFactor: string | null;
}

// 获取历史数据
async function fetchData(symbol: string, timeframe: string, days: number): Promise<Candle[]> {
  console.log(`📥 获取 ${symbol} ${timeframe} 历史数据 (${days} 天)...`);
  
  const exchange = new ccxt.binance({
    enableRateLimit: true,
    options: { defaultType: 'future' },
  });

  const tfMinutes = timeframe === '10m' ? 10 : parseInt(timeframe);
  const totalBarsNeeded = Math.ceil((days * 24 * 60) / tfMinutes) + 100;
  
  const allCandles: Candle[] = [];
  let since = Date.now() - (days + 2) * 24 * 60 * 60 * 1000;
  
  // Binance 不支持 10m，需要用 5m 聚合
  const fetchTf = timeframe === '10m' ? '5m' : timeframe;
  
  while (allCandles.length < totalBarsNeeded * (timeframe === '10m' ? 2 : 1)) {
    const ohlcv = await exchange.fetchOHLCV(`${symbol}/USDT`, fetchTf, since, 1500);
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
  
  // 如果是 10m，需要聚合 5m K线
  if (timeframe === '10m') {
    const aggregated: Candle[] = [];
    for (let i = 0; i < allCandles.length - 1; i += 2) {
      const c1 = allCandles[i];
      const c2 = allCandles[i + 1];
      if (!c2) break;
      aggregated.push({
        time: c1.time,
        open: c1.open,
        high: Math.max(c1.high, c2.high),
        low: Math.min(c1.low, c2.low),
        close: c2.close,
        volume: c1.volume + c2.volume,
      });
    }
    console.log(`✅ 聚合得到 ${aggregated.length} 根 10m K线\n`);
    return aggregated;
  }
  
  console.log(`✅ 获取 ${allCandles.length} 根 K线\n`);
  return allCandles;
}

// 获取交易时段
function getSession(timestamp: number): string {
  const hour = new Date(timestamp).getUTCHours();
  if (hour >= 0 && hour < 8) return 'asia';
  if (hour >= 8 && hour < 14) return 'europe';
  if (hour >= 14 && hour < 21) return 'us';
  return 'late';
}

// 计算成交量比率
function getVolumeRatio(candles: Candle[], i: number): number {
  const current = candles[i].volume;
  let sum = 0;
  for (let j = i - 20; j < i; j++) sum += candles[j]?.volume || 0;
  return sum > 0 ? current / (sum / 20) : 1;
}

/**
 * 计算行情状态 (Regime)
 * 优化后的判断逻辑：
 * 1. 优先判断趋势 (BULLISH/BEARISH)
 * 2. 然后判断高波动 (VOLATILE)
 * 3. 剩余为震荡 (SIDEWAYS)
 */
function calculateRegime(
  candles: Candle[],
  i: number,
  ema20: number,
  ema50: number | null,
  bbWidth: number,
  atr: number,
  avgAtr: number
): Regime {
  const price = candles[i].close;
  const price20 = candles[i - 20]?.close || price;
  
  // 20期动量
  const mom20 = ((price - price20) / price20) * 100;
  
  // EMA 方向
  const emaUp = ema50 ? ema20 > ema50 : mom20 > 0;
  const emaDown = ema50 ? ema20 < ema50 : mom20 < 0;
  
  // 价格位置
  const aboveEma = price > ema20;
  const belowEma = price < ema20;
  
  // 波动率判断 - 提高阈值
  const isVolatile = atr > avgAtr * 1.8;
  
  // BB 宽度判断 - 提高阈值 (90%分位约为3.24%，用>5%作为高波动阈值)
  const isWide = bbWidth > 5;
  const isNarrow = bbWidth < 2.5;
  
  // 优先判断趋势 (更严格的条件)
  if (emaUp && aboveEma && mom20 > 1.5) {
    return 'BULLISH';
  }
  
  if (emaDown && belowEma && mom20 < -1.5) {
    return 'BEARISH';
  }
  
  // 高波动且无明确方向
  if (isVolatile || isWide) {
    return 'VOLATILE';
  }
  
  // 窄幅震荡
  if (Math.abs(mom20) < 2 && isNarrow) {
    return 'SIDEWAYS';
  }
  
  // 默认震荡
  return 'SIDEWAYS';
}

// 因子检查函数
function checkFactor(factor: string, ctx: any): boolean {
  switch (factor) {
    // RSI 因子
    case 'rsi_overbought': return ctx.rsi > 70;
    case 'rsi_oversold': return ctx.rsi < 30;
    case 'rsi_high': return ctx.rsi >= 65 && ctx.rsi <= 70;
    case 'rsi_low': return ctx.rsi >= 30 && ctx.rsi <= 35;
    case 'rsi_recovering': return ctx.rsi >= 30 && ctx.rsi <= 40 && ctx.rsiPrev < ctx.rsi;
    
    // 动量因子
    case 'mom5_pos': return ctx.mom5 > 0.3;
    case 'mom5_neg': return ctx.mom5 < -0.3;
    case 'mom5_strong_pos': return ctx.mom5 > 0.5;
    case 'mom5_deep_neg': return ctx.mom5 < -0.5;
    case 'mom10_pos': return ctx.mom10 > 0.5;
    case 'mom10_neg': return ctx.mom10 < -0.5;
    case 'mom10_deep_neg': return ctx.mom10 < -1.0;
    
    // EMA 因子
    case 'above_ema20': return ctx.price > ctx.ema20;
    case 'below_ema20': return ctx.price < ctx.ema20;
    case 'deep_above_ema20': return ctx.emaDeviation > 0.5;
    case 'deep_below_ema20': return ctx.emaDeviation < -0.5;
    
    // BB 因子
    case 'bb_touch_upper': return ctx.price >= ctx.bbUpper * 0.998;
    case 'bb_touch_lower': return ctx.price <= ctx.bbLower * 1.002;
    case 'bb_above_upper': return ctx.price > ctx.bbUpper;
    case 'bb_below_lower': return ctx.price < ctx.bbLower;
    case 'bb_squeeze': return ctx.bbWidth < 2;
    
    // 成交量因子
    case 'high_vol': return ctx.volRatio > 1.5;
    case 'low_vol': return ctx.volRatio < 0.6;
    case 'vol_spike_up': return ctx.volRatio > 1.5 && ctx.isBullish;
    case 'vol_spike_down': return ctx.volRatio > 1.5 && ctx.isBearish;
    
    // K线形态
    case 'doji': return ctx.isDoji;
    case 'hammer': return ctx.isHammer;
    case 'shooting_star': return ctx.isShootingStar;
    case 'bullish': return ctx.isBullish;
    case 'bearish': return ctx.isBearish;
    case 'uptrend': return ctx.mom10 > 0.3;
    case 'downtrend': return ctx.mom10 < -0.3;
    
    // 时段因子 - 这里不检查，因为时段已经在策略层过滤
    case 'asia_session': return ctx.session === 'asia';
    case 'europe_session': return ctx.session === 'europe';
    case 'us_session': return ctx.session === 'us';
    case 'late_session': return ctx.session === 'late';
    
    // 市场状态因子 - 回测时忽略，因为我们要测所有行情
    case 'sideways': return true;  // 忽略行情因子
    case 'volatile': return true;
    case 'bullish_regime': return true;
    case 'bearish_regime': return true;
    
    default: return false;
  }
}

// ETH 回测 (按行情分类)
function backtestETH(candles: Candle[]): Signal[] {
  console.log('📊 回测 ETH 策略 (按行情分类)...\n');
  
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
  // 计算指标
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const rsiOffset = closes.length - rsiValues.length;
  
  const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbOffset = closes.length - bbValues.length;
  
  const ema20Values = EMA.calculate({ values: closes, period: 20 });
  const ema20Offset = closes.length - ema20Values.length;
  
  const ema50Values = EMA.calculate({ values: closes, period: 50 });
  const ema50Offset = closes.length - ema50Values.length;
  
  const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const atrOffset = closes.length - atrValues.length;
  
  // 计算平均 ATR
  const avgAtr = atrValues.length > 20 
    ? atrValues.slice(-20).reduce((a, b) => a + b, 0) / 20 
    : atrValues[atrValues.length - 1] || 0;
  
  const signals: Signal[] = [];
  const strategies = ETH_ELITE_STRATEGIES;
  
  // 记录每个策略的上次触发时间
  const lastSignalTime = new Map<string, number>();
  
  // 回测全部数据
  const startIdx = 60;  // 留出指标计算空间
  
  for (let i = startIdx; i < candles.length - CONFIG.holdingBars; i++) {
    const candle = candles[i];
    const session = getSession(candle.time);
    
    // 构建市场上下文
    const rsiIdx = i - rsiOffset;
    const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50;
    const rsiPrev = rsiIdx > 0 ? rsiValues[rsiIdx - 1] : 50;
    
    const bbIdx = i - bbOffset;
    const bb = bbIdx >= 0 ? bbValues[bbIdx] : null;
    const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;
    
    const ema20Idx = i - ema20Offset;
    const ema20 = ema20Idx >= 0 ? ema20Values[ema20Idx] : candle.close;
    
    const ema50Idx = i - ema50Offset;
    const ema50 = ema50Idx >= 0 ? ema50Values[ema50Idx] : null;
    
    const atrIdx = i - atrOffset;
    const atr = atrIdx >= 0 ? atrValues[atrIdx] : 0;
    const atrPrev = atrIdx > 0 ? atrValues[atrIdx - 1] : atr;
    
    // 计算行情状态
    const regime = calculateRegime(candles, i, ema20, ema50, bbWidth, atr, avgAtr);
    
    const price5 = candles[i - 5]?.close || candle.close;
    const price10 = candles[i - 10]?.close || candle.close;
    const mom5 = ((candle.close - price5) / price5) * 100;
    const mom10 = ((candle.close - price10) / price10) * 100;
    
    const volRatio = getVolumeRatio(candles, i);
    const body = Math.abs(candle.close - candle.open);
    const totalRange = candle.high - candle.low;
    const upperWick = candle.high - Math.max(candle.close, candle.open);
    const lowerWick = Math.min(candle.close, candle.open) - candle.low;
    
    const ctx = {
      price: candle.close,
      rsi,
      rsiPrev,
      bbUpper: bb?.upper || candle.close,
      bbLower: bb?.lower || candle.close,
      bbMiddle: bb?.middle || candle.close,
      bbWidth,
      ema20,
      emaDeviation: ((candle.close - ema20) / ema20) * 100,
      mom5,
      mom10,
      volRatio,
      isBullish: candle.close > candle.open,
      isBearish: candle.close < candle.open,
      isDoji: body < totalRange * 0.1 && totalRange > 0,
      isHammer: lowerWick > body * 2 && upperWick < body * 0.5,
      isShootingStar: upperWick > body * 2 && lowerWick < body * 0.5,
      atrSpike: atr > atrPrev * 1.2,
      session,
      regime,
    };
    
    // 检查每个策略
    for (const strategy of strategies) {
      // 检查冷却
      const lastTime = lastSignalTime.get(strategy.id) || 0;
      if (i - lastTime < CONFIG.cooldownBars) continue;
      
      // 检查时段
      if (strategy.sessions.length > 0 && !strategy.sessions.includes(session as any)) {
        continue;
      }
      
      // 检查因子 (忽略行情因子)
      const allFactorsMatch = strategy.factors.every(f => checkFactor(f, ctx));
      
      if (allFactorsMatch) {
        const exitCandle = candles[i + CONFIG.holdingBars];
        const exitPrice = exitCandle.close;
        const win = strategy.direction === 'long' 
          ? exitPrice > candle.close 
          : exitPrice < candle.close;
        
        signals.push({
          time: candle.time,
          price: candle.close,
          direction: strategy.direction,
          strategy: strategy.name,
          strategyId: strategy.id,
          session,
          regime,  // 记录触发时的行情状态
          exitPrice,
          win,
          factors: strategy.factors,
        });
        
        lastSignalTime.set(strategy.id, i);
      }
    }
  }
  
  return signals;
}

// 分析每个策略在不同行情下的表现
function analyzeRegimePerformance(signals: Signal[]): StrategyRegimeAnalysis[] {
  const strategyMap = new Map<string, Signal[]>();
  
  // 按策略分组
  for (const sig of signals) {
    const list = strategyMap.get(sig.strategyId) || [];
    list.push(sig);
    strategyMap.set(sig.strategyId, list);
  }
  
  const results: StrategyRegimeAnalysis[] = [];
  
  for (const strategy of ETH_ELITE_STRATEGIES) {
    const strategySignals = strategyMap.get(strategy.id) || [];
    
    // 计算各行情的统计
    const regimeStats: StrategyRegimeAnalysis['regimeStats'] = {
      BULLISH: { trades: 0, wins: 0, winRate: 0 },
      BEARISH: { trades: 0, wins: 0, winRate: 0 },
      SIDEWAYS: { trades: 0, wins: 0, winRate: 0 },
      VOLATILE: { trades: 0, wins: 0, winRate: 0 },
    };
    
    for (const sig of strategySignals) {
      regimeStats[sig.regime].trades++;
      if (sig.win) regimeStats[sig.regime].wins++;
    }
    
    // 计算胜率
    for (const regime of ['BULLISH', 'BEARISH', 'SIDEWAYS', 'VOLATILE'] as Regime[]) {
      const stat = regimeStats[regime];
      stat.winRate = stat.trades > 0 ? (stat.wins / stat.trades) * 100 : 0;
    }
    
    // 找出最佳行情
    let bestRegime: Regime | null = null;
    let bestRegimeWinRate = 0;
    
    for (const regime of ['BULLISH', 'BEARISH', 'SIDEWAYS', 'VOLATILE'] as Regime[]) {
      const stat = regimeStats[regime];
      // 必须有足够的样本量
      if (stat.trades >= CONFIG.minTradesPerRegime && stat.winRate > bestRegimeWinRate) {
        bestRegime = regime;
        bestRegimeWinRate = stat.winRate;
      }
    }
    
    // 计算总体胜率
    const overallWins = strategySignals.filter(s => s.win).length;
    const overallWinRate = strategySignals.length > 0 
      ? (overallWins / strategySignals.length) * 100 
      : 0;
    
    // 判断是否需要添加行情因子
    const hasRegimeFactor = strategy.factors.some(f => 
      ['sideways', 'volatile', 'bullish_regime', 'bearish_regime'].includes(f)
    );
    
    let suggestedRegimeFactor: string | null = null;
    if (!hasRegimeFactor && bestRegime && bestRegimeWinRate >= 65) {
      const regimeToFactor: Record<Regime, string> = {
        BULLISH: 'bullish_regime',
        BEARISH: 'bearish_regime',
        SIDEWAYS: 'sideways',
        VOLATILE: 'volatile',
      };
      suggestedRegimeFactor = regimeToFactor[bestRegime];
    }
    
    results.push({
      strategyId: strategy.id,
      strategyName: strategy.name,
      direction: strategy.direction,
      factors: strategy.factors,
      overallWinRate,
      overallTrades: strategySignals.length,
      regimeStats,
      bestRegime,
      bestRegimeWinRate,
      currentFactors: strategy.factors,
      suggestedRegimeFactor,
    });
  }
  
  return results;
}

// 打印分析结果
function printAnalysis(results: StrategyRegimeAnalysis[]) {
  console.log('\n' + '═'.repeat(100));
  console.log('  ETH 策略行情分析结果');
  console.log('═'.repeat(100));
  
  // 按最佳行情胜率排序
  const sorted = [...results].sort((a, b) => b.bestRegimeWinRate - a.bestRegimeWinRate);
  
  // 统计
  const needRegimeFactor = sorted.filter(r => r.suggestedRegimeFactor);
  console.log(`\n📊 共 ${results.length} 个策略`);
  console.log(`   - ${needRegimeFactor.length} 个建议添加行情因子`);
  console.log(`   - ${results.filter(r => r.overallTrades === 0).length} 个无交易记录\n`);
  
  // 行情分布统计
  console.log('行情分布:');
  const regimeCount = { BULLISH: 0, BEARISH: 0, SIDEWAYS: 0, VOLATILE: 0, NONE: 0 };
  for (const r of results) {
    if (r.bestRegime) {
      regimeCount[r.bestRegime]++;
    } else {
      regimeCount.NONE++;
    }
  }
  console.log(`  BULLISH: ${regimeCount.BULLISH} | BEARISH: ${regimeCount.BEARISH} | SIDEWAYS: ${regimeCount.SIDEWAYS} | VOLATILE: ${regimeCount.VOLATILE} | 无明显: ${regimeCount.NONE}\n`);
  
  // 打印详细结果
  console.log('-'.repeat(100));
  console.log('策略详情 (按最佳行情胜率排序):');
  console.log('-'.repeat(100));
  
  for (const r of sorted) {
    if (r.overallTrades === 0) continue;
    
    const dir = r.direction === 'long' ? '📈多' : '📉空';
    const bestRegimeStr = r.bestRegime 
      ? `${r.bestRegime} (${r.bestRegimeWinRate.toFixed(1)}%)`
      : '无明显最佳';
    
    console.log(`\n${dir} ${r.strategyName}`);
    console.log(`   总交易: ${r.overallTrades} | 总胜率: ${r.overallWinRate.toFixed(1)}%`);
    console.log(`   各行情: BULL ${r.regimeStats.BULLISH.trades}笔/${r.regimeStats.BULLISH.winRate.toFixed(0)}% | ` +
                `BEAR ${r.regimeStats.BEARISH.trades}笔/${r.regimeStats.BEARISH.winRate.toFixed(0)}% | ` +
                `SIDE ${r.regimeStats.SIDEWAYS.trades}笔/${r.regimeStats.SIDEWAYS.winRate.toFixed(0)}% | ` +
                `VOL ${r.regimeStats.VOLATILE.trades}笔/${r.regimeStats.VOLATILE.winRate.toFixed(0)}%`);
    console.log(`   最佳行情: ${bestRegimeStr}`);
    
    if (r.suggestedRegimeFactor) {
      console.log(`   💡 建议添加因子: ${r.suggestedRegimeFactor}`);
    }
  }
  
  // 打印需要添加行情因子的策略
  console.log('\n' + '═'.repeat(100));
  console.log('  建议更新的策略');
  console.log('═'.repeat(100));
  
  const toUpdate = sorted.filter(r => r.suggestedRegimeFactor);
  if (toUpdate.length === 0) {
    console.log('\n无需更新的策略\n');
  } else {
    console.log('\n以下策略建议添加行情因子:\n');
    for (const r of toUpdate) {
      console.log(`${r.strategyId}:`);
      console.log(`  当前因子: [${r.factors.map(f => `'${f}'`).join(', ')}]`);
      console.log(`  建议添加: '${r.suggestedRegimeFactor}'`);
      console.log(`  新因子: [${[...r.factors, r.suggestedRegimeFactor!].map(f => `'${f}'`).join(', ')}]`);
      console.log('');
    }
  }
}

// 生成更新代码
function generateUpdateCode(results: StrategyRegimeAnalysis[]) {
  const toUpdate = results.filter(r => r.suggestedRegimeFactor);
  
  if (toUpdate.length === 0) {
    console.log('无需生成更新代码\n');
    return;
  }
  
  console.log('═'.repeat(100));
  console.log('  更新代码 (复制到 eth-strategies.ts)');
  console.log('═'.repeat(100));
  console.log('\n// 自动生成的策略因子更新');
  console.log('// 根据 30 天回测数据分析得出\n');
  
  for (const r of toUpdate) {
    const newFactors = [...r.factors, r.suggestedRegimeFactor!];
    console.log(`// ${r.strategyName} - 在 ${r.bestRegime} 行情胜率 ${r.bestRegimeWinRate.toFixed(1)}%`);
    console.log(`// 策略ID: ${r.strategyId}`);
    console.log(`// factors: [${newFactors.map(f => `'${f}'`).join(', ')}],\n`);
  }
}

// 主函数
async function main() {
  console.log('═'.repeat(100));
  console.log('  ETH 策略行情分类回测');
  console.log('═'.repeat(100));
  console.log(`回测天数: ${CONFIG.lookbackDays}`);
  console.log(`持仓周期: ${CONFIG.holdingBars} 根 10m K线 (${CONFIG.holdingBars * 10} 分钟)`);
  console.log(`最小样本量: ${CONFIG.minTradesPerRegime} 笔/行情`);
  console.log(`ETH 策略数: ${ETH_ELITE_STRATEGIES.length}`);
  console.log('═'.repeat(100) + '\n');
  
  try {
    // 获取 ETH 数据
    const ethCandles = await fetchData('ETH', '10m', CONFIG.lookbackDays + 2);
    
    // 回测
    const signals = backtestETH(ethCandles);
    console.log(`\n✅ 共生成 ${signals.length} 个信号\n`);
    
    // 分析
    const analysis = analyzeRegimePerformance(signals);
    
    // 打印结果
    printAnalysis(analysis);
    
    // 生成更新代码
    generateUpdateCode(analysis);
    
  } catch (error) {
    console.error('❌ 回测失败:', error);
  }
}

main();
