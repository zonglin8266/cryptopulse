/**
 * 测试 TardisDataService
 * 
 * 用法: npx tsx src/scripts/test-tardis-data.ts
 */

import { tardisDataService } from '../services/TardisDataService.js';

async function main() {
  console.log('🚀 测试 TardisDataService\n');
  
  // 初始化
  await tardisDataService.init({
    parquetPath: '/Users/hezonglin/Downloads/tardis_flow_1m_btcusdt_ba.parquet',
  });
  
  // 获取统计
  const stats = await tardisDataService.getStats();
  console.log('\n📊 数据统计:');
  console.log(`  记录数: ${stats.totalRecords.toLocaleString()}`);
  console.log(`  文件大小: ${stats.dbSizeMB.toFixed(2)} MB`);
  console.log(`  时间范围: ${stats.symbols[0].oldest} ~ ${stats.symbols[0].newest}`);
  
  // 测试 1: 获取 K 线 (兼容接口)
  console.log('\n\n📈 测试 1: K线数据 (最近 5 条)');
  const klines = tardisDataService.getLatestKlines('BTCUSDT', 5);
  console.table(klines.map(k => ({
    time: new Date(k.time * 1000).toISOString(),
    close: k.close,
    volume: k.volume.toFixed(2),
  })));
  
  // 测试 2: 获取 Flow Bars (完整数据)
  console.log('\n\n🌊 测试 2: Flow Bars (2025-01-15 的前 5 条)');
  const startTime = new Date('2025-01-15T00:00:00Z').getTime() / 1000;
  const endTime = new Date('2025-01-15T00:05:00Z').getTime() / 1000;
  const flowBars = tardisDataService.getFlowBars(startTime, endTime);
  
  console.table(flowBars.slice(0, 5).map(f => ({
    time: new Date(f.time * 1000).toISOString().slice(11, 19),
    close: f.close.toFixed(2),
    cvd: f.cvd.toFixed(2),
    obi: f.obi.toFixed(4),
    funding: (f.funding_rate * 100).toFixed(4) + '%',
    oi: (f.open_interest / 1000000).toFixed(2) + 'M',
  })));
  
  // 测试 3: 获取 Flow 因子 (核心能力)
  console.log('\n\n🎯 测试 3: Flow 因子 (2025-01-15 00:00 ~ 01:00)');
  const factorStart = new Date('2025-01-15T00:00:00Z').getTime() / 1000;
  const factorEnd = new Date('2025-01-15T01:00:00Z').getTime() / 1000;
  
  const startMs = Date.now();
  const factors = tardisDataService.getFlowFactors(factorStart, factorEnd);
  const queryTime = Date.now() - startMs;
  
  console.log(`  查询耗时: ${queryTime}ms (${factors.length} 条记录)`);
  console.log('\n  因子示例 (最后 5 条):');
  console.table(factors.slice(-5).map(f => ({
    time: new Date(f.time * 1000).toISOString().slice(11, 19),
    price: f.price.toFixed(2),
    cvd_20: f.cvd_20.toFixed(2),
    obi_5: f.obi_5.toFixed(4),
    vol_ratio: f.vol_ratio.toFixed(2),
    bb_pos: f.bb_position.toFixed(2),
    funding: (f.funding_rate * 100).toFixed(4) + '%',
    cvd_div: f.cvd_divergence ? '⚠️' : '',
    liq_spike: f.liq_spike ? '🔥' : '',
  })));
  
  // 测试 4: 聚合到 1H
  console.log('\n\n📊 测试 4: 1H 聚合 (2025-01-15)');
  const aggStart = new Date('2025-01-15T00:00:00Z').getTime() / 1000;
  const aggEnd = new Date('2025-01-15T23:59:59Z').getTime() / 1000;
  const hourlyBars = tardisDataService.getAggregatedBars(aggStart, aggEnd, 60);
  
  console.table(hourlyBars.slice(0, 5).map((b: any) => ({
    time: new Date(b.bucket_time * 1000).toISOString().slice(11, 16),
    open: b.open?.toFixed(2),
    high: b.high?.toFixed(2),
    low: b.low?.toFixed(2),
    close: b.close?.toFixed(2),
    cvd: b.cvd?.toFixed(2),
    liq: b.liq_count,
  })));
  
  console.log('\n✅ 测试完成!');
  
  // 因子统计
  console.log('\n\n📈 因子分布统计 (2025-01-15):');
  const allFactors = tardisDataService.getFlowFactors(aggStart, aggEnd);
  
  const cvdDivergenceCount = allFactors.filter(f => f.cvd_divergence).length;
  const liqSpikeCount = allFactors.filter(f => f.liq_spike).length;
  const fundingPremiumCount = allFactors.filter(f => f.funding_premium).length;
  const oiDivergenceCount = allFactors.filter(f => f.oi_divergence).length;
  
  console.log(`  CVD 背离信号: ${cvdDivergenceCount} 次 (${(cvdDivergenceCount / allFactors.length * 100).toFixed(1)}%)`);
  console.log(`  清算脉冲: ${liqSpikeCount} 次`);
  console.log(`  资金费率异常: ${fundingPremiumCount} 次`);
  console.log(`  OI 背离信号: ${oiDivergenceCount} 次`);
  
  tardisDataService.close();
}

main().catch(console.error);
