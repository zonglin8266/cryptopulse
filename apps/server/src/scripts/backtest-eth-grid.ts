/**
 * ETH 策略网格搜索 - 3个月回测
 * 测试所有策略组合，找出最优的 12 个策略
 */

import ccxt from 'ccxt';
import { RSI, BollingerBands, EMA, ATR, MACD } from 'technicalindicators';

const CONFIG = {
  symbol: 'ETH/USDT',
  lookbackDays: 90, // 3个月
  holdingPeriod: '10m' as const,
  minSignals: 15, // 最少信号数才纳入统计
};

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface StrategyResult {
  id: string;
  name: string;
  direction: 'long' | 'short';
  wins: number;
  losses: number;
  total: number;
  winRate: number;
  sessions: string[];
}

type Session = 'asia' | 'europe' | 'us' | 'late';

// 策略定义
interface StrategyDef {
  id: string;
  name: string;
  direction: 'long' | 'short';
  sessions: Session[];
  check: (ctx: MarketContext) => boolean;
}

interface MarketContext {
  price: number;
  rsi: number;
  mom3: number;
  mom5: number;
  mom10: number;
  mom20: number;
  bbUpper: number | null;
  bbLower: number | null;
  bbMiddle: number | null;
  bbWidth: number;
  ema20: number | null;
  atrSpike: boolean;
  volRatio: number;
  doji: boolean;
  hammer: boolean;
  shootingStar: boolean;
  session: Session;
  macdHist: number;
  macdHistUp: boolean;
}

// 获取交易时段
function getSession(timestamp: number): Session {
  const hour = new Date(timestamp).getUTCHours();
  if (hour >= 0 && hour < 8) return 'asia';
  if (hour >= 8 && hour < 14) return 'europe';
  if (hour >= 14 && hour < 21) return 'us';
  return 'late';
}

