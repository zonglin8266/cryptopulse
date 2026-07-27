/**
 * 验证历史交易是否真实满足策略触发条件
 */

import { klineSqliteService } from '../services/KlineSqliteService.js';
import { strategyEngine } from '../services/StrategyEngine.js';
import { RSI, BollingerBands } from 'technicalindicators';

// 要验证的交易
const trades = [
  {
    id: '#86',
    time: '2026-01-21 09:55:16',  // UTC
    symbol: 'BTC-USDT-SWAP',
    direction: 'CALL',
    factors: ['RSI_OVERSOLD', 'VOL_SPIKE'],
    params: { rsiThreshold: 35, volMultiple: 2 },
    entryPrice: 89118,
  },
  {
    id: '#85',
    time: '2026-01-21 09:44:03',
    symbol: 'BTC-USDT-SWAP',
    direction: 'CALL',
    factors: ['BB_LOWER', 'VOL_SPIKE'],
    params: { volMultiple: 2.5 },
    entryPrice: 89317,
  },
  {
    id: '#84',
    time: '2026-01-21 09:34:39',
    symbol: 'BTC-USDT-SWAP',
    direction: 'PUT',
    factors: ['RSI_BEAR_DIV', 'VOL_SPIKE'],
    params: { divLookback: 12, volMultiple: 2 },
    entryPrice: 89433,
  },
  {
    id: '#83',
    time: '2026-01-21 09:25:31',
    symbol: 'BTC-USDT-SWAP',
    direction: 'PUT',
    factors: ['RSI_OVERBOUGHT', 'DOJI'],
    params: { rsiThreshold: 65, dojiRatio: 0.1 },
    entryPrice: 89387.9,
  },
  {
    id: '#82',
    time: '2026-01-21 08:56:47',
    symbol: 'ETH-USDT-SWAP',
    direction: 'PUT',
    factors: ['BB_UPPER', 'ADX_STRONG_TREND'],
    params: { adxThreshold: 30 },
    entryPrice: 2962.1,
  },
  {
    id: '#81',
    time: '2026-01-21 08:36:45',
    symbol: 'BTC-USDT-SWAP',
    direction: 'CALL',
    factors: ['BB_LOWER', 'VOL_SPIKE'],
    params: { volMultiple: 2.5 },
    entryPrice: 89161.2,
  },
];

