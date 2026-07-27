'use client';

/** 策略工厂首页视图。
 *  回答四个问题: 当前市场状态、谁能上场、谁在冷却/退休、每个动作为什么发生。
 *  数据: recorder /api/lifecycle (策略为中心的聚合, 只读)。
 *  5 笔 block 只做健康检查; STRICT_QUALIFIED 只作为 evidence_tier 徽标。 */
import React from 'react';
import { WilsonCell, useNgFetch } from './ui';
import {
  LIFECYCLE_STAGE_SUMMARIES,
  STAGE_BADGE,
  STAGE_LABEL,
  countStrategiesByStage,
  lifecycleNextAction,
} from './lifecycleModel';
import type { LifecycleStageKey } from './lifecycleModel';

interface Origin {
  kind: 'watch' | 'pool';
  tag?: string;
  n_test?: number;
  wr_test?: number;
  wilson_lb?: number;
  q?: number;
  slice?: string;
  live_name?: string;
  name?: string;
}
interface Forward {
  strategy: string;
  n: number;
  wins: number;
  wr: number;
  wilson_lb: number;
  wilson_ub: number;
  ev: number;
  z: number;
  verdict: string;
  first_ms?: number | null;
  last_ms?: number | null;
  cluster_representative_n?: number;
  cluster_wilson_lb?: number;
  cluster_wilson_ub?: number;
  cluster_validation_days?: number;
  cluster_leave_one_day_out_min_win_rate?: number;
  cluster_stress_1bp_wilson_lb?: number;
  cluster_bh_fdr_q?: number;
}
interface Progress {
  cluster_n: number;
  target_n: number;
  days: number;
  target_days: number;
  rate_per_day: number | null;
  eta_ms: number | null;
}
interface Strat {
  strategy_id: string | null;
  name: string;
  symbol: string | null;
  duration_min: number | null;
  state: LifecycleStageKey;
  stage: LifecycleStageKey;
  evidence_tier: 'RESEARCH' | 'HOLDOUT' | 'FORWARD' | 'STRICT_QUALIFIED';
  origin: Origin | null;
  forward: Forward | null;
  progress: Progress;
  blockers: string[];
}
interface Lifecycle {
  context: {
    now_ms: number;
    payout: number;
    breakeven: number;
    thresholds: {
      promote_n: number;
      promote_z: number;
      eliminate_n: number;
      min_validation_days: number;
      fdr_alpha: number;
      wilson_margin: number;
    };
    research_loop: { status: string | null; updated_at: string | null };
    live_audit: { verdict: string | null; alerts: string[] };
    mining: { n_trials: number | null; survivors: number };
    generation: number | null;
  };
  strategies: Strat[];
}

/** Guard 分组: sample=随时间自动增长; quality=由表现决定;
 *  evidence=独立证据结构; 其余 key 一律归入 binding (本轮上下文绑定核对)。 */
const GATE_INFO: Record<string, { label: string; group: string }> = {
  cluster_min_sample: { label: '簇样本量', group: 'sample' },
  cluster_min_validation_days: { label: '执行日数', group: 'sample' },
  cluster_wilson: { label: 'Wilson 下界过线', group: 'quality' },
  cluster_leave_one_day_out: { label: '删一日最差胜率过线', group: 'quality' },
  cluster_stress_1bp: { label: '1bp 压力后过线', group: 'quality' },
  cluster_bh_fdr: { label: '簇级 BH-FDR', group: 'quality' },
  strict_time_oos: { label: '严格时间样本外', group: 'evidence' },
  frozen_family: { label: '冻结候选族', group: 'evidence' },
  independent_shadow: { label: '独立影子采集', group: 'evidence' },
  cluster_observability: { label: '簇完整可观测', group: 'evidence' },
  cluster_complete_coverage: { label: '簇覆盖全部事件', group: 'evidence' },
  cluster_count_consistency: { label: '簇计数一致', group: 'evidence' },
  cluster_counts: { label: '簇计数有效', group: 'evidence' },
};

