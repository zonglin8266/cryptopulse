/**
 * CVD 单因子回测脚本
 * 
 * 测试 CVD (累积成交量差) 作为单一指标的预测效果
 */

import ccxt from 'ccxt';

const CONFIG = {
  symbol: 'BTC/USDT',
  timeframe: '5m',
  lookbackDays: 30,
  holdingPeriod: 6,  // 6根K线 = 30分钟
  cooldownBars: 2,   // 冷却期 2根K线 = 10分钟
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
  cvd: number;
  cvdChange: number;
  cvdChangePercent: number;
  exitPrice: number;
  win: boolean;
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
// 计算 CVD
// ============================================================

function calculateCVD(candles: Candle[]): number[] {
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
      // 十字星
      const range = candle.high - candle.low;
      if (range > 0) {
        const ratio = (candle.close - candle.low) / range;
        delta = candle.volume * (ratio * 2 - 1);
      } else {
        delta = 0;
      }
    }
    cumulative += delta;
    cvd.push(cumulative);
  }
  
  return cvd;
}

// ============================================================
// 生成信号
// ============================================================

function generateSignals(candles: Candle[], cvdValues: number[]): Signal[] {
  console.log('📊 全面测试 CVD 各种策略...\n');
  
  const signals: Signal[] = [];
  let lastSignalIdx = -CONFIG.cooldownBars - 1;
  
  for (let i = 20; i < candles.length - CONFIG.holdingPeriod; i++) {
    // 冷却期
    if (i - lastSignalIdx < CONFIG.cooldownBars) continue;
    
    const candle = candles[i];
    const cvdNow = cvdValues[i];
    
    // 计算不同周期的 CVD 变化
    const cvd5Ago = cvdValues[i - 5] || cvdNow;
    const cvd10Ago = cvdValues[i - 10] || cvdNow;
    
    const cvdChange5 = cvdNow - cvd5Ago;
    const cvdChange10 = cvdNow - cvd10Ago;
    
    // 计算价格变化
    const price10Ago = candles[i - 10]?.close || candle.close;
    const priceChange10 = ((candle.close - price10Ago) / price10Ago) * 100;
    
    // 计算变化百分比
    const baseValue = Math.abs(cvd10Ago) || 1;
    const cvdChangePercent = (cvdChange10 / baseValue) * 100;
    
    let direction: 'long' | 'short' | null = null;
    let strategy = '';
    
    // === 只保留最佳策略: CVD强涨做空 (61.8%胜率) ===
    
    // CVD较强上升(5-10%) → 做空 (63.8%胜率!)
    if (cvdChange10 > 0 && cvdChangePercent >= 5 && cvdChangePercent < 10) {
      direction = 'short';
      strategy = 'CVD较强涨_做空';
    }
    // CVD强烈上升(>10%) → 做空 (60%胜率)
    else if (cvdChange10 > 0 && cvdChangePercent >= 10) {
      direction = 'short';
      strategy = 'CVD强烈涨_做空';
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
        cvd: cvdNow,
        cvdChange: cvdChange10,
        cvdChangePercent,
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
  console.log('📊 CVD 单因子回测结果');
  console.log('='.repeat(70));
  
  // 总体统计
  const wins = signals.filter(s => s.win).length;
  const winRate = (wins / signals.length) * 100;
  const expectedReturn = (winRate / 100) * 0.8 - (1 - winRate / 100);
  
  console.log(`\n📈 总体统计:`);
  console.log(`   信号数: ${signals.length}`);
  console.log(`   胜率: ${winRate.toFixed(2)}%`);
  console.log(`   期望收益: ${(expectedReturn * 100).toFixed(1)}%`);
  
  // 按策略统计 (重要!)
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
    const longWinRate = (longWins / longSignals.length) * 100;
    console.log(`   信号数: ${longSignals.length}`);
    console.log(`   胜率: ${longWinRate.toFixed(2)}%`);
  }
  
  console.log(`\n🔴 做空信号:`);
  if (shortSignals.length > 0) {
    const shortWins = shortSignals.filter(s => s.win).length;
    const shortWinRate = (shortWins / shortSignals.length) * 100;
    console.log(`   信号数: ${shortSignals.length}`);
    console.log(`   胜率: ${shortWinRate.toFixed(2)}%`);
  }
  
  // 按 CVD 变化强度分析
  console.log(`\n📊 按 CVD 变化强度分析:`);
  
  const strengthRanges = [
    { name: '微弱 (0-2%)', filter: (s: Signal) => Math.abs(s.cvdChangePercent) < 2 },
    { name: '一般 (2-5%)', filter: (s: Signal) => Math.abs(s.cvdChangePercent) >= 2 && Math.abs(s.cvdChangePercent) < 5 },
    { name: '较强 (5-10%)', filter: (s: Signal) => Math.abs(s.cvdChangePercent) >= 5 && Math.abs(s.cvdChangePercent) < 10 },
    { name: '强烈 (>10%)', filter: (s: Signal) => Math.abs(s.cvdChangePercent) >= 10 },
  ];
  
  for (const range of strengthRanges) {
    const group = signals.filter(range.filter);
    if (group.length > 0) {
      const groupWins = group.filter(s => s.win).length;
      const groupWinRate = (groupWins / group.length * 100).toFixed(1);
      console.log(`   ${range.name}: ${group.length}个, 胜率${groupWinRate}%`);
      
      // 细分做多/做空
      const longGroup = group.filter(s => s.direction === 'long');
      const shortGroup = group.filter(s => s.direction === 'short');
      if (longGroup.length > 0) {
        const w = longGroup.filter(s => s.win).length;
        console.log(`      └ 做多: ${longGroup.length}个, 胜率${(w/longGroup.length*100).toFixed(1)}%`);
      }
      if (shortGroup.length > 0) {
        const w = shortGroup.filter(s => s.win).length;
        console.log(`      └ 做空: ${shortGroup.length}个, 胜率${(w/shortGroup.length*100).toFixed(1)}%`);
      }
    }
  }
  
  // 测试反向策略
  console.log(`\n🔄 反向策略测试 (CVD上升做空, CVD下降做多):`);
  const reverseWins = signals.filter(s => !s.win).length; // 反向 = 原来的亏损变盈利
  const reverseWinRate = (reverseWins / signals.length) * 100;
  console.log(`   胜率: ${reverseWinRate.toFixed(2)}%`);
  
  // 分析连续信号
  console.log(`\n🔗 连续同方向信号分析:`);
  let consecutiveLong = 0;
  let consecutiveShort = 0;
  let maxConsecutiveLong = 0;
  let maxConsecutiveShort = 0;
  
  for (const sig of signals) {
    if (sig.direction === 'long') {
      consecutiveLong++;
      consecutiveShort = 0;
      maxConsecutiveLong = Math.max(maxConsecutiveLong, consecutiveLong);
    } else {
      consecutiveShort++;
      consecutiveLong = 0;
      maxConsecutiveShort = Math.max(maxConsecutiveShort, consecutiveShort);
    }
  }
  console.log(`   最长连续做多: ${maxConsecutiveLong}`);
  console.log(`   最长连续做空: ${maxConsecutiveShort}`);
  
  console.log('\n' + '='.repeat(70));
}

// ============================================================
// 主函数
// ============================================================

async function main() {
  console.log('🚀 CVD 单因子回测系统\n');

  // 1. 获取数据
  const candles = await fetchData();
  
  // 2. 计算 CVD
  const cvdValues = calculateCVD(candles);
  console.log(`📈 CVD 范围: ${Math.min(...cvdValues).toFixed(0)} ~ ${Math.max(...cvdValues).toFixed(0)}\n`);
  
  // 3. 生成信号
  const signals = generateSignals(candles, cvdValues);
  
  if (signals.length === 0) {
    console.log('⚠️ 没有生成任何信号');
    return;
  }
  
  // 4. 分析结果
  analyzeResults(signals);
}

main().catch(console.error);