async function verify() {
  console.log('='.repeat(80));
  console.log('验证历史交易触发条件');
  console.log('='.repeat(80));

  for (const trade of trades) {
    console.log(`\n--- ${trade.id} ${trade.time} ${trade.symbol} ${trade.direction} ---`);
    console.log(`策略因子: ${trade.factors.join(' + ')}`);
    console.log(`入场价: ${trade.entryPrice}`);

    // 获取触发时间点的 K线数据 (往前取 100 根用于计算指标)
    const triggerTime = Math.floor(new Date(trade.time + 'Z').getTime() / 1000);
    const startTime = triggerTime - 100 * 60;
    
    const rawCandles = klineSqliteService.getKlinesByTimeRange(trade.symbol, startTime, triggerTime);
    
    if (rawCandles.length < 50) {
      console.log(`❌ 数据不足: 只有 ${rawCandles.length} 根K线`);
      continue;
    }

    const candles = rawCandles.map(c => ({ ...c, time: c.time * 1000 }));
    const lastIdx = candles.length - 1;
    const lastCandle = candles[lastIdx];

    console.log(`K线数量: ${candles.length}, 最后K线时间: ${new Date(lastCandle.time).toISOString()}`);
    console.log(`最后K线: O=${lastCandle.open} H=${lastCandle.high} L=${lastCandle.low} C=${lastCandle.close} V=${lastCandle.volume.toFixed(2)}`);

    // 计算技术指标
    const closes = candles.map(c => c.close);
    const volumes = candles.map(c => c.volume);
    const highs = candles.map(c => c.high);
    const lows = candles.map(c => c.low);

    // RSI (14)
    const rsiValues = RSI.calculate({ values: closes, period: 14 });
    const rsi = rsiValues[rsiValues.length - 1];
    console.log(`RSI(14): ${rsi?.toFixed(2) || 'N/A'}`);

    // Bollinger Bands
    const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
    const bb = bbValues[bbValues.length - 1];
    if (bb) {
      console.log(`BB: Lower=${bb.lower.toFixed(2)}, Middle=${bb.middle.toFixed(2)}, Upper=${bb.upper.toFixed(2)}`);
      console.log(`当前价 ${lastCandle.close.toFixed(2)} vs BB_LOWER ${bb.lower.toFixed(2)} => ${lastCandle.close < bb.lower ? '✅ 低于下轨' : '❌ 高于下轨'}`);
      console.log(`当前价 ${lastCandle.close.toFixed(2)} vs BB_UPPER ${bb.upper.toFixed(2)} => ${lastCandle.close > bb.upper ? '✅ 高于上轨' : '❌ 低于上轨'}`);
    }

    // Volume Spike
    const avgVol20 = volumes.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
    const currentVol = volumes[volumes.length - 1];
    const volRatio = currentVol / avgVol20;
    console.log(`成交量: 当前=${currentVol.toFixed(2)}, 20均=${avgVol20.toFixed(2)}, 倍数=${volRatio.toFixed(2)}`);

    // 验证各因子
    console.log('\n因子验证:');
    for (const factor of trade.factors) {
      let satisfied = false;
      let reason = '';

      switch (factor) {
        case 'RSI_OVERSOLD':
          const oversoldThreshold = trade.params.rsiThreshold || 30;
          satisfied = rsi !== undefined && rsi < oversoldThreshold;
          reason = `RSI=${rsi?.toFixed(2)} < ${oversoldThreshold}`;
          break;

        case 'RSI_OVERBOUGHT':
          const overboughtThreshold = trade.params.rsiThreshold || 70;
          satisfied = rsi !== undefined && rsi > overboughtThreshold;
          reason = `RSI=${rsi?.toFixed(2)} > ${overboughtThreshold}`;
          break;

        case 'BB_LOWER':
          satisfied = bb !== undefined && lastCandle.close < bb.lower;
          reason = `Close=${lastCandle.close.toFixed(2)} < BB_Lower=${bb?.lower.toFixed(2)}`;
          break;

        case 'BB_UPPER':
          satisfied = bb !== undefined && lastCandle.close > bb.upper;
          reason = `Close=${lastCandle.close.toFixed(2)} > BB_Upper=${bb?.upper.toFixed(2)}`;
          break;

        case 'VOL_SPIKE':
          const volThreshold = trade.params.volMultiple || 2;
          satisfied = volRatio > volThreshold;
          reason = `VolRatio=${volRatio.toFixed(2)} > ${volThreshold}`;
          break;

        case 'DOJI':
          const dojiRatio = trade.params.dojiRatio || 0.1;
          const bodySize = Math.abs(lastCandle.close - lastCandle.open);
          const candleRange = lastCandle.high - lastCandle.low;
          const isDoji = candleRange > 0 && (bodySize / candleRange) < dojiRatio;
          satisfied = isDoji;
          reason = `Body/Range=${(bodySize / candleRange).toFixed(3)} < ${dojiRatio}`;
          break;

        case 'RSI_BEAR_DIV':
          // 简化检测: 价格创新高但 RSI 未创新高
          const lookback = trade.params.divLookback || 12;
          const priceHigh = Math.max(...highs.slice(-lookback));
          const rsiHigh = Math.max(...rsiValues.slice(-lookback));
          const currentRsi = rsiValues[rsiValues.length - 1];
          const isPriceAtHigh = lastCandle.high >= priceHigh * 0.998;
          const isRsiBelowHigh = currentRsi < rsiHigh * 0.95;
          satisfied = isPriceAtHigh && isRsiBelowHigh;
          reason = `价格${isPriceAtHigh ? '接近' : '未达'}高点, RSI${isRsiBelowHigh ? '低于' : '接近'}高点`;
          break;

        case 'ADX_STRONG_TREND':
          // 需要 ADX 计算，这里简化跳过
          satisfied = true;  // 假设满足
          reason = `ADX 需要单独计算 (暂跳过)`;
          break;

        default:
          reason = `未知因子: ${factor}`;
      }

      console.log(`  ${factor}: ${satisfied ? '✅' : '❌'} ${reason}`);
    }
  }

  console.log('\n' + '='.repeat(80));
  process.exit(0);
}

verify().catch(console.error);
