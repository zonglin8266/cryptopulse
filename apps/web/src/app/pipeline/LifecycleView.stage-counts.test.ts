import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ACTIVE_LIFECYCLE_STAGE_KEYS,
  countStrategiesByStage,
  lifecycleNextAction,
} from './lifecycleModel';

test('counts mini-program lifecycle states in the strategy factory funnel', () => {
  const strategies = [
    { stage: 'RESEARCH_PASS' },
    { stage: 'HOLDOUT_PASS' },
    { stage: 'SHADOW' },
    { stage: 'PROBE' },
    { stage: 'ACTIVE_SMALL' },
    { stage: 'ACTIVE_CORE' },
    { stage: 'COOLDOWN' },
    { stage: 'RETIRED' },
    { stage: 'REGISTERED' },
    { stage: 'STRICT_GATE' },
  ];

  const counts = countStrategiesByStage(strategies);

  assert.equal(counts.RESEARCH_PASS, 1);
  assert.equal(counts.HOLDOUT_PASS, 1);
  assert.equal(counts.SHADOW, 1);
  assert.equal(counts.PROBE, 1);
  assert.equal(counts.ACTIVE_SMALL, 1);
  assert.equal(counts.ACTIVE_CORE, 1);
  assert.equal(counts.COOLDOWN, 1);
  assert.equal(counts.RETIRED, 1);
  assert.equal((counts as Record<string, number>).REGISTERED, undefined);
  assert.equal((counts as Record<string, number>).STRICT_GATE, undefined);
  assert.deepEqual(ACTIVE_LIFECYCLE_STAGE_KEYS, [
    'RESEARCH_PASS',
    'HOLDOUT_PASS',
    'SHADOW',
    'PROBE',
    'ACTIVE_SMALL',
    'ACTIVE_CORE',
    'COOLDOWN',
  ]);
});

test('explains why a full probe progress bar is not promoted yet', () => {
  const action = lifecycleNextAction({
    stage: 'PROBE',
    progress: { cluster_n: 115, target_n: 50, days: 10, target_days: 3 },
    blockers: ['cluster_wilson', 'cluster_stress_1bp', 'cluster_bh_fdr', 'shadow_delivery_complete'],
  }, false);

  assert.equal(action.label, '继续观察');
  assert.equal(action.detail, '质量 3 · 绑定 1');
});

test('global halt takes precedence over promotion hints', () => {
  const action = lifecycleNextAction({
    stage: 'PROBE',
    progress: { cluster_n: 115, target_n: 50, days: 10, target_days: 3 },
    blockers: [],
  }, true);

  assert.equal(action.label, 'PAPER_ONLY');
  assert.equal(action.detail, '先解除全局暂停');
});
