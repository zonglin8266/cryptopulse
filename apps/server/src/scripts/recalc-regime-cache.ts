/**
 * 重新计算历史行情缓存
 * 
 * 使用统一的 REGIME_CONFIG 参数重新计算所有历史行情数据
 * 覆盖 regime_cache.db 中的数据
 */

import Database from 'better-sqlite3';
import ccxt from 'ccxt';
import { EMA, ATR, BollingerBands } from 'technicalindicators';
import { REGIME_CONFIG } from '../config/regime.js';

// ============================================================
// 类型定义
// ============================================================

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

type MarketRegime = 'BULLISH' | 'BEARISH' | 'SIDEWAYS';

const REGIME_CN: Record<MarketRegime, string> = {
  BULLISH: '牛市',
  BEARISH: '熊市',
  SIDEWAYS: '震荡',
};

const REGIME_COLOR: Record<MarketRegime, string> = {
  BULLISH: '#22c55e',
  BEARISH: '#ef4444',
  SIDEWAYS: '#f59e0b',
};

// ============================================================
// 工具函数
// ============================================================

function sleep(ms: number) {
  return new Promise(r => setTimeout(r, ms));
}

function quantile(arr: number[], p: number): number {
  const a = arr.filter(n => Number.isFinite(n)).slice().sort((x, y) => x - y);
  if (!a.length) return 0;
  const idx = Math.min(a.length - 1, Math.max(0, Math.floor((a.length - 1) * p)));
  return a[idx];
}

function momentumSeries(closes: number[], period: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < period) { out.push(NaN); continue; }
    out.push((closes[i] - closes[i - period]) / closes[i - period]);
  }
  return out;
}

function kerSeries(closes: number[], period: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < period) { out.push(NaN); continue; }
    const change = Math.abs(closes[i] - closes[i - period]);
    let vol = 0;
    for (let j = i - period + 1; j <= i; j++) vol += Math.abs(closes[j] - closes[j - 1]);
    out.push(vol === 0 ? 0 : change / vol);
  }
  return out;
}

// ============================================================
// 行情计算 (与 RegimeService 一致)
// ============================================================

