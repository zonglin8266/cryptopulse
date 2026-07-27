'use client';

/** 策略库 — 全部币种全部策略(含禁用)的清单与启停。
 *  启用走纪律闸门: 未经前向账本晋级的策略只应用于 recorder 纸面采集。
 *  回测胜率一律灰色小字展示 (历史标签已被证伪, 仅供辨识)。 */
import React from 'react';
import { useNgFetch } from './ui';

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';
const SYMBOLS = ['BTCUSDT', 'ETHUSDT'] as const;

interface Strategy {
  id: string; name: string; description?: string;
  direction: 'long' | 'short'; holdingPeriod?: string;
  enabled: boolean; regimes?: string[]; sessions?: string[];
  historicalWinRate?: number; historicalTrades?: number;
  stats?: { totalTrades: number; wins: number; winRate: number };
  symbol: string; // 前端拉取时标注
}
interface LedgerRow {
  strategy: string; strategy_id?: string | null;
  n: number; wr: number; verdict: string;
}

const symShort = (s: string) => s.replace('USDT', '');

export default function StrategyView({ onInspect }: { onInspect?: (id: string) => void }) {
  const [list, setList] = React.useState<Strategy[] | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [symFilter, setSymFilter] = React.useState<string>('全部');
  const [hpFilter, setHpFilter] = React.useState<string>('全部');
  const { data: ledger } = useNgFetch<{ rows: LedgerRow[] }>('/api/ledger');

  const load = React.useCallback(() => {
    Promise.all(
      SYMBOLS.map((sym) =>
        fetch(`${API}/api/strategies?symbol=${sym}`)
          .then((r) => r.json())
          .then((d) => (d.data?.strategies || []).map((s: Strategy) => ({ ...s, symbol: sym })))
          .catch(() => [])
      )
    )
      .then((lists) => { setList(lists.flat()); setErr(null); })
      .catch((e) => setErr(String(e)));
  }, []);
  React.useEffect(load, [load]);

  const toggle = async (s: Strategy) => {
    if (!s.enabled) {
      const ok = window.confirm(
        `启用「${s.name}」(${symShort(s.symbol)} ${s.holdingPeriod || '10m'})?\n\n` +
        '该策略是否已通过前向账本晋级？\n' +
        '未晋级策略只应用于 recorder 纸面采集 (下注推送保持关闭)。\n' +
        '注意: 启用越多, 单策略前向样本积累越慢。');
      if (!ok) return;
    }
    setBusy(s.id);
    try {
      await fetch(`${API}/api/strategies/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: s.id, enabled: !s.enabled, symbol: s.symbol }),
      });
      load();
    } finally {
      setBusy(null);
    }
  };

  // 只按 id 精确匹配。无 id 的账本行属于已删/迁移前策略, 不得按名字模糊
  // 归属 — NGW 编号会跨代复用, 模糊匹配曾把死策略战绩挂到新策略头上。
  const fwdOf = (s: Strategy) =>
    ledger?.rows?.find((r) => r.strategy_id === s.id);

  const remove = async (s: Strategy) => {
    const ok = window.confirm(
      `删除「${s.name}」(${symShort(s.symbol)} ${s.holdingPeriod || '10m'})?\n\n` +
      '将从策略库永久移除 (持久化, 重启不恢复)。\n' +
      '它已积累的前向账本历史仍保留在账本页。');
    if (!ok) return;
    setBusy(s.id);
    try {
      await fetch(
        `${API}/api/strategies/${encodeURIComponent(s.id)}?symbol=${s.symbol}`,
        { method: 'DELETE' });
      load();
    } finally {
      setBusy(null);
    }
  };

  if (err) return <div className="text-red-400 text-sm">cryptopulse API 不可达: {err}</div>;
  if (!list) return <div className="text-gray-500 text-sm">加载中…</div>;

  const hps = ['全部', ...Array.from(new Set(list.map((s) => s.holdingPeriod || '10m')))
    .sort((a, b) => parseInt(a) - parseInt(b))];
  const shown = list
    .filter((s) => symFilter === '全部' || s.symbol === symFilter)
    .filter((s) => hpFilter === '全部' || (s.holdingPeriod || '10m') === hpFilter)
    .sort((a, b) => Number(b.enabled) - Number(a.enabled)
      || a.symbol.localeCompare(b.symbol)
      || parseInt(a.holdingPeriod || '10') - parseInt(b.holdingPeriod || '10'));
  return (
    <div>
      <div className="flex flex-wrap gap-2 mb-2">
        {['全部', ...SYMBOLS].map((sym) => (
          <button key={sym} onClick={() => setSymFilter(sym)}
            className={`px-3 py-1 rounded text-sm ${symFilter === sym ? 'bg-emerald-800 text-emerald-100' : 'bg-gray-800 text-gray-400'}`}>
            {sym === '全部' ? '全部币种' : symShort(sym)}
          </button>
        ))}
        <span className="mx-1" />
        {hps.map((hp) => (
          <button key={hp} onClick={() => setHpFilter(hp)}
            className={`px-3 py-1 rounded text-sm ${hpFilter === hp ? 'bg-blue-800 text-blue-100' : 'bg-gray-800 text-gray-400'}`}>
            {hp === '全部' ? '全部周期' : hp}
          </button>
        ))}
      </div>
      <div className="text-xs text-gray-400 mb-2">
        显示 {shown.length} / {list.length} · 启用 {list.filter((s) => s.enabled).length} ·
        启用策略产生信号 → recorder 纸面记账; 是否值得下注由前向账本裁决。
        <span className="text-gray-600 ml-2">回测数字仅供辨识 (历史标签含入场价偏差, 已证伪)。</span>
      </div>
      <table className="text-xs w-full">
        <thead className="text-gray-500 text-left">
          <tr>
            <th className="py-1 pr-3">策略</th>
            <th className="pr-3">币种</th>
            <th className="pr-3">周期</th>
            <th className="pr-3">方向</th>
            <th className="pr-3">行情</th>
            <th className="pr-3 text-gray-600">回测(不可信)</th>
            <th className="pr-3">前向战绩</th>
            <th>启停</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((s) => {
            const fwd = fwdOf(s);
            return (
              <tr key={`${s.symbol}:${s.id}`}
                  className={`border-t border-gray-800/60 ${s.enabled ? 'text-gray-300' : 'text-gray-600'}`}>
                <td className="py-1 pr-3 font-mono text-[11px]">{s.name}</td>
                <td className="pr-3">{symShort(s.symbol)}</td>
                <td className="pr-3 font-mono">{s.holdingPeriod || '10m'}</td>
                <td className="pr-3">
                  <span className={s.direction === 'long' ? 'text-gray-300' : 'text-gray-400'}>
                    {s.direction === 'long' ? '看涨' : '看跌'}
                  </span>
                </td>
                <td className="pr-3 text-[11px]">{(s.regimes || []).join(',') || '—'}</td>
                <td className="pr-3 text-gray-600 font-mono text-[11px]">
                  {s.historicalWinRate ?? '—'}% n={s.historicalTrades ?? '—'}
                </td>
                <td className="pr-3 font-mono">
                  {fwd && onInspect ? (
                    <button
                      onClick={() => onInspect(s.id)}
                      title="查看生命周期进度与调度体检单"
                      className="hover:text-blue-300 hover:underline"
                    >
                      {`${(fwd.wr * 100).toFixed(0)}% n=${fwd.n} ${fwd.verdict}`}
                    </button>
                  ) : fwd ? `${(fwd.wr * 100).toFixed(0)}% n=${fwd.n} ${fwd.verdict}` :
                    (s.enabled ? '攒样本中' : '—')}
                </td>
                <td className="whitespace-nowrap">
                  <button
                    onClick={() => toggle(s)}
                    disabled={busy === s.id}
                    className={`px-2 py-0.5 rounded text-xs ${
                      s.enabled
                        ? 'bg-gray-700 text-gray-200 hover:bg-gray-600'
                        : 'bg-gray-900 text-gray-500 border border-gray-700 hover:text-gray-300'
                    }`}
                  >
                    {busy === s.id ? '…' : s.enabled ? '停用' : '启用'}
                  </button>
                  {!s.enabled && (
                    <button
                      onClick={() => remove(s)}
                      disabled={busy === s.id}
                      title="从策略库删除 (先停用才可删)"
                      className="ml-1 px-2 py-0.5 rounded text-xs bg-gray-900 text-red-900 border border-gray-800 hover:text-red-400 hover:border-red-900"
                    >
                      删
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
