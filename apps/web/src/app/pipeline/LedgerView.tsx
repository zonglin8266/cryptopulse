'use client';

/** Stage 4 前向账本 — 全站唯一允许绿色的页面; 晋级/淘汰线固定展示。
 *  上半部: shadow 通道 (现行), 显示 family 全部在验成员 (含 0 样本"等首笔");
 *  下半部: 旧 webhook 通道 (2026-07-14 冻结), 仅历史参考。 */
import React from 'react';
import { QBadge, VerdictBadge, WilsonCell, useNgFetch } from './ui';

interface LedgerRow {
  strategy: string; strategy_id?: string | null; symbol?: string | null;
  n: number; wins: number; wr: number;
  wilson_lb: number; wilson_ub: number; ev: number; z: number; verdict: string;
}

interface ShadowMetrics {
  n: number; wins: number; wr: number; wilson_lb: number; wilson_ub: number;
  ev: number; z: number; days: number;
}

interface ShadowEntry {
  candidate_version_id: string; strategy_id: string; strategy_name: string;
  symbol: string; direction: string; duration_min: number;
  event: ShadowMetrics; cluster: ShadowMetrics;
  max_cluster_size: number; delivery_complete: boolean;
  bh_fdr_q: number; verdict: 'PROMOTE' | 'ELIMINATE' | 'OBSERVE';
}

interface FamilyMember {
  strategy_id: string; name: string; candidate_version_id: string;
  symbol: string; direction: string; duration_min: number;
}

interface ShadowLedgerResp {
  ledger: {
    generated_at_utc?: string; payout?: number; breakeven?: number;
    configured_members?: number; observed_members?: number;
    unobserved_members?: FamilyMember[]; total?: number;
    thresholds?: {
      promote_n: number; promote_z: number; eliminate_n: number;
      min_validation_days: number; fdr_alpha: number;
    };
    entries?: ShadowEntry[]; family_status?: string;
  };
  report_status?: string;
}

const DIR_LABEL: Record<string, string> = { PUT: '买跌', CALL: '买涨' };
const VERDICT_LABEL: Record<string, string> = {
  PROMOTE: '晋级', ELIMINATE: '淘汰', OBSERVE: '采样中', PILOT: '试点',
};

