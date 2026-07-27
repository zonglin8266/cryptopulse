/**
 * 测试 DeepSim 策略是否能被实时信号系统匹配
 */

import { strategyEngine, type Candle } from '../services/StrategyEngine.js';
import { btcFactorStrategyManager } from '../config/strategies.js';

// 生成模拟 K线数据
function generateMockCandles(count: number): Candle[] {
  const candles: Candle[] = [];
  let price = 95000;
  const now = Date.now();
  
  for (let i = 0; i < count; i++) {
    const change = (Math.random() - 0.5) * 200;
    const open = price;
    const close = price + change;
    const high = Math.max(open, close) + Math.random() * 100;
    const low = Math.min(open, close) - Math.random() * 100;
    const volume = 100 + Math.random() * 500;
    
    candles.push({
      time: now - (count - i) * 60000,
      open,
      high,
      low,
      close,
      volume,
    });
    
    price = close;
  }
  
  return candles;
}

// 生成特定场景的 K线 (触发特定策略)
function generateScenarioCandles(scenario: string): Candle[] {
  const candles = generateMockCandles(200);
  const lastIdx = candles.length - 1;
  
  switch (scenario) {
    case '下插针': {
      // 下影线很长
      const c = candles[lastIdx];
      c.low = c.close - 500;
      c.open = c.close - 50;
      break;
    }
    case '接近日低': {
      // 设置价格接近日低
      const dayLow = Math.min(...candles.slice(-1440).map(c => c.low));
      candles[lastIdx].close = dayLow * 1.002;
      break;
    }
    case '连续阴线': {
      // 最后 4 根都是阴线
      for (let i = 0; i < 4; i++) {
        const c = candles[lastIdx - i];
        c.close = c.open - 50;
      }
      break;
    }
  }
  
  return candles;
}

async function test() {
  console.log('='.repeat(60));
  console.log('测试 DeepSim 策略实时匹配');
  console.log('='.repeat(60));

  // 1. 初始化策略管理器
  await btcFactorStrategyManager.initialize();
  
  // 2. 获取所有启用的策略
  const allStrategies = btcFactorStrategyManager.getEnabledStrategies();
  const factorStrategies = btcFactorStrategyManager.getEnabledFactorStrategies();
  
  console.log(`\n总启用策略: ${allStrategies.length}`);
  console.log(`有 factors 的策略: ${factorStrategies.length}`);
  
  // 3. 找出 DeepSim 策略 (没有 factors 的)
  const deepSimStrategies = allStrategies.filter((s: any) => {
    const factors = (s as any).factors;
    return !factors || (Array.isArray(factors) && factors.length === 0);
  });
  
  console.log(`DeepSim 策略: ${deepSimStrategies.length}`);
  
  if (deepSimStrategies.length === 0) {
    console.log('❌ 没有找到 DeepSim 策略');
    process.exit(1);
  }
  
  // 打印所有策略名称
  console.log('\n策略列表:');
  for (const s of deepSimStrategies) {
    console.log(`  - ${s.name} (${s.direction})`);
  }
  
  // 4. 使用模拟数据测试
  console.log('\n' + '='.repeat(60));
  console.log('测试策略解析');
  console.log('='.repeat(60));
  
  const candles = generateMockCandles(500);
  const ctx = strategyEngine.buildContext(candles);
  console.log(`\n模拟数据: ${candles.length} 根 K线`);
  console.log(`Context 指标: ${Object.keys(ctx.indicators).join(', ')}`);
  
  let successCount = 0;
  let failedStrategies: string[] = [];
  
  for (const strategy of deepSimStrategies) {
    const composition = strategy.name;
    
    try {
      // 解析策略
      const signalFn = strategyEngine.parseStrategy(composition, ctx);
      successCount++;
      
      // 测试执行 (不报错就算成功)
      const lastIdx = candles.length - 1;
      signalFn(lastIdx);
      
    } catch (e: any) {
      failedStrategies.push(`${composition}: ${e.message}`);
    }
  }
  
  console.log(`\n解析成功: ${successCount}/${deepSimStrategies.length}`);
  
  if (failedStrategies.length > 0) {
    console.log('\n失败的策略:');
    for (const f of failedStrategies) {
      console.log(`  ❌ ${f}`);
    }
  }
  
  // 5. 测试特定场景
  console.log('\n' + '='.repeat(60));
  console.log('测试特定场景触发');
  console.log('='.repeat(60));
  
  const scenarios = ['下插针', '接近日低', '连续阴线'];
  
  for (const scenario of scenarios) {
    console.log(`\n场景: ${scenario}`);
    const scenarioCandles = generateScenarioCandles(scenario);
    const scenarioCtx = strategyEngine.buildContext(scenarioCandles);
    const lastIdx = scenarioCandles.length - 1;
    
    let triggered = 0;
    for (const strategy of deepSimStrategies) {
      try {
        const signalFn = strategyEngine.parseStrategy(strategy.name, scenarioCtx);
        const result = signalFn(lastIdx);
        if (result !== 0) {
          console.log(`  ✅ 触发: ${strategy.name} -> ${result > 0 ? '做多' : '做空'}`);
          triggered++;
        }
      } catch {}
    }
    
    if (triggered === 0) {
      console.log(`  (未触发任何策略)`);
    }
  }
  
  console.log('\n' + '='.repeat(60));
  console.log('测试结果');
  console.log('='.repeat(60));
  
  if (successCount === deepSimStrategies.length) {
    console.log('✅ 所有策略解析成功！');
  } else {
    console.log(`⚠️ ${deepSimStrategies.length - successCount} 个策略解析失败`);
  }
  
  process.exit(successCount === deepSimStrategies.length ? 0 : 1);
}

test().catch(e => {
  console.error('测试失败:', e);
  process.exit(1);
});
