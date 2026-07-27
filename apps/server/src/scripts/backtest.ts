/**
 * 回测脚本 - 测试策略在历史数据上的表现
 * 
 * 运行方式: npx tsx src/scripts/backtest.ts
 */

import ccxt from 'ccxt';
import { RSI, BollingerBands } from 'technicalindicators';
import { StrategyService } from '../services/StrategyService.js';
import { IndicatorService } from '../services/IndicatorService.js';
import type { Timeframe } from '../config/index.js';
import type { BollingerResult, SignalType } from '../types/index.js';

// ============================================================
// 配置
// ============================================================

interface BacktestConfig {
  symbol: string;
  timeframe: Timeframe;
  lookbackDays: number;      // 回测天数
  holdingPeriod: number;     // 持仓周期 (K线数量)
  signalCooldown: number;    // 信号冷却期 (K线数量)
}

const CONFIG: BacktestConfig = {
  symbol: 'BTC/USDT',
  timeframe: '5m',
  lookbackDays: 15,          // 回测最近15天
  holdingPeriod: 2,          // 持仓2根K线 (5m => 10分钟)
  signalCooldown: 1,         // 冷却1根K线
};

// ============================================================
// 类型定义
// ============================================================

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface BacktestSignal {
  index: number;
  time: number;
  type: SignalType;
  entryPrice: number;
  exitPrice: number;
  exitTime: number;
  pnl: number;           // 盈亏 (点数)
  pnlPercent: number;    // 盈亏 (百分比)
  win: boolean;
  confidence: number;
  reasons: string[];
}

interface BacktestResult {
  config: BacktestConfig;
  totalSignals: number;
  wins: number;
  losses: number;
  winRate: number;
  totalPnl: number;
  avgPnl: number;
  maxWin: number;
  maxLoss: number;
  signals: BacktestSignal[];
  byType: Record<string, { count: number; wins: number; winRate: number }>;
}

// ============================================================
// 工具函数
// ============================================================

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function timeframeToMs(tf: Timeframe): number {
  const map: Record<Timeframe, number> = {
    '1m': 60 * 1000,
    '5m': 5 * 60 * 1000,
    '15m': 15 * 60 * 1000,
  };
  return map[tf];
}

// ============================================================
// 主回测逻辑
// ============================================================