// 所有待测试的策略
const ALL_STRATEGIES: StrategyDef[] = [
  // === 做多策略 ===
  {
    id: 'ETH_BB_SQUEEZE_LONG',
    name: 'BB收窄多',
    direction: 'long',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.bbWidth < 2 && ctx.bbLower !== null && ctx.price < ctx.bbLower,
  },
  {
    id: 'ETH_EMA_BELOW_LONG',
    name: 'EMA下多',
    direction: 'long',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.ema20 !== null && ctx.price < ctx.ema20 * 0.995 && ctx.mom5 < -0.3,
  },
  {
    id: 'ETH_RSI_OVERSOLD',
    name: 'RSI超卖',
    direction: 'long',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.rsi < 30,
  },
  {
    id: 'ETH_RSI_OVERSOLD_DEEP',
    name: 'RSI深超卖',
    direction: 'long',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.rsi < 25,
  },
  {
    id: 'ETH_DOJI_LONG',
    name: 'Doji多',
    direction: 'long',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.doji && ctx.mom5 < -0.3,
  },
  {
    id: 'ETH_HAMMER',
    name: '锤子线',
    direction: 'long',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.hammer && ctx.mom5 < -0.2,
  },
  {
    id: 'ETH_LATE_DROP',
    name: '晚间下跌',
    direction: 'long',
    sessions: ['late'],
    check: (ctx) => ctx.mom10 < -0.4,
  },
  {
    id: 'ETH_LOWVOL_DROP',
    name: '缩量跌',
    direction: 'long',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.volRatio < 0.6 && ctx.mom5 < -0.3,
  },
  {
    id: 'ETH_ATR_DROP',
    name: '波动放大跌',
    direction: 'long',
    sessions: ['europe', 'us', 'late'],
    check: (ctx) => ctx.atrSpike && ctx.mom5 < -0.4,
  },
  {
    id: 'ETH_BB_LOWER_TOUCH',
    name: 'BB下轨触及',
    direction: 'long',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.bbLower !== null && ctx.price <= ctx.bbLower * 1.001,
  },
  {
    id: 'ETH_STRONG_DROP',
    name: '强超跌反弹',
    direction: 'long',
    sessions: ['europe', 'us', 'late'],
    check: (ctx) => ctx.mom10 < -1.2,
  },
  {
    id: 'ETH_MACD_LONG',
    name: 'MACD反转多',
    direction: 'long',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.macdHist < 0 && ctx.macdHistUp && ctx.mom5 < 0,
  },
  {
    id: 'ETH_EUROPE_DROP',
    name: '欧盘下跌',
    direction: 'long',
    sessions: ['europe'],
    check: (ctx) => ctx.mom5 < -0.5 && ctx.rsi < 40,
  },
  {
    id: 'ETH_US_RSI_LOW',
    name: '美盘RSI低',
    direction: 'long',
    sessions: ['us'],
    check: (ctx) => ctx.rsi < 35 && ctx.mom5 < -0.2,
  },
  {
    id: 'ETH_ASIA_SUPPORT',
    name: '亚盘支撑',
    direction: 'long',
    sessions: ['asia'],
    check: (ctx) => ctx.bbLower !== null && ctx.price < ctx.bbLower * 1.005 && ctx.mom3 < -0.2,
  },
  
  // === 做空策略 ===
  {
    id: 'ETH_LONG_UP_SHORT',
    name: '长周期涨',
    direction: 'short',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.mom20 > 1.5,
  },
  {
    id: 'ETH_BB_RSI_SHORT',
    name: 'BB+RSI空',
    direction: 'short',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.bbUpper !== null && ctx.price > ctx.bbUpper && ctx.rsi > 65,
  },
  {
    id: 'ETH_US_PUMP',
    name: '美盘超涨',
    direction: 'short',
    sessions: ['us'],
    check: (ctx) => ctx.mom10 > 0.7,
  },
  {
    id: 'ETH_RSI_OVERBOUGHT',
    name: 'RSI超买',
    direction: 'short',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.rsi > 70,
  },
  {
    id: 'ETH_RSI_OVERBOUGHT_DEEP',
    name: 'RSI深超买',
    direction: 'short',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.rsi > 75,
  },
  {
    id: 'ETH_STRONG_PUMP',
    name: '超涨回调',
    direction: 'short',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.mom10 > 1.2,
  },
  {
    id: 'ETH_ATR_PUMP',
    name: '波动放大涨',
    direction: 'short',
    sessions: ['europe', 'us', 'late'],
    check: (ctx) => ctx.atrSpike && ctx.mom5 > 0.4,
  },
  {
    id: 'ETH_SHOOTING_STAR',
    name: '射击星',
    direction: 'short',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.shootingStar && ctx.mom5 > 0.2,
  },
  {
    id: 'ETH_BB_UPPER_TOUCH',
    name: 'BB上轨触及',
    direction: 'short',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.bbUpper !== null && ctx.price >= ctx.bbUpper * 0.999,
  },
  {
    id: 'ETH_DOJI_SHORT',
    name: 'Doji空',
    direction: 'short',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.doji && ctx.mom5 > 0.3,
  },
  {
    id: 'ETH_MACD_SHORT',
    name: 'MACD反转空',
    direction: 'short',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.macdHist > 0 && !ctx.macdHistUp && ctx.mom5 > 0,
  },
  {
    id: 'ETH_LATE_PUMP',
    name: '晚间上涨',
    direction: 'short',
    sessions: ['late'],
    check: (ctx) => ctx.mom10 > 0.5,
  },
  {
    id: 'ETH_HIGHVOL_PUMP',
    name: '放量涨',
    direction: 'short',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.volRatio > 1.8 && ctx.mom5 > 0.4,
  },
  {
    id: 'ETH_EUROPE_PUMP',
    name: '欧盘上涨',
    direction: 'short',
    sessions: ['europe'],
    check: (ctx) => ctx.mom5 > 0.5 && ctx.rsi > 60,
  },
  {
    id: 'ETH_EMA_ABOVE_SHORT',
    name: 'EMA上空',
    direction: 'short',
    sessions: ['asia', 'europe', 'us', 'late'],
    check: (ctx) => ctx.ema20 !== null && ctx.price > ctx.ema20 * 1.005 && ctx.mom5 > 0.3,
  },
];

// 获取历史数据
async function fetchData(): Promise<Candle[]> {
  console.log(`📥 正在获取 ${CONFIG.symbol} 1m 历史数据 (${CONFIG.lookbackDays} 天)...`);
  
  const exchange = new ccxt.binance({
    enableRateLimit: true,
    options: { defaultType: 'future' },
  });

  const totalBarsNeeded = CONFIG.lookbackDays * 24 * 60 + 100;
  const allCandles: Candle[] = [];
  let since = Date.now() - (CONFIG.lookbackDays + 1) * 24 * 60 * 60 * 1000;
  
  while (allCandles.length < totalBarsNeeded) {
    const ohlcv = await exchange.fetchOHLCV(CONFIG.symbol, '1m', since, 1500);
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
    
    if (allCandles.length % 10000 === 0) {
      console.log(`  已获取 ${allCandles.length} 根 K 线...`);
    }
  }

  console.log(`✅ 总共获取 ${allCandles.length} 根 1m K 线`);
  
  // 聚合为 10m
  const aggregated = aggregate10m(allCandles);
  console.log(`✅ 聚合为 ${aggregated.length} 根 10m K 线\n`);
  
  return aggregated;
}

