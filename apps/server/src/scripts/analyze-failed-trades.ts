/**
 * 分析失败交易的K线数据和因子
 */
import Database from 'better-sqlite3';
import { RSI, BollingerBands, EMA, SMA, ADX, Stochastic, WilliamsR, CCI, ATR, MACD } from 'technicalindicators';

const DB_PATH = '/Users/hezonglin/SynologyDrive/new guess/cryptopulse/apps/server/data/klines/klines.db';

// 失败的交易列表
const failedTrades = [
  { id: '#63', time: '01/18 10:18:01', dir: 'CALL', price: 95038.00, exitPrice: 94976.30 },
  { id: '#62', time: '01/18 10:02:15', dir: 'CALL', price: 94972.80, exitPrice: 94968.10 },
  { id: '#61', time: '01/18 09:32:57', dir: 'CALL', price: 95006.50, exitPrice: 94970.00 },
  { id: '#58', time: '01/18 05:15:08', dir: 'PUT', price: 95306.20, exitPrice: 95327.10 },
  { id: '#57', time: '01/18 03:58:41', dir: 'PUT', price: 95256.10, exitPrice: 95256.20 },
  { id: '#56', time: '01/18 03:27:01', dir: 'PUT', price: 95288.80, exitPrice: 95328.20 },
  { id: '#51', time: '01/18 00:22:41', dir: 'PUT', price: 95348.70, exitPrice: 95362.90 },
  { id: '#50', time: '01/17 22:52:01', dir: 'PUT', price: 95361.90, exitPrice: 95424.00 },
];

// 成功的交易列表 (用于对比)
const winTrades = [
  { id: '#64', time: '01/18 10:57:49', dir: 'CALL', price: 94976.50, exitPrice: 94999.90 },
  { id: '#60', time: '01/18 08:21:55', dir: 'CALL', price: 95150.50, exitPrice: 95159.90 },
  { id: '#59', time: '01/18 08:11:12', dir: 'CALL', price: 95180.00, exitPrice: 95182.30 },
  { id: '#55', time: '01/18 03:12:45', dir: 'PUT', price: 95349.60, exitPrice: 95291.90 },
  { id: '#54', time: '01/18 03:02:45', dir: 'PUT', price: 95354.00, exitPrice: 95349.60 },
  { id: '#53', time: '01/18 02:49:25', dir: 'PUT', price: 95382.00, exitPrice: 95376.10 },
  { id: '#52', time: '01/18 00:32:42', dir: 'PUT', price: 95362.90, exitPrice: 95356.50 },
];

function parseTime(timeStr: string): number {
  // 解析 "01/18 10:18:01" 格式
  const [datePart, timePart] = timeStr.split(' ');
  const [month, day] = datePart.split('/').map(Number);
  const [hour, min, sec] = timePart.split(':').map(Number);
  
  // 2026年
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
  
  return rows.reverse().map(row => ({
    time: row.time,
    open: row.open,
    high: row.high,
    low: row.low,
    close: row.close,
    volume: row.volume,
  }));
}

