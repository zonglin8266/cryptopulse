/**
 * 验证失败交易是否真的符合策略条件
 */
import Database from 'better-sqlite3';
import { ADX } from 'technicalindicators';

const DB_PATH = '/Users/hezonglin/SynologyDrive/new guess/cryptopulse/apps/server/data/klines/klines.db';

// 策略定义
// CALL 策略: NEAR_LOW(0.4) + ADX_WEAK_TREND(25)
// - NEAR_LOW: 距日低 < 0.4% 做多
// - ADX_WEAK_TREND: ADX < 25 确认

// PUT 策略: 需要查找具体定义...

// 所有交易
const allTrades = [
  // 失败的
  { id: '#63', time: '01/18 10:18:01', dir: 'CALL', price: 95038.00, result: 'LOSS' },
  { id: '#62', time: '01/18 10:02:15', dir: 'CALL', price: 94972.80, result: 'LOSS' },
  { id: '#61', time: '01/18 09:32:57', dir: 'CALL', price: 95006.50, result: 'LOSS' },
  { id: '#58', time: '01/18 05:15:08', dir: 'PUT', price: 95306.20, result: 'LOSS' },
  { id: '#57', time: '01/18 03:58:41', dir: 'PUT', price: 95256.10, result: 'LOSS' },
  { id: '#56', time: '01/18 03:27:01', dir: 'PUT', price: 95288.80, result: 'LOSS' },
  { id: '#51', time: '01/18 00:22:41', dir: 'PUT', price: 95348.70, result: 'LOSS' },
  { id: '#50', time: '01/17 22:52:01', dir: 'PUT', price: 95361.90, result: 'LOSS' },
  // 成功的
  { id: '#64', time: '01/18 10:57:49', dir: 'CALL', price: 94976.50, result: 'WIN' },
  { id: '#60', time: '01/18 08:21:55', dir: 'CALL', price: 95150.50, result: 'WIN' },
  { id: '#59', time: '01/18 08:11:12', dir: 'CALL', price: 95180.00, result: 'WIN' },
  { id: '#55', time: '01/18 03:12:45', dir: 'PUT', price: 95349.60, result: 'WIN' },
  { id: '#54', time: '01/18 03:02:45', dir: 'PUT', price: 95354.00, result: 'WIN' },
  { id: '#53', time: '01/18 02:49:25', dir: 'PUT', price: 95382.00, result: 'WIN' },
  { id: '#52', time: '01/18 00:32:42', dir: 'PUT', price: 95362.90, result: 'WIN' },
];

function parseTime(timeStr: string): number {
  const [datePart, timePart] = timeStr.split(' ');
  const [month, day] = datePart.split('/').map(Number);
  const [hour, min, sec] = timePart.split(':').map(Number);
  const date = new Date(2026, month - 1, day, hour, min, sec);
  return Math.floor(date.getTime() / 1000);
}

function getKlinesBefore(db: Database.Database, symbol: string, endTimeSec: number, count: number) {
  const rows = db.prepare(`
    SELECT time, open, high, low, close, volume
    FROM klines_1m
    WHERE symbol = ? AND time < ?
    ORDER BY time DESC
    LIMIT ?
  `).all(symbol, endTimeSec, count) as any[];
  
  return rows.reverse();
}

function checkNearLow(klines: any[], threshold: number): { triggered: boolean; distLow: number; dayLow: number } {
  if (klines.length < 100) return { triggered: false, distLow: 999, dayLow: 0 };
  
  // 取最近 1440 根 (24小时) 或全部数据
  const lookback = Math.min(1440, klines.length - 1);
  const start = klines.length - 1 - lookback;
  
  const lows = klines.slice(start, klines.length - 1).map((k: any) => k.low);
  const dayLow = Math.min(...lows);
  const currentClose = klines[klines.length - 1].close;
  const distLow = ((currentClose - dayLow) / currentClose) * 100;
  
  return {
    triggered: distLow < threshold,
    distLow: +distLow.toFixed(3),
    dayLow,
  };
}

function checkNearHigh(klines: any[], threshold: number): { triggered: boolean; distHigh: number; dayHigh: number } {
  if (klines.length < 100) return { triggered: false, distHigh: 999, dayHigh: 0 };
  
  const lookback = Math.min(1440, klines.length - 1);
  const start = klines.length - 1 - lookback;
  
  const highs = klines.slice(start, klines.length - 1).map((k: any) => k.high);
  const dayHigh = Math.max(...highs);
  const currentClose = klines[klines.length - 1].close;
  const distHigh = ((dayHigh - currentClose) / currentClose) * 100;
  
  return {
    triggered: distHigh < threshold,
    distHigh: +distHigh.toFixed(3),
    dayHigh,
  };
}

function checkADXWeak(klines: any[], threshold: number): { triggered: boolean; adx: number } {
  if (klines.length < 50) return { triggered: false, adx: 0 };
  
  const highs = klines.map((k: any) => k.high);
  const lows = klines.map((k: any) => k.low);
  const closes = klines.map((k: any) => k.close);
  
  const adxResult = ADX.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const adx = adxResult[adxResult.length - 1]?.adx ?? 50;
  
  return {
    triggered: adx < threshold,
    adx: +adx.toFixed(1),
  };
}

