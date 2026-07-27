/**
 * 导出因子信号矩阵 (newguess 挖掘管线 Stage 2 的数据桥)
 *
 * 对 factors-v1.json 中每个 active 因子 × 每个阈值档, 用与线上挖矿完全相同的
 * StrategyEngine 因子闭包逐 bar 求值, 连同 OHLC/regime/session 一起导出。
 * 选择逻辑全部在 Python 侧 (walk-forward), 本脚本只做无选择的机械求值。
 *
 * 用法 (容器内):
 *   npx tsx src/scripts/export-factor-signals.ts [BTCUSDT] [startDate] [endDate] [factorsJson] [outSuffix]
 *   factorsJson 默认 factors-v1.json; 传 factors-v3.json 可导出含 FLOW 因子的 v3 矩阵
 * 输出: /app/data/factor-signals-<symbol><outSuffix>.csv.gz
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import Database from 'better-sqlite3';
import { klineSqliteService } from '../services/KlineSqliteService.js';
import { strategyEngine, type Candle } from '../services/StrategyEngine.js';

const symbol = process.argv[2] || 'BTCUSDT';
const startArg = process.argv[3];  // YYYY-MM-DD, 默认全量
const endArg = process.argv[4];
const factorsFile = process.argv[5] || 'factors-v1.json';
const outSuffix = process.argv[6] || '';

const FACTORS_JSON = [`/app/data/${factorsFile}`, path.join(process.cwd(), `data/${factorsFile}`)]
  .find(p => fs.existsSync(p));
if (!FACTORS_JSON) throw new Error(`${factorsFile} not found in data/`);
const factorsSpec = JSON.parse(fs.readFileSync(FACTORS_JSON, 'utf-8'));

async function main() {
  // 1. K线范围 (内存敏感: 2y 全量 ~107 万根, 不做多余拷贝, 否则容器 OOM)
  await klineSqliteService.init();
  let probe: Candle[] | null = klineSqliteService.getKlinesByTimeRange(symbol, 0, Math.floor(Date.now() / 1000));
  if (probe.length === 0) throw new Error(`No klines for ${symbol}`);
  let startSec = probe[0].time;
  let endSec = probe[probe.length - 1].time;
  if (startArg) startSec = Math.max(startSec, Math.floor(new Date(startArg + 'T00:00:00Z').getTime() / 1000));
  if (endArg) endSec = Math.min(endSec, Math.floor(new Date(endArg + 'T23:59:59Z').getTime() / 1000));

  // 预热: 1440 根日内窗 + 50 根指标 (与 GridBacktestService.mine 一致)
  const WARMUP_BARS = 1440 + 50;
  const warmupStartSec = startSec;  // 全量导出时数据头部即预热, 输出从 warmup 之后开始
  const candles: Candle[] = probe.filter(c => c.time >= warmupStartSec && c.time <= endSec);
  probe = null;  // 释放全量数组
  for (const c of candles) c.time = c.time * 1000;  // 原地转毫秒, 不再复制对象
  console.error(`[export] ${symbol} candles=${candles.length} ${new Date(candles[0].time).toISOString()} ~ ${new Date(candles[candles.length - 1].time).toISOString()}`);

  // 2. Context + 因子库 (与线上挖矿同一代码路径)
  const ctx = strategyEngine.buildContext(candles);

  // v4 跨资产: 从同一 K线库读对手币 (time,close), 只取轻量列防 OOM
  const xSymbol = symbol === 'ETHUSDT' ? 'BTCUSDT' : 'ETHUSDT';
  try {
    const kdb = new Database('/app/data/klines/klines.db', { readonly: true });
    const xBars = kdb.prepare(
      `SELECT time, close FROM klines_1m WHERE symbol = ? AND time >= ? AND time <= ? ORDER BY time ASC`
    ).all(xSymbol, warmupStartSec, endSec) as { time: number; close: number }[];
    kdb.close();
    if (xBars.length > 0) strategyEngine.attachCrossContext(ctx, xBars);
    console.error(`[export] cross ${xSymbol} bars=${xBars.length}`);
  } catch (e) {
    console.error(`[export] WARN: cross data unavailable (${e}), CROSS factors inactive`);
  }

  const FACTOR_LIB = strategyEngine.getFactorLibrary(ctx);

  // 3. regime 覆盖 (与 GridBacktestService.mine 一致, 用 regime-service 的 SQLite 缓存)
  const okxSymbol = symbol === 'BTCUSDT' ? 'BTC-USDT-SWAP' : symbol === 'ETHUSDT' ? 'ETH-USDT-SWAP' : symbol;
  const regimeDbPath = ['/app/regime-data/regime_cache.db',
    path.join(process.cwd(), 'apps/regime-service/data/regime_cache.db')].find(p => fs.existsSync(p));
  let regimeRows: { timestamp: number; regime: string }[] = [];
  if (regimeDbPath) {
    const db = new Database(regimeDbPath, { readonly: true });
    regimeRows = db.prepare(
      `SELECT timestamp, regime FROM regime_cache WHERE symbol = ? AND timestamp >= ? AND timestamp <= ? ORDER BY timestamp ASC`
    ).all(okxSymbol, warmupStartSec, endSec) as any[];
    db.close();
    console.error(`[export] regime cache rows=${regimeRows.length}`);
  } else {
    console.error('[export] WARN: no regime cache, using engine-calculated regime');
  }
  if (regimeRows.length > 0) {
    let ri = 0;
    let cur = 'SIDEWAYS';
    for (let i = 0; i < candles.length; i++) {
      const tSec = Math.floor(candles[i].time / 1000);
      while (ri < regimeRows.length && regimeRows[ri].timestamp <= tSec) {
        cur = regimeRows[ri].regime;
        ri++;
      }
      ctx.indicators['regime'][i] = cur;
    }
  }

  // 4. 因子实例列 (active × 阈值档)
  const instances: { col: string; fid: string; val: number }[] = [];
  for (const [fid, spec] of Object.entries<any>(factorsSpec.factors)) {
    if (!FACTOR_LIB[fid]) {
      console.error(`[export] WARN: factor ${fid} not in engine, skipped`);
      continue;
    }
    for (const v of spec.values) {
      instances.push({ col: `${fid}@${v}`, fid, val: Math.abs(v) });  // 与挖矿一致: Math.abs
    }
  }
  console.error(`[export] factor instances=${instances.length}`);

  // 5. 逐 bar 求值并流式写出 (跳过预热区)
  const outPath = `/app/data/factor-signals-${symbol}${outSuffix}.csv.gz`;
  const gz = zlib.createGzip({ level: 6 });
  const out = fs.createWriteStream(outPath);
  gz.pipe(out);
  const write = (s: string) => new Promise<void>(res => { gz.write(s) ? res() : gz.once('drain', res); });

  const header = ['time', 'open', 'high', 'low', 'close', 'regime', 'session',
    ...instances.map(x => x.col)].join(',');
  await write(header + '\n');

  const firstOut = Math.max(WARMUP_BARS, 50);
  let rows = 0;
  for (let i = firstOut; i < candles.length; i++) {
    const c = candles[i];
    const cells: (string | number)[] = [
      Math.floor(c.time / 1000), c.open, c.high, c.low, c.close,
      ctx.indicators['regime'][i], ctx.indicators['session'][i],
    ];
    for (const inst of instances) {
      let r = 0;
      try { r = FACTOR_LIB[inst.fid].logic(i, ctx as any, inst.val); } catch { r = 0; }
      cells.push(r);
    }
    await write(cells.join(',') + '\n');
    rows++;
    if (rows % 50000 === 0) console.error(`[export] ${rows} rows...`);
  }
  // 等输出文件流真正落盘关闭 (只等 gz.end 会在 process.exit 时截断 gzip 尾块)
  await new Promise<void>((res, rej) => {
    out.on('close', () => res());
    out.on('error', rej);
    gz.end();
  });
  console.error(`[export] DONE rows=${rows} -> ${outPath}`);
}

// klineSqliteService 的 flush 定时器会让进程完成后不退出 (docker exec 僵死),
// 显式退出
main().then(() => process.exit(0))
  .catch(e => { console.error(e); process.exit(1); });