function classifyRegime1h(klines1h: Candle[], klines4h: Candle[]): { time: number; regime: MarketRegime; confidence: number }[] {
  const closes = klines1h.map(k => k.close);
  const highs = klines1h.map(k => k.high);
  const lows = klines1h.map(k => k.low);

  const m20 = momentumSeries(closes, 20);
  const ema20 = EMA.calculate({ values: closes, period: 20 });
  const ema50 = EMA.calculate({ values: closes, period: 50 });
  const ker = kerSeries(closes, 20);

  const off = {
    ema20: closes.length - ema20.length,
    ema50: closes.length - ema50.length,
    ker: closes.length - ker.length,
  };

  // 阈值（分位数）- 使用统一配置
  const thr = {
    m20_up: quantile(m20, REGIME_CONFIG.trendUpPct),
    m20_down: quantile(m20, REGIME_CONFIG.trendDownPct),
    ker_trend: quantile(ker, REGIME_CONFIG.trendUpPct),
  };

  // 第一步: 计算每根K线的原始行情
  const rawRegimes: MarketRegime[] = [];
  for (let i = 0; i < klines1h.length; i++) {
    if (i < 50) {
      rawRegimes.push('SIDEWAYS');
      continue;
    }

    const m = m20[i];
    const e20 = i >= off.ema20 ? ema20[i - off.ema20] : NaN;
    const e50 = i >= off.ema50 ? ema50[i - off.ema50] : NaN;
    const k = i >= off.ker ? ker[i - off.ker] : NaN;

    let cand: MarketRegime = 'SIDEWAYS';
    const bull = m >= thr.m20_up && e20 > e50 && k >= thr.ker_trend;
    const bear = m <= thr.m20_down && e20 < e50 && k >= thr.ker_trend;
    if (bull) cand = 'BULLISH';
    else if (bear) cand = 'BEARISH';
    rawRegimes.push(cand);
  }

  // 第二步: 投票平滑 (业界最佳实践 - 减少噪音)
  const voteWindow = (REGIME_CONFIG as any).voteWindow || 5;
  const voteThreshold = (REGIME_CONFIG as any).voteThreshold || 3;
  const smoothedRegimes: MarketRegime[] = [];
  
  for (let i = 0; i < rawRegimes.length; i++) {
    if (i < voteWindow - 1) {
      smoothedRegimes.push(rawRegimes[i]);
      continue;
    }
    
    // 统计最近 voteWindow 根的行情票数
    let bullVotes = 0, bearVotes = 0;
    for (let j = i - voteWindow + 1; j <= i; j++) {
      if (rawRegimes[j] === 'BULLISH') bullVotes++;
      else if (rawRegimes[j] === 'BEARISH') bearVotes++;
    }
    
    // 需要超过阈值才能确认趋势
    if (bullVotes >= voteThreshold) smoothedRegimes.push('BULLISH');
    else if (bearVotes >= voteThreshold) smoothedRegimes.push('BEARISH');
    else smoothedRegimes.push('SIDEWAYS');
  }

  // 第三步: 趋势延续模式 (趋势中小回调不切换到震荡)
  const useTrendContinuation = (REGIME_CONFIG as any).trendContinuation !== false;
  const results: { time: number; regime: MarketRegime; confidence: number }[] = [];
  let prev: MarketRegime = 'SIDEWAYS';
  let dwell = 0;

  for (let i = 0; i < klines1h.length; i++) {
    let voted = smoothedRegimes[i];
    
    // 趋势延续逻辑: 如果当前是趋势，下一根变震荡，检查是否真的转向
    if (useTrendContinuation && (prev === 'BULLISH' || prev === 'BEARISH')) {
      if (voted === 'SIDEWAYS') {
        // 趋势中变震荡，检查动量方向
        const m = m20[i];
        if (prev === 'BULLISH' && m > 0) {
          // 上涨趋势中，动量仍为正，保持上涨
          voted = 'BULLISH';
        } else if (prev === 'BEARISH' && m < 0) {
          // 下跌趋势中，动量仍为负，保持下跌
          voted = 'BEARISH';
        }
        // 否则动量反向了，允许切换
      }
    }

    // Dwell 逻辑 (防止频繁切换)
    if (voted !== prev && dwell < REGIME_CONFIG.minDwellBars) {
      voted = prev;
      dwell++;
    } else {
      dwell = 1;
    }

    // 计算置信度
    const confidence = voted === 'SIDEWAYS' ? 0.7 : 0.85;

    results.push({ time: klines1h[i].time, regime: voted, confidence });
    prev = voted;
  }

  return results;
}

// ============================================================
// 主流程
// ============================================================

