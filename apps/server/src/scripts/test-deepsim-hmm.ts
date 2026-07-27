/**
 * 测试DeepSimService使用HMM行情的功能
 */

import { deepSimService } from '../services/DeepSimService.js';
import { log } from '../utils/logger.js';

async function testDeepSimWithHMM() {
  log.info('========== 测试 DeepSim HMM 行情集成 ==========');

  try {
    // 1. 测试一个简单的策略
    const strategy = {
      composition: 'RSI超卖 + BB下轨突破 → 做多',
      params: {
        rsi_oversold: 30,
        bb_period: 20,
      },
      factorCount: 2,
    };

    // 2. 设置测试日期范围
    // 使用最近的数据范围 (2天)
    const endDate = new Date();
    endDate.setHours(0, 0, 0, 0);
    const startDate = new Date(endDate);
    startDate.setDate(startDate.getDate() - 2);

    const request = {
      symbol: 'BTCUSDT',
      startDate: startDate.toISOString().split('T')[0],
      endDate: endDate.toISOString().split('T')[0],
      strategy,
      holdBars: 10,
    };

    log.info(`运行深度模拟: ${request.startDate} ~ ${request.endDate}`);
    
    // 3. 运行深度模拟
    const result = await deepSimService.run(request);

    // 4. 输出结果
    log.info(`策略: ${result.strategy}`);
    log.info(`总交易数: ${result.metrics.total}`);
    log.info(`胜率: ${result.metrics.winRate.toFixed(2)}%`);
    log.info(`盈亏: ${result.metrics.pnl.toFixed(2)}`);

    // 5. 检查行情数据
    if (result.trades.length > 0) {
      log.info('\n最近5笔交易的行情:');
      const recentTrades = result.trades.slice(-5);
      for (const trade of recentTrades) {
        log.info(`  时间: ${new Date(trade.entryTime).toISOString()}, 行情: ${trade.indicators.regime}, 方向: ${trade.direction}, 结果: ${trade.result}`);
      }

      // 统计各种行情出现的频率
      const regimeCount: Record<string, number> = {};
      for (const trade of result.trades) {
        const regime = trade.indicators.regime;
        regimeCount[regime] = (regimeCount[regime] || 0) + 1;
      }
      
      log.info('\n行情分布:');
      for (const [regime, count] of Object.entries(regimeCount)) {
        const percent = ((count / result.trades.length) * 100).toFixed(1);
        log.info(`  ${regime}: ${count} (${percent}%)`);
      }
    }

    // 6. 测试失败特征分析
    if (result.trades.length > 10) {
      log.info('\n分析失败特征...');
      const lossPattern = await deepSimService.analyzeLossPattern(result.trades, strategy.composition);
      
      log.info(`胜败比: ${lossPattern.winCount}胜 ${lossPattern.lossCount}负`);
      
      if (lossPattern.loss.avgRsi && lossPattern.win.avgRsi) {
        log.info(`失败交易平均RSI: ${lossPattern.loss.avgRsi.toFixed(2)}`);
        log.info(`成功交易平均RSI: ${lossPattern.win.avgRsi.toFixed(2)}`);
      }
      
      if (lossPattern.description) {
        log.info(`分析总结: ${lossPattern.description}`);
      }
    }

    log.info('\n========== 测试完成 ==========');
  } catch (error) {
    log.error('测试失败:', error);
    process.exit(1);
  }

  process.exit(0);
}

// 运行测试
testDeepSimWithHMM();