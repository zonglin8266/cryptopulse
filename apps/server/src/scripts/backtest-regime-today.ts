/**
 * 回测今天的行情变化
 * 
 * 使用与 RegimeService 相同的指标法判断行情
 * 显示每个时间点的行情状态
 */

import ccxt from 'ccxt';
import { EMA, ATR, BollingerBands } from 'technicalindicators';
import { REGIME_CONFIG } from '../config/regime.js';

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

type MarketRegime = 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'VOLATILE';

const REGIME_LABELS: Record<MarketRegime, string> = {
  BULLISH: '牛市',
  BEARISH: '熊市',
  SIDEWAYS: '震荡市',
  VOLATILE: '波动市',
};

async function main() {
  console.log('📊 回测今天的行情变化\n');
  console.log('=' .repeat(80));
  
  const exchange = new ccxt.okx({
    enableRateLimit: true,
    options: { defaultType: 'swap' },
  });

  // 获取今天的 1h K线 (UTC 时间)
  const now = Date.now();
  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);
  
  // 获取更多历史数据用于计算指标
  const lookbackDays = 10; // 需要足够的历史数据来计算分位数
  const since = now - lookbackDays * 24 * 60 * 60 * 1000;
  
  console.log(`📥 获取 ${lookbackDays} 天 1H K线数据...`);
  
  const ohlcv1h = await exchange.fetchOHLCV('BTC/USDT:USDT', '1h', since, 500);
  const klines1H: Candle[] = ohlcv1h.map((bar: any) => ({
    time: bar[0] as number,
    open: bar[1] as number,
    high: bar[2] as number,
    low: bar[3] as number,
    close: bar[4] as number,
    volume: bar[5] as number,
  }));
  
  console.log(`✅ 获取 ${klines1H.length} 根 1H K线\n`);
  
  // 过滤出今天的 K线
  const todayKlines = klines1H.filter(k => k.time >= todayStart.getTime());
  
  // 计算指标
  const closes = klines1H.map(k => k.close);
  const highs = klines1H.map(k => k.high);
  const lows = klines1H.map(k => k.low);
  
  // 动量序列
  const m20Series = momentumSeries(closes, 20);
  const ema20Series = EMA.calculate({ values: closes, period: 20 });
  const ema50Series = EMA.calculate({ values: closes, period: 50 });
  const kerSeries = calculateKER(closes, 20);
  const atrArr = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const rATRSeries = atrArr.map((atr, i) => atr / closes[i + (closes.length - atrArr.length)]);
  const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbwSeries = bbArr.map(bb => (bb.upper - bb.lower) / (bb.middle || 1));
  
  // 分位数阈值
  const q = (arr: number[], p: number) => quantile(arr.filter(n => Number.isFinite(n)), p);
  const thr = {
    m20_up: q(m20Series, REGIME_CONFIG.trendUpPct),
    m20_down: q(m20Series, REGIME_CONFIG.trendDownPct),
    ker_trend: q(kerSeries, REGIME_CONFIG.trendUpPct),
    ratr_high: q(rATRSeries, REGIME_CONFIG.highVolPct),
    bbw_high: q(bbwSeries, REGIME_CONFIG.highVolPct),
  };
  
  console.log('📈 阈值配置:');
  console.log(`   M20 上涨阈值: ${(thr.m20_up * 100).toFixed(2)}%`);
  console.log(`   M20 下跌阈值: ${(thr.m20_down * 100).toFixed(2)}%`);
  console.log(`   KER 趋势阈值: ${(thr.ker_trend * 100).toFixed(1)}%`);
  console.log(`   rATR 高波动阈值: ${(thr.ratr_high * 100).toFixed(2)}%`);
  console.log(`   BBW 高波动阈值: ${(thr.bbw_high * 100).toFixed(2)}%`);
  console.log('\n' + '=' .repeat(80));
  console.log('时间 (北京)       | 价格     | M20%   | KER%   | rATR%  | BBW%   | 行情');
  console.log('-'.repeat(80));
  
  // 遍历今天的每根 K线，判断行情
  const regimeChanges: { time: number; regime: MarketRegime; price: number }[] = [];
  let lastRegime: MarketRegime | null = null;
  
  for (const kline of todayKlines) {
    const idx = klines1H.findIndex(k => k.time === kline.time);
    if (idx < 50) continue; // 需要足够的历史数据
    
    const getAt = (series: number[], offset: number) => series[idx - (closes.length - series.length) - offset];
    
    const now = {
      m20: getAt(m20Series, 0),
      ema20: ema20Series[idx - (closes.length - ema20Series.length)],
      ema50: ema50Series[idx - (closes.length - ema50Series.length)],
      ker: getAt(kerSeries, 0),
      rATR: getAt(rATRSeries, 0),
      bbw: getAt(bbwSeries, 0),
    };
    
    // 判断行情
    let regime: MarketRegime = 'SIDEWAYS';
    const bullCond = now.m20 >= thr.m20_up && now.ema20 > now.ema50 && now.ker >= thr.ker_trend;
    const bearCond = now.m20 <= thr.m20_down && now.ema20 < now.ema50 && now.ker >= thr.ker_trend;
    
    if (bullCond) regime = 'BULLISH';
    else if (bearCond) regime = 'BEARISH';
    
    const volHigh = (now.rATR >= thr.ratr_high) || (now.bbw >= thr.bbw_high);
    if (volHigh && regime === 'SIDEWAYS') regime = 'VOLATILE';
    
    // 格式化时间 (北京时间)
    const date = new Date(kline.time);
    const timeStr = date.toLocaleString('zh-CN', { 
      timeZone: 'Asia/Shanghai',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    
    // 行情颜色
    const regimeColor = {
      BULLISH: '\x1b[32m',   // 绿色
      BEARISH: '\x1b[31m',   // 红色
      SIDEWAYS: '\x1b[33m',  // 黄色
      VOLATILE: '\x1b[35m',  // 紫色
    }[regime];
    const reset = '\x1b[0m';
    
    // 是否行情变化
    const changed = regime !== lastRegime;
    const prefix = changed ? '>>>' : '   ';
    
    console.log(
      `${prefix} ${timeStr} | ${kline.close.toFixed(0).padStart(8)} | ` +
      `${(now.m20 * 100).toFixed(2).padStart(6)}% | ` +
      `${(now.ker * 100).toFixed(1).padStart(5)}% | ` +
      `${(now.rATR * 100).toFixed(2).padStart(5)}% | ` +
      `${(now.bbw * 100).toFixed(2).padStart(5)}% | ` +
      `${regimeColor}${REGIME_LABELS[regime]}${reset}`
    );
    
    if (changed) {
      regimeChanges.push({ time: kline.time, regime, price: kline.close });
    }
    
    lastRegime = regime;
  }
  
  console.log('\n' + '=' .repeat(80));
  console.log('\n📊 今日行情变化摘要:\n');
  
  if (regimeChanges.length === 0) {
    console.log('今天没有行情变化记录');
  } else {
    for (const change of regimeChanges) {
      const date = new Date(change.time);
      const timeStr = date.toLocaleString('zh-CN', { 
        timeZone: 'Asia/Shanghai',
        hour: '2-digit',
        minute: '2-digit',
      });
      console.log(`   ${timeStr} - ${REGIME_LABELS[change.regime]} (价格: ${change.price.toFixed(0)})`);
    }
  }
  
  // 统计各行情占比
  const regimeCounts: Record<MarketRegime, number> = {
    BULLISH: 0,
    BEARISH: 0,
    SIDEWAYS: 0,
    VOLATILE: 0,
  };
  
  for (const kline of todayKlines) {
    const idx = klines1H.findIndex(k => k.time === kline.time);
    if (idx < 50) continue;
    
    const getAt = (series: number[], offset: number) => series[idx - (closes.length - series.length) - offset];
    
    const now = {
      m20: getAt(m20Series, 0),
      ema20: ema20Series[idx - (closes.length - ema20Series.length)],
      ema50: ema50Series[idx - (closes.length - ema50Series.length)],
      ker: getAt(kerSeries, 0),
      rATR: getAt(rATRSeries, 0),
      bbw: getAt(bbwSeries, 0),
    };
    
    let regime: MarketRegime = 'SIDEWAYS';
    const bullCond = now.m20 >= thr.m20_up && now.ema20 > now.ema50 && now.ker >= thr.ker_trend;
    const bearCond = now.m20 <= thr.m20_down && now.ema20 < now.ema50 && now.ker >= thr.ker_trend;
    
    if (bullCond) regime = 'BULLISH';
    else if (bearCond) regime = 'BEARISH';
    
    const volHigh = (now.rATR >= thr.ratr_high) || (now.bbw >= thr.bbw_high);
    if (volHigh && regime === 'SIDEWAYS') regime = 'VOLATILE';
    
    regimeCounts[regime]++;
  }
  
  const total = Object.values(regimeCounts).reduce((a, b) => a + b, 0);
  console.log('\n📈 今日行情分布:');
  for (const [regime, count] of Object.entries(regimeCounts)) {
    const pct = total > 0 ? (count / total * 100).toFixed(1) : '0';
    console.log(`   ${REGIME_LABELS[regime as MarketRegime]}: ${count} 小时 (${pct}%)`);
  }
}

// 动量序列计算
function momentumSeries(closes: number[], period: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < period) { out.push(NaN); continue; }
    const v = (closes[i] - closes[i - period]) / closes[i - period];
    out.push(v);
  }
  return out.filter((_, i) => i >= period);
}

// KER (Kaufman Efficiency Ratio) 计算
function calculateKER(closes: number[], period: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < period) { out.push(NaN); continue; }
    const change = Math.abs(closes[i] - closes[i - period]);
    let volatility = 0;
    for (let j = i - period + 1; j <= i; j++) {
      volatility += Math.abs(closes[j] - closes[j - 1]);
    }
    out.push(volatility === 0 ? 0 : change / volatility);
  }
  return out.filter((_, i) => i >= period);
}

// 分位数计算
function quantile(arr: number[], p: number): number {
  if (!arr.length) return 0;
  const sorted = [...arr].filter(n => Number.isFinite(n)).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

main().catch(console.error);
