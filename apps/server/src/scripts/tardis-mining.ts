/**
 * Tardis 6年数据策略挖掘
 * 目标: 胜率 > 60%, 触发次数 > 2000
 */

import { TardisDataService } from '../services/TardisDataService.js';
import { StrategyEngine } from '../services/StrategyEngine.js';
import type { FlowBar } from '../services/TardisDataService.js';

// 配置
const MIN_WIN_RATE = 0.60;
const MIN_TRADES = 2000;
const HOLD_BARS = 10; // 10分钟持仓
const COOLDOWN_BARS = 10;

// 策略组合库 (使用中文因子名)
const FACTOR_COMBINATIONS = [
  // 单因子
  ['RSI超卖(30)'],
  ['RSI超买(70)'],
  ['BB下轨'],
  ['BB上轨'],
  ['动量急涨(0.5)'],
  ['动量急跌(0.5)'],
  ['下插针(2)'],
  ['上插针(2)'],
  ['Stoch超卖(20)'],
  ['Stoch超买(80)'],
  
  // 双因子组合
  ['RSI超卖(30)+BB下轨'],
  ['RSI超买(70)+BB上轨'],
  ['RSI超卖(30)+下插针(2)'],
  ['RSI超买(70)+上插针(2)'],
  ['BB下轨+下插针(2)'],
  ['BB上轨+上插针(2)'],
  ['RSI超卖(30)+动量急跌(0.5)'],
  ['RSI超买(70)+动量急涨(0.5)'],
  ['BB下轨+缩量(0.5)'],
  ['BB上轨+缩量(0.5)'],
  ['Stoch超卖(20)+RSI超卖(30)'],
  ['Stoch超买(80)+RSI超买(70)'],
  ['Z-Score过低(2)+BB下轨'],
  ['Z-Score过高(2)+BB上轨'],
  
  // 三因子组合
  ['RSI超卖(30)+BB下轨+下插针(2)'],
  ['RSI超买(70)+BB上轨+上插针(2)'],
  ['RSI超卖(30)+缩量(0.5)+下插针(2)'],
  ['RSI超买(70)+缩量(0.5)+上插针(2)'],
  ['BB下轨+动量急跌(0.5)+下插针(2)'],
  ['BB上轨+动量急涨(0.5)+上插针(2)'],
  ['Stoch超卖(20)+RSI超卖(30)+BB下轨'],
  ['Stoch超买(80)+RSI超买(70)+BB上轨'],
  
  // 行情过滤组合
  ['RSI超卖(30)+BB下轨 | 震荡行情'],
  ['RSI超买(70)+BB上轨 | 震荡行情'],
  ['RSI超卖(30)+下插针(2) | 震荡行情'],
  ['RSI超买(70)+上插针(2) | 震荡行情'],
  
  // 时段过滤组合
  ['RSI超卖(30)+BB下轨 | | 美盘'],
  ['RSI超买(70)+BB上轨 | | 美盘'],
  ['RSI超卖(30)+BB下轨 | | 欧盘'],
  ['RSI超买(70)+BB上轨 | | 欧盘'],
  
  // RSI 背离策略
  ['RSI底背离(10)'],
  ['RSI顶背离(10)'],
  ['MACD底背离(10)'],
  ['MACD顶背离(10)'],
  
  // MA 交叉策略
  ['MA金叉'],
  ['MA死叉'],
  ['MA金叉+放量(2)'],
  ['MA死叉+放量(2)'],
  
  // 突破策略
  ['突破前N根高点(20)'],
  ['突破前N根低点(20)'],
  ['假突破高点(20)'],
  ['假突破低点(20)'],
  
  // 连续 K 线策略
  ['连续N根阳线(3)'],
  ['连续N根阴线(3)'],
  ['连续N根阳线(4)'],
  ['连续N根阴线(4)'],
];

// 做多因子关键词
const CALL_KEYWORDS = ['超卖', '下轨', '急跌', '下插针', '底背离', '金叉', '低点', '阴线', '过低'];

interface BacktestResult {
  strategy: string;
  direction: 'CALL' | 'PUT';
  trades: number;
  wins: number;
  winRate: number;
  avgReturn: number;
}

