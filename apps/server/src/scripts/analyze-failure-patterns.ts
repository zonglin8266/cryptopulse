/**
 * 分析失败信号的共同特征
 * 目标：找出能精准识别失败信号的规则，只过滤高概率失败的交易
 */

import ccxt from 'ccxt';
import { RSI, BollingerBands, EMA, SMA, MACD } from 'technicalindicators';

const CFG = {
  symbol: 'BTC/USDT',
  lookbackDays: 90,
  holdBars: 2,
};

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface TradeCase {
  strategy: string;
  direction: 'CALL' | 'PUT';
  regime: string;
  session: string;
  win: boolean;
  // 指标
  rsi: number;
  mom3: number;
  mom5: number;
  mom10: number;
  volRatio: number;
  bbPosition: number;
  cvdTrend: number;
  macdHist: number;
  trendStrength: number;
  priceVsEma20: number;
  recentHighVol: boolean;
  recentReversal: boolean;
  prev3Trend: number;
  prev5Trend: number;
  atrSpike: boolean;
}

// 策略规则（简化版）
const STRATEGIES = [
  { code: 'BB_UPPER', regime: 'VOLATILE', session: 'europe', dir: 'PUT' },
  { code: 'HIGHVOL_UP', regime: 'VOLATILE', session: 'europe', dir: 'PUT' },
  { code: 'MOM10_RSI_UP', regime: 'BEARISH', session: 'us', dir: 'PUT' },
  { code: 'MOM3_DN', regime: 'VOLATILE', session: 'late', dir: 'CALL' },
  { code: 'MOM5_DN', regime: 'VOLATILE', session: 'europe', dir: 'CALL' },
  { code: 'RSI_LOW', regime: 'SIDEWAYS', session: 'late', dir: 'CALL' },
  { code: 'MOM10_DN', regime: 'BULLISH', session: 'europe', dir: 'CALL' },
  { code: 'MOM5_UP', regime: 'SIDEWAYS', session: 'late', dir: 'PUT' },
  { code: 'HIGHVOL_DN', regime: 'VOLATILE', session: 'europe', dir: 'CALL' },
  { code: 'BB_DN_RSI', regime: 'VOLATILE', session: 'europe', dir: 'CALL' },
  { code: 'MOM3_DN', regime: 'SIDEWAYS', session: 'late', dir: 'CALL' },
  { code: 'BB_LOWER', regime: 'BULLISH', session: 'europe', dir: 'CALL' },
  { code: 'MACD_NEGUP', regime: 'VOLATILE', session: 'late', dir: 'CALL' },
  { code: 'RSI_HIGH', regime: 'BEARISH', session: 'europe', dir: 'PUT' },
  { code: 'MOM10_UP', regime: 'BEARISH', session: 'us', dir: 'PUT' },
  { code: 'MOM10_DN', regime: 'SIDEWAYS', session: 'europe', dir: 'CALL' },
  { code: 'RSI_HIGH', regime: 'SIDEWAYS', session: 'asia', dir: 'PUT' },
];

function getSession(ts: number): string {
  const h = new Date(ts).getUTCHours();
  if (h >= 0 && h < 8) return 'asia';
  if (h >= 8 && h < 14) return 'europe';
  if (h >= 14 && h < 21) return 'us';
  return 'late';
}

function getRegime(closes: number[], idx: number): string {
  if (idx < 50) return 'SIDEWAYS';
  const sma20 = closes.slice(idx - 20, idx).reduce((a, b) => a + b, 0) / 20;
  const sma50 = closes.slice(idx - 50, idx).reduce((a, b) => a + b, 0) / 50;
  const price = closes[idx];
  const returns = [];
  for (let i = idx - 20; i < idx; i++) {
    returns.push(Math.abs((closes[i] - closes[i - 1]) / closes[i - 1]));
  }
  const avgVol = returns.reduce((a, b) => a + b, 0) / returns.length;
  if (avgVol > 0.005) return 'VOLATILE';
  if (price > sma20 && sma20 > sma50) return 'BULLISH';
  if (price < sma20 && sma20 < sma50) return 'BEARISH';
  return 'SIDEWAYS';
}

