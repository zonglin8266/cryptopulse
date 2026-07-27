export type LifecycleStageKey =
  | 'RESEARCH_PASS'
  | 'HOLDOUT_PASS'
  | 'SHADOW'
  | 'PROBE'
  | 'ACTIVE_SMALL'
  | 'ACTIVE_CORE'
  | 'COOLDOWN'
  | 'RETIRED';

export const LIFECYCLE_STAGE_SUMMARIES = [
  { key: 'RESEARCH_PASS', label: '研究通过', dot: 'bg-slate-500' },
  { key: 'HOLDOUT_PASS', label: '30天验证', dot: 'bg-indigo-500' },
  { key: 'SHADOW', label: '影子记录', dot: 'bg-violet-500' },
  { key: 'PROBE', label: '试点观察', dot: 'bg-blue-500' },
  { key: 'ACTIVE_SMALL', label: '小权重', dot: 'bg-yellow-500' },
  { key: 'ACTIVE_CORE', label: '核心运行', dot: 'bg-green-500' },
  { key: 'COOLDOWN', label: '冷却中', dot: 'bg-gray-500' },
] as const satisfies ReadonlyArray<{
  key: Exclude<LifecycleStageKey, 'RETIRED'>;
  label: string;
  dot: string;
}>;

export const ACTIVE_LIFECYCLE_STAGE_KEYS = LIFECYCLE_STAGE_SUMMARIES.map(
  (stage) => stage.key,
);

export const STAGE_BADGE: Record<LifecycleStageKey, string> = {
  RESEARCH_PASS: 'bg-slate-950 text-slate-300 border-slate-800',
  HOLDOUT_PASS: 'bg-indigo-950 text-indigo-300 border-indigo-800',
  SHADOW: 'bg-violet-950 text-violet-300 border-violet-800',
  PROBE: 'bg-blue-950 text-blue-300 border-blue-800',
  ACTIVE_SMALL: 'bg-yellow-950 text-yellow-300 border-yellow-800',
  ACTIVE_CORE: 'bg-green-900 text-green-200 border-green-700',
  COOLDOWN: 'bg-gray-800 text-gray-400 border-gray-700',
  RETIRED: 'bg-red-950 text-red-400 border-red-900',
};

export const STAGE_LABEL: Record<LifecycleStageKey, string> = {
  RESEARCH_PASS: '研究通过',
  HOLDOUT_PASS: '30天验证',
  SHADOW: '影子记录',
  PROBE: '试点观察',
  ACTIVE_SMALL: '小权重',
  ACTIVE_CORE: '核心运行',
  COOLDOWN: '冷却中',
  RETIRED: '已退休',
};

export function countStrategiesByStage<T extends { stage: string }>(
  strategies: T[],
): Record<LifecycleStageKey, number> {
  const counts = Object.fromEntries(
    [...ACTIVE_LIFECYCLE_STAGE_KEYS, 'RETIRED'].map((stage) => [stage, 0]),
  ) as Record<LifecycleStageKey, number>;
  for (const strategy of strategies) {
    if (strategy.stage in counts) {
      counts[strategy.stage as LifecycleStageKey] += 1;
    }
  }
  return counts;
}

const SAMPLE_BLOCKERS = new Set([
  'cluster_min_sample',
  'cluster_min_validation_days',
]);

const QUALITY_BLOCKERS = new Set([
  'cluster_wilson',
  'cluster_leave_one_day_out',
  'cluster_stress_1bp',
  'cluster_bh_fdr',
]);

export interface LifecycleNextActionInput {
  stage: LifecycleStageKey;
  progress: {
    cluster_n: number;
    target_n: number;
    days: number;
    target_days: number;
  };
  blockers: string[];
}

export interface LifecycleNextAction {
  label: string;
  detail: string;
  tone: 'gray' | 'blue' | 'yellow' | 'green' | 'red';
}

function blockerDetail(blockers: string[]) {
  const sample = blockers.filter((b) => SAMPLE_BLOCKERS.has(b)).length;
  const quality = blockers.filter((b) => QUALITY_BLOCKERS.has(b)).length;
  const binding = Math.max(0, blockers.length - sample - quality);
  const pieces = [];
  if (quality > 0) pieces.push(`质量 ${quality}`);
  if (binding > 0) pieces.push(`绑定 ${binding}`);
  if (sample > 0) pieces.push(`样本 ${sample}`);
  return pieces.join(' · ');
}

export function lifecycleNextAction(
  strategy: LifecycleNextActionInput,
  globalPaused: boolean,
): LifecycleNextAction {
  const { stage, progress, blockers } = strategy;
  const sampleDone =
    progress.cluster_n >= progress.target_n &&
    progress.days >= progress.target_days;
  const sampleBlocked = blockers.some((b) => SAMPLE_BLOCKERS.has(b));
  const detail = blockerDetail(blockers);

  if (stage === 'RETIRED') {
    return { label: '已退休', detail: '等新代际/人工复核', tone: 'red' };
  }
  if (stage === 'COOLDOWN') {
    return { label: '冷却复核', detail: '等待健康恢复', tone: 'gray' };
  }
  if (globalPaused) {
    return {
      label: 'PAPER_ONLY',
      detail: detail ? `先解除全局暂停 · ${detail}` : '先解除全局暂停',
      tone: 'yellow',
    };
  }
  if (!sampleDone || sampleBlocked) {
    return {
      label: '继续收样本',
      detail: `${progress.cluster_n}/${progress.target_n} · 日 ${progress.days}/${progress.target_days}`,
      tone: 'gray',
    };
  }
  if (blockers.length > 0) {
    return { label: '继续观察', detail, tone: 'blue' };
  }
  if (stage === 'RESEARCH_PASS') {
    return { label: '进30天验证', detail: '等待独立验证窗', tone: 'blue' };
  }
  if (stage === 'HOLDOUT_PASS') {
    return { label: '进影子记录', detail: '接入 paper/shadow', tone: 'blue' };
  }
  if (stage === 'SHADOW') {
    return { label: '进试点观察', detail: '只记录小额连通性', tone: 'blue' };
  }
  if (stage === 'PROBE') {
    return { label: '升小权重', detail: '进入 ACTIVE_SMALL', tone: 'yellow' };
  }
  if (stage === 'ACTIVE_SMALL') {
    return { label: '候选核心', detail: '等待核心权重确认', tone: 'green' };
  }
  return { label: '保持核心', detail: '5笔健康检查', tone: 'green' };
}