// 聚合 1m -> 10m
function aggregate10m(m1Candles: Candle[]): Candle[] {
  const result: Candle[] = [];
  const grouped = new Map<number, Candle[]>();
  
  for (const candle of m1Candles) {
    const period = Math.floor(candle.time / (10 * 60 * 1000)) * (10 * 60 * 1000);
    if (!grouped.has(period)) {
      grouped.set(period, []);
    }
    grouped.get(period)!.push(candle);
  }
  
  for (const [time, candles] of grouped.entries()) {
    if (candles.length < 5) continue;
    result.push({
      time,
      open: candles[0].open,
      high: Math.max(...candles.map(c => c.high)),
      low: Math.min(...candles.map(c => c.low)),
      close: candles[candles.length - 1].close,
      volume: candles.reduce((sum, c) => sum + c.volume, 0),
    });
  }
  
  return result.sort((a, b) => a.time - b.time);
}

// 回测单个策略
function backtestStrategy(candles: Candle[], strategy: StrategyDef): StrategyResult {
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
  // 指标计算
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const rsiOffset = closes.length - rsiValues.length;
  
  const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbOffset = closes.length - bbValues.length;
  
  const emaValues = EMA.calculate({ values: closes, period: 20 });
  const emaOffset = closes.length - emaValues.length;
  
  const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const atrOffset = closes.length - atrValues.length;
  
  const macdValues = MACD.calculate({
    values: closes,
    fastPeriod: 12,
    slowPeriod: 26,
    signalPeriod: 9,
    SimpleMAOscillator: false,
    SimpleMASignal: false,
  });
  const macdOffset = closes.length - macdValues.length;
  
  let wins = 0;
  let losses = 0;
  let lastSignalIdx = -6;
  
  for (let i = 30; i < candles.length - 1; i++) {
    if (i - lastSignalIdx < 5) continue; // 冷却
    
    const candle = candles[i];
    const session = getSession(candle.time);
    
    // 检查时段
    if (!strategy.sessions.includes(session)) continue;
    
    // 计算指标
    const price3 = candles[i - 3]?.close || candle.close;
    const price5 = candles[i - 5]?.close || candle.close;
    const price10 = candles[i - 10]?.close || candle.close;
    const price20 = candles[i - 20]?.close || candle.close;
    const mom3 = ((candle.close - price3) / price3) * 100;
    const mom5 = ((candle.close - price5) / price5) * 100;
    const mom10 = ((candle.close - price10) / price10) * 100;
    const mom20 = ((candle.close - price20) / price20) * 100;
    
    const rsiIdx = i - rsiOffset;
    const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50;
    
    const bbIdx = i - bbOffset;
    const bb = bbIdx >= 0 ? bbValues[bbIdx] : null;
    const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 5;
    
    const emaIdx = i - emaOffset;
    const ema20 = emaIdx >= 0 ? emaValues[emaIdx] : null;
    
    const atrIdx = i - atrOffset;
    const atr = atrIdx >= 0 ? atrValues[atrIdx] : 0;
    const atrPrev = atrIdx > 0 ? atrValues[atrIdx - 1] : atr;
    const atrSpike = atr > atrPrev * 1.3;
    
    const macdIdx = i - macdOffset;
    const macd = macdIdx >= 0 ? macdValues[macdIdx] : null;
    const macdPrev = macdIdx > 0 ? macdValues[macdIdx - 1] : null;
    const macdHist = macd?.histogram || 0;
    const macdHistUp = macd && macdPrev ? (macd.histogram || 0) > (macdPrev.histogram || 0) : false;
    
    // 成交量比率
    let volSum = 0;
    for (let j = i - 20; j < i; j++) volSum += candles[j]?.volume || 0;
    const volRatio = volSum > 0 ? candle.volume / (volSum / 20) : 1;
    
    // K线形态
    const body = Math.abs(candle.close - candle.open);
    const range = candle.high - candle.low;
    const upperWick = candle.high - Math.max(candle.close, candle.open);
    const lowerWick = Math.min(candle.close, candle.open) - candle.low;
    const doji = range > 0 && body / range < 0.1;
    const hammer = lowerWick > body * 2.5 && upperWick < body * 0.3 && body > 0;
    const shootingStar = upperWick > body * 2.5 && lowerWick < body * 0.3 && body > 0;
    
    const ctx: MarketContext = {
      price: candle.close,
      rsi,
      mom3,
      mom5,
      mom10,
      mom20,
      bbUpper: bb?.upper || null,
      bbLower: bb?.lower || null,
      bbMiddle: bb?.middle || null,
      bbWidth,
      ema20,
      atrSpike,
      volRatio,
      doji,
      hammer,
      shootingStar,
      session,
      macdHist,
      macdHistUp,
    };
    
    // 检查策略条件
    if (strategy.check(ctx)) {
      const exitCandle = candles[i + 1];
      if (!exitCandle) continue;
      
      const win = strategy.direction === 'long'
        ? exitCandle.close > candle.close
        : exitCandle.close < candle.close;
      
      if (win) wins++;
      else losses++;
      
      lastSignalIdx = i;
    }
  }
  
  const total = wins + losses;
  return {
    id: strategy.id,
    name: strategy.name,
    direction: strategy.direction,
    wins,
    losses,
    total,
    winRate: total > 0 ? (wins / total) * 100 : 0,
    sessions: strategy.sessions,
  };
}

