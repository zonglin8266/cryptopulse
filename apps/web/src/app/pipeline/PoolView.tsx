'use client';

/** 代际池 & 研究结果 — 训练/验证 vs 前向对照 + 代际报告。 */
import React from 'react';
import { Md, useNgFetch } from './ui';

interface PoolMember {
  name: string; slice: string; n_test: number; wr_test: number;
  wilson_lb: number; q: number; strategy_id: string; live_name: string;
}
interface Pool {
  generation: number; n_trials: number; members: PoolMember[];
}
interface LedgerRow {
  strategy: string; strategy_id?: string | null; n: number; wr: number;
}

export default function PoolView({ onInspect }: { onInspect?: (id: string) => void }) {
  const { data: poolData } = useNgFetch<{ pool: Pool | null }>('/api/pool');
  const { data: ledger } = useNgFetch<{ rows: LedgerRow[] }>('/api/ledger');
  const { data: gen } = useNgFetch<{ markdown: string }>(
    '/api/reports/generation_report.md');

  const pool = poolData?.pool;
  return (
    <div>
      {!pool ? (
        <div className="text-gray-500 text-sm mb-4">
          代际池为空 — 只有研究窗与 30 天验证都通过的组合才进入本轮前向
          (`python3 -m newguess pool --apply`)。
        </div>
      ) : (
        <div className="mb-4">
          <div className="text-xs text-gray-400 mb-2 font-mono">
            第 {pool.generation} 代 · N_trials={pool.n_trials?.toLocaleString()} ·
            成员 {pool.members.length}/8
          </div>
          <table className="text-xs w-full">
            <thead className="text-gray-500 text-left">
              <tr>
                <th className="py-1 pr-3">策略</th>
                <th className="pr-3">验证胜率</th>
                <th className="pr-3">前向胜率</th>
                <th>差值(残余过拟合)</th>
              </tr>
            </thead>
            <tbody>
              {pool.members.map((m, i) => {
                const fwd = ledger?.rows?.find((r) =>
                  r.strategy_id === m.strategy_id ||
                  r.strategy.includes(m.strategy_id) ||
                  m.live_name.includes(r.strategy));
                const diff = fwd && fwd.n >= 30 ? m.wr_test - fwd.wr : null;
                return (
                  <tr key={i} className="border-t border-gray-800/60 text-gray-300">
                    <td className="py-1 pr-3 font-mono text-[11px]">
                      {onInspect ? (
                        <button
                          onClick={() => onInspect(m.strategy_id)}
                          title="查看生命周期进度与调度体检单"
                          className="hover:text-blue-300 hover:underline"
                        >
                          {m.strategy_id}
                        </button>
                      ) : m.strategy_id}
                    </td>
                    <td className="pr-3 font-mono">
                      {(m.wr_test * 100).toFixed(1)}%
                      <span className="text-gray-500 text-xs ml-1">n={m.n_test}</span>
                    </td>
                    <td className="pr-3 font-mono">
                      {fwd ? `${(fwd.wr * 100).toFixed(1)}% (n=${fwd.n})` : '攒样本中'}
                    </td>
                    <td className="font-mono text-gray-400">
                      {diff !== null ? `${diff >= 0 ? '+' : ''}${(diff * 100).toFixed(1)}pp` : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="border-t border-gray-800 pt-3">
        {gen?.markdown ? <Md text={gen.markdown} /> : (
          <div className="text-gray-600 text-sm">代际报告未生成 (generation-report)。</div>
        )}
      </div>
    </div>
  );
}