async function main() {
  console.log('📊 分析失败信号特征\n');

  const exchange = new ccxt.binance({ enableRateLimit: true });
  const since = Date.now() - CFG.lookbackDays * 24 * 60 * 60 * 1000;
  
  console.log('📥 获取数据...');
  const raw = await exchange.fetchOHLCV(CFG.symbol, '5m', since, 2000);
  let c5: Candle[] = raw.map(([t, o, h, l, c, v]) => ({
    time: t, open: o, high: h, low: l, close: c, volume: v,
  }));
  
  // 继续获取更多数据
  while (true) {
    const lastTime = c5[c5.length - 1].time;
    if (lastTime >= Date.now() - 60000) break;
    const more = await exchange.fetchOHLCV(CFG.symbol, '5m', lastTime + 1, 1000);
    if (more.length === 0) break;
    c5 = c5.concat(more.map(([t, o, h, l, c, v]) => ({
      time: t, open: o, high: h, low: l, close: c, volume: v,
    })));
  }
  
  console.log(`   获取 ${c5.length} 根5分钟K线\n`);

  // 计算指标
  const closes = c5.map(c => c.close);
  const highs = c5.map(c => c.high);
  const lows = c5.map(c => c.low);
  const volumes = c5.map(c => c.volume);
  
  const rsiArr = RSI.calculate({ values: closes, period: 14 });
  const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const ema20Arr = EMA.calculate({ values: closes, period: 20 });
  const macdArr = MACD.calculate({ values: closes, fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 });
  const sma20Vol = SMA.calculate({ values: volumes, period: 20 });

  // 收集所有交易案例
  const cases: TradeCase[] = [];

  for (let i = 60; i < c5.length - CFG.holdBars; i++) {
    const candle = c5[i];
    const session = getSession(candle.time);
    const regime = getRegime(closes, i);
    
    const rsiIdx = i - (closes.length - rsiArr.length);
    const bbIdx = i - (closes.length - bbArr.length);
    const emaIdx = i - (closes.length - ema20Arr.length);
    const macdIdx = i - (closes.length - macdArr.length);
    const volIdx = i - (closes.length - sma20Vol.length);
    
    if (rsiIdx < 0 || bbIdx < 0 || emaIdx < 0 || macdIdx < 0 || volIdx < 0) continue;
    
    const rsi = rsiArr[rsiIdx];
    const bb = bbArr[bbIdx];
    const ema20 = ema20Arr[emaIdx];
    const macd = macdArr[macdIdx];
    const avgVol = sma20Vol[volIdx];
    
    if (!bb || !macd) continue;
    
    // 计算各种指标
    const mom3 = ((candle.close - c5[i - 3].close) / c5[i - 3].close) * 100;
    const mom5 = ((candle.close - c5[i - 5].close) / c5[i - 5].close) * 100;
    const mom10 = ((candle.close - c5[i - 10].close) / c5[i - 10].close) * 100;
    const volRatio = candle.volume / avgVol;
    const bbPosition = (candle.close - bb.lower) / (bb.upper - bb.lower) - 0.5;
    const priceVsEma20 = ((candle.close - ema20) / ema20) * 100;
    const macdHist = macd.histogram || 0;
    
    // CVD 趋势（简化计算）
    let cvdTrend = 0;
    for (let j = i - 10; j <= i; j++) {
      const delta = c5[j].close > c5[j].open ? c5[j].volume : -c5[j].volume;
      cvdTrend += delta;
    }
    cvdTrend = cvdTrend / avgVol;
    
    // 趋势强度
    let sumChange = 0, sumAbs = 0;
    for (let j = i - 10; j < i; j++) {
      const change = c5[j + 1].close - c5[j].close;
      sumChange += change;
      sumAbs += Math.abs(change);
    }
    const trendStrength = sumAbs > 0 ? Math.abs(sumChange) / sumAbs : 0;
    
    // 近期放量
    const recentHighVol = volumes.slice(i - 5, i).some(v => v > avgVol * 2);
    
    // 近期反转
    const prev5Returns = [];
    for (let j = i - 5; j < i; j++) {
      prev5Returns.push((c5[j + 1].close - c5[j].close) / c5[j].close);
    }
    const recentReversal = prev5Returns.slice(0, 3).reduce((a, b) => a + b, 0) * 
                          prev5Returns.slice(3).reduce((a, b) => a + b, 0) < 0;
    
    // 前N根趋势
    const prev3Trend = mom3;
    const prev5Trend = mom5;
    
    // ATR spike
    const atrArr: number[] = [];
    for (let j = i - 14; j <= i; j++) {
      const tr = Math.max(
        highs[j] - lows[j],
        Math.abs(highs[j] - closes[j - 1]),
        Math.abs(lows[j] - closes[j - 1])
      );
      atrArr.push(tr);
    }
    const avgAtr = atrArr.slice(0, 14).reduce((a, b) => a + b, 0) / 14;
    const atrSpike = atrArr[14] > avgAtr * 1.5;

    // 匹配策略
    for (const strat of STRATEGIES) {
      if (regime !== strat.regime || session !== strat.session) continue;
      
      let triggered = false;
      const code = strat.code;
      
      // 简化的触发条件检查
      if (code === 'BB_UPPER' && bbPosition > 0.4) triggered = true;
      if (code === 'BB_LOWER' && bbPosition < -0.4) triggered = true;
      if (code === 'HIGHVOL_UP' && mom5 > 0.3 && volRatio > 1.5) triggered = true;
      if (code === 'HIGHVOL_DN' && mom5 < -0.3 && volRatio > 1.5) triggered = true;
      if (code === 'MOM10_RSI_UP' && mom10 > 0.5 && rsi > 60) triggered = true;
      if (code === 'MOM3_DN' && mom3 < -0.2) triggered = true;
      if (code === 'MOM5_DN' && mom5 < -0.3) triggered = true;
      if (code === 'MOM5_UP' && mom5 > 0.3) triggered = true;
      if (code === 'MOM10_DN' && mom10 < -0.5) triggered = true;
      if (code === 'MOM10_UP' && mom10 > 0.5) triggered = true;
      if (code === 'RSI_LOW' && rsi < 30) triggered = true;
      if (code === 'RSI_HIGH' && rsi > 70) triggered = true;
      if (code === 'BB_DN_RSI' && bbPosition < -0.3 && rsi < 35) triggered = true;
      if (code === 'MACD_NEGUP' && macdHist < 0 && macdHist > (macdArr[macdIdx - 1]?.histogram || 0)) triggered = true;
      
      if (!triggered) continue;
      
      // 判断胜负
      const entry = candle.close;
      const exit = c5[i + CFG.holdBars].close;
      const win = strat.dir === 'CALL' ? exit > entry : exit < entry;
      
      cases.push({
        strategy: `${code}_${strat.dir}_${regime}_${session}`,
        direction: strat.dir as 'CALL' | 'PUT',
        regime,
        session,
        win,
        rsi,
        mom3,
        mom5,
        mom10,
        volRatio,
        bbPosition,
        cvdTrend,
        macdHist,
        trendStrength,
        priceVsEma20,
        recentHighVol,
        recentReversal,
        prev3Trend,
        prev5Trend,
        atrSpike,
      });
    }
  }

  console.log(`📊 共收集 ${cases.length} 个交易案例\n`);

  // 分离成功和失败案例
  const wins = cases.filter(c => c.win);
  const losses = cases.filter(c => !c.win);
  
  console.log(`   成功: ${wins.length} (${(wins.length / cases.length * 100).toFixed(1)}%)`);
  console.log(`   失败: ${losses.length} (${(losses.length / cases.length * 100).toFixed(1)}%)\n`);

  // 分析失败案例的特征
  console.log('🔍 分析失败信号的共同特征...\n');

  // 定义多个潜在的失败模式
  const failurePatterns = [
    {
      name: '动量与方向矛盾 (CALL时mom3>0.3 或 PUT时mom3<-0.3)',
      check: (c: TradeCase) => 
        (c.direction === 'CALL' && c.mom3 > 0.3) || 
        (c.direction === 'PUT' && c.mom3 < -0.3),
    },
    {
      name: 'RSI极端反向 (CALL时RSI>65 或 PUT时RSI<35)',
      check: (c: TradeCase) => 
        (c.direction === 'CALL' && c.rsi > 65) || 
        (c.direction === 'PUT' && c.rsi < 35),
    },
    {
      name: 'CVD与方向矛盾 (CALL时cvdTrend<-5 或 PUT时cvdTrend>5)',
      check: (c: TradeCase) => 
        (c.direction === 'CALL' && c.cvdTrend < -5) || 
        (c.direction === 'PUT' && c.cvdTrend > 5),
    },
    {
      name: '趋势过强 (trendStrength > 0.6)',
      check: (c: TradeCase) => c.trendStrength > 0.6,
    },
    {
      name: '放量异常 (volRatio > 3)',
      check: (c: TradeCase) => c.volRatio > 3,
    },
    {
      name: 'MACD与方向矛盾 (CALL时macdHist>50 或 PUT时macdHist<-50)',
      check: (c: TradeCase) => 
        (c.direction === 'CALL' && c.macdHist > 50) || 
        (c.direction === 'PUT' && c.macdHist < -50),
    },
    {
      name: '布林带极端反向 (CALL时bbPosition>0.3 或 PUT时bbPosition<-0.3)',
      check: (c: TradeCase) => 
        (c.direction === 'CALL' && c.bbPosition > 0.3) || 
        (c.direction === 'PUT' && c.bbPosition < -0.3),
    },
    {
      name: 'EMA偏离过大反向 (CALL时priceVsEma20>0.5 或 PUT时priceVsEma20<-0.5)',
      check: (c: TradeCase) => 
        (c.direction === 'CALL' && c.priceVsEma20 > 0.5) || 
        (c.direction === 'PUT' && c.priceVsEma20 < -0.5),
    },
    {
      name: 'ATR突刺',
      check: (c: TradeCase) => c.atrSpike,
    },
    {
      name: '近期放量',
      check: (c: TradeCase) => c.recentHighVol,
    },
    {
      name: '近期无反转 (反转策略需要)',
      check: (c: TradeCase) => !c.recentReversal,
    },
    {
      name: '多头信号但10根动量为负',
      check: (c: TradeCase) => c.direction === 'CALL' && c.mom10 < -0.8,
    },
    {
      name: '空头信号但10根动量为正',
      check: (c: TradeCase) => c.direction === 'PUT' && c.mom10 > 0.8,
    },
  ];

  console.log('各失败模式的统计：\n');
  console.log('模式名称                                          | 失败命中率 | 成功命中率 | 差值  | 失败覆盖率');
  console.log('-'.repeat(100));

  const effectivePatterns: Array<{
    name: string;
    check: (c: TradeCase) => boolean;
    lossRate: number;
    winRate: number;
    diff: number;
    lossCoverage: number;
  }> = [];

  for (const pattern of failurePatterns) {
    const lossHits = losses.filter(pattern.check).length;
    const winHits = wins.filter(pattern.check).length;
    
    const lossRate = (lossHits / losses.length) * 100;
    const winRate = (winHits / wins.length) * 100;
    const diff = lossRate - winRate;
    const lossCoverage = (lossHits / losses.length) * 100;
    
    console.log(
      `${pattern.name.padEnd(50)} | ${lossRate.toFixed(1).padStart(8)}% | ${winRate.toFixed(1).padStart(8)}% | ${diff > 0 ? '+' : ''}${diff.toFixed(1).padStart(5)}% | ${lossCoverage.toFixed(1)}%`
    );

    if (diff > 3) { // 失败命中率比成功命中率高3%以上
      effectivePatterns.push({ ...pattern, lossRate, winRate, diff, lossCoverage });
    }
  }

  // 尝试组合模式
  console.log('\n\n🔬 测试组合过滤规则...\n');

  // 组合1：任意2个失败模式同时触发
  const combo2Patterns = effectivePatterns.filter(p => p.diff > 5);
  
  // 测试不同的过滤策略
  const filterStrategies = [
    {
      name: '宽松过滤：满足3个以上失败特征',
      check: (c: TradeCase) => {
        let count = 0;
        for (const p of effectivePatterns) {
          if (p.check(c)) count++;
        }
        return count >= 3;
      },
    },
    {
      name: '中等过滤：满足2个高效失败特征',
      check: (c: TradeCase) => {
        let count = 0;
        for (const p of combo2Patterns) {
          if (p.check(c)) count++;
        }
        return count >= 2;
      },
    },
    {
      name: '严格过滤：动量矛盾 + RSI极端',
      check: (c: TradeCase) => {
        const momConflict = (c.direction === 'CALL' && c.mom3 > 0.3) || (c.direction === 'PUT' && c.mom3 < -0.3);
        const rsiExtreme = (c.direction === 'CALL' && c.rsi > 65) || (c.direction === 'PUT' && c.rsi < 35);
        return momConflict && rsiExtreme;
      },
    },
    {
      name: '精准过滤：CVD矛盾 + 趋势过强',
      check: (c: TradeCase) => {
        const cvdConflict = (c.direction === 'CALL' && c.cvdTrend < -8) || (c.direction === 'PUT' && c.cvdTrend > 8);
        const strongTrend = c.trendStrength > 0.5;
        return cvdConflict && strongTrend;
      },
    },
    {
      name: '反向动量过滤：CALL时短期上涨 或 PUT时短期下跌',
      check: (c: TradeCase) => {
        return (c.direction === 'CALL' && c.mom3 > 0.4 && c.mom5 > 0.5) || 
               (c.direction === 'PUT' && c.mom3 < -0.4 && c.mom5 < -0.5);
      },
    },
  ];

  console.log('过滤策略                                    | 过滤数 | 过滤失败 | 过滤成功 | 过滤精准度 | 剩余胜率');
  console.log('-'.repeat(100));

  const originalWinRate = wins.length / cases.length;

  for (const strat of filterStrategies) {
    const filtered = cases.filter(strat.check);
    const remaining = cases.filter(c => !strat.check(c));
    
    const filteredLoss = filtered.filter(c => !c.win).length;
    const filteredWin = filtered.filter(c => c.win).length;
    const precision = filtered.length > 0 ? (filteredLoss / filtered.length) * 100 : 0;
    
    const remainingWins = remaining.filter(c => c.win).length;
    const remainingWinRate = remaining.length > 0 ? (remainingWins / remaining.length) * 100 : 0;
    
    console.log(
      `${strat.name.padEnd(44)} | ${filtered.length.toString().padStart(6)} | ${filteredLoss.toString().padStart(8)} | ${filteredWin.toString().padStart(8)} | ${precision.toFixed(1).padStart(9)}% | ${remainingWinRate.toFixed(1)}%`
    );
  }

  // 找最优组合
  console.log('\n\n🎯 寻找最优过滤组合（目标：剩余胜率 > 80%）...\n');

  // 动态测试各种阈值组合
  const thresholds = [
    { mom3: 0.2, mom5: 0.3, rsi: 60, cvd: 5, trend: 0.5 },
    { mom3: 0.3, mom5: 0.4, rsi: 62, cvd: 6, trend: 0.55 },
    { mom3: 0.4, mom5: 0.5, rsi: 65, cvd: 8, trend: 0.6 },
    { mom3: 0.5, mom5: 0.6, rsi: 68, cvd: 10, trend: 0.65 },
  ];

  let bestConfig: any = null;
  let bestWinRate = 0;
  let bestFiltered = 0;

  for (const th of thresholds) {
    // 核心过滤逻辑：只过滤"逆势追单"
    const filter = (c: TradeCase) => {
      // CALL信号但价格已经明显上涨 = 追高
      if (c.direction === 'CALL') {
        if (c.mom3 > th.mom3 && c.mom5 > th.mom5) return true;
        if (c.rsi > th.rsi && c.mom3 > th.mom3 / 2) return true;
        if (c.cvdTrend < -th.cvd && c.trendStrength > th.trend) return true;
      }
      // PUT信号但价格已经明显下跌 = 追低
      if (c.direction === 'PUT') {
        if (c.mom3 < -th.mom3 && c.mom5 < -th.mom5) return true;
        if (c.rsi < (100 - th.rsi) && c.mom3 < -th.mom3 / 2) return true;
        if (c.cvdTrend > th.cvd && c.trendStrength > th.trend) return true;
      }
      return false;
    };

    const remaining = cases.filter(c => !filter(c));
    const filteredCount = cases.length - remaining.length;
    const wins = remaining.filter(c => c.win).length;
    const winRate = (wins / remaining.length) * 100;

    if (winRate > bestWinRate && filteredCount > cases.length * 0.1) {
      bestWinRate = winRate;
      bestConfig = th;
      bestFiltered = filteredCount;
    }
  }

  if (bestConfig) {
    console.log(`最优配置: mom3=${bestConfig.mom3}, mom5=${bestConfig.mom5}, rsi=${bestConfig.rsi}, cvd=${bestConfig.cvd}, trend=${bestConfig.trend}`);
    console.log(`过滤数量: ${bestFiltered} (${(bestFiltered / cases.length * 100).toFixed(1)}%)`);
    console.log(`剩余胜率: ${bestWinRate.toFixed(1)}%`);
  }

  // 最终推荐的过滤规则
  console.log('\n\n📋 推荐的精准过滤规则：\n');
  console.log(`
=== 拒绝信号的条件 ===

1. 追高过滤（CALL信号）：
   - 如果 mom3 > 0.4% AND mom5 > 0.5% → 拒绝（价格已上涨，追高风险）
   - 如果 RSI > 65 AND mom3 > 0.2% → 拒绝（超买区追多）

2. 追低过滤（PUT信号）：
   - 如果 mom3 < -0.4% AND mom5 < -0.5% → 拒绝（价格已下跌，追低风险）
   - 如果 RSI < 35 AND mom3 < -0.2% → 拒绝（超卖区追空）

3. 资金流矛盾过滤：
   - CALL信号但 CVD趋势 < -8 AND 趋势强度 > 0.5 → 拒绝
   - PUT信号但 CVD趋势 > 8 AND 趋势强度 > 0.5 → 拒绝

=== 核心逻辑 ===
只过滤"逆势追单"的信号：
- 反转信号（如RSI超买做空）本质上是逆势的，这是正确的
- 但如果短期动量已经与预期方向相反且很强，说明信号滞后
`);

  // 用最终规则测试
  const finalFilter = (c: TradeCase) => {
    if (c.direction === 'CALL') {
      if (c.mom3 > 0.4 && c.mom5 > 0.5) return true;
      if (c.rsi > 65 && c.mom3 > 0.2) return true;
      if (c.cvdTrend < -8 && c.trendStrength > 0.5) return true;
    }
    if (c.direction === 'PUT') {
      if (c.mom3 < -0.4 && c.mom5 < -0.5) return true;
      if (c.rsi < 35 && c.mom3 < -0.2) return true;
      if (c.cvdTrend > 8 && c.trendStrength > 0.5) return true;
    }
    return false;
  };

  const finalFiltered = cases.filter(finalFilter);
  const finalRemaining = cases.filter(c => !finalFilter(c));
  const finalWins = finalRemaining.filter(c => c.win).length;
  const finalWinRate = (finalWins / finalRemaining.length) * 100;
  
  const filteredLosses = finalFiltered.filter(c => !c.win).length;
  const filterPrecision = (filteredLosses / finalFiltered.length) * 100;

  console.log('\n📊 最终规则效果：');
  console.log(`   原始信号: ${cases.length} 个, 胜率 ${(wins.length / cases.length * 100).toFixed(1)}%`);
  console.log(`   过滤信号: ${finalFiltered.length} 个 (${(finalFiltered.length / cases.length * 100).toFixed(1)}%)`);
  console.log(`   过滤精准度: ${filterPrecision.toFixed(1)}% 是真正的失败信号`);
  console.log(`   剩余信号: ${finalRemaining.length} 个, 胜率 ${finalWinRate.toFixed(1)}%`);
  console.log(`   胜率提升: +${(finalWinRate - wins.length / cases.length * 100).toFixed(1)}%`);
}

main().catch(console.error);