async function main() {
  console.log('═══════════════════════════════════════════════════════════');
  console.log('  🔍 Tardis 6年数据策略挖掘');
  console.log('  目标: 胜率 > 60%, 触发 > 2000 次');
  console.log('═══════════════════════════════════════════════════════════\n');

  // 初始化
  const tardis = TardisDataService.getInstance();
  await tardis.init();
  const engine = new StrategyEngine();

  // 获取数据范围
  const range = await tardis.getDataRange();
  console.log(`📊 数据范围: ${new Date(range.oldest * 1000).toISOString().split('T')[0]} ~ ${new Date(range.newest * 1000).toISOString().split('T')[0]}`);
  console.log(`📊 总记录数: ${range.count.toLocaleString()}\n`);

  // 分批加载数据 (每次 1 年)
  const YEAR_SECONDS = 365 * 24 * 60 * 60;
  const years: { start: number; end: number; label: string }[] = [];
  
  let t = range.oldest;
  while (t < range.newest) {
    const end = Math.min(t + YEAR_SECONDS, range.newest);
    years.push({
      start: t,
      end: end,
      label: new Date(t * 1000).getFullYear().toString()
    });
    t = end;
  }

  console.log(`📅 分 ${years.length} 批处理...\n`);

  // 存储所有结果
  const allResults: BacktestResult[] = [];
  let processed = 0;

  // 对每个策略组合进行回测
  for (const strategyArr of FACTOR_COMBINATIONS) {
    const strategy = strategyArr[0]; // 已经是完整策略字符串
    processed++;
    
    // 判断方向
    const isCall = CALL_KEYWORDS.some(kw => strategy.includes(kw));
    const direction: 'CALL' | 'PUT' = isCall ? 'CALL' : 'PUT';
    
    let totalTrades = 0;
    let totalWins = 0;
    let totalPnl = 0;

    process.stdout.write(`\r进度: ${processed}/${FACTOR_COMBINATIONS.length} - ${strategy.substring(0, 30)}...`);

    // 分年回测
    for (const year of years) {
      try {
        // 加载该年数据
        const flowBars = await tardis.getFlowBars(year.start, year.end);
        if (flowBars.length < 100) continue;

        // 转换为 Candle 格式 (需要真实的 OHLC)
        const candles = flowBars.map(fb => ({
          time: fb.time,
          open: fb.close,
          high: fb.close * 1.001, // 简化: 模拟微小波动
          low: fb.close * 0.999,
          close: fb.close,
          volume: fb.volume,
        }));

        // 构建上下文
        const ctx = engine.buildContext(candles);
        
        // 解析策略
        let signalFn: ((i: number) => number) | null = null;
        try {
          signalFn = engine.parseStrategy(strategy, ctx);
        } catch {
          continue;
        }
        if (!signalFn) continue;

        // 执行回测
        const result = engine.backtest(ctx, signalFn, HOLD_BARS, COOLDOWN_BARS);
        
        totalTrades += result.signals;
        totalWins += result.wins;
        totalPnl += result.pnl;
      } catch (error) {
        // 跳过错误
      }
    }

    if (totalTrades > 0) {
      const winRate = totalWins / totalTrades;
      const avgReturn = totalPnl / totalTrades;

      allResults.push({
        strategy,
        direction,
        trades: totalTrades,
        wins: totalWins,
        winRate,
        avgReturn,
      });

      // 实时输出符合条件的策略
      if (winRate >= MIN_WIN_RATE && totalTrades >= MIN_TRADES) {
        console.log(`\n✅ ${strategy} [${direction}]`);
        console.log(`   胜率: ${(winRate * 100).toFixed(2)}% | 交易: ${totalTrades} | 平均收益: ${(avgReturn * 100).toFixed(3)}%`);
      }
    }
  }
  console.log('\n');

  // 筛选和排序
  const qualified = allResults
    .filter(r => r.winRate >= MIN_WIN_RATE && r.trades >= MIN_TRADES)
    .sort((a, b) => b.winRate - a.winRate);

  console.log('\n═══════════════════════════════════════════════════════════');
  console.log(`  📈 符合条件的策略: ${qualified.length} 个`);
  console.log('═══════════════════════════════════════════════════════════\n');

  if (qualified.length === 0) {
    console.log('没有找到符合条件的策略，降低标准再试...\n');
    
    // 显示最佳结果
    const top10 = allResults
      .filter(r => r.trades >= 500)
      .sort((a, b) => b.winRate - a.winRate)
      .slice(0, 10);

    console.log('🏆 Top 10 策略 (放宽条件):\n');
    top10.forEach((r, i) => {
      console.log(`${i + 1}. ${r.strategy} [${r.direction}]`);
      console.log(`   胜率: ${(r.winRate * 100).toFixed(2)}% | 交易: ${r.trades} | 平均收益: ${(r.avgReturn * 100).toFixed(3)}%\n`);
    });
  } else {
    console.log('🏆 完整列表:\n');
    qualified.forEach((r, i) => {
      console.log(`${i + 1}. ${r.strategy} [${r.direction}]`);
      console.log(`   胜率: ${(r.winRate * 100).toFixed(2)}% | 交易: ${r.trades} | 平均收益: ${(r.avgReturn * 100).toFixed(3)}%\n`);
    });
  }

  // 保存结果
  const outputPath = './data/tardis-mining-results.json';
  const fs = await import('fs');
  fs.writeFileSync(outputPath, JSON.stringify({
    timestamp: new Date().toISOString(),
    criteria: { minWinRate: MIN_WIN_RATE, minTrades: MIN_TRADES },
    dataRange: { oldest: range.oldest, newest: range.newest, count: range.count },
    qualified: qualified.length,
    results: allResults.sort((a, b) => b.winRate - a.winRate),
  }, null, 2));
  
  console.log(`\n💾 结果已保存到: ${outputPath}`);
}

main().catch(console.error);
