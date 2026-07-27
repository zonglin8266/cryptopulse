import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HEX = /^[0-9a-f]{64}$/;
const PROHIBITED = ['endpoint', 'order', 'amount', 'size', 'stake', 'notional', 'quantity'];
const FAMILY_DOMAIN = 'newguess.remine.disabled-shadow-family.v1';
const VERSION_DOMAIN = 'newguess.remine.shadow-candidate-version.v1';
export const EXPECTED_SOURCE_FIELDS = [
  'open', 'high', 'low', 'close', 'volume', 'taker_buy', 'trade_count',
] as const;

export interface FrozenFactorInstance {
  instance_id: string;
  factor_id: string;
  parameter: number;
  normalized_parameter: string;
  factor_family: string;
  thesis_family: string;
  exclusion_group: string;
  lookback_bars: number;
  required_symbol_roles: string[];
  direction: 'LONG' | 'SHORT' | 'NONE';
  may_be_primary: boolean;
}

export interface FrozenShadowMember {
  enabled: false;
  mode: 'SHADOW_ONLY';
  candidate_id: string;
  candidate_version_hash: string;
  candidate: Record<string, unknown> & {
    symbol: 'BTCUSDT' | 'ETHUSDT';
    direction: 'LONG' | 'SHORT';
    horizon: 3 | 5 | 10 | 30;
    factor_instances: string[];
  };
  factor_instances: FrozenFactorInstance[];
  required_symbols: Array<'BTCUSDT' | 'ETHUSDT'>;
  expected_source_fields: typeof EXPECTED_SOURCE_FIELDS extends readonly (infer T)[] ? T[] : never;
  execution_contract: Record<string, unknown>;
  engine_bundle_hash: string;
  source_manifest_hash: string;
  implementation_manifest_hash: string;
  shadow_service_hash: string;
}

export interface FrozenShadowFamily {
  schema: 'newguess.remine.frozen-shadow-family';
  version: 1;
  generation_id: string;
  enabled: false;
  mode: 'SHADOW_ONLY';
  shadow_state: 'READY';
  frozen_at_utc: string;
  shadow_start_utc: string;
  assessment_cutoff_utc: string;
  assessment_at_utc: string;
  engine_bundle_hash: string;
  shadow_service_hash: string;
  historical_report_sha256: string;
  generation_manifest_hash: string;
  research_config_hash: string;
  factor_config_hash: string;
  code_hash: string;
  execution_contract: Record<string, unknown>;
  members: FrozenShadowMember[];
  family_hash: string;
}

function canonicalValue(value: unknown): unknown {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (/[\uD800-\uDFFF]/u.test(value)) throw new Error('surrogate in canonical JSON');
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw new Error('invalid number in canonical JSON');
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.some(([key, item]) => !/^[\u0000-\u007f]*$/.test(key) || item === undefined)) {
      throw new Error('invalid canonical JSON object');
    }
    return Object.fromEntries(
      entries.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([key, item]) => [key, canonicalValue(item)]),
    );
  }
  throw new Error('unsupported canonical JSON value: ' + typeof value);
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function familyHash(domain: string, value: unknown): string {
  return sha256(Buffer.concat([
    Buffer.from(domain + '\0', 'ascii'),
    Buffer.from(canonicalJson(value), 'utf8'),
  ]));
}

export function candidateId(candidate: Record<string, unknown>): string {
  const value = { ...candidate };
  if (Array.isArray(value.factor_instances)) {
    value.factor_instances = [...value.factor_instances].sort();
  }
  return sha256(canonicalJson(value));
}

function requireExactKeys(value: Record<string, unknown>, expected: string[], label: string): void {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (canonicalJson(actual) !== canonicalJson(wanted)) {
    throw new Error(label + ' fields are invalid');
  }
}

function requireHash(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !HEX.test(value)) throw new Error(label + ' is invalid');
}

function findProhibited(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(findProhibited);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value as Record<string, unknown>).some(([key, item]) =>
    PROHIBITED.some((token) => key.toLowerCase().includes(token)) || findProhibited(item));
}

function parseUtc(value: unknown, label: string, minuteOffset?: number): number {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) {
    throw new Error(label + ' is not canonical UTC');
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)
      || new Date(parsed).toISOString().replace('.000Z', 'Z') !== value
      || (minuteOffset !== undefined && parsed % 60_000 !== minuteOffset)) {
    throw new Error(label + ' is invalid');
  }
  return parsed;
}