async function fetchHistoricalData(config: BacktestConfig): Promise<Candle[]> {
  console.log('📥 正在获取历史数据...');
  
  const exchange = new ccxt.binance({
    enableRateLimit: true,
    options: { defaultType: 'future' },
  });

  // 计算需要的K线数量
  const tfMinutes = parseInt(config.timeframe) || 5;
  const totalBarsNeeded = Math.ceil((config.lookbackDays * 24 * 60) / tfMinutes);
  
  console.log(`   需要获取 ${totalBarsNeeded} 根 K 线...`);
  
  // Binance 每次最多返回 1500 根，需要分批获取
  const allCandles: Candle[] = [];
  let since = Date.now() - config.lookbackDays * 24 * 60 * 60 * 1000;
  const batchSize = 1500;
  
  while (allCandles.length < totalBarsNeeded) {
    const ohlcv = await exchange.fetchOHLCV(
      config.symbol,
      config.timeframe,
      since,
      batchSize
    );
    
    if (ohlcv.length === 0) break;
    
    const candles: Candle[] = ohlcv.map(([time, open, high, low, close, volume]) => ({
      time: time as number,
      open: open as number,
      high: high as number,
      low: low as number,
      close: close as number,
      volume: volume as number,
    }));
    
    allCandles.push(...candles);
    
    // 更新 since 为最后一根 K 线的时间 + 1ms
    since = ohlcv[ohlcv.length - 1][0] as number + 1;
    
    console.log(`   已获取 ${allCandles.length} / ${totalBarsNeeded} 根 K 线...`);
    
    // 如果获取的数量少于 batchSize，说明已经到最新数据了
    if (ohlcv.length < batchSize) break;
    
    // 避免触发限流
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  console.log(`✅ 总共获取 ${allCandles.length} 根 K 线`);
  console.log(`   时间范围: ${formatDate(allCandles[0].time)} ~ ${formatDate(allCandles[allCandles.length - 1].time)}`);
  
  return allCandles;
}

function calculateIndicators(candles: Candle[], index: number): {
  rsi: number | null;
  bollinger: BollingerResult | null;
} {
  // 需要足够的历史数据计算指标
  const lookback = 30; // RSI 14 + buffer
  if (index < lookback) {
    return { rsi: null, bollinger: null };
  }

  const closes = candles.slice(0, index + 1).map(c => c.close);
  return IndicatorService.getLatestIndicators(closes);
}

function simulateCVD(candles: Candle[], index: number): number {
  // 简化 CVD: 使用最近几根K线的买卖压力估算
  const lookback = Math.min(10, index);
  let cvd = 0;
  
  for (let i = index - lookback; i <= index; i++) {
    const candle = candles[i];
    // 如果收盘高于开盘，视为买盘主导
    const delta = candle.close > candle.open 
      ? candle.volume 
      : -candle.volume;
    cvd += delta;
  }
  
  return cvd / lookback; // 归一化
}

async function runBacktest(config: BacktestConfig): Promise<BacktestResult> {
  const candles = await fetchHistoricalData(config);
  const signals: BacktestSignal[] = [];
  let lastSignalIndex = -config.signalCooldown - 1;

  console.log('\n📊 开始回测...\n');

  // 从第31根K线开始 (确保有足够数据计算指标)
  for (let i = 30; i < candles.length - config.holdingPeriod; i++) {
    // 检查冷却期
    if (i - lastSignalIndex < config.signalCooldown) {
      continue;
    }

    const candle = candles[i];
    const { rsi, bollinger } = calculateIndicators(candles, i);
    const cvd = simulateCVD(candles, i);

    // 生成信号
    const signal = StrategyService.analyze({
      price: candle.close,
      cvd,
      rsi,
      bollinger,
      symbol: 'BTCUSDT',
      timeframe: config.timeframe,
    });

    // 只处理有意义的信号
    if (!StrategyService.isSignificant(signal)) {
      continue;
    }

    // 计算出场价格 (holdingPeriod 根K线后的收盘价)
    const exitCandle = candles[i + config.holdingPeriod];
    const exitPrice = exitCandle.close;
    const entryPrice = candle.close;

    // 计算盈亏
    let pnl: number;
    if (signal.type.includes('CALL')) {
      // 做多: 出场价 - 入场价
      pnl = exitPrice - entryPrice;
    } else {
      // 做空: 入场价 - 出场价
      pnl = entryPrice - exitPrice;
    }

    const pnlPercent = (pnl / entryPrice) * 100;
    const win = pnl > 0;

    signals.push({
      index: i,
      time: candle.time,
      type: signal.type,
      entryPrice,
      exitPrice,
      exitTime: exitCandle.time,
      pnl,
      pnlPercent,
      win,
      confidence: signal.confidence,
      reasons: signal.reasons,
    });

    lastSignalIndex = i;
  }

  // 计算统计数据
  const wins = signals.filter(s => s.win).length;
  const losses = signals.length - wins;
  const totalPnl = signals.reduce((sum, s) => sum + s.pnl, 0);
  const avgPnl = signals.length > 0 ? totalPnl / signals.length : 0;
  const maxWin = signals.length > 0 ? Math.max(...signals.map(s => s.pnl)) : 0;
  const maxLoss = signals.length > 0 ? Math.min(...signals.map(s => s.pnl)) : 0;

  // 按信号类型统计
  const byType: Record<string, { count: number; wins: number; winRate: number }> = {};
  for (const signal of signals) {
    if (!byType[signal.type]) {
      byType[signal.type] = { count: 0, wins: 0, winRate: 0 };
    }
    byType[signal.type].count++;
    if (signal.win) byType[signal.type].wins++;
  }
  for (const type in byType) {
    byType[type].winRate = (byType[type].wins / byType[type].count) * 100;
  }

  return {
    config,
    totalSignals: signals.length,
    wins,
    losses,
    winRate: signals.length > 0 ? (wins / signals.length) * 100 : 0,
    totalPnl,
    avgPnl,
    maxWin,
    maxLoss,
    signals,
    byType,
  };
}

function printResults(result: BacktestResult): void {
  console.log('\n' + '='.repeat(70));
  console.log('📈 回测结果报告');
  console.log('='.repeat(70));
  
  console.log(`\n⚙️  配置:`);
  console.log(`   交易对: ${result.config.symbol}`);
  console.log(`   时间帧: ${result.config.timeframe}`);
  console.log(`   回测天数: ${result.config.lookbackDays} 天`);
  console.log(`   持仓周期: ${result.config.holdingPeriod} 根K线`);
  
  console.log(`\n📊 总体统计:`);
  console.log(`   总信号数: ${result.totalSignals}`);
  console.log(`   胜利: ${result.wins} | 失败: ${result.losses}`);
  console.log(`   胜率: ${result.winRate.toFixed(2)}%`);
  console.log(`   总盈亏: ${result.totalPnl >= 0 ? '+' : ''}${result.totalPnl.toFixed(2)} 点`);
  console.log(`   平均盈亏: ${result.avgPnl >= 0 ? '+' : ''}${result.avgPnl.toFixed(2)} 点`);
  console.log(`   最大盈利: +${result.maxWin.toFixed(2)} 点`);
  console.log(`   最大亏损: ${result.maxLoss.toFixed(2)} 点`);
  
  console.log(`\n📋 按信号类型统计:`);
  for (const [type, stats] of Object.entries(result.byType)) {
    const emoji = type.includes('CALL') ? '🟢' : '🔴';
    console.log(`   ${emoji} ${type}: ${stats.count} 次, 胜率 ${stats.winRate.toFixed(1)}%`);
  }

  // 打印最近 10 笔交易
  console.log(`\n📝 最近 10 笔交易:`);
  console.log('-'.repeat(70));
  
  const recentSignals = result.signals.slice(-10);
  for (const signal of recentSignals) {
    const emoji = signal.win ? '✅' : '❌';
    const direction = signal.type.includes('CALL') ? '多' : '空';
    const pnlStr = signal.pnl >= 0 ? `+${signal.pnl.toFixed(2)}` : signal.pnl.toFixed(2);
    
    console.log(`${emoji} ${formatDate(signal.time)} | ${direction} | 入: $${signal.entryPrice.toFixed(2)} → 出: $${signal.exitPrice.toFixed(2)} | ${pnlStr} (${signal.pnlPercent.toFixed(3)}%)`);
  }

  console.log('\n' + '='.repeat(70));
}

// ============================================================
// 策略参数扫描 - 寻找高胜率组合
// ============================================================

interface StrategyFilter {
  name: string;
  minConfidence: number;      // 最低置信度
  signalTypes: SignalType[];  // 允许的信号类型
  rsiOversold?: number;       // RSI 超卖阈值
  rsiOverbought?: number;     // RSI 超买阈值
  requireBBTouch?: boolean;   // 是否要求触及布林带
}

const STRATEGY_FILTERS: StrategyFilter[] = [
  // 基础策略
  {
    name: '基础策略 (原始)',
    minConfidence: 0.4,
    signalTypes: ['STRONG_CALL', 'CALL', 'STRONG_PUT', 'PUT'],
  },
  // 只做强信号
  {
    name: '仅强信号',
    minConfidence: 0.6,
    signalTypes: ['STRONG_CALL', 'STRONG_PUT'],
  },
  // 高置信度
  {
    name: '高置信度 (>=0.6)',
    minConfidence: 0.6,
    signalTypes: ['STRONG_CALL', 'CALL', 'STRONG_PUT', 'PUT'],
  },
  // 超高置信度
  {
    name: '超高置信度 (>=0.7)',
    minConfidence: 0.7,
    signalTypes: ['STRONG_CALL', 'CALL', 'STRONG_PUT', 'PUT'],
  },
  // 只做空 (PUT)
  {
    name: '仅做空 (PUT)',
    minConfidence: 0.4,
    signalTypes: ['STRONG_PUT', 'PUT'],
  },
  // 只做多 (CALL)
  {
    name: '仅做多 (CALL)',
    minConfidence: 0.4,
    signalTypes: ['STRONG_CALL', 'CALL'],
  },
  // 只做强空
  {
    name: '仅强空 (STRONG_PUT)',
    minConfidence: 0.5,
    signalTypes: ['STRONG_PUT'],
  },
  // 只做强多
  {
    name: '仅强多 (STRONG_CALL)',
    minConfidence: 0.5,
    signalTypes: ['STRONG_CALL'],
  },
  // 高置信度做空
  {
    name: '高置信度做空 (>=0.6)',
    minConfidence: 0.6,
    signalTypes: ['STRONG_PUT', 'PUT'],
  },
  // 高置信度做多
  {
    name: '高置信度做多 (>=0.6)',
    minConfidence: 0.6,
    signalTypes: ['STRONG_CALL', 'CALL'],
  },
];

// 简化的回测结果，不保存所有信号详情
interface SimpleBacktestResult {
  filterName: string;
  holdingMinutes: number;
  totalSignals: number;
  wins: number;
  losses: number;
  winRate: number;
  byType: Record<string, { count: number; wins: number; winRate: number }>;
}

function runBacktestWithFilter(
  candles: Candle[],
  config: BacktestConfig,
  filter: StrategyFilter
): SimpleBacktestResult {
  let totalSignals = 0;
  let wins = 0;
  let lastSignalIndex = -config.signalCooldown - 1;
  const byType: Record<string, { count: number; wins: number; winRate: number }> = {};

  for (let i = 30; i < candles.length - config.holdingPeriod; i++) {
    if (i - lastSignalIndex < config.signalCooldown) {
      continue;
    }

    const candle = candles[i];
    const { rsi, bollinger } = calculateIndicators(candles, i);
    const cvd = simulateCVD(candles, i);

    const signal = StrategyService.analyze({
      price: candle.close,
      cvd,
      rsi,
      bollinger,
      symbol: 'BTCUSDT',
      timeframe: config.timeframe,
    });

    // 应用筛选条件
    if (signal.confidence < filter.minConfidence) continue;
    if (!filter.signalTypes.includes(signal.type)) continue;
    if (signal.type === 'NEUTRAL') continue;

    const exitCandle = candles[i + config.holdingPeriod];
    const exitPrice = exitCandle.close;
    const entryPrice = candle.close;

    let pnl: number;
    if (signal.type.includes('CALL')) {
      pnl = exitPrice - entryPrice;
    } else {
      pnl = entryPrice - exitPrice;
    }

    const win = pnl > 0;
    totalSignals++;
    if (win) wins++;

    // 按类型统计
    if (!byType[signal.type]) {
      byType[signal.type] = { count: 0, wins: 0, winRate: 0 };
    }
    byType[signal.type].count++;
    if (win) byType[signal.type].wins++;

    lastSignalIndex = i;
  }

  // 计算胜率
  for (const type in byType) {
    byType[type].winRate = byType[type].count > 0 
      ? (byType[type].wins / byType[type].count) * 100 
      : 0;
  }

  return {
    filterName: filter.name,
    holdingMinutes: config.holdingPeriod * 5,
    totalSignals,
    wins,
    losses: totalSignals - wins,
    winRate: totalSignals > 0 ? (wins / totalSignals) * 100 : 0,
    byType,
  };
}

async function runStrategyOptimization(): Promise<void> {
  console.log('🚀 CryptoPulse 策略优化 - 寻找 70%+ 胜率\n');
  console.log('二元期权盈亏模型: 赢 +80%, 输 -100%');
  console.log('盈亏平衡点: 55.56% 胜率\n');

  // 获取历史数据
  const candles = await fetchHistoricalData(CONFIG);

  const holdingPeriods = [2, 6]; // 10分钟, 30分钟
  const allResults: SimpleBacktestResult[] = [];

  for (const holdingPeriod of holdingPeriods) {
    const holdingMinutes = holdingPeriod * 5;
    console.log(`\n${'='.repeat(70)}`);
    console.log(`📊 持仓周期: ${holdingMinutes} 分钟`);
    console.log('='.repeat(70));

    for (const filter of STRATEGY_FILTERS) {
      const result = runBacktestWithFilter(candles, { ...CONFIG, holdingPeriod }, filter);
      allResults.push(result);

      // 计算二元期权期望收益
      const expectedReturn = (result.winRate / 100) * 0.8 - (1 - result.winRate / 100) * 1;
      const expectedReturnPct = expectedReturn * 100;
      
      const winRateEmoji = result.winRate >= 70 ? '🌟' : result.winRate >= 60 ? '✅' : result.winRate >= 55.56 ? '🟡' : '❌';
      
      console.log(
        `${winRateEmoji} ${filter.name.padEnd(25)} | ` +
        `信号: ${String(result.totalSignals).padStart(4)} | ` +
        `胜率: ${result.winRate.toFixed(1).padStart(5)}% | ` +
        `期望: ${expectedReturnPct >= 0 ? '+' : ''}${expectedReturnPct.toFixed(1).padStart(5)}%`
      );
    }
  }

  // 排序并显示最佳策略
  console.log(`\n${'#'.repeat(70)}`);
  console.log('🏆 最佳策略排名 (TOP 10)');
  console.log('#'.repeat(70));

  const sortedResults = allResults
    .filter(r => r.totalSignals >= 10) // 至少 10 个信号才有统计意义
    .sort((a, b) => b.winRate - a.winRate)
    .slice(0, 10);

  console.log('\n排名 | 策略                      | 持仓  | 信号数 | 胜率    | 期望收益');
  console.log('-'.repeat(70));

  sortedResults.forEach((result, index) => {
    const expectedReturn = (result.winRate / 100) * 0.8 - (1 - result.winRate / 100) * 1;
    const expectedReturnPct = expectedReturn * 100;
    const emoji = result.winRate >= 70 ? '🌟' : result.winRate >= 60 ? '✅' : '🟡';
    
    console.log(
      `${emoji} ${String(index + 1).padStart(2)}  | ` +
      `${result.filterName.padEnd(25)} | ` +
      `${String(result.holdingMinutes).padStart(2)}分钟 | ` +
      `${String(result.totalSignals).padStart(5)} | ` +
      `${result.winRate.toFixed(1).padStart(5)}% | ` +
      `${expectedReturnPct >= 0 ? '+' : ''}${expectedReturnPct.toFixed(1)}%`
    );
  });

  // 显示 70%+ 胜率的策略
  const highWinRateStrategies = sortedResults.filter(r => r.winRate >= 70);
  if (highWinRateStrategies.length > 0) {
    console.log(`\n🌟 找到 ${highWinRateStrategies.length} 个 70%+ 胜率策略!`);
  } else {
    console.log('\n⚠️ 未找到 70%+ 胜率策略，需要进一步优化...');
    
    // 提供建议
    const best = sortedResults[0];
    if (best) {
      console.log(`\n最佳策略: ${best.filterName}`);
      console.log(`  持仓: ${best.holdingMinutes}分钟`);
      console.log(`  胜率: ${best.winRate.toFixed(2)}%`);
      console.log(`  信号数: ${best.totalSignals}`);
      
      // 按类型统计
      console.log(`\n  按信号类型:`);
      for (const [type, stats] of Object.entries(best.byType)) {
        console.log(`    ${type}: ${stats.count}次, 胜率 ${stats.winRate.toFixed(1)}%`);
      }
    }
  }
}

// 运行策略优化
runStrategyOptimization().catch(console.error);
