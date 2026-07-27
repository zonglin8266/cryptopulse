/**
 * ETH 策略按时段分类回测脚本
 * 分析每个策略在不同时段 (asia/europe/us/late) 下的表现
 * 用于验证和优化每个策略的时段设置
 */

import ccxt from 'ccxt';
import { RSI, BollingerBands, EMA, ATR } from 'technicalindicators';
import { ETH_ELITE_STRATEGIES, type EthStrategyConfig } from '../config/eth-strategies.js';

// 配置
const CONFIG = {
  lookbackDays: 30,  // 回测 30 天
  holdingBars: 2,    // 10m K线，2根 = 20分钟持仓
  cooldownBars: 1,   // 冷却 1 根 K线
  minTradesPerSession: 5, // 每种时段最少交易数
};

// 时段类型
type Session = 'asia' | 'europe' | 'us' | 'late';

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
  session: Session;
  exitPrice: number;
  win: boolean;
  factors: string[];
}

// 策略时段分析结果
interface StrategySessionAnalysis {
  strategyId: string;
  strategyName: string;
  direction: 'long' | 'short';
  currentSessions: Session[];
  overallWinRate: number;
  overallTrades: number;
  sessionStats: {
    [key in Session]: {
      trades: number;
      wins: number;
      winRate: number;
    };
  };
  bestSession: Session | null;
  bestSessionWinRate: number;
  suggestedSessions: Session[];
  needsUpdate: boolean;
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
function getSession(timestamp: number): Session {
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

// 因子检查函数 (忽略时段因子，因为我们要测所有时段)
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
    
    // 时段因子 - 忽略，因为我们要测所有时段
    case 'asia_session': return true;
    case 'europe_session': return true;
    case 'us_session': return true;
    case 'late_session': return true;
    
    // 行情因子 - 正常检查
    case 'sideways': return ctx.regime === 'SIDEWAYS';
    case 'volatile': return ctx.regime === 'VOLATILE';
    case 'bullish_regime': return ctx.regime === 'BULLISH';
    case 'bearish_regime': return ctx.regime === 'BEARISH';
    
    default: return false;
  }
}

// 计算行情状态
function calculateRegime(
  candles: Candle[],
  i: number,
  ema20: number,
  ema50: number | null,
  bbWidth: number,
  atr: number,
  avgAtr: number
): string {
  const price = candles[i].close;
  const price20 = candles[i - 20]?.close || price;
  const mom20 = ((price - price20) / price20) * 100;
  const emaUp = ema50 ? ema20 > ema50 : mom20 > 0;
  const emaDown = ema50 ? ema20 < ema50 : mom20 < 0;
  const isVolatile = atr > avgAtr * 1.5;
  const isWide = bbWidth > 3;
  const isNarrow = bbWidth < 1.5;
  const aboveEma = price > ema20;
  const belowEma = price < ema20;
  
  if (isVolatile || isWide) return 'VOLATILE';
  if (Math.abs(mom20) < 1 && isNarrow) return 'SIDEWAYS';
  if (emaUp && aboveEma && mom20 > 0.5) return 'BULLISH';
  if (emaDown && belowEma && mom20 < -0.5) return 'BEARISH';
  return 'SIDEWAYS';
}