export function validateFrozenFamily(raw: unknown): FrozenShadowFamily {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('family must be an object');
  const family = raw as Record<string, unknown>;
  requireExactKeys(family, [
    'schema', 'version', 'generation_id', 'enabled', 'mode', 'shadow_state',
    'frozen_at_utc', 'shadow_start_utc', 'assessment_cutoff_utc', 'assessment_at_utc',
    'engine_bundle_hash', 'shadow_service_hash', 'historical_report_sha256',
    'generation_manifest_hash', 'research_config_hash', 'factor_config_hash',
    'code_hash', 'execution_contract', 'members', 'family_hash',
  ], 'family');
  if (family.schema !== 'newguess.remine.frozen-shadow-family' || family.version !== 1
      || family.enabled !== false || family.mode !== 'SHADOW_ONLY'
      || family.shadow_state !== 'READY'
      || typeof family.generation_id !== 'string'
      || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(family.generation_id)
      || !family.execution_contract || typeof family.execution_contract !== 'object'
      || Array.isArray(family.execution_contract)) {
    throw new Error('family enabled/mode/state is invalid');
  }
  if (findProhibited(family)) throw new Error('family contains a prohibited operational field');
  for (const field of [
    'engine_bundle_hash', 'shadow_service_hash', 'historical_report_sha256',
    'generation_manifest_hash', 'research_config_hash', 'factor_config_hash',
    'code_hash', 'family_hash',
  ]) requireHash(family[field], field);
  const start = parseUtc(family.shadow_start_utc, 'shadow_start_utc', 0);
  const cutoff = parseUtc(family.assessment_cutoff_utc, 'assessment_cutoff_utc', 0);
  const assessment = parseUtc(family.assessment_at_utc, 'assessment_at_utc', 30_000);
  const frozen = parseUtc(family.frozen_at_utc, 'frozen_at_utc');
  if (frozen >= start || cutoff !== start + 60 * 86_400_000
      || assessment !== cutoff + 90_000) {
    throw new Error('family shadow window is invalid');
  }
  if (!Array.isArray(family.members) || family.members.length === 0) {
    throw new Error('READY family requires members');
  }
  const ids = new Set<string>();
  for (const item of family.members) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('member is invalid');
    const member = item as Record<string, unknown>;
    requireExactKeys(member, [
      'enabled', 'mode', 'candidate_id', 'candidate_version_hash', 'candidate',
      'factor_instances', 'required_symbols', 'expected_source_fields',
      'execution_contract',
      'engine_bundle_hash', 'source_manifest_hash', 'implementation_manifest_hash',
      'shadow_service_hash',
    ], 'member');
    if (member.enabled !== false || member.mode !== 'SHADOW_ONLY') throw new Error('member enabled/mode is invalid');
    for (const field of ['candidate_id', 'candidate_version_hash', 'engine_bundle_hash',
      'source_manifest_hash', 'implementation_manifest_hash', 'shadow_service_hash']) {
      requireHash(member[field], 'member ' + field);
    }
    if (member.engine_bundle_hash !== family.engine_bundle_hash
        || member.shadow_service_hash !== family.shadow_service_hash) {
      throw new Error('member executable hash binding mismatch');
    }
    if (!member.candidate || typeof member.candidate !== 'object' || Array.isArray(member.candidate)) {
      throw new Error('candidate is invalid');
    }
    const candidate = member.candidate as Record<string, unknown>;
    requireExactKeys(candidate, [
      'candidate_schema_version', 'factor_instances', 'primary_factor_id', 'direction',
      'symbol', 'horizon', 'thesis', 'research_config_hash', 'factor_config_hash',
      'label_version', 'execution_version',
    ], 'candidate');
    if (candidate.candidate_schema_version !== 1
        || (candidate.symbol !== 'BTCUSDT' && candidate.symbol !== 'ETHUSDT')
        || (candidate.direction !== 'LONG' && candidate.direction !== 'SHORT')
        || ![3, 5, 10, 30].includes(candidate.horizon as number)
        || !['TREND', 'MEAN_REVERSION'].includes(candidate.thesis as string)
        || candidate.research_config_hash !== family.research_config_hash
        || candidate.factor_config_hash !== family.factor_config_hash
        || candidate.label_version !== 'NEXT_OPEN_EXACT_CLOSE_V1'
        || candidate.execution_version !== 'NEXT_OPEN_EXACT_CLOSE_TIE_LOSS_1BP_V1') {
      throw new Error('candidate contract is outside the frozen scope');
    }
    const candidateFactors = candidate.factor_instances;
    if (!Array.isArray(candidateFactors) || candidateFactors.length === 0
        || candidateFactors.some((value) =>
          typeof value !== 'string'
          || !/^[A-Z][A-Z0-9_]*@-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value))
        || new Set(candidateFactors).size !== candidateFactors.length
        || typeof candidate.primary_factor_id !== 'string'
        || !candidateFactors.includes(candidate.primary_factor_id)) {
      throw new Error('candidate contract factor population is invalid');
    }
    if (candidateId(candidate) !== member.candidate_id) throw new Error('candidate_id mismatch');
    if (ids.has(member.candidate_id as string)) throw new Error('duplicate candidate_id');
    ids.add(member.candidate_id as string);
    if (!Array.isArray(member.factor_instances) || member.factor_instances.length === 0) {
      throw new Error('member factor_instances are invalid');
    }
    const memberFactorIds: string[] = [];
    const expectedSymbols = new Set<string>([candidate.symbol as string]);
    for (const rawFactor of member.factor_instances) {
      if (!rawFactor || typeof rawFactor !== 'object' || Array.isArray(rawFactor)) {
        throw new Error('member factor instance is invalid');
      }
      const factor = rawFactor as unknown as Record<string, unknown>;
      requireExactKeys(factor, [
        'instance_id', 'factor_id', 'parameter', 'normalized_parameter',
        'factor_family', 'thesis_family', 'exclusion_group', 'lookback_bars',
        'required_symbol_roles', 'direction', 'may_be_primary',
      ], 'factor instance');
      if (typeof factor.instance_id !== 'string' || typeof factor.factor_id !== 'string'
          || typeof factor.parameter !== 'number' || !Number.isFinite(factor.parameter)
          || typeof factor.normalized_parameter !== 'string'
          || factor.instance_id !== factor.factor_id + '@' + factor.normalized_parameter
          || !Number.isInteger(factor.lookback_bars) || (factor.lookback_bars as number) <= 0
          || !Array.isArray(factor.required_symbol_roles)
          || (factor.required_symbol_roles as unknown[]).some(
            (role) => role !== 'SELF' && role !== 'OTHER',
          )
          || (factor.direction !== 'LONG' && factor.direction !== 'SHORT' && factor.direction !== 'NONE')
          || typeof factor.may_be_primary !== 'boolean') {
        throw new Error('member factor instance contract is invalid');
      }
      if ((factor.required_symbol_roles as string[]).includes('OTHER')) {
        expectedSymbols.add(candidate.symbol === 'BTCUSDT' ? 'ETHUSDT' : 'BTCUSDT');
      }
      memberFactorIds.push(factor.instance_id);
    }
    if (canonicalJson(memberFactorIds) !== canonicalJson(candidateFactors)) {
      throw new Error('member factor_instances do not bind candidate');
    }
    const required = member.required_symbols;
    if (!Array.isArray(required) || required.length === 0
        || required.some((symbol) => symbol !== 'BTCUSDT' && symbol !== 'ETHUSDT')
        || new Set(required).size !== required.length || !required.includes(candidate.symbol)) {
      throw new Error('member required_symbols are invalid');
    }
    if (canonicalJson([...required].sort()) !== canonicalJson([...expectedSymbols].sort())) {
      throw new Error('member required_symbols do not match factor roles');
    }
    if (canonicalJson(member.expected_source_fields) !== canonicalJson(EXPECTED_SOURCE_FIELDS)) {
      throw new Error('member expected_source_fields are invalid');
    }
    if (canonicalJson(member.execution_contract) !== canonicalJson(family.execution_contract)) {
      throw new Error('member execution contract binding mismatch');
    }
    const versionIdentity = {
      candidate,
      factor_instances: member.factor_instances,
      expected_source_fields: member.expected_source_fields,
      execution_contract: member.execution_contract,
      engine_bundle_hash: member.engine_bundle_hash,
      source_manifest_hash: member.source_manifest_hash,
      implementation_manifest_hash: member.implementation_manifest_hash,
      shadow_service_hash: member.shadow_service_hash,
    };
    if (familyHash(VERSION_DOMAIN, versionIdentity) !== member.candidate_version_hash) {
      throw new Error('candidate_version_hash mismatch');
    }
  }
  const identity = { ...family };
  delete identity.family_hash;
  if (familyHash(FAMILY_DOMAIN, identity) !== family.family_hash) throw new Error('family_hash mismatch');
  return family as unknown as FrozenShadowFamily;
}