async function main() {
  console.log('═'.repeat(80));
  console.log('  重新计算历史行情缓存 (使用统一 REGIME_CONFIG)');
  console.log('═'.repeat(80));
  console.log('\n配置参数:');
  console.log(`  lookbackDaysForQuantile: ${REGIME_CONFIG.lookbackDaysForQuantile}`);
  console.log(`  minDwellBars: ${REGIME_CONFIG.minDwellBars}`);
  console.log(`  trendUpPct: ${REGIME_CONFIG.trendUpPct}`);
  console.log(`  trendDownPct: ${REGIME_CONFIG.trendDownPct}`);
  console.log(`  highVolPct: ${REGIME_CONFIG.highVolPct}`);
  console.log(`  extremeUpPct: ${REGIME_CONFIG.extremeUpPct}`);
  console.log(`  extremeDownPct: ${REGIME_CONFIG.extremeDownPct}`);
  console.log(`  fourHourOpposePct: ${REGIME_CONFIG.fourHourOpposePct}`);

  // 连接数据库
  const dbPath = '/Users/hezonglin/SynologyDrive/new guess/cryptopulse/apps/regime-service/data/regime_cache.db';
  const db = new Database(dbPath);
  console.log(`\n✅ 连接数据库: ${dbPath}`);

  // 获取时间范围 - 固定使用最近 65 天的数据
  const now = Math.floor(Date.now() / 1000);
  const range = {
    minTs: now - 65 * 24 * 3600, // 65天前
    maxTs: now,
  };
  
  const minDate = new Date(range.minTs * 1000).toISOString();
  const maxDate = new Date(range.maxTs * 1000).toISOString();
  console.log(`\n📅 数据范围: ${minDate} ~ ${maxDate}`);

  // 初始化交易所
  const exchange = new ccxt.binance({
    enableRateLimit: true,
    options: { defaultType: 'future' },
  });

  const symbols = ['BTC-USDT-SWAP', 'ETH-USDT-SWAP'];

  for (const symbol of symbols) {
    console.log(`\n${'─'.repeat(60)}`);
    console.log(`🔄 处理 ${symbol}...`);

    // 转换 symbol 格式
    const ccxtSymbol = symbol.replace('-SWAP', '').replace('-', '/') + ':USDT';

    // 获取历史 K 线
    const days = Math.ceil((range.maxTs - range.minTs) / 86400) + 30; // 额外30天用于指标预热
    console.log(`📥 获取 ${days} 天 1H K线...`);

    const since1h = (range.minTs - 30 * 24 * 3600) * 1000;
    const klines1h: Candle[] = [];
    let cursor = since1h;
    while (cursor < range.maxTs * 1000) {
      const batch = await exchange.fetchOHLCV(ccxtSymbol, '1h', cursor, 1000);
      if (!batch.length) break;
      for (const b of batch) {
        klines1h.push({
          time: (b[0] as number) / 1000, // 转为秒
          open: b[1] as number,
          high: b[2] as number,
          low: b[3] as number,
          close: b[4] as number,
          volume: b[5] as number,
        });
      }
      cursor = (batch[batch.length - 1][0] as number) + 1;
      if (batch.length < 1000) break;
      await sleep(50);
    }
    console.log(`   1H: ${klines1h.length} 根`);

    // 获取 4H K线
    console.log(`📥 获取 4H K线...`);
    const klines4h: Candle[] = [];
    cursor = since1h;
    while (cursor < range.maxTs * 1000) {
      const batch = await exchange.fetchOHLCV(ccxtSymbol, '4h', cursor, 1000);
      if (!batch.length) break;
      for (const b of batch) {
        klines4h.push({
          time: (b[0] as number) / 1000,
          open: b[1] as number,
          high: b[2] as number,
          low: b[3] as number,
          close: b[4] as number,
          volume: b[5] as number,
        });
      }
      cursor = (batch[batch.length - 1][0] as number) + 1;
      if (batch.length < 1000) break;
      await sleep(50);
    }
    console.log(`   4H: ${klines4h.length} 根`);

    // 计算行情
    console.log(`🧮 计算行情...`);
    const regimes = classifyRegime1h(klines1h, klines4h);
    console.log(`   生成 ${regimes.length} 条行情记录`);

    // 统计行情分布
    const dist: Record<MarketRegime, number> = { BULLISH: 0, BEARISH: 0, SIDEWAYS: 0 };
    for (const r of regimes) dist[r.regime]++;
    console.log(`   分布: BULLISH ${dist.BULLISH} | BEARISH ${dist.BEARISH} | SIDEWAYS ${dist.SIDEWAYS}`);

    // 更新数据库
    console.log(`💾 更新数据库...`);
    
    // 开始事务
    const updateStmt = db.prepare(`
      UPDATE regime_cache 
      SET regime = ?, regime_cn = ?, color = ?, confidence = ?
      WHERE symbol = ? AND timestamp = ?
    `);

    const insertStmt = db.prepare(`
      INSERT OR REPLACE INTO regime_cache 
      (symbol, timeframe, timestamp, regime, regime_cn, color, confidence, state, direction)
      VALUES (?, '1h', ?, ?, ?, ?, ?, 0, 'NEUTRAL')
    `);

    let updated = 0;
    let inserted = 0;

    db.exec('BEGIN TRANSACTION');
    try {
      for (const r of regimes) {
        const result = updateStmt.run(
          r.regime,
          REGIME_CN[r.regime],
          REGIME_COLOR[r.regime],
          r.confidence,
          symbol,
          r.time
        );
        if (result.changes > 0) {
          updated++;
        } else {
          // 如果更新失败（记录不存在），则插入
          insertStmt.run(
            symbol,
            r.time,
            r.regime,
            REGIME_CN[r.regime],
            REGIME_COLOR[r.regime],
            r.confidence
          );
          inserted++;
        }
      }
      db.exec('COMMIT');
      console.log(`   ✅ 更新 ${updated} 条，插入 ${inserted} 条`);
    } catch (err) {
      db.exec('ROLLBACK');
      console.error(`   ❌ 更新失败:`, err);
    }
  }

  db.close();
  console.log('\n' + '═'.repeat(80));
  console.log('✅ 完成！历史行情缓存已重新计算');
  console.log('═'.repeat(80));
}

main().catch(err => {
  console.error('❌ 错误:', err);
  process.exit(1);
});
