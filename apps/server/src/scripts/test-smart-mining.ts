/**
 * 测试智能因子组合挖掘
 * 使用 v5.0 的 FactorCombinator 进行因子组合生成
 */

import { gridBacktestService } from '../services/GridBacktestService.js';
import { generateCombinations, FACTOR_META } from '../services/FactorCombinator.js';

async function main() {
  console.log('========================================');
  console.log('智能因子组合挖掘测试 v5.0');
  console.log('========================================\n');

  // 显示因子统计
  const factorCount = Object.keys(FACTOR_META).length;
  console.log(`因子总数: ${factorCount}`);
  
  // 显示各层级组合数
  for (let level = 1; level <= 3; level++) {
    const combos = generateCombinations(level);
    const byLevel: Record<number, number> = {};
    combos.forEach(c => { byLevel[c.level] = (byLevel[c.level] || 0) + 1; });
    console.log(`Level ${level}: ${combos.length} 组合 - ${JSON.stringify(byLevel)}`);
  }
  console.log();

  // 挖掘配置
  const endDate = new Date();
  const startDate = new Date(endDate.getTime() - 3 * 24 * 60 * 60 * 1000); // 3天前
  
  const startDateStr = startDate.toISOString().split('T')[0];
  const endDateStr = endDate.toISOString().split('T')[0];

  console.log(`挖掘时间范围: ${startDateStr} ~ ${endDateStr}`);
  console.log(`目标胜率: >= 80%`);
  console.log(`最小信号数: >= 10`);
  console.log(`最大因子层级: 3`);
  console.log();

  console.log('开始挖掘...\n');
  const startTime = Date.now();

  try {
    const results = await gridBacktestService.mine({
      symbol: 'BTC-USDT-SWAP',
      days: 3,
      startDate: startDateStr,
      endDate: endDateStr,
      factors: [
        // 震荡器类
        { id: 'RSI_OVERBOUGHT', params: { start: 70, end: 80, step: 5 } },
        { id: 'RSI_OVERSOLD', params: { start: 20, end: 30, step: 5 } },
        { id: 'CCI_OVERBOUGHT', params: { start: 100, end: 150, step: 25 } },
        { id: 'CCI_OVERSOLD', params: { start: -150, end: -100, step: 25 } },
        { id: 'WILLR_OVERBOUGHT', params: { start: -20, end: -10, step: 5 } },
        { id: 'WILLR_OVERSOLD', params: { start: -90, end: -80, step: 5 } },
        { id: 'STOCH_OVERBOUGHT', params: { start: 80, end: 90, step: 5 } },
        { id: 'STOCH_OVERSOLD', params: { start: 10, end: 20, step: 5 } },
        // 价格位置类
        { id: 'BB_UPPER', params: { start: 0, end: 0, step: 1 } },
        { id: 'BB_LOWER', params: { start: 0, end: 0, step: 1 } },
        // 动量类
        { id: 'MOM_PUMP', params: { start: 0.3, end: 0.7, step: 0.2 } },
        { id: 'MOM_DUMP', params: { start: 0.3, end: 0.7, step: 0.2 } },
        // 形态类
        { id: 'PIN_LONG', params: { start: 2, end: 3, step: 0.5 } },
        { id: 'PIN_SHORT', params: { start: 2, end: 3, step: 0.5 } },
        { id: 'ENGULF_BULL', params: { start: 0, end: 0, step: 1 } },
        { id: 'ENGULF_BEAR', params: { start: 0, end: 0, step: 1 } },
        // 背离类
        { id: 'RSI_BULL_DIV', params: { start: 0, end: 0, step: 1 } },
        { id: 'RSI_BEAR_DIV', params: { start: 0, end: 0, step: 1 } },
        // 过滤因子
        { id: 'VOL_SPIKE', params: { start: 1.5, end: 2.5, step: 0.5 } },
        { id: 'VOL_SHRINK', params: { start: 0.3, end: 0.5, step: 0.1 } },
        { id: 'ATR_HIGH', params: { start: 1.2, end: 1.8, step: 0.3 } },
        { id: 'BB_SQUEEZE', params: { start: 1.5, end: 2.5, step: 0.5 } },
      ],
      target: {
        minWinRate: 80,
        minSignals: 10,
      },
      maxFactorLevel: 3,  // 最多3因子组合
    });

    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`挖掘完成，耗时 ${duration}s\n`);

    // 显示结果
    console.log('========================================');
    console.log(`发现 ${results.length} 个高胜率策略 (>= 80%)`);
    console.log('========================================\n');

    if (results.length === 0) {
      console.log('未发现符合条件的策略。尝试降低胜率要求或增加时间范围。');
      return;
    }

    // 按因子数量分组统计
    const byFactorCount: Record<number, number> = {};
    results.forEach(r => {
      byFactorCount[r.factorCount] = (byFactorCount[r.factorCount] || 0) + 1;
    });
    console.log('按因子数量统计:');
    for (const [count, num] of Object.entries(byFactorCount)) {
      console.log(`  ${count}因子: ${num} 个策略`);
    }
    console.log();

    // 显示 Top 20 策略
    console.log('Top 20 策略:');
    console.log('-'.repeat(100));
    
    const top20 = results.slice(0, 20);
    for (let i = 0; i < top20.length; i++) {
      const r = top20[i];
      const direction = r.structuredFactors?.[0]?.id?.includes('OVERSOLD') || 
                       r.structuredFactors?.[0]?.id?.includes('BULL') ||
                       r.structuredFactors?.[0]?.id?.includes('LONG') ||
                       r.structuredFactors?.[0]?.id?.includes('LOWER') ? 'CALL' : 'PUT';
      
      console.log(`\n#${i + 1}. ${r.composition}`);
      console.log(`   胜率: ${r.metrics.winRate.toFixed(1)}% | 信号数: ${r.metrics.signals} | PnL: ${r.metrics.pnl.toFixed(1)} | 方向: ${direction}`);
      console.log(`   因子数: ${r.factorCount} | 行情: ${r.regime || '-'} | 时段: ${r.session || '-'}`);
      
      if (r.structuredFactors && r.structuredFactors.length > 0) {
        const factorStr = r.structuredFactors.map(sf => `${sf.id}(${sf.value})`).join(' + ');
        console.log(`   结构化因子: ${factorStr}`);
      }
    }

    console.log('\n' + '-'.repeat(100));
    console.log('测试完成！');

  } catch (error: any) {
    console.error('挖掘失败:', error.message);
    console.error(error.stack);
  }
}

main();