function ShadowSection({ onInspect }: { onInspect?: (id: string) => void }) {
  const { data, err } = useNgFetch<ShadowLedgerResp>('/api/shadow-ledger', 60_000);
  if (err) return <div className="text-red-400 text-sm">newguess API 不可达: {err}</div>;
  if (!data) return <div className="text-gray-500 text-sm">加载中…</div>;
  const led = data.ledger || {};
  const entries = led.entries || [];
  const waiting = led.unobserved_members || [];
  const th = led.thresholds;
  const be = led.breakeven ?? (1 / 1.8);
  const genAt = led.generated_at_utc
    ? new Date(led.generated_at_utc).toLocaleString('zh-CN', { hour12: false })
    : '—';
  const nameOf = (full: string, id: string) => full || id;
  return (
    <div>
      <div className="text-xs text-gray-400 mb-1 font-mono">
        shadow 前向通道 (现行) · 在验 {led.configured_members ?? '—'} 个 · 已有样本{' '}
        {entries.length} 个 · 等首笔 {waiting.length} 个 · 事件累计 {led.total ?? '—'}
      </div>
      <div className="text-xs text-gray-500 mb-3 font-mono">
        payout={led.payout ?? 0.8} (盈亏平衡 {(be * 100).toFixed(1)}%) ·
        试点: 簇n≥{(th as { pilot_n?: number })?.pilot_n ?? 20} & 簇胜率≥60% & EV&gt;0 &
        ≥{th?.min_validation_days ?? 3}天 (上线后每5场&lt;3胜自动回炉) ·
        晋级: 独立簇n≥{th?.promote_n ?? 50} & EV&gt;0 & z≥{th?.promote_z ?? 2} &
        Wilson下界过线 & ≥{th?.min_validation_days ?? 3}天 & q≤{th?.fdr_alpha ?? 0.1} ·
        报告 {genAt}{data.report_status === 'STALE' && (
          <span className="text-yellow-400 ml-1" title="有新样本入账, 裁决报告每 6 小时刷新一次">
            (有新样本待刷新)
          </span>
        )}
      </div>
      <table className="text-xs w-full">
        <thead className="text-gray-500 text-left">
          <tr>
            <th className="py-1 pr-3">策略</th>
            <th className="pr-3">币种</th>
            <th className="pr-3">方向</th>
            <th className="pr-3">时长</th>
            <th className="pr-3" title="原始事件数 / 去伪复制后的独立簇数 (裁决按簇算)">事件/簇</th>
            <th className="pr-3" title="独立簇口径胜率">簇胜率</th>
            <th className="pr-3">Wilson区间</th>
            <th className="pr-3">EV/笔</th>
            <th className="pr-3">z</th>
            <th className="pr-3">q</th>
            <th>判定</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.candidate_version_id} className="border-t border-gray-800/60 text-gray-300">
              <td className="py-1 pr-3 font-mono text-[11px]">
                {onInspect ? (
                  <button
                    onClick={() => onInspect(e.strategy_id)}
                    title="查看该策略的生命周期进度与调度体检单"
                    className="text-left hover:text-blue-300 hover:underline"
                  >
                    {nameOf(e.strategy_name, e.strategy_id)}
                  </button>
                ) : nameOf(e.strategy_name, e.strategy_id)}
              </td>
              <td className="pr-3">{e.symbol.replace('USDT', '')}</td>
              <td className="pr-3">{DIR_LABEL[e.direction] || e.direction}</td>
              <td className="pr-3">{e.duration_min}m</td>
              <td className="pr-3 font-mono text-gray-400">{e.event.n}/{e.cluster.n}</td>
              <td className="pr-3"><WilsonCell wr={e.cluster.wr} n={e.cluster.n} /></td>
              <td className="pr-3 font-mono text-gray-400">
                {(e.cluster.wilson_lb * 100).toFixed(1)}%~{(e.cluster.wilson_ub * 100).toFixed(1)}%
              </td>
              <td className={`pr-3 font-mono ${e.cluster.ev > 0 ? 'text-gray-200' : 'text-gray-500'}`}>
                {e.cluster.ev >= 0 ? '+' : ''}{e.cluster.ev.toFixed(3)}
              </td>
              <td className="pr-3 font-mono">{e.cluster.z.toFixed(2)}</td>
              <td className="pr-3"><QBadge q={e.bh_fdr_q} /></td>
              <td><VerdictBadge v={VERDICT_LABEL[e.verdict] || e.verdict} /></td>
            </tr>
          ))}
          {waiting.map((m) => (
            <tr key={m.candidate_version_id} className="border-t border-gray-800/40 text-gray-500">
              <td className="py-1 pr-3 font-mono text-[11px]">
                {onInspect ? (
                  <button
                    onClick={() => onInspect(m.strategy_id)}
                    className="text-left hover:text-blue-300 hover:underline"
                  >
                    {nameOf(m.name, m.strategy_id)}
                  </button>
                ) : nameOf(m.name, m.strategy_id)}
              </td>
              <td className="pr-3">{m.symbol.replace('USDT', '')}</td>
              <td className="pr-3">{DIR_LABEL[m.direction] || m.direction}</td>
              <td className="pr-3">{m.duration_min}m</td>
              <td className="pr-3 font-mono">0/0</td>
              <td className="pr-3 font-mono">—</td>
              <td className="pr-3 font-mono">—</td>
              <td className="pr-3 font-mono">—</td>
              <td className="pr-3 font-mono">—</td>
              <td className="pr-3 font-mono">—</td>
              <td>
                <span className="px-2 py-0.5 rounded text-xs bg-gray-800/70 text-gray-500"
                  title="策略已在验证监听中, 但触发条件尚未满足过, 还没有第一笔样本">
                  等首笔
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LegacySection({ onInspect }: { onInspect?: (id: string) => void }) {
  const { data, err } = useNgFetch<{
    payout: number; rows: LedgerRow[];
    promote_n?: number; promote_z?: number; eliminate_n?: number;
  }>('/api/ledger', 60_000);
  const [open, setOpen] = React.useState(false);
  if (err || !data) return null;
  const { rows, payout } = data;
  const be = 1 / (1 + payout);
  const totN = rows.reduce((s, r) => s + r.n, 0);
  const totW = rows.reduce((s, r) => s + r.wins, 0);
  return (
    <div className="mt-8 border-t border-gray-800 pt-3">
      <button
        onClick={() => setOpen(!open)}
        className="text-xs text-gray-500 hover:text-gray-300 font-mono"
      >
        {open ? '▾' : '▸'} 旧 webhook 通道账本 (2026-07-14 冻结, 仅历史参考) ·{' '}
        {rows.length} 个策略 · n={totN}
      </button>
      {open && (
        <table className="text-xs w-full mt-2">
          <thead className="text-gray-500 text-left">
            <tr>
              <th className="py-1 pr-3">策略</th>
              <th className="pr-3">币种</th>
              <th className="pr-3">前向胜率</th>
              <th className="pr-3">Wilson区间</th>
              <th className="pr-3">EV/笔</th>
              <th className="pr-3">z</th>
              <th>判定</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-t border-gray-800/60 text-gray-300">
                <td className="py-1 pr-3 font-mono text-[11px]">
                  {r.strategy_id && onInspect ? (
                    <button
                      onClick={() => onInspect(r.strategy_id!)}
                      title="查看该策略的生命周期进度与调度体检单"
                      className="text-left hover:text-blue-300 hover:underline"
                    >
                      {r.strategy}
                    </button>
                  ) : (
                    r.strategy
                  )}
                  {!r.strategy_id && (
                    <span className="text-gray-600 ml-1" title="无 strategy_id 的老账 (策略已删或迁移前), 按名字分组">†</span>
                  )}
                </td>
                <td className="pr-3">{(r.symbol || '—').replace('USDT', '')}</td>
                <td className="pr-3"><WilsonCell wr={r.wr} n={r.n} /></td>
                <td className="pr-3 font-mono text-gray-400">
                  {(r.wilson_lb * 100).toFixed(1)}%~{(r.wilson_ub * 100).toFixed(1)}%
                </td>
                <td className={`pr-3 font-mono ${r.ev > 0 ? 'text-gray-200' : 'text-gray-500'}`}>
                  {r.ev >= 0 ? '+' : ''}{r.ev.toFixed(3)}
                </td>
                <td className="pr-3 font-mono">{r.z.toFixed(2)}</td>
                <td><VerdictBadge v={r.verdict} /></td>
              </tr>
            ))}
            <tr className="border-t border-gray-700 text-gray-400 font-mono">
              <td className="py-1 pr-3">合计</td>
              <td />
              <td className="pr-3">{totN ? <WilsonCell wr={totW / totN} n={totN} /> : '—'}</td>
              <td colSpan={4} />
            </tr>
          </tbody>
        </table>
      )}
      <div className="text-xs text-gray-600 mt-1">
        该通道 2026-07-14 起停止进新样本 (观察策略改走上方 shadow 独立采集)。
      </div>
    </div>
  );
}

export default function LedgerView({ onInspect }: { onInspect?: (id: string) => void }) {
  return (
    <div>
      <ShadowSection onInspect={onInspect} />
      <LegacySection onInspect={onInspect} />
    </div>
  );
}
