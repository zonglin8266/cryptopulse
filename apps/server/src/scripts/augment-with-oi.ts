/**
 * 从 Binance 期货公开接口拉取 5m OI 历史、Taker 多空比、资金费率，并与 signals-with-context.json 按时间对齐
 * 输出: signals-with-context+oi.json
 */

import * as fs from 'fs';

interface Sig { time: number; [k: string]: any }

const SYMBOL = 'BTCUSDT';
const PERIOD = '5m';
const BASE = 'https://fapi.binance.com';

async function sleep(ms:number){ return new Promise(r=>setTimeout(r,ms)); }

async function fetchAll(path: string, params: Record<string, any>, tsFrom: number, tsTo: number, stepMs: number) {
  const out: any[] = [];
  let start = tsFrom;
  while (start < tsTo) {
    const end = Math.min(tsTo, start + stepMs - 1);
    const url = new URL(path, BASE);
    url.search = new URLSearchParams({ ...params, startTime: String(start), endTime: String(end), limit: '500' }).toString();
    const res = await fetch(url.toString());
    if (!res.ok) throw new Error(`HTTP ${res.status} ${path}`);
    const data = await res.json();
    if (Array.isArray(data) && data.length) out.push(...data);
    start = end + 1;
    await sleep(120);
  }
  return out;
}

function toMap<T extends { timestamp?: number; time?: number }>(rows: T[], key: 'timestamp'|'time' = 'timestamp') {
  const m = new Map<number, T>();
  for (const r of rows) {
    const t = (r as any)[key];
    if (typeof t === 'number') m.set(t, r);
  }
  return m;
}

async function main(){
  const signals: Sig[] = JSON.parse(fs.readFileSync('signals-with-context.json','utf-8'));
  const minT = Math.min(...signals.map(s=>s.time)) - 60*60*1000; // 提前1h
  const maxT = Math.max(...signals.map(s=>s.time)) + 6*60*60*1000; // 延后6h

  const step = 500 * 5 * 60 * 1000; // 每批500根5m

  // 尝试拉取 OI 历史（失败则跳过）
  const oiMap = new Map<number, number>();
  try {
    console.log('📥 拉取 OI 历史...');
    const oiRows = await fetchAll('/futures/data/openInterestHist', { symbol: SYMBOL, period: PERIOD }, minT, maxT, step);
    for (const r of oiRows) {
      const t = Number(r.timestamp);
      const v = Number(r.sumOpenInterest);
      oiMap.set(t, v);
    }
  } catch (e) {
    console.log('⚠️ OI接口不可用，跳过OI，仅使用Taker与资金费');
  }

  // Taker 多空比（失败则跳过）
  const tlrMap = new Map<number, number>();
  try {
    console.log('📥 拉取 Taker 多空比...');
    const tlrRows = await fetchAll('/futures/data/takerlongshortRatio', { symbol: SYMBOL, period: PERIOD }, minT, maxT, step);
    for (const r of tlrRows) {
      const t = Number(r.timestamp);
      const ratio = Number(r.buySellRatio); // >1 多强, <1 空强
      tlrMap.set(t, ratio);
    }
  } catch (e) {
    console.log('⚠️ Taker多空比接口不可用，跳过');
  }

  // 资金费（失败则置为空集合）
  let fundTimes: Array<{time:number; rate:number}> = [];
  try {
    console.log('📥 拉取资金费率...');
    const fundRows = await fetchAll('/fapi/v1/fundingRate', { symbol: SYMBOL }, minT - 3*24*60*60*1000, maxT + 3*24*60*60*1000, 7*24*60*60*1000);
    fundTimes = (fundRows as any[]).map(r => ({ time: Number(r.fundingTime), rate: Number(r.fundingRate) }));
    fundTimes.sort((a,b)=> a.time - b.time);
  } catch (e) {
    console.log('⚠️ 资金费接口不可用，将不使用资金费上下文');
  }

  // 辅助：找到离信号最近的资金费结算时间与绝对费率
  function fundingContext(ts: number){
    if (!fundTimes.length) return { minutesToFunding: 9999, fundingAbs: 0 };
    let lo=0, hi=fundTimes.length-1, ans=-1;
    while (lo<=hi){ const mid=(lo+hi)>>1; if (fundTimes[mid].time>=ts){ ans=mid; hi=mid-1; } else lo=mid+1; }
    // ans 为第一个 >= ts 的资金费记录
    const prev = ans>0? fundTimes[ans-1] : null;
    const next = ans>=0? fundTimes[ans]: null;
    const distPrev = prev? (ts - prev.time) : Infinity;
    const distNext = next? (next.time - ts) : Infinity;
    const nearest = (distPrev < distNext) ? prev : next;
    const minutesToNearest = Math.round(Math.min(distPrev, distNext) / 60000);
    const absRate = nearest? Math.abs(nearest.rate) : 0;
    return { minutesToFunding: minutesToNearest, fundingAbs: absRate };
  }

  // 为每个信号补充 OI 与 Taker 比率与资金费上下文
  const out = signals.map(s => {
    const t = s.time - (s.time % (5*60*1000)); // 对齐到5m
    const oi = oiMap.get(t);
    const tlr = tlrMap.get(t);
    // 计算 OI 短期变化
    const oi_prev = oiMap.get(t - 5*60*1000) ?? oi;
    const oi_prev3 = oiMap.get(t - 3*5*60*1000) ?? oi_prev;
    const oi_prev6 = oiMap.get(t - 6*5*60*1000) ?? oi_prev3;
    const oiDelta1 = (oi && oi_prev) ? (oi - oi_prev) / oi_prev * 100 : 0;
    const oiDelta3 = (oi && oi_prev3) ? (oi - oi_prev3) / oi_prev3 * 100 : 0;
    const oiDelta6 = (oi && oi_prev6) ? (oi - oi_prev6) / oi_prev6 * 100 : 0;

    const { minutesToFunding, fundingAbs } = fundingContext(s.time);

    return {
      ...s,
      oi: oi ?? null,
      oiDelta1: Math.round((oiDelta1||0)*100)/100,
      oiDelta3: Math.round((oiDelta3||0)*100)/100,
      oiDelta6: Math.round((oiDelta6||0)*100)/100,
      takerLongShort: tlr ?? null,
      minutesToFunding,
      fundingAbs: Math.round((fundingAbs||0)*1e6)/1e6,
    }
  });

  fs.writeFileSync('signals-with-context+oi.json', JSON.stringify(out, null, 2));
  console.log('✅ 已保存 signals-with-context+oi.json');
}

main().catch(e=>{ console.error(e); process.exit(1); });