function calculateIndicators(klines: any[]) {
  if (klines.length < 50) return null;
  
  const closes = klines.map(k => k.close);
  const highs = klines.map(k => k.high);
  const lows = klines.map(k => k.low);
  const volumes = klines.map(k => k.volume);
  
  // RSI
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const rsi = rsiValues[rsiValues.length - 1];
  const rsiPrev = rsiValues[rsiValues.length - 2];
  const rsiChange = rsi - rsiPrev;
  
  // 布林带
  const bb = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbLast = bb[bb.length - 1];
  const bbMid = bbLast?.middle ?? closes[closes.length - 1];
  const bbUpper = bbLast?.upper ?? bbMid * 1.02;
  const bbLower = bbLast?.lower ?? bbMid * 0.98;
  const bbWidth = ((bbUpper - bbLower) / bbMid) * 100;
  const price = closes[closes.length - 1];
  const priceVsBBMid = ((price - bbMid) / bbMid) * 100;
  
  // ADX
  const adxResult = ADX.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const adx = adxResult[adxResult.length - 1]?.adx ?? 20;
  
  // Stochastic
  const stoch = Stochastic.calculate({ high: highs, low: lows, close: closes, period: 14, signalPeriod: 3 });
  const stochK = stoch[stoch.length - 1]?.k ?? 50;
  
  // Williams %R
  const willr = WilliamsR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const willrValue = willr[willr.length - 1] ?? -50;
  
  // CCI
  const cci = CCI.calculate({ high: highs, low: lows, close: closes, period: 20 });
  const cciValue = cci[cci.length - 1] ?? 0;
  
  // ATR
  const atr = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const atrValue = atr[atr.length - 1] ?? 0;
  const atrPercent = (atrValue / price) * 100;
  
  // MACD
  const macd = MACD.calculate({ values: closes, fastPeriod: 12, slowPeriod: 26, signalPeriod: 9, SimpleMAOscillator: false, SimpleMASignal: false });
  const macdLast = macd[macd.length - 1];
  const macdHist = macdLast?.histogram ?? 0;
  
  // 动量
  const mom5 = ((closes[closes.length - 1] - closes[closes.length - 6]) / closes[closes.length - 6]) * 100;
  const mom10 = ((closes[closes.length - 1] - closes[closes.length - 11]) / closes[closes.length - 11]) * 100;
  
  // EMA
  const ema20 = EMA.calculate({ values: closes, period: 20 });
  const emaValue = ema20[ema20.length - 1];
  const vsEma = ((price - emaValue) / emaValue) * 100;
  
  // 成交量比
  const volSma = SMA.calculate({ values: volumes, period: 20 });
  const volRatio = volumes[volumes.length - 1] / (volSma[volSma.length - 1] || 1);
  
  // 1小时高低点
  const last60 = klines.slice(-60);
  const high1h = Math.max(...last60.map(k => k.high));
  const low1h = Math.min(...last60.map(k => k.low));
  const distHigh = ((high1h - price) / price) * 100;
  const distLow = ((price - low1h) / price) * 100;
  
  // 日内高低点 (假设已有当天数据)
  const dayHigh = Math.max(...klines.slice(-480).map(k => k.high)); // 8小时
  const dayLow = Math.min(...klines.slice(-480).map(k => k.low));
  const nearDayHigh = ((dayHigh - price) / price) * 100;
  const nearDayLow = ((price - dayLow) / price) * 100;
  
  // K线形态
  const lastCandle = klines[klines.length - 1];
  const candleRange = lastCandle.high - lastCandle.low;
  const body = Math.abs(lastCandle.close - lastCandle.open);
  const upperWick = lastCandle.high - Math.max(lastCandle.open, lastCandle.close);
  const lowerWick = Math.min(lastCandle.open, lastCandle.close) - lastCandle.low;
  const bodyRatio = candleRange > 0 ? (body / candleRange) * 100 : 50;
  const upperWickRatio = candleRange > 0 ? (upperWick / candleRange) * 100 : 0;
  const lowerWickRatio = candleRange > 0 ? (lowerWick / candleRange) * 100 : 0;
  
  return {
    price,
    rsi: +rsi.toFixed(1),
    rsiChange: +rsiChange.toFixed(1),
    bbMid: +bbMid.toFixed(2),
    bbUpper: +bbUpper.toFixed(2),
    bbLower: +bbLower.toFixed(2),
    bbWidth: +bbWidth.toFixed(2),
    priceVsBBMid: +priceVsBBMid.toFixed(2),
    adx: +adx.toFixed(1),
    stochK: +stochK.toFixed(1),
    willr: +willrValue.toFixed(1),
    cci: +cciValue.toFixed(1),
    atrPercent: +atrPercent.toFixed(3),
    macdHist: +macdHist.toFixed(2),
    mom5: +mom5.toFixed(3),
    mom10: +mom10.toFixed(3),
    vsEma: +vsEma.toFixed(3),
    volRatio: +volRatio.toFixed(2),
    distHigh: +distHigh.toFixed(3),
    distLow: +distLow.toFixed(3),
    nearDayHigh: +nearDayHigh.toFixed(3),
    nearDayLow: +nearDayLow.toFixed(3),
    bodyRatio: +bodyRatio.toFixed(1),
    upperWick: +upperWickRatio.toFixed(1),
    lowerWick: +lowerWickRatio.toFixed(1),
  };
}

