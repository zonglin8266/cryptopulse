'use client';

/** Stage 2 挖掘结果 — 验证集数字, 默认按 q标准 升序 (并列按 Wilson 下界);
 *  训练胜率只做灰色小字 (红线 2)。
 *  数据集维度 = 币种 x 视界: 主线 (data/mining-rows.json) + data/variants/<tag>/。
 *  合约腿已判死 (全视界 FDR 幸存 0, 10bps 成本吃光边缘) — 界面不再展示,
 *  离线证据保留在 reports/*stage2b* 与 data/*futures*。 */
import React from 'react';
import { QBadge, WilsonCell, useNgFetch } from './ui';

interface BinRow {
  name: string; slice: string; n: number; wr: number; wilson_lb: number;
  z: number; q: number; q_sel?: number; train_wr: number; windows: number;
}
interface VenueDoc {
  n_trials: number; bonferroni_z?: number; windows?: number;
  symbol?: string | null; hold_bars?: number | null;
  rows: BinRow[];
}
interface VariantEntry {
  tag: string; symbol: string; hold: number | null;
  binary: VenueDoc | null;
}
interface MiningData {
  binary: VenueDoc | null;
  variants?: VariantEntry[];
}
interface LifecycleStrat {
  strategy_id: string | null;
  origin: { kind: string; tag?: string; name?: string } | null;
}

function dsLabel(symbol: string, hold: number | null) {
  const sym = symbol === 'BTCUSDT' ? 'BTC' : symbol === 'ETHUSDT' ? 'ETH' : symbol;
  return hold ? `${sym} · ${hold}m` : sym;
}

export default function MiningView({ onInspect }: { onInspect?: (id: string) => void }) {
  const { data, err } = useNgFetch<MiningData>('/api/mining');
  const { data: lifecycle } = useNgFetch<{ strategies: LifecycleStrat[] }>('/api/lifecycle');
  const [dsKey, setDsKey] = React.useState('main');
  // 挖掘组合 → 已部署策略: 按 (数据集tag, 组合名) 匹配观察池出身
  const deployedOf = React.useMemo(() => {
    const m = new Map<string, string>();
    for (const s of lifecycle?.strategies ?? []) {
      if (s.strategy_id && s.origin?.name) {
        m.set(`${s.origin.tag ?? 'main'}:${s.origin.name}`, s.strategy_id);
      }
    }
    return m;
  }, [lifecycle]);
  if (err) return <div className="text-red-400 text-sm">newguess API 不可达: {err}</div>;
  if (!data) return <div className="text-gray-500 text-sm">加载中…</div>;

  const datasets: { key: string; label: string; binary: VenueDoc | null }[] = [
    { key: 'main', label: 'BTC · 10m (主线)', binary: data.binary },
    ...(data.variants ?? []).map((v) => ({
      key: v.tag,
      label: dsLabel(v.symbol, v.hold),
      binary: v.binary,
    })),
  ].sort((a, b) => (a.key === 'main' ? -1 : b.key === 'main' ? 1 : a.label.localeCompare(b.label)));

  const ds = datasets.find((x) => x.key === dsKey) ?? datasets[0];
  const d = ds.binary;
  return (
    <div>
      <div className="flex flex-wrap gap-2 mb-3">
        {datasets.map((x) => (
          <button
            key={x.key}
            onClick={() => setDsKey(x.key)}
            className={`px-3 py-1 rounded text-sm ${ds.key === x.key ? 'bg-emerald-800 text-emerald-100' : 'bg-gray-800 text-gray-400'}`}
          >
            {x.label}
          </button>
        ))}
      </div>
      {!d ? (
        <div className="text-gray-500 text-sm">
          尚无数据 — 先跑 `python3 -m newguess mine` 或 scripts/run_multi_horizon.py
        </div>
      ) : (
        <>
          <div className="text-xs text-gray-400 mb-2 font-mono">
            N_trials = {d.n_trials.toLocaleString()}
            {d.bonferroni_z != null && ` · Bonferroni z阈值 ${d.bonferroni_z.toFixed(2)}`}
            {' · 入选进验证 '}{d.rows.length}
            {' · FDR幸存(严格) '}{d.rows.filter((r) => r.q < 0.1).length}
            {' · FDR幸存(标准) '}{d.rows.filter((r) => (r.q_sel ?? 1) < 0.1).length}
          </div>
          <div className="overflow-x-auto">
            <table className="text-xs w-full">
              <thead className="text-gray-500 text-left">
                <tr>
                  <th className="py-1 pr-3">组合</th>
                  <th className="pr-3">切片</th>
                  <th className="pr-3">验证胜率</th>
                  <th className="pr-3" title="验证集交易数 / 验证总天数 (窗数x15d) — 日均触发频率">笔/天</th>
                  <th className="pr-3" title="m = N_trials (训练窗全部检验数) — 晋级判据">q严格</th>
                  <th className="pr-3" title="m = 入选进验证的检验数 — 教科书口径, 仅对照">q标准</th>
                  <th className="pr-3">z</th>
                  <th className="pr-3 text-gray-600">训练窗(仅对照)</th>
                  <th>窗数</th>
                </tr>
              </thead>
              <tbody>
                {[...d.rows]
                  .sort((a, b) =>
                    ((a.q_sel ?? a.q) - (b.q_sel ?? b.q)) ||
                    a.q - b.q ||
                    b.wilson_lb - a.wilson_lb)
                  .slice(0, 60)
                  .map((r, i) => (
                    <tr key={i} className="border-t border-gray-800/60 text-gray-300">
                      <td className="py-1 pr-3 font-mono text-[11px]">
                        {r.name}
                        {(() => {
                          const sid = deployedOf.get(`${ds.key}:${r.name}`);
                          return sid ? (
                            <button
                              onClick={() => onInspect?.(sid)}
                              title="该组合已部署为观察策略, 点击查看进度"
                              className="ml-1.5 px-1 py-0.5 rounded border border-blue-900 bg-blue-950/60 text-blue-300 text-[10px] hover:border-blue-700"
                            >
                              已部署→
                            </button>
                          ) : null;
                        })()}
                      </td>
                      <td className="pr-3">{r.slice}</td>
                      <td className="pr-3">
                        <WilsonCell wr={r.wr} n={r.n} lb={r.wilson_lb} />
                      </td>
                      <td className={`pr-3 font-mono ${r.n / ((d.windows ?? 20) * 15) >= 1 ? 'text-emerald-400' : 'text-gray-500'}`}>
                        {(r.n / ((d.windows ?? 20) * 15)).toFixed(1)}
                      </td>
                      <td className="pr-3"><QBadge q={r.q} /></td>
                      <td className="pr-3">
                        {r.q_sel != null
                          ? <QBadge q={r.q_sel} />
                          : <span className="text-gray-600">—</span>}
                      </td>
                      <td className="pr-3 font-mono">{r.z.toFixed(2)}</td>
                      <td className="pr-3 text-gray-600 font-mono text-[11px]">
                        {`${(r.train_wr * 100).toFixed(0)}%`}
                      </td>
                      <td className="text-gray-500">{r.windows}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          {d.rows.filter((r) => r.q < 0.1).length === 0 && (
            <div className="mt-3 text-xs text-yellow-200/80 border border-yellow-800/50 rounded p-2">
              无严格口径幸存者 — 头部组合为观察名单 (q标准 过线的也只是"值得前向验证"),
              上钱前必须过前向账本; 铁律 10: 不许对同一批数据再挖到出阳性。
            </div>
          )}
        </>
      )}
    </div>
  );
}