export function loadFrozenFamily(filename: string): FrozenShadowFamily {
  const bytes = readFileSync(filename);
  const parsed = JSON.parse(bytes.toString('utf8')) as unknown;
  if (bytes.toString('utf8') !== canonicalJson(parsed) + '\n') {
    throw new Error('frozen family bytes are not canonical');
  }
  return validateFrozenFamily(parsed);
}

export function bundleHash(
  records: Array<{ name: string; sha256: string }>,
  trailingNewline: boolean,
): string {
  const sorted = [...records].sort(
    (left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  return sha256(canonicalJson(sorted) + (trailingNewline ? '\n' : ''));
}

export function hashNamedFiles(
  files: Array<{ name: string; filename: string }>,
  trailingNewline: boolean,
): string {
  const records = files.map(({ name, filename }) => ({
    name,
    sha256: sha256(readFileSync(filename)),
  }));
  return bundleHash(records, trailingNewline);
}

export interface AttestedStrategyEngine {
  buildContext: (candles: Array<Record<string, unknown>>) => any;
  attachCrossContext: (
    context: any,
    bars: Array<{ time: number; close: number }>,
  ) => void;
  getFactorLibrary: (context: any) => Record<string, {
    logic: (index: number, context: any, parameter: number) => number;
  }>;
}

export function resolveAttestedEngineModuleUrl(
  fromUrl: string = import.meta.url,
): URL {
  return new URL(
    '../../dist-factor-export/services/StrategyEngine.js',
    fromUrl,
  );
}

export async function loadAttestedStrategyEngine(
  moduleUrl: URL,
  expectedSha256: string,
): Promise<{
  engine: AttestedStrategyEngine;
  moduleUrl: URL;
  sha256: string;
}> {
  requireHash(expectedSha256, 'attested engine module hash');
  if (moduleUrl.protocol !== 'file:') {
    throw new Error('attested engine module must be a local file URL');
  }
  const actualSha256 = sha256(readFileSync(fileURLToPath(moduleUrl)));
  if (actualSha256 !== expectedSha256) {
    throw new Error('attested engine module hash changed before import');
  }
  const loaded = await import(moduleUrl.href) as {
    strategyEngine?: AttestedStrategyEngine;
  };
  const engine = loaded.strategyEngine;
  if (!engine
      || typeof engine.buildContext !== 'function'
      || typeof engine.attachCrossContext !== 'function'
      || typeof engine.getFactorLibrary !== 'function') {
    throw new Error('attested engine module export is invalid');
  }
  const afterImportSha256 = sha256(readFileSync(fileURLToPath(moduleUrl)));
  if (afterImportSha256 !== actualSha256) {
    throw new Error('attested engine module changed during import');
  }
  return { engine, moduleUrl, sha256: actualSha256 };
}

export function computeRuntimeAttestations(familyPath: string): {
  engineBundleHash: string;
  shadowServiceHash: string;
  engineModuleUrl: string;
  engineModuleSha256: string;
} {
  const serviceDirectory = path.dirname(fileURLToPath(import.meta.url));
  const serverRoot = path.resolve(serviceDirectory, '..', '..');
  const repositoryRoot = path.resolve(serverRoot, '..', '..');
  const factorCandidates = [
    path.join(path.dirname(familyPath), 'inputs', 'factors-v4.json'),
    path.join(path.dirname(path.dirname(familyPath)), 'inputs', 'factors-v4.json'),
    path.join(repositoryRoot, 'factors-v4.json'),
  ];
  const factors = factorCandidates.find((filename) => {
    try { readFileSync(filename); return true; } catch { return false; }
  });
  if (!factors) throw new Error('Task 3 factors-v4.json is unavailable');
  const engineNames = [
    'apps/server/dist-factor-export/services/StrategyEngine.js',
    'apps/server/dist-factor-export/config/regime.js',
    'apps/server/dist-factor-export/utils/logger.js',
    'apps/server/dist-factor-export/config/index.js',
    'package-lock.json',
  ];
  const engineModuleUrl = resolveAttestedEngineModuleUrl();
  const engineModuleSha256 = sha256(
    readFileSync(fileURLToPath(engineModuleUrl)),
  );
  return {
    engineBundleHash: hashNamedFiles([
      ...engineNames.map((name) => ({ name, filename: path.join(repositoryRoot, name) })),
      { name: 'factors-v4.json', filename: factors },
    ], false),
    shadowServiceHash: hashNamedFiles([
      'ResearchShadowContract.js',
      'ResearchShadowRecorderClient.js',
      'ResearchShadowService.js',
    ].map((name) => ({ name, filename: path.join(serviceDirectory, name) })), true),
    engineModuleUrl: engineModuleUrl.href,
    engineModuleSha256,
  };
}