async function main() {
  const db = new Database(DB_PATH, { readonly: true });
  
  console.log('='.repeat(120));
  console.log('失败交易分析');
  console.log('='.repeat(120));
  
  for (const trade of failedTrades) {
    const timestamp = parseTime(trade.time);
    const klines = getKlinesBefore(db, 'BTCUSDT', timestamp, 100);
    
    if (klines.length < 50) {
      console.log(`\n${trade.id} ${trade.time} - 数据不足`);
      continue;
    }
    
    const ind = calculateIndicators(klines);
    if (!ind) continue;
    
    const pnl = trade.dir === 'CALL' 
      ? ((trade.exitPrice - trade.price) / trade.price * 100).toFixed(3)
      : ((trade.price - trade.exitPrice) / trade.price * 100).toFixed(3);
    
    console.log(`\n${trade.id} | ${trade.time} | ${trade.dir} | 入场:${trade.price} 出场:${trade.exitPrice} | PnL: ${pnl}%`);
    console.log('-'.repeat(120));
    console.log(`RSI: ${ind.rsi} (Δ${ind.rsiChange > 0 ? '+' : ''}${ind.rsiChange}) | ADX: ${ind.adx} | StochK: ${ind.stochK} | W%R: ${ind.willr} | CCI: ${ind.cci}`);
    console.log(`BB宽: ${ind.bbWidth}% | 距中轨: ${ind.priceVsBBMid}% | Mom5: ${ind.mom5}% | Mom10: ${ind.mom10}%`);
    console.log(`距日低: ${ind.nearDayLow}% | 距日高: ${ind.nearDayHigh}% | 距1h低: ${ind.distLow}% | 距1h高: ${ind.distHigh}%`);
    console.log(`K线: 上影${ind.upperWick}% 下影${ind.lowerWick}% 实体${ind.bodyRatio}% | 量比: ${ind.volRatio}`);
    
    // 分析问题
    const issues: string[] = [];
    if (trade.dir === 'CALL') {
      // 做多策略的问题
      if (ind.rsiChange < 0) issues.push(`RSI下降(${ind.rsiChange})`);
      if (ind.mom5 < -0.1) issues.push(`Mom5负(${ind.mom5}%)`);
      if (ind.stochK > 80) issues.push(`StochK超买(${ind.stochK})`);
      if (ind.willr > -20) issues.push(`W%R超买(${ind.willr})`);
      if (ind.nearDayLow > 0.5) issues.push(`距日低远(${ind.nearDayLow}%)`);
      if (ind.priceVsBBMid > 0.5) issues.push(`价格偏高(距中轨${ind.priceVsBBMid}%)`);
      if (ind.upperWick > 30) issues.push(`上影线长(${ind.upperWick}%)`);
    } else {
      // 做空策略的问题
      if (ind.rsiChange > 0) issues.push(`RSI上升(${ind.rsiChange})`);
      if (ind.mom5 > 0.1) issues.push(`Mom5正(${ind.mom5}%)`);
      if (ind.stochK < 20) issues.push(`StochK超卖(${ind.stochK})`);
      if (ind.willr < -80) issues.push(`W%R超卖(${ind.willr})`);
      if (ind.nearDayHigh > 0.5) issues.push(`距日高远(${ind.nearDayHigh}%)`);
      if (ind.priceVsBBMid < -0.5) issues.push(`价格偏低(距中轨${ind.priceVsBBMid}%)`);
      if (ind.lowerWick > 30) issues.push(`下影线长(${ind.lowerWick}%)`);
      if (ind.adx < 20) issues.push(`ADX弱趋势(${ind.adx})`);
    }
    
    if (issues.length > 0) {
      console.log(`⚠️  潜在问题: ${issues.join(' | ')}`);
    } else {
      console.log(`✅ 指标看起来正常，可能是市场随机波动`);
    }
  }
  
  console.log('\n');
  console.log('='.repeat(120));
  console.log('成功交易对比');
  console.log('='.repeat(120));
  
  for (const trade of winTrades) {
    const timestamp = parseTime(trade.time);
    const klines = getKlinesBefore(db, 'BTCUSDT', timestamp, 100);
    
    if (klines.length < 50) {
      console.log(`\n${trade.id} ${trade.time} - 数据不足`);
      continue;
    }
    
    const ind = calculateIndicators(klines);
    if (!ind) continue;
    
    const pnl = trade.dir === 'CALL' 
      ? ((trade.exitPrice - trade.price) / trade.price * 100).toFixed(3)
      : ((trade.price - trade.exitPrice) / trade.price * 100).toFixed(3);
    
    console.log(`\n${trade.id} | ${trade.time} | ${trade.dir} | 入场:${trade.price} 出场:${trade.exitPrice} | PnL: ${pnl}%`);
    console.log('-'.repeat(120));
    console.log(`RSI: ${ind.rsi} (Δ${ind.rsiChange > 0 ? '+' : ''}${ind.rsiChange}) | ADX: ${ind.adx} | StochK: ${ind.stochK} | W%R: ${ind.willr} | CCI: ${ind.cci}`);
    console.log(`BB宽: ${ind.bbWidth}% | 距中轨: ${ind.priceVsBBMid}% | Mom5: ${ind.mom5}% | Mom10: ${ind.mom10}%`);
    console.log(`距日低: ${ind.nearDayLow}% | 距日高: ${ind.nearDayHigh}% | 距1h低: ${ind.distLow}% | 距1h高: ${ind.distHigh}%`);
    console.log(`K线: 上影${ind.upperWick}% 下影${ind.lowerWick}% 实体${ind.bodyRatio}%`);
  }
  
  db.close();
}

main().catch(console.error);
