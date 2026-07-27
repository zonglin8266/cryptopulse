/**
 * 旧策略样本外干净回测 (何先生 2026-07-07 指令: 回测全部旧策略, 差的删除)
 *
 * - 窗口: 2026-01-12 起 (策略挖掘日 2026-01-11 之后 = 纯样本外)
 * - 口径: 信号 bar 收盘触发, 下一根 1m bar 开盘入场, +holdingPeriod 收盘结算,
 *   平局=输; regime/session 门控 + 10 bar 同策略冷却, 与线上一致
 * - 因子求值复用 StrategyEngine 闭包 (与挖矿/线上同一代码路径)
 *
 * 用法: npx tsx src/scripts/backtest-strategies-oos.ts
 * 输出: /app/data/oos-backtest.json
 */
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { klineSqliteService } from '../services/KlineSqliteService.js';
import { strategyEngine, type Candle } from '../services/StrategyEngine.js';

const OOS_START = Math.floor(new Date('2026-01-12T00:00:00Z').getTime() / 1000);
const WARMUP_BARS = 1440 + 50;
const COOLDOWN = 10;

async function main() {
  await klineSqliteService.init();

  // 1. 策略清单 (只测 mining_* 旧策略)
  const sdbPath = ['/app/data/strategies/strategies.db',
    path.join(process.cwd(), 'data/strategies/strategies.db')].find(p => fs.existsSync(p))!;
  const sdb = new Database(sdbPath, { readonly: true });
  const strategies = (sdb.prepare(
    `SELECT id, name, direction, holding_period, enabled, regimes, sessions,
            structured_factors, historical_win_rate, historical_trades
     FROM strategies WHERE symbol = 'BTCUSDT' AND id LIKE 'mining%'`
  ).all() as any[]).map(s => ({
    ...s,
    regimes: JSON.parse(s.regimes || '[]'),
    sessions: JSON.parse(s.sessions || '[]'),
    sf: JSON.parse(s.structured_factors || '[]') as { id: string; value: number }[],
  }));
  sdb.close();
  console.error(`[oos] strategies=${strategies.length}`);

  // 2. K线 + Context (预热从 OOS 前一天多开始)
  const raw = klineSqliteService.getKlinesByTimeRange(
    'BTCUSDT', OOS_START - WARMUP_BARS * 60, Math.floor(Date.now() / 1000));
  const candles: Candle[] = raw.map(c => ({ ...c, time: c.time * 1000 }));
  console.error(`[oos] candles=${candles.length}`);
  const ctx = strategyEngine.buildContext(candles);
  const LIB = strategyEngine.getFactorLibrary(ctx);

  // 3. regime 覆盖 (与挖矿一致)
  const rdbPath = ['/app/regime-data/regime_cache.db',
    path.join(process.cwd(), 'apps/regime-service/data/regime_cache.db')].find(p => fs.existsSync(p));
  if (rdbPath) {
    const rdb = new Database(rdbPath, { readonly: true });
    const rows = rdb.prepare(
      `SELECT timestamp, regime FROM regime_cache WHERE symbol='BTC-USDT-SWAP'
       AND timestamp >= ? ORDER BY timestamp ASC`
    ).all(OOS_START - WARMUP_BARS * 60) as any[];
    rdb.close();
    let ri = 0, cur = 'SIDEWAYS';
    for (let i = 0; i < candles.length; i++) {
      const t = Math.floor(candles[i].time / 1000);
      while (ri < rows.length && rows[ri].timestamp <= t) cur = rows[ri++].regime;
      ctx.indicators['regime'][i] = cur;
    }
  }

  // 4. 逐策略回测
  const opens = candles.map(c => c.open);
  const closes = candles.map(c => c.close);
  const times = candles.map(c => Math.floor(c.time / 1000));
  const out: any[] = [];
  for (const s of strategies) {
    const holdBars = parseInt(String(s.holding_period || '10m')) || 10;
    const wantDir = s.direction === 'long' ? 1 : -1;
    if (!s.sf.length) {
      out.push({ id: s.id, name: s.name, enabled: !!s.enabled, holdBars,
                 n: 0, wins: 0, note: 'no structuredFactors, 无法评估' });
      continue;
    }
    if (s.sf.some((f: any) => !LIB[f.id])) {
      out.push({ id: s.id, name: s.name, enabled: !!s.enabled, holdBars,
                 n: 0, wins: 0, note: '含引擎外因子, 无法评估' });
      continue;
    }
    let n = 0, wins = 0, last = -COOLDOWN - 1;
    for (let i = 50; i < candles.length - holdBars - 1; i++) {
      if (times[i] < OOS_START) continue;
      if (i - last < COOLDOWN) continue;
      const reg = ctx.indicators['regime'][i];
      if (s.regimes.length && !s.regimes.includes(reg)) continue;
      const ses = ctx.indicators['session'][i];
      if (s.sessions.length && !s.sessions.includes(ses)) continue;
      let dir = 0, dead = false;
      for (const f of s.sf) {
        const r = LIB[f.id].logic(i, ctx as any, Math.abs(f.value));
        if (r === 0) { dead = true; break; }
        if (r === 1 || r === -1) dir = r;
      }
      if (dead || dir !== wantDir) continue;
      n++; last = i;
      const entry = opens[i + 1];
      const settle = closes[i + holdBars];
      if ((dir === 1 && settle > entry) || (dir === -1 && settle < entry)) wins++;
    }
    out.push({ id: s.id, name: s.name, enabled: !!s.enabled, holdBars,
               claimed_wr: s.historical_win_rate, claimed_n: s.historical_trades,
               n, wins });
  }
  fs.writeFileSync('/app/data/oos-backtest.json',
    JSON.stringify({ oos_start: '2026-01-12', rows: out }, null, 1));
  console.error(`[oos] DONE -> /app/data/oos-backtest.json`);
}

main().catch(e => { console.error(e); process.exit(1); });