// ETH 回测 (忽略时段限制，测所有时段)
function backtestETH(candles: Candle[]): Signal[] {
  console.log('📊 回测 ETH 策略 (按时段分类)...\n');
  
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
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
  
  const avgAtr = atrValues.length > 20 
    ? atrValues.slice(-20).reduce((a, b) => a + b, 0) / 20 
    : atrValues[atrValues.length - 1] || 0;
  
  const signals: Signal[] = [];
  const strategies = ETH_ELITE_STRATEGIES;
  const lastSignalTime = new Map<string, number>();
  const startIdx = 60;
  
  for (let i = startIdx; i < candles.length - CONFIG.holdingBars; i++) {
    const candle = candles[i];
    const session = getSession(candle.time);
    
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
    
    for (const strategy of strategies) {
      const lastTime = lastSignalTime.get(strategy.id) || 0;
      if (i - lastTime < CONFIG.cooldownBars) continue;
      
      // 忽略时段限制，检查所有其他因子
      const nonSessionFactors = strategy.factors.filter(f => 
        !['asia_session', 'europe_session', 'us_session', 'late_session'].includes(f)
      );
      const allFactorsMatch = nonSessionFactors.every(f => checkFactor(f, ctx));
      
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

// 分析每个策略在不同时段的表现
function analyzeSessionPerformance(signals: Signal[]): StrategySessionAnalysis[] {
  const strategyMap = new Map<string, Signal[]>();
  
  for (const sig of signals) {
    const list = strategyMap.get(sig.strategyId) || [];
    list.push(sig);
    strategyMap.set(sig.strategyId, list);
  }
  
  const results: StrategySessionAnalysis[] = [];
  
  for (const strategy of ETH_ELITE_STRATEGIES) {
    const strategySignals = strategyMap.get(strategy.id) || [];
    
    const sessionStats: StrategySessionAnalysis['sessionStats'] = {
      asia: { trades: 0, wins: 0, winRate: 0 },
      europe: { trades: 0, wins: 0, winRate: 0 },
      us: { trades: 0, wins: 0, winRate: 0 },
      late: { trades: 0, wins: 0, winRate: 0 },
    };
    
    for (const sig of strategySignals) {
      sessionStats[sig.session].trades++;
      if (sig.win) sessionStats[sig.session].wins++;
    }
    
    for (const session of ['asia', 'europe', 'us', 'late'] as Session[]) {
      const stat = sessionStats[session];
      stat.winRate = stat.trades > 0 ? (stat.wins / stat.trades) * 100 : 0;
    }
    
    // 找出最佳时段
    let bestSession: Session | null = null;
    let bestSessionWinRate = 0;
    
    for (const session of ['asia', 'europe', 'us', 'late'] as Session[]) {
      const stat = sessionStats[session];
      if (stat.trades >= CONFIG.minTradesPerSession && stat.winRate > bestSessionWinRate) {
        bestSession = session;
        bestSessionWinRate = stat.winRate;
      }
    }
    
    // 计算总体胜率
    const overallWins = strategySignals.filter(s => s.win).length;
    const overallWinRate = strategySignals.length > 0 
      ? (overallWins / strategySignals.length) * 100 
      : 0;
    
    // 建议的时段 (胜率 >= 60% 且样本量足够)
    const suggestedSessions: Session[] = [];
    for (const session of ['asia', 'europe', 'us', 'late'] as Session[]) {
      const stat = sessionStats[session];
      if (stat.trades >= CONFIG.minTradesPerSession && stat.winRate >= 60) {
        suggestedSessions.push(session);
      }
    }
    
    // 检查是否需要更新
    const currentSessions = strategy.sessions as Session[];
    const needsUpdate = JSON.stringify(suggestedSessions.sort()) !== JSON.stringify(currentSessions.sort());
    
    results.push({
      strategyId: strategy.id,
      strategyName: strategy.name,
      direction: strategy.direction,
      currentSessions,
      overallWinRate,
      overallTrades: strategySignals.length,
      sessionStats,
      bestSession,
      bestSessionWinRate,
      suggestedSessions,
      needsUpdate,
    });
  }
  
  return results;
}

// 打印分析结果
function printAnalysis(results: StrategySessionAnalysis[]) {
  console.log('\n' + '═'.repeat(120));
  console.log('  ETH 策略时段分析结果');
  console.log('═'.repeat(120));
  
  const sorted = [...results].sort((a, b) => b.bestSessionWinRate - a.bestSessionWinRate);
  
  const needUpdate = sorted.filter(r => r.needsUpdate && r.overallTrades > 0);
  console.log(`\n📊 共 ${results.length} 个策略`);
  console.log(`   - ${needUpdate.length} 个建议调整时段设置`);
  console.log(`   - ${results.filter(r => r.overallTrades === 0).length} 个无交易记录\n`);
  
  // 时段分布
  console.log('各时段高胜率(>=65%)策略数:');
  const sessionHighWin = { asia: 0, europe: 0, us: 0, late: 0 };
  for (const r of results) {
    for (const session of ['asia', 'europe', 'us', 'late'] as Session[]) {
      if (r.sessionStats[session].trades >= CONFIG.minTradesPerSession && 
          r.sessionStats[session].winRate >= 65) {
        sessionHighWin[session]++;
      }
    }
  }
  console.log(`  亚盘: ${sessionHighWin.asia} | 欧盘: ${sessionHighWin.europe} | 美盘: ${sessionHighWin.us} | 晚盘: ${sessionHighWin.late}\n`);
  
  // 打印详细结果
  console.log('-'.repeat(120));
  console.log('策略详情 (按最佳时段胜率排序):');
  console.log('-'.repeat(120));
  
  for (const r of sorted) {
    if (r.overallTrades === 0) continue;
    
    const dir = r.direction === 'long' ? '📈多' : '📉空';
    const bestStr = r.bestSession 
      ? `${r.bestSession} (${r.bestSessionWinRate.toFixed(1)}%)`
      : '无明显最佳';
    
    console.log(`\n${dir} ${r.strategyName}`);
    console.log(`   当前时段: [${r.currentSessions.join(', ')}]`);
    console.log(`   总交易: ${r.overallTrades} | 总胜率: ${r.overallWinRate.toFixed(1)}%`);
    console.log(`   各时段: 亚盘 ${r.sessionStats.asia.trades}笔/${r.sessionStats.asia.winRate.toFixed(0)}% | ` +
                `欧盘 ${r.sessionStats.europe.trades}笔/${r.sessionStats.europe.winRate.toFixed(0)}% | ` +
                `美盘 ${r.sessionStats.us.trades}笔/${r.sessionStats.us.winRate.toFixed(0)}% | ` +
                `晚盘 ${r.sessionStats.late.trades}笔/${r.sessionStats.late.winRate.toFixed(0)}%`);
    console.log(`   最佳时段: ${bestStr}`);
    
    if (r.needsUpdate && r.suggestedSessions.length > 0) {
      console.log(`   💡 建议时段: [${r.suggestedSessions.join(', ')}]`);
    }
  }
  
  // 打印需要调整的策略
  console.log('\n' + '═'.repeat(120));
  console.log('  建议调整时段的策略');
  console.log('═'.repeat(120));
  
  const toUpdate = sorted.filter(r => r.needsUpdate && r.suggestedSessions.length > 0 && r.overallTrades >= 10);
  if (toUpdate.length === 0) {
    console.log('\n无需调整的策略\n');
  } else {
    console.log('\n以下策略建议调整时段设置:\n');
    for (const r of toUpdate) {
      console.log(`${r.strategyId}:`);
      console.log(`  当前: sessions: [${r.currentSessions.map(s => `'${s}'`).join(', ')}]`);
      console.log(`  建议: sessions: [${r.suggestedSessions.map(s => `'${s}'`).join(', ')}]`);
      console.log(`  原因: ${r.currentSessions.filter(s => !r.suggestedSessions.includes(s)).map(s => 
        `${s}胜率${r.sessionStats[s].winRate.toFixed(0)}%`).join(', ') || '增加高胜率时段'}`);
      console.log('');
    }
  }
}

// 主函数
async function main() {
  console.log('═'.repeat(120));
  console.log('  ETH 策略时段分类回测');
  console.log('═'.repeat(120));
  console.log(`回测天数: ${CONFIG.lookbackDays}`);
  console.log(`持仓周期: ${CONFIG.holdingBars} 根 10m K线 (${CONFIG.holdingBars * 10} 分钟)`);
  console.log(`最小样本量: ${CONFIG.minTradesPerSession} 笔/时段`);
  console.log(`ETH 策略数: ${ETH_ELITE_STRATEGIES.length}`);
  console.log('═'.repeat(120) + '\n');
  
  try {
    const ethCandles = await fetchData('ETH', '10m', CONFIG.lookbackDays + 2);
    const signals = backtestETH(ethCandles);
    console.log(`\n✅ 共生成 ${signals.length} 个信号\n`);
    
    const analysis = analyzeSessionPerformance(signals);
    printAnalysis(analysis);
    
  } catch (error) {
    console.error('❌ 回测失败:', error);
  }
}

main();