// 计算不同回看周期的日低
function checkNearLowMultiple(klines: any[], threshold: number): { 
  full24h: { triggered: boolean; distLow: number; dayLow: number };
  recent1000: { triggered: boolean; distLow: number; dayLow: number };
} {
  const currentClose = klines[klines.length - 1].close;
  
  // 1. 完整 24 小时 (1440 根)
  const lookback24h = Math.min(1440, klines.length - 1);
  const start24h = klines.length - 1 - lookback24h;
  const lows24h = klines.slice(start24h, klines.length - 1).map((k: any) => k.low);
  const dayLow24h = Math.min(...lows24h);
  const distLow24h = ((currentClose - dayLow24h) / currentClose) * 100;
  
  // 2. 只用 1000 根 (实时 buffer 限制)
  const lookback1000 = Math.min(1000, klines.length - 1);
  const start1000 = klines.length - 1 - lookback1000;
  const lows1000 = klines.slice(start1000, klines.length - 1).map((k: any) => k.low);
  const dayLow1000 = Math.min(...lows1000);
  const distLow1000 = ((currentClose - dayLow1000) / currentClose) * 100;
  
  return {
    full24h: {
      triggered: distLow24h < threshold,
      distLow: +distLow24h.toFixed(3),
      dayLow: dayLow24h,
    },
    recent1000: {
      triggered: distLow1000 < threshold,
      distLow: +distLow1000.toFixed(3),
      dayLow: dayLow1000,
    },
  };
}

async function main() {
  const db = new Database(DB_PATH, { readonly: true });
  
  console.log('='.repeat(150));
  console.log('验证策略信号是否符合条件 + 对比 1000 根 vs 1440 根差异');
  console.log('='.repeat(150));
  console.log('\n🚨 关键问题: 实时 buffer 只有 1000 根 K 线，但 NEAR_LOW 因子需要 1440 根(24小时)来计算真正的日低！');
  console.log('\nCALL策略: NEAR_LOW(0.4) + ADX_WEAK_TREND(25)');
  console.log('- NEAR_LOW: 距日低 < 0.4% → 触发做多');
  console.log('- ADX_WEAK_TREND: ADX < 25 → 确认震荡市');
  console.log('='.repeat(150));
  
  // 分组
  const callTrades = allTrades.filter(t => t.dir === 'CALL');
  const putTrades = allTrades.filter(t => t.dir === 'PUT');
  
  console.log('\n### CALL 策略验证 - 对比 1000根 vs 1440根 ###');
  console.log('-'.repeat(170));
  console.log('交易    | 时间             | 结果  | 1000根距低 | 1000根触发? | 1440根距低 | 1440根触发? | ADX    | ADX_WEAK | 差异');
  console.log('-'.repeat(170));
  
  for (const trade of callTrades) {
    const timestamp = parseTime(trade.time);
    const klines = getKlinesBefore(db, 'BTCUSDT', timestamp, 1500);
    
    if (klines.length < 100) {
      console.log(`${trade.id.padEnd(7)} | ${trade.time} | ${trade.result.padEnd(5)} | 数据不足`);
      continue;
    }
    
    const nearLowMulti = checkNearLowMultiple(klines, 0.4);
    const adxWeak = checkADXWeak(klines, 25);
    
    const diff = (nearLowMulti.recent1000.distLow - nearLowMulti.full24h.distLow).toFixed(3);
    const triggered1000 = nearLowMulti.recent1000.triggered;
    const triggered24h = nearLowMulti.full24h.triggered;
    
    console.log(
      `${trade.id.padEnd(7)} | ${trade.time} | ${trade.result.padEnd(5)} | ` +
      `${nearLowMulti.recent1000.distLow.toString().padStart(9)}% | ${triggered1000 ? '✅ YES' : '❌ NO'.padEnd(11)} | ` +
      `${nearLowMulti.full24h.distLow.toString().padStart(9)}% | ${triggered24h ? '✅ YES' : '❌ NO'.padEnd(11)} | ` +
      `${adxWeak.adx.toString().padStart(5)} | ${adxWeak.triggered ? '✅ YES' : '❌ NO'.padEnd(8)} | ` +
      `${diff}%`
    );
  }
  
  console.log('\n### PUT 策略验证 ###');
  console.log('-'.repeat(130));
  console.log('交易    | 时间             | 结果  | 距日高%  | NEAR_HIGH(?) | ADX    | ADX_WEAK(?) | 备注');
  console.log('-'.repeat(130));
  
  for (const trade of putTrades) {
    const timestamp = parseTime(trade.time);
    const klines = getKlinesBefore(db, 'BTCUSDT', timestamp, 1500);
    
    if (klines.length < 100) {
      console.log(`${trade.id.padEnd(7)} | ${trade.time} | ${trade.result.padEnd(5)} | 数据不足`);
      continue;
    }
    
    const nearHigh = checkNearHigh(klines, 0.4);
    const nearLow = checkNearLow(klines, 0.4);
    const adxWeak = checkADXWeak(klines, 25);
    
    console.log(
      `${trade.id.padEnd(7)} | ${trade.time} | ${trade.result.padEnd(5)} | ` +
      `${nearHigh.distHigh.toString().padStart(7)}% | ${nearHigh.triggered ? '✅ NEAR_H' : '❌ NO   '.padEnd(12)} | ` +
      `${adxWeak.adx.toString().padStart(5)} | ${adxWeak.triggered ? '✅ YES' : '❌ NO '.padEnd(11)} | ` +
      `距日低: ${nearLow.distLow}%`
    );
  }
  
  db.close();
  
  console.log('\n');
  console.log('='.repeat(130));
  console.log('总结');
  console.log('='.repeat(130));
}

main().catch(console.error);
