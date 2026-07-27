/**
 * 测试 TardisRealtimeService
 * 
 * 运行: npx tsx src/scripts/test-tardis-realtime.ts
 */

import { tardisRealtimeService } from '../services/TardisRealtimeService.js';
import type { FlowBar } from '../services/TardisDataService.js';

// 统计
let barCount = 0;
const startTime = Date.now();

// 监听 flowBar 事件
tardisRealtimeService.on('flowBar', (symbol: string, bar: FlowBar) => {
  barCount++;
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  
  console.log(`\n[${elapsed}s] 📊 FlowBar #${barCount}`);
  console.log(`  Symbol: ${symbol}`);
  console.log(`  Time: ${new Date(bar.time * 1000).toISOString()}`);
  console.log(`  Close: $${bar.close.toFixed(2)}`);
  console.log(`  Volume: ${bar.volume.toFixed(4)}`);
  console.log(`  CVD: ${bar.cvd >= 0 ? '+' : ''}${bar.cvd.toFixed(4)}`);
  console.log(`  Taker Buy Ratio: ${(bar.taker_buy_ratio * 100).toFixed(1)}%`);
  console.log(`  OBI: ${bar.obi.toFixed(4)}`);
  console.log(`  Trades: ${bar.trade_count}`);
  if (bar.funding_rate) {
    console.log(`  Funding: ${(bar.funding_rate * 100).toFixed(4)}%`);
  }
  if (bar.open_interest) {
    console.log(`  OI: ${bar.open_interest.toFixed(2)}`);
  }
});

// 启动
async function main() {
  console.log('='.repeat(60));
  console.log('🧪 Testing TardisRealtimeService');
  console.log('='.repeat(60));
  console.log('');
  console.log('Exchange: binance-futures');
  console.log('Symbol: BTCUSDT');
  console.log('Press Ctrl+C to stop');
  console.log('');

  await tardisRealtimeService.start({
    exchange: 'binance-futures',
    symbols: ['BTCUSDT'],
  });

  // 运行 5 分钟后自动停止
  setTimeout(() => {
    console.log('\n⏱️ 5 minutes elapsed, stopping...');
    tardisRealtimeService.stop();
    
    console.log('\n' + '='.repeat(60));
    console.log('📈 Summary');
    console.log('='.repeat(60));
    console.log(`Total bars received: ${barCount}`);
    console.log(`Duration: ${((Date.now() - startTime) / 1000 / 60).toFixed(1)} minutes`);
    
    process.exit(0);
  }, 5 * 60 * 1000);
}

// 处理退出
process.on('SIGINT', () => {
  console.log('\n\n🛑 Interrupted');
  tardisRealtimeService.stop();
  
  console.log('\n' + '='.repeat(60));
  console.log('📈 Summary');
  console.log('='.repeat(60));
  console.log(`Total bars received: ${barCount}`);
  console.log(`Duration: ${((Date.now() - startTime) / 1000).toFixed(1)} seconds`);
  
  process.exit(0);
});

main().catch(error => {
  console.error('Fatal error:', error);
  process.exit(1);
});