const ACTION_TONE_CLASS = {
  gray: 'text-gray-400',
  blue: 'text-blue-300',
  yellow: 'text-yellow-300',
  green: 'text-green-300',
  red: 'text-red-400',
} as const;

const fmtDate = (ms: number | null | undefined) =>
  ms
    ? new Date(ms).toLocaleDateString('zh-CN', {
        year: 'numeric', month: '2-digit', day: '2-digit',
      })
    : '—';

const symShort = (s: string | null) => (s || '').replace('USDT', '') || '—';

function Bar({ value, max, ready }: { value: number; max: number; ready?: boolean }) {
  const pct = Math.min(100, (value / max) * 100);
  return (
    <div className="h-1.5 bg-gray-800 rounded overflow-hidden w-full">
      <div
        className={`h-full ${ready ? 'bg-green-600' : 'bg-blue-600'}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

function GateRow({ ok, label, detail }: { ok: boolean; label: string; detail?: string }) {
  return (
    <div className="flex items-center gap-2 text-xs py-0.5">
      <span className={ok ? 'text-green-400' : 'text-gray-600'}>
        {ok ? '✓' : '○'}
      </span>
      <span className={ok ? 'text-gray-300' : 'text-gray-500'}>{label}</span>
      {detail && <span className="text-gray-600 font-mono ml-auto">{detail}</span>}
    </div>
  );
}

/** 单个策略的生命周期详情: 来源 → 前向 → 调度 guard → 下一动作 */
function Detail({ s, ctx }: { s: Strat; ctx: Lifecycle['context'] }) {
  const f = s.forward;
  const o = s.origin;
  const th = ctx.thresholds;
  const line = ctx.breakeven + th.wilson_margin;
  const blocked = new Set(s.blockers);
  const pass = (k: string) => !blocked.has(k);
  const pctf = (v: number | undefined) =>
    v == null ? '—' : `${(v * 100).toFixed(1)}%`;
  const bindingFails = s.blockers.filter((k) => !GATE_INFO[k]).length;
  const globalPaused =
    ctx.research_loop.status === 'BLOCK_LIVE_UPDATE' ||
    (ctx.live_audit.alerts?.length ?? 0) > 0;
  const nextAction = lifecycleNextAction(s, globalPaused);
  return (
    <div className="grid md:grid-cols-3 gap-4 p-3 bg-gray-900/60 border-t border-gray-800 text-xs">
      {/* ① 来源与前向 */}
      <div>
        <div className="text-gray-500 mb-1.5 font-semibold">① 来源 (训练 + 30天验证)</div>
        {o ? (
          <div className="space-y-0.5 text-gray-400">
            <div>代际 <span className="font-mono text-gray-300">{o.tag || (o.kind === 'pool' ? 'pool' : '—')}</span>{o.slice && o.slice !== 'ALL' && <span className="ml-1 text-gray-500">切片 {o.slice}</span>}</div>
            <div>
              验证胜率{' '}
              {o.wr_test != null && o.n_test != null
                ? <WilsonCell wr={o.wr_test} n={o.n_test} lb={o.wilson_lb} />
                : '—'}
            </div>
            <div>挖掘 q 值 <span className="font-mono">{o.q != null ? o.q.toFixed(3) : '—'}</span>
              {o.q != null && o.q >= 0.999 && <span className="text-gray-600 ml-1">(只作为低置信候选)</span>}
            </div>
          </div>
        ) : (
          <div className="text-gray-600">暂无当前代际来源</div>
        )}
        <div className="text-gray-500 mt-3 mb-1.5 font-semibold">② 前向账本 (唯一裁判)</div>
        {f ? (
          <div className="space-y-0.5 text-gray-400">
            <div>首笔 {fmtDate(f.first_ms)} · 最近 {fmtDate(f.last_ms)}</div>
            <div>事件 n={f.n} · 独立簇 n={f.cluster_representative_n ?? 0}</div>
            <div>胜率 <WilsonCell wr={f.wr} n={f.n} /> 区间 {pctf(f.wilson_lb)}~{pctf(f.wilson_ub)}</div>
            <div>EV/笔 <span className={`font-mono ${f.ev > 0 ? 'text-gray-200' : 'text-gray-500'}`}>{f.ev >= 0 ? '+' : ''}{f.ev.toFixed(3)}</span> · z <span className="font-mono">{f.z.toFixed(2)}</span></div>
          </div>
        ) : (
          <div className="text-gray-600">尚无 ticker 可执行代理结算</div>
        )}
      </div>
      {/* ② 调度 guard */}
      <div>
        <div className="text-gray-500 mb-1.5 font-semibold">③ 调度 guard</div>
        <div className="text-gray-600 mb-1">样本量 (随时间自动增长)</div>
        <GateRow ok={pass('cluster_min_sample')} label={`独立簇 ≥ ${th.promote_n}`}
          detail={`${s.progress.cluster_n}/${th.promote_n}`} />
        <GateRow ok={pass('cluster_min_validation_days')} label={`执行日 ≥ ${th.min_validation_days} 天`}
          detail={`${s.progress.days}/${th.min_validation_days}`} />
        <div className="text-gray-600 mt-2 mb-1">统计质量 (由表现决定, 不随时间自动达标)</div>
        <GateRow ok={pass('cluster_wilson')} label={`Wilson 下界 > ${(line * 100).toFixed(1)}%`}
          detail={pctf(f?.cluster_wilson_lb)} />
        <GateRow ok={pass('cluster_leave_one_day_out')} label="删一日最差胜率过线"
          detail={pctf(f?.cluster_leave_one_day_out_min_win_rate)} />
        <GateRow ok={pass('cluster_stress_1bp')} label="1bp 压力后 Wilson 过线"
          detail={pctf(f?.cluster_stress_1bp_wilson_lb)} />
        <GateRow ok={pass('cluster_bh_fdr')} label={`BH-FDR q ≤ ${th.fdr_alpha}`}
          detail={f?.cluster_bh_fdr_q != null ? f.cluster_bh_fdr_q.toFixed(3) : '—'} />
        <div className="text-gray-600 mt-2 mb-1">独立证据</div>
        <GateRow ok={pass('strict_time_oos')} label="严格时间样本外" />
        <GateRow ok={pass('frozen_family')} label="冻结候选族" />
        <GateRow ok={pass('independent_shadow')} label="独立影子采集" />
        <GateRow ok={pass('cluster_observability') && pass('cluster_complete_coverage')}
          label="簇完整可观测/全覆盖" />
        <div className="text-gray-600 mt-2">
          证据绑定与上下文核对 {bindingFails === 0
            ? <span className="text-green-400 ml-1">✓ 全部一致</span>
            : <span className="ml-1">○ {bindingFails} 项待本轮生成/核对</span>}
        </div>
      </div>
      {/* ③ 状态与下一动作 */}
      <div>
        <div className="text-gray-500 mb-1.5 font-semibold">④ 当前状态</div>
        <div className={`inline-block px-2 py-0.5 rounded border text-xs ${STAGE_BADGE[s.stage]}`}>
          {STAGE_LABEL[s.stage]} · {s.evidence_tier}
        </div>
        <div className="mt-3 space-y-1 text-gray-400">
          <div>
            下一步{' '}
            <span className={`font-semibold ${ACTION_TONE_CLASS[nextAction.tone]}`}>
              {nextAction.label}
            </span>
            <span className="text-gray-600 ml-1">{nextAction.detail}</span>
          </div>
          {s.progress.rate_per_day != null && (
            <div>近程速率 <span className="font-mono text-gray-300">{s.progress.rate_per_day.toFixed(2)}</span> 簇/天</div>
          )}
          {s.stage !== 'RETIRED' && s.progress.eta_ms != null && (
            <div>
              样本量门槛预计 <span className="font-mono text-gray-200">{fmtDate(s.progress.eta_ms)}</span> 达标
              <div className="text-gray-600 mt-0.5">
                仅样本项预计；质量 guard 不随时间自动达标。
              </div>
            </div>
          )}
          {s.stage !== 'RETIRED' && s.progress.eta_ms == null && s.forward && (
            <div className="text-gray-500">样本量门槛已达标</div>
          )}
          {s.stage === 'SHADOW' && (
            <div className="text-gray-600">等待 shadow/paper 前向样本。</div>
          )}
          {s.stage === 'RETIRED' && (
            <div className="text-red-400/80">该候选已退休，只能经新代际或人工复核恢复。</div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function LifecycleView({ focusId }: { focusId?: string | null }) {
  const { data, err } = useNgFetch<Lifecycle>('/api/lifecycle', 30_000);
  const [filter, setFilter] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState<string | null>(null);
  const [showDead, setShowDead] = React.useState(false);

  React.useEffect(() => {
    if (focusId) {
      setOpen(focusId);
      setFilter(null);
      setShowDead(true);
    }
  }, [focusId]);

  if (err) return <div className="text-red-400 text-sm">newguess API 不可达: {err}</div>;
  if (!data) return <div className="text-gray-500 text-sm">加载中…</div>;

  const { context: ctx, strategies } = data;
  const gateBlocked =
    ctx.research_loop.status === 'BLOCK_LIVE_UPDATE' ||
    (ctx.live_audit.alerts?.length ?? 0) > 0;
  const counts = countStrategiesByStage(strategies);
  const count = (k: keyof typeof counts) => counts[k] ?? 0;
  const retired = count('RETIRED');
  const shown = strategies
    .filter((s) => (filter ? s.stage === filter : showDead || s.stage !== 'RETIRED'));
  const keyOf = (s: Strat) => s.strategy_id || s.name;

  return (
    <div>
      {/* 全局暂停横幅 */}
      {gateBlocked ? (
        <div className="mb-4 border border-yellow-800/60 bg-yellow-950/30 rounded p-3 text-xs">
          <span className="text-yellow-300 font-semibold">GLOBAL_HALT / PAPER_ONLY</span>
          <span className="text-yellow-200/80 ml-2">
            research-loop: {ctx.research_loop.status || '—'}
            {ctx.live_audit.alerts?.length > 0 && ` · 告警: ${ctx.live_audit.alerts.join(', ')}`}
          </span>
          <div className="text-yellow-200/60 mt-1">
            全局暂停恢复前，策略只能继续记录证据，不能提升到真实试点。
            处理告警后重跑 live-audit / research-loop 解除。
          </div>
        </div>
      ) : (
        <div className="mb-4 text-xs text-gray-500">
          全局状态正常 · research-loop {ctx.research_loop.status || '—'} ·
          更新于 {ctx.research_loop.updated_at?.slice(0, 16).replace('T', ' ') || '—'}
        </div>
      )}

      {/* 新生命周期漏斗 */}
      <div className="flex flex-wrap items-stretch gap-1 mb-1">
        {LIFECYCLE_STAGE_SUMMARIES.map((st, i) => (
          <React.Fragment key={st.key}>
            {i > 0 && <div className="self-center text-gray-700 px-0.5">→</div>}
            <button
              onClick={() => setFilter(filter === st.key ? null : st.key)}
              className={`flex-1 min-w-[120px] rounded border p-2 text-left transition-colors ${
                filter === st.key
                  ? 'border-gray-500 bg-gray-800'
                  : 'border-gray-800 bg-gray-900 hover:border-gray-700'
              }`}
            >
              <div className="flex items-center gap-1.5 text-xs text-gray-500">
                <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} />
                {st.label}
              </div>
              <div className={`text-xl font-mono mt-0.5 ${
                st.key === 'ACTIVE_CORE' && count(st.key) > 0 ? 'text-green-300' : 'text-gray-200'
              }`}>
                {count(st.key)}
              </div>
            </button>
          </React.Fragment>
        ))}
        <button
          onClick={() => { setShowDead(!showDead); setFilter(null); }}
          className={`min-w-[90px] rounded border p-2 text-left ${
            showDead ? 'border-gray-600 bg-gray-800' : 'border-gray-800/60 bg-gray-900/50'
          }`}
        >
          <div className="text-xs text-gray-600">已退休</div>
          <div className="text-xl font-mono mt-0.5 text-gray-500">{retired}</div>
        </button>
      </div>
      <div className="text-xs text-gray-600 mb-4">
        本代挖掘 N_trials={ctx.mining.n_trials?.toLocaleString() ?? '—'} · FDR 幸存 {ctx.mining.survivors} ·
        核心证据: 独立簇 n≥{ctx.thresholds.promote_n} & 执行日≥{ctx.thresholds.min_validation_days} &
        Wilson/删一日/1bp 全过线 & q≤{ctx.thresholds.fdr_alpha} ·
        点击状态可筛选，点击策略行看 guard 与下一动作
      </div>

      {/* 策略状态列表 */}
      <div className="border border-gray-800 rounded overflow-hidden">
        <div className="grid grid-cols-[minmax(180px,2fr)_90px_minmax(140px,1.4fr)_110px_minmax(120px,1fr)_140px] gap-2 px-3 py-1.5 text-xs text-gray-500 bg-gray-900 border-b border-gray-800">
          <div>策略</div>
          <div>状态</div>
          <div>样本进度 (独立簇)</div>
          <div>速率·预计达标</div>
          <div>前向表现</div>
          <div>下一步</div>
        </div>
        {shown.length === 0 && (
          <div className="p-4 text-sm text-gray-600">该状态没有策略。</div>
        )}
        {shown.map((s) => {
          const k = keyOf(s);
          const p = s.progress;
          const f = s.forward;
          const sampleDone = p.cluster_n >= p.target_n && p.days >= p.target_days;
          const nextAction = lifecycleNextAction(s, gateBlocked);
          return (
            <div key={k} className="border-b border-gray-800/60 last:border-b-0">
              <button
                onClick={() => setOpen(open === k ? null : k)}
                className={`w-full grid grid-cols-[minmax(180px,2fr)_90px_minmax(140px,1.4fr)_110px_minmax(120px,1fr)_140px] gap-2 px-3 py-2 items-center text-left hover:bg-gray-900/70 ${
                  open === k ? 'bg-gray-900/70' : ''
                } ${s.stage === 'RETIRED' ? 'opacity-50' : ''}`}
              >
                <div className="min-w-0">
                  <div className="font-mono text-[11px] text-gray-300 truncate">{s.name}</div>
                  <div className="text-[11px] text-gray-600">
                    {symShort(s.symbol)}{s.duration_min ? ` · ${s.duration_min}m` : ''}
                    {s.origin?.tag && ` · 出身 ${s.origin.tag}`}
                  </div>
                </div>
                <div>
                  <span className={`px-1.5 py-0.5 rounded border text-[11px] whitespace-nowrap ${STAGE_BADGE[s.stage]}`}>
                    {STAGE_LABEL[s.stage]}
                  </span>
                </div>
                <div className="pr-2">
                  <div className="flex justify-between text-[11px] font-mono text-gray-400 mb-0.5">
                    <span>{p.cluster_n}/{p.target_n}</span>
                    <span className="text-gray-600">日 {p.days}/{p.target_days}</span>
                  </div>
                  <Bar value={p.cluster_n} max={p.target_n} ready={s.stage === 'ACTIVE_CORE'} />
                </div>
                <div className="text-[11px] font-mono text-gray-400">
                  {p.rate_per_day != null ? (
                    <>
                      {p.rate_per_day.toFixed(1)}/天
                      <div className="text-gray-500">
                        {sampleDone ? '样本已够' : p.eta_ms ? fmtDate(p.eta_ms).slice(2) : '速率不足'}
                      </div>
                    </>
                  ) : (
                    <span className="text-gray-600">等样本</span>
                  )}
                </div>
                <div className="text-[11px]">
                  {f ? (
                    <WilsonCell wr={f.wr} n={f.n} lb={f.wilson_lb} />
                  ) : (
                    <span className="text-gray-600">—</span>
                  )}
                </div>
                <div className="text-[11px] min-w-0">
                  <div className={`font-semibold truncate ${ACTION_TONE_CLASS[nextAction.tone]}`}>
                    {nextAction.label}
                  </div>
                  <div className="text-gray-600 truncate">{nextAction.detail}</div>
                </div>
              </button>
              {open === k && <Detail s={s} ctx={ctx} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