// 主函数
async function main() {
  console.log(`\n${'═'.repeat(70)}`);
  console.log(`  ETH 策略网格搜索 (${CONFIG.lookbackDays} 天)`);
  console.log(`${'═'.repeat(70)}\n`);
  
  try {
    const candles = await fetchData();
    
    console.log(`📊 测试 ${ALL_STRATEGIES.length} 个策略...\n`);
    
    const results: StrategyResult[] = [];
    
    for (const strategy of ALL_STRATEGIES) {
      const result = backtestStrategy(candles, strategy);
      results.push(result);
      
      if (result.total >= CONFIG.minSignals) {
        const emoji = result.winRate >= 60 ? '✅' : result.winRate >= 50 ? '⚠️' : '❌';
        console.log(`  ${emoji} ${result.name}: ${result.wins}/${result.total} (${result.winRate.toFixed(1)}%)`);
      }
    }
    
    // 过滤有效策略
    const validResults = results.filter(r => r.total >= CONFIG.minSignals);
    
    // 按胜率排序
    validResults.sort((a, b) => b.winRate - a.winRate);
    
    // 输出前 12 个策略
    console.log(`\n${'═'.repeat(70)}`);
    console.log(`  🏆 ETH 最优 12 个策略 (按胜率排序)`);
    console.log(`${'═'.repeat(70)}`);
    
    const top12 = validResults.slice(0, 12);
    for (let i = 0; i < top12.length; i++) {
      const r = top12[i];
      const emoji = r.winRate >= 65 ? '🥇' : r.winRate >= 60 ? '🥈' : '🥉';
      console.log(`  ${i + 1}. ${emoji} ${r.name} (${r.direction.toUpperCase()})`);
      console.log(`     胜率: ${r.winRate.toFixed(1)}% | 信号: ${r.total} | 时段: ${r.sessions.join(', ')}`);
    }
    
    // 输出策略配置代码
    console.log(`\n${'═'.repeat(70)}`);
    console.log(`  📋 ETH 策略配置 (可直接复制)`);
    console.log(`${'═'.repeat(70)}\n`);
    
    console.log(`export const ETH_ELITE_STRATEGIES = [`);
    for (const r of top12) {
      const strategy = ALL_STRATEGIES.find(s => s.id === r.id)!;
      console.log(`  {`);
      console.log(`    id: '${r.id}',`);
      console.log(`    name: '${r.name}',`);
      console.log(`    direction: '${r.direction}',`);
      console.log(`    sessions: [${r.sessions.map(s => `'${s}'`).join(', ')}],`);
      console.log(`    holdingPeriod: '10m',`);
      console.log(`    historicalWinRate: ${r.winRate.toFixed(1)},`);
      console.log(`    enabled: true,`);
      console.log(`  },`);
    }
    console.log(`];`);
    
    // 统计信息
    const totalSignals = top12.reduce((sum, r) => sum + r.total, 0);
    const avgWinRate = top12.reduce((sum, r) => sum + r.winRate, 0) / top12.length;
    const longStrategies = top12.filter(r => r.direction === 'long').length;
    const shortStrategies = top12.filter(r => r.direction === 'short').length;
    
    console.log(`\n${'═'.repeat(70)}`);
    console.log(`  📊 统计汇总`);
    console.log(`${'═'.repeat(70)}`);
    console.log(`  测试策略数: ${ALL_STRATEGIES.length}`);
    console.log(`  有效策略数: ${validResults.length} (>=${CONFIG.minSignals} 信号)`);
    console.log(`  入选策略数: 12`);
    console.log(`  平均胜率: ${avgWinRate.toFixed(1)}%`);
    console.log(`  总信号数: ${totalSignals}`);
    console.log(`  做多策略: ${longStrategies} | 做空策略: ${shortStrategies}`);
    console.log(`${'═'.repeat(70)}\n`);
    
  } catch (error) {
    console.error('回测失败:', error);
  }
}

main();
