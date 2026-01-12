/**
 * 分析 90 天 ETH 行情分布
 * 检查行情判断逻辑是否合理
 */

import ccxt from 'ccxt';
import { BollingerBands, EMA, ATR } from 'technicalindicators';

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

// 获取历史数据
async function fetchData(symbol: string, days: number): Promise<Candle[]> {
  console.log(`📥 获取 ${symbol} 10m 历史数据 (${days} 天)...`);
  
  const exchange = new ccxt.binance({
    enableRateLimit: true,
    options: { defaultType: 'future' },
  });

  const allCandles: Candle[] = [];
  let since = Date.now() - (days + 2) * 24 * 60 * 60 * 1000;
  
  while (allCandles.length < (days + 2) * 24 * 12) {
    const ohlcv = await exchange.fetchOHLCV(`${symbol}/USDT`, '5m', since, 1500);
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
  
  // 聚合为 10m
  const aggregated: Candle[] = [];
  for (let i = 0; i < allCandles.length - 1; i += 2) {
    const c1 = allCandles[i];
    const c2 = allCandles[i + 1];
    if (!c2) break;
    aggregated.push({
      time: c1.time,
      open: c1.open,
      high: Math.max(c1.high, c2.high),
      low: Math.min(c1.low, c2.low),
      close: c2.close,
      volume: c1.volume + c2.volume,
    });
  }
  
  console.log(`✅ 获取 ${aggregated.length} 根 10m K线\n`);
  return aggregated;
}

async function main() {
  const candles = await fetchData('ETH', 90);
  
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
  const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbOffset = closes.length - bbValues.length;
  
  const ema20Values = EMA.calculate({ values: closes, period: 20 });
  const ema20Offset = closes.length - ema20Values.length;
  
  const ema50Values = EMA.calculate({ values: closes, period: 50 });
  const ema50Offset = closes.length - ema50Values.length;
  
  const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const atrOffset = closes.length - atrValues.length;
  
  // 统计 BB 宽度分布
  const bbWidths: number[] = [];
  for (let i = 0; i < bbValues.length; i++) {
    const bb = bbValues[i];
    const width = ((bb.upper - bb.lower) / bb.middle) * 100;
    bbWidths.push(width);
  }
  
  bbWidths.sort((a, b) => a - b);
  
  console.log('═'.repeat(60));
  console.log('  BB 宽度分布分析');
  console.log('═'.repeat(60));
  console.log(`最小值: ${bbWidths[0].toFixed(2)}%`);
  console.log(`25%分位: ${bbWidths[Math.floor(bbWidths.length * 0.25)].toFixed(2)}%`);
  console.log(`50%分位(中位数): ${bbWidths[Math.floor(bbWidths.length * 0.5)].toFixed(2)}%`);
  console.log(`75%分位: ${bbWidths[Math.floor(bbWidths.length * 0.75)].toFixed(2)}%`);
  console.log(`90%分位: ${bbWidths[Math.floor(bbWidths.length * 0.9)].toFixed(2)}%`);
  console.log(`最大值: ${bbWidths[bbWidths.length - 1].toFixed(2)}%`);
  
  // 统计各阈值下的比例
  console.log('\n各阈值下 "VOLATILE" 的比例:');
  for (const threshold of [2, 2.5, 3, 3.5, 4, 4.5, 5]) {
    const count = bbWidths.filter(w => w > threshold).length;
    const pct = ((count / bbWidths.length) * 100).toFixed(1);
    console.log(`  BB宽度 > ${threshold}%: ${pct}% (${count}/${bbWidths.length})`);
  }
  
  // 计算当前行情判断结果
  console.log('\n═'.repeat(60));
  console.log('  当前行情判断结果 (旧逻辑)');
  console.log('═'.repeat(60));
  
  const avgAtr = atrValues.slice(-100).reduce((a, b) => a + b, 0) / 100;
  
  const regimeCounts = { BULLISH: 0, BEARISH: 0, SIDEWAYS: 0, VOLATILE: 0 };
  
  for (let i = 60; i < candles.length; i++) {
    const bbIdx = i - bbOffset;
    const bb = bbIdx >= 0 ? bbValues[bbIdx] : null;
    const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;
    
    const ema20Idx = i - ema20Offset;
    const ema20 = ema20Idx >= 0 ? ema20Values[ema20Idx] : candles[i].close;
    
    const ema50Idx = i - ema50Offset;
    const ema50 = ema50Idx >= 0 ? ema50Values[ema50Idx] : null;
    
    const atrIdx = i - atrOffset;
    const atr = atrIdx >= 0 ? atrValues[atrIdx] : 0;
    
    const price = candles[i].close;
    const price20 = candles[i - 20]?.close || price;
    const mom20 = ((price - price20) / price20) * 100;
    
    const emaUp = ema50 ? ema20 > ema50 : mom20 > 0;
    const emaDown = ema50 ? ema20 < ema50 : mom20 < 0;
    const isVolatile = atr > avgAtr * 1.5;
    const isWide = bbWidth > 3;  // 旧阈值
    const isNarrow = bbWidth < 1.5;
    const aboveEma = price > ema20;
    const belowEma = price < ema20;
    
    // 旧逻辑
    if (isVolatile || isWide) {
      regimeCounts.VOLATILE++;
    } else if (Math.abs(mom20) < 1 && isNarrow) {
      regimeCounts.SIDEWAYS++;
    } else if (emaUp && aboveEma && mom20 > 0.5) {
      regimeCounts.BULLISH++;
    } else if (emaDown && belowEma && mom20 < -0.5) {
      regimeCounts.BEARISH++;
    } else {
      regimeCounts.SIDEWAYS++;
    }
  }
  
  const total = Object.values(regimeCounts).reduce((a, b) => a + b, 0);
  console.log(`BULLISH: ${regimeCounts.BULLISH} (${((regimeCounts.BULLISH / total) * 100).toFixed(1)}%)`);
  console.log(`BEARISH: ${regimeCounts.BEARISH} (${((regimeCounts.BEARISH / total) * 100).toFixed(1)}%)`);
  console.log(`SIDEWAYS: ${regimeCounts.SIDEWAYS} (${((regimeCounts.SIDEWAYS / total) * 100).toFixed(1)}%)`);
  console.log(`VOLATILE: ${regimeCounts.VOLATILE} (${((regimeCounts.VOLATILE / total) * 100).toFixed(1)}%)`);
  
  // 新逻辑测试
  console.log('\n═'.repeat(60));
  console.log('  新行情判断结果 (调整后)');
  console.log('═'.repeat(60));
  
  const newRegimeCounts = { BULLISH: 0, BEARISH: 0, SIDEWAYS: 0, VOLATILE: 0 };
  
  for (let i = 60; i < candles.length; i++) {
    const bbIdx = i - bbOffset;
    const bb = bbIdx >= 0 ? bbValues[bbIdx] : null;
    const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;
    
    const ema20Idx = i - ema20Offset;
    const ema20 = ema20Idx >= 0 ? ema20Values[ema20Idx] : candles[i].close;
    
    const ema50Idx = i - ema50Offset;
    const ema50 = ema50Idx >= 0 ? ema50Values[ema50Idx] : null;
    
    const atrIdx = i - atrOffset;
    const atr = atrIdx >= 0 ? atrValues[atrIdx] : 0;
    
    const price = candles[i].close;
    const price20 = candles[i - 20]?.close || price;
    const mom20 = ((price - price20) / price20) * 100;
    
    const emaUp = ema50 ? ema20 > ema50 : mom20 > 0;
    const emaDown = ema50 ? ema20 < ema50 : mom20 < 0;
    const isVolatile = atr > avgAtr * 1.8;  // 提高 ATR 阈值
    const isWide = bbWidth > 5;  // 提高 BB 宽度阈值
    const isNarrow = bbWidth < 2.5;  // 提高窄幅阈值
    const aboveEma = price > ema20;
    const belowEma = price < ema20;
    
    // 新逻辑 - 优先判断趋势
    if (emaUp && aboveEma && mom20 > 1) {
      newRegimeCounts.BULLISH++;
    } else if (emaDown && belowEma && mom20 < -1) {
      newRegimeCounts.BEARISH++;
    } else if (isVolatile || isWide) {
      newRegimeCounts.VOLATILE++;
    } else if (Math.abs(mom20) < 2 && isNarrow) {
      newRegimeCounts.SIDEWAYS++;
    } else {
      newRegimeCounts.SIDEWAYS++;
    }
  }
  
  const newTotal = Object.values(newRegimeCounts).reduce((a, b) => a + b, 0);
  console.log(`BULLISH: ${newRegimeCounts.BULLISH} (${((newRegimeCounts.BULLISH / newTotal) * 100).toFixed(1)}%)`);
  console.log(`BEARISH: ${newRegimeCounts.BEARISH} (${((newRegimeCounts.BEARISH / newTotal) * 100).toFixed(1)}%)`);
  console.log(`SIDEWAYS: ${newRegimeCounts.SIDEWAYS} (${((newRegimeCounts.SIDEWAYS / newTotal) * 100).toFixed(1)}%)`);
  console.log(`VOLATILE: ${newRegimeCounts.VOLATILE} (${((newRegimeCounts.VOLATILE / newTotal) * 100).toFixed(1)}%)`);
}

main().catch(console.error);
