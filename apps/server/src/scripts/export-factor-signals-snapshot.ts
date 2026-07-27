import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import Database from 'better-sqlite3';

import {
  strategyEngine,
  type Candle,
  type FactorDef,
  type StrategyContext,
} from '../services/StrategyEngine.js';

const REQUIRED_FLAGS = [
  '--db', '--factors', '--symbol', '--input-start', '--core-start',
  '--core-end', '--verify-end', '--out', '--metadata-out',
] as const;
const SYMBOLS = ['BTCUSDT', 'ETHUSDT'] as const;
const SAFE_INTEGER_MAX = 9_007_199_254_740_991;
const MAX_NORMALIZED_PARAMETER_LENGTH = 64;
const MAX_FACTOR_JSON_BYTES = 16 * 1024 * 1024;
const MAX_JSON_DEPTH = 128;
const MAX_JSON_TOKENS = 1_000_000;
const SQLITE_SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'] as const;
const REQUIRED_FACTOR_FIELDS = [
  'category', 'defaultValue', 'description', 'direction', 'family',
  'hypothesis', 'values',
];
const REQUIRED_SOURCE_SCHEMA = [
  { name: 'symbol', type: 'TEXT', pk: 1 },
  { name: 'time', type: 'INTEGER', pk: 2 },
  { name: 'open', type: 'REAL', pk: 0 },
  { name: 'high', type: 'REAL', pk: 0 },
  { name: 'low', type: 'REAL', pk: 0 },
  { name: 'close', type: 'REAL', pk: 0 },
  { name: 'volume', type: 'REAL', pk: 0 },
  { name: 'taker_buy', type: 'REAL', pk: 0 },
  { name: 'trade_count', type: 'INTEGER', pk: 0 },
] as const;
const FIXED_COLUMNS = [
  'time', 'row_kind', 'open', 'high', 'low', 'close', 'volume',
  'taker_buy', 'trade_count', 'regime', 'session',
] as const;

type SymbolName = typeof SYMBOLS[number];

interface CliOptions {
  db: string;
  factors: string;
  symbol: SymbolName;
  inputStart: number;
  coreStart: number;
  coreEnd: number;
  verifyEnd: number;
  out: string;
  metadataOut: string;
}

interface SourceRow {
  symbol: string;
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  taker_buy: number;
  trade_count: number;
}

interface VwapSeed {
  algorithm: 'NATIVE_CUMULATIVE_TYPICAL_PRICE_VOLUME_JS_ORDER_V1';
  source_start: number;
  input_start: number;
  row_count: number;
  first_time: number | null;
  last_time: number | null;
  cumulative_price_volume: number;
  cumulative_volume: number;
}

interface FactorSpecEntry {
  category: string;
  direction: 'LONG' | 'SHORT' | 'NONE';
  defaultValue: number;
  description: string;
  family: string;
  hypothesis: string;
  values: number[];
}

interface FactorSpec {
  version: number;
  frozen: string;
  active_count: number;
  main_instances: number;
  filter_instances: number;
  retired_count: number;
  factors: Record<string, FactorSpecEntry>;
  retired: Record<string, unknown>;
  source: string;
  note: string;
}

export interface FactorInstance {
  column: string;
  factorId: string;
  parameter: number;
}

interface FileIdentity {
  name: string;
  sha256: string;
}

interface InodeIdentity {
  dev: bigint;
  ino: bigint;
}

export interface EngineBundleIdentity {
  schema: string;
  hash: string;
  files: FileIdentity[];
}

function asciiCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function expandExponent(value: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(value);
  if (!match) return value;
  const [, sign, integer, fraction = '', exponentText] = match;
  const exponent = Number(exponentText);
  const digits = integer + fraction;
  const decimalPosition = integer.length + exponent;
  if (decimalPosition <= 0) {
    return `${sign}0.${'0'.repeat(-decimalPosition)}${digits}`;
  }
  if (decimalPosition >= digits.length) {
    return `${sign}${digits}${'0'.repeat(decimalPosition - digits.length)}`;
  }
  return `${sign}${digits.slice(0, decimalPosition)}.${digits.slice(decimalPosition)}`;
}

export function normalizeParameter(value: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('parameter must be finite');
  }
  if (Math.abs(value) > SAFE_INTEGER_MAX) {
    throw new Error('parameter magnitude is outside the safe range');
  }
  if (Object.is(value, -0) || value === 0) return '0';
  let normalized = expandExponent(String(value));
  if (normalized.includes('.')) {
    normalized = normalized.replace(/0+$/, '').replace(/\.$/, '');
  }
  if (normalized.length > MAX_NORMALIZED_PARAMETER_LENGTH) {
    throw new Error('normalized parameter exceeds 64 characters');
  }
  return normalized;
}

function sha256Bytes(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function sha256File(pathname: string): string {
  const digest = createHash('sha256');
  const descriptor = fs.openSync(pathname, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const count = fs.readSync(descriptor, buffer, 0, buffer.length, null);
      if (count === 0) break;
      digest.update(buffer.subarray(0, count));
    }
  } finally {
    fs.closeSync(descriptor);
  }
  return digest.digest('hex');
}

function locateEngineRoot(start = path.dirname(fileURLToPath(import.meta.url))): string {
  let cursor = path.resolve(start);
  for (;;) {
    const packagePath = path.join(cursor, 'package.json');
    const lockPath = path.join(cursor, 'package-lock.json');
    if (fs.existsSync(packagePath) && fs.existsSync(lockPath)) {
      let parsed: { workspaces?: unknown };
      try {
        parsed = JSON.parse(fs.readFileSync(packagePath, 'utf8')) as {
          workspaces?: unknown;
        };
      } catch (error) {
        throw new Error(`cannot parse root package.json at ${packagePath}: ${String(error)}`);
      }
      if (Array.isArray(parsed.workspaces) && parsed.workspaces.includes('apps/*')) {
        return cursor;
      }
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      throw new Error('cannot locate CryptoPulse root package-lock.json');
    }
    cursor = parent;
  }
}

export function computeEngineBundleIdentity(factorsPath: string): EngineBundleIdentity {
  const engineRoot = locateEngineRoot();
  const localClosure = [
    'apps/server/dist-factor-export/services/StrategyEngine.js',
    'apps/server/dist-factor-export/config/regime.js',
    'apps/server/dist-factor-export/utils/logger.js',
    'apps/server/dist-factor-export/config/index.js',
  ] as const;
  const requiredFiles: Array<[string, string, string]> = [
    ...localClosure.map((name): [string, string, string] => [
      name,
      path.join(engineRoot, name),
      `compiled closure file ${name}`,
    ]),
    ['package-lock.json', path.join(engineRoot, 'package-lock.json'), 'root package-lock.json'],
    ['factors-v4.json', factorsPath, 'passed factors-v4.json'],
  ];
  for (const [, pathname, label] of requiredFiles) {
    if (!fs.existsSync(pathname) || !fs.statSync(pathname).isFile()) {
      throw new Error(`missing ${label}: ${pathname}`);
    }
  }
  const files = requiredFiles
    .map(([name, pathname]) => ({ name, sha256: sha256File(pathname) }))
    .sort((left, right) => asciiCompare(left.name, right.name));
  return {
    schema: 'sha256(json(sorted([{name,sha256}])))',
    hash: sha256Bytes(JSON.stringify(files)),
    files,
  };
}

function parseEpoch(value: string, flag: string): number {
  if (!/^(0|[1-9]\d*)$/.test(value)) {
    throw new Error(`${flag} must be an epoch-second integer`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`${flag} must be a safe nonnegative epoch-second integer`);
  }
  if (parsed % 60 !== 0) {
    throw new Error(`${flag} must be an exact epoch-second minute boundary`);
  }
  return parsed;
}

function parseCli(argv: string[]): CliOptions {
  if (argv.length % 2 !== 0) throw new Error('every CLI flag requires one value');
  const allowed = new Set<string>(REQUIRED_FLAGS);
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!allowed.has(flag)) throw new Error(`unknown CLI flag: ${flag}`);
    if (values.has(flag)) throw new Error(`duplicate CLI flag: ${flag}`);
    if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
    values.set(flag, value);
  }
  for (const flag of REQUIRED_FLAGS) {
    if (!values.has(flag)) throw new Error(`missing required CLI flag: ${flag}`);
  }
  const symbol = values.get('--symbol')!;
  if (!SYMBOLS.includes(symbol as SymbolName)) {
    throw new Error('--symbol must be BTCUSDT or ETHUSDT');
  }
  const inputStart = parseEpoch(values.get('--input-start')!, '--input-start');
  const coreStart = parseEpoch(values.get('--core-start')!, '--core-start');
  const coreEnd = parseEpoch(values.get('--core-end')!, '--core-end');
  const verifyEnd = parseEpoch(values.get('--verify-end')!, '--verify-end');
  if (!(inputStart <= coreStart && coreStart < coreEnd && coreEnd <= verifyEnd)) {
    throw new Error(
      'boundaries must satisfy input-start <= core-start < core-end <= verify-end',
    );
  }
  const options = {
    db: path.resolve(values.get('--db')!),
    factors: path.resolve(values.get('--factors')!),
    symbol: symbol as SymbolName,
    inputStart,
    coreStart,
    coreEnd,
    verifyEnd,
    out: path.resolve(values.get('--out')!),
    metadataOut: path.resolve(values.get('--metadata-out')!),
  };
  const inputPaths = new Set([options.db, options.factors]);
  if (options.out === options.metadataOut || inputPaths.has(options.out)
      || inputPaths.has(options.metadataOut)) {
    throw new Error('input, output, and metadata paths must be distinct');
  }
  return options;
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[], label: string): void {
  const actual = Object.keys(value).sort(asciiCompare);
  const wanted = [...expected].sort(asciiCompare);
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    throw new Error(`${label} fields do not match the strict schema`);
  }
}

class StrictJsonScanner {
  private index = 0;
  private depth = 0;
  private tokens = 0;

  constructor(private readonly text: string) {}

  scan(): void {
    this.skipWhitespace();
    this.parseValue();
    this.skipWhitespace();
    if (this.index !== this.text.length) this.fail('trailing content');
  }

  private fail(message: string): never {
    throw new Error(`invalid factors JSON at character ${this.index}: ${message}`);
  }

  private tick(): void {
    this.tokens += 1;
    if (this.tokens > MAX_JSON_TOKENS) this.fail('token limit exceeded');
  }

  private skipWhitespace(): void {
    while (this.index < this.text.length && /[\t\n\r ]/.test(this.text[this.index])) {
      this.index += 1;
    }
  }

  private parseValue(): void {
    this.tick();
    this.skipWhitespace();
    const character = this.text[this.index];
    if (character === '{') return this.parseObject();
    if (character === '[') return this.parseArray();
    if (character === '"') { this.parseString(); return; }
    if (character === 't') return this.parseLiteral('true');
    if (character === 'f') return this.parseLiteral('false');
    if (character === 'n') return this.parseLiteral('null');
    this.parseNumber();
  }

  private enter(): void {
    this.depth += 1;
    if (this.depth > MAX_JSON_DEPTH) this.fail('nesting limit exceeded');
  }

  private leave(): void {
    this.depth -= 1;
  }

  private parseObject(): void {
    this.enter();
    this.index += 1;
    this.skipWhitespace();
    const keys = new Set<string>();
    if (this.text[this.index] === '}') {
      this.index += 1;
      this.leave();
      return;
    }
    for (;;) {
      if (this.text[this.index] !== '"') this.fail('object key must be a string');
      const key = this.parseString();
      if (keys.has(key)) throw new Error(`duplicate JSON key ${JSON.stringify(key)}`);
      keys.add(key);
      this.skipWhitespace();
      if (this.text[this.index] !== ':') this.fail('missing colon after object key');
      this.index += 1;
      this.parseValue();
      this.skipWhitespace();
      if (this.text[this.index] === '}') {
        this.index += 1;
        this.leave();
        return;
      }
      if (this.text[this.index] !== ',') this.fail('missing object comma');
      this.index += 1;
      this.skipWhitespace();
    }
  }

  private parseArray(): void {
    this.enter();
    this.index += 1;
    this.skipWhitespace();
    if (this.text[this.index] === ']') {
      this.index += 1;
      this.leave();
      return;
    }
    for (;;) {
      this.parseValue();
      this.skipWhitespace();
      if (this.text[this.index] === ']') {
        this.index += 1;
        this.leave();
        return;
      }
      if (this.text[this.index] !== ',') this.fail('missing array comma');
      this.index += 1;
      this.skipWhitespace();
    }
  }

  private parseString(): string {
    const start = this.index;
    this.index += 1;
    while (this.index < this.text.length) {
      const character = this.text.charCodeAt(this.index);
      if (character === 0x22) {
        this.index += 1;
        const literal = this.text.slice(start, this.index);
        try {
          return JSON.parse(literal) as string;
        } catch (error) {
          this.fail(`invalid string: ${String(error)}`);
        }
      }
      if (character < 0x20) this.fail('control character in string');
      if (character === 0x5c) {
        this.index += 1;
        const escape = this.text[this.index];
        if (escape === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(this.text.slice(this.index + 1, this.index + 5))) {
            this.fail('invalid Unicode escape');
          }
          this.index += 5;
          continue;
        }
        if (!'"\\/bfnrt'.includes(escape ?? '')) this.fail('invalid string escape');
      }
      this.index += 1;
    }
    return this.fail('unterminated string');
  }

  private parseLiteral(literal: string): void {
    if (this.text.slice(this.index, this.index + literal.length) !== literal) {
      this.fail(`invalid literal`);
    }
    this.index += literal.length;
  }

  private parseNumber(): void {
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(
      this.text.slice(this.index),
    );
    if (!match) this.fail('invalid value');
    this.index += match[0].length;
    const next = this.text[this.index];
    if (next !== undefined && !/[\t\n\r ,}\]]/.test(next)) {
      this.fail('invalid number delimiter');
    }
  }
}

function loadFactorSpec(pathname: string): { spec: FactorSpec; bytes: Buffer; instances: FactorInstance[] } {
  const bytes = fs.readFileSync(pathname);
  if (bytes.length > MAX_FACTOR_JSON_BYTES) throw new Error('factors JSON exceeds 16 MiB');
  let value: unknown;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    new StrictJsonScanner(text).scan();
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`invalid factors JSON: ${String(error)}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('factors-v4 root must be an object');
  }
  const root = value as Record<string, unknown>;
  exactKeys(root, [
    'version', 'frozen', 'source', 'note', 'factors', 'active_count',
    'main_instances', 'filter_instances', 'retired_count', 'retired',
  ], 'factors-v4 root');
  if (root.version !== 4 || root.active_count !== 78
      || root.main_instances !== 138 || root.filter_instances !== 29
      || typeof root.frozen !== 'string' || root.frozen.length === 0
      || typeof root.source !== 'string' || typeof root.note !== 'string'
      || !root.retired || typeof root.retired !== 'object' || Array.isArray(root.retired)
      || !Number.isInteger(root.retired_count)
      || !root.factors || typeof root.factors !== 'object' || Array.isArray(root.factors)) {
    throw new Error('factors-v4 root values do not match the strict schema');
  }
  const factors = root.factors as Record<string, unknown>;
  if (Object.keys(factors).length !== 78) throw new Error('factors-v4 must contain 78 factors');
  const instances: FactorInstance[] = [];
  let mainInstances = 0;
  let filterInstances = 0;
  for (const [factorId, raw] of Object.entries(factors)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(factorId) || !raw || typeof raw !== 'object'
        || Array.isArray(raw)) {
      throw new Error(`invalid factor definition: ${factorId}`);
    }
    const factor = raw as Record<string, unknown>;
    exactKeys(factor, REQUIRED_FACTOR_FIELDS, `factor ${factorId}`);
    if (!['LONG', 'SHORT', 'NONE'].includes(String(factor.direction))
        || typeof factor.category !== 'string' || typeof factor.family !== 'string'
        || typeof factor.description !== 'string' || typeof factor.hypothesis !== 'string'
        || typeof factor.defaultValue !== 'number'
        || !Array.isArray(factor.values) || factor.values.length === 0) {
      throw new Error(`factor ${factorId} values do not match the strict schema`);
    }
    normalizeParameter(factor.defaultValue);
    const normalized = new Set<string>();
    for (const parameter of factor.values) {
      if (typeof parameter !== 'number') throw new Error(`factor ${factorId} parameter is not numeric`);
      const canonical = normalizeParameter(parameter);
      if (normalized.has(canonical)) throw new Error(`factor ${factorId} has duplicate parameters`);
      normalized.add(canonical);
      instances.push({ column: `${factorId}@${canonical}`, factorId, parameter });
    }
    if (factor.category === 'FILTER') {
      if (factor.direction !== 'NONE' || !String(factor.family).startsWith('F_')) {
        throw new Error(`factor ${factorId} has invalid filter direction/family`);
      }
      filterInstances += factor.values.length;
    } else {
      if (!['LONG', 'SHORT'].includes(String(factor.direction))
          || String(factor.family).startsWith('F_')) {
        throw new Error(`factor ${factorId} has invalid main direction/family`);
      }
      mainInstances += factor.values.length;
    }
  }
  if (instances.length !== 167 || mainInstances !== 138 || filterInstances !== 29) {
    throw new Error('factors-v4 must enumerate exactly 167 instances (138 main, 29 filter)');
  }
  instances.sort((left, right) => asciiCompare(left.column, right.column));
  return { spec: value as FactorSpec, bytes, instances };
}

function validateSourceSchema(database: Database.Database): void {
  const rows = database.prepare('PRAGMA table_info(klines_1m)').all() as Array<{
    cid: number;
    name: string;
    type: string;
    notnull: number;
    dflt_value: unknown;
    pk: number;
  }>;
  if (rows.length !== REQUIRED_SOURCE_SCHEMA.length) {
    throw new Error('klines_1m schema must contain exact required columns including trade_count');
  }
  for (let index = 0; index < REQUIRED_SOURCE_SCHEMA.length; index += 1) {
    const actual = rows[index];
    const expected = REQUIRED_SOURCE_SCHEMA[index];
    if (actual.cid !== index || actual.name !== expected.name || actual.type.toUpperCase() !== expected.type
        || actual.notnull !== 1 || actual.dflt_value !== null || actual.pk !== expected.pk) {
      throw new Error(
        `klines_1m schema mismatch at column ${expected.name}; trade_count and all required columns must match exactly`,
      );
    }
  }
}

function validateRows(rows: SourceRow[], expectedSymbol: SymbolName,
                      inputStart: number, verifyEnd: number): void {
  let previous = -1;
  for (const row of rows) {
    if (row.symbol !== expectedSymbol || !Number.isSafeInteger(row.time)
        || row.time < inputStart || row.time >= verifyEnd || row.time <= previous) {
      throw new Error(`invalid or non-increasing ${expectedSymbol} source time`);
    }
    const prices = [row.open, row.high, row.low, row.close];
    if (!prices.every((number) => typeof number === 'number' && Number.isFinite(number) && number > 0)
        || row.high < Math.max(row.open, row.close) || row.low > Math.min(row.open, row.close)
        || row.low > row.high || !Number.isFinite(row.volume) || row.volume < 0
        || !Number.isFinite(row.taker_buy) || row.taker_buy < 0 || row.taker_buy > row.volume
        || !Number.isSafeInteger(row.trade_count) || row.trade_count < 0) {
      throw new Error(`invalid OHLCV/taker_buy/trade_count row for ${expectedSymbol} at ${row.time}`);
    }
    previous = row.time;
  }
  if (rows.length === 0) throw new Error(`no ${expectedSymbol} rows in the bounded input range`);
}

function assertNoSqliteSidecars(databasePath: string, phase: string): void {
  const found = SQLITE_SIDECAR_SUFFIXES
    .map((suffix) => `${databasePath}${suffix}`)
    .filter((pathname) => fs.existsSync(pathname));
  if (found.length) {
    throw new Error(`SQLite sidecar present ${phase}: ${found.join(', ')}`);
  }
}

function assertMainIdentity(pathname: string, expected: fs.BigIntStats, phase: string): void {
  const current = fs.statSync(pathname, { bigint: true });
  if (expected.dev !== current.dev || expected.ino !== current.ino
      || expected.size !== current.size || expected.mtimeNs !== current.mtimeNs) {
    throw new Error(`source snapshot main-file identity changed ${phase}`);
  }
}

function readSnapshot(options: CliOptions): {
  own: SourceRow[];
  opposite: SourceRow[];
  sha256: string;
  bytes: number;
  vwapSeed: VwapSeed;
} {
  const sourceLstat = fs.lstatSync(options.db);
  if (!sourceLstat.isFile() || sourceLstat.isSymbolicLink()) {
    throw new Error('source snapshot must be a regular non-symlink main database file');
  }
  assertNoSqliteSidecars(options.db, 'before open');
  const before = fs.statSync(options.db, { bigint: true });
  const snapshotSha = sha256File(options.db);
  assertMainIdentity(options.db, before, 'after initial hash');
  assertNoSqliteSidecars(options.db, 'after initial hash');
  const database = new Database(options.db, { readonly: true, fileMustExist: true });
  const oppositeSymbol: SymbolName = options.symbol === 'BTCUSDT' ? 'ETHUSDT' : 'BTCUSDT';
  let own: SourceRow[] = [];
  let opposite: SourceRow[] = [];
  let vwapSeed: VwapSeed | undefined;
  try {
    database.pragma('query_only = ON');
    const journalMode = database.pragma('journal_mode', { simple: true });
    if (typeof journalMode !== 'string' || journalMode.toLowerCase() !== 'delete') {
      throw new Error(`SQLite journal_mode must be DELETE, got ${String(journalMode)}`);
    }
    assertNoSqliteSidecars(options.db, 'after read-only open');
    assertMainIdentity(options.db, before, 'before transaction');
    validateSourceSchema(database);
    database.exec('BEGIN');
    const firstRows = database.prepare(`
      SELECT symbol, MIN(time) AS first_time
        FROM klines_1m
       WHERE symbol IN ('BTCUSDT', 'ETHUSDT')
       GROUP BY symbol
       ORDER BY symbol
    `).all() as Array<{ symbol: string; first_time: number }>;
    if (firstRows.length !== 2
        || firstRows.some((row) => !SYMBOLS.includes(row.symbol as SymbolName)
          || !Number.isSafeInteger(row.first_time))) {
      throw new Error('cannot derive common BTC/ETH source T0 for cumulative VWAP');
    }
    const sourceStart = Math.max(...firstRows.map((row) => row.first_time));
    if (sourceStart > options.inputStart) {
      throw new Error('--input-start precedes the common BTC/ETH source T0');
    }
    let cumulativePriceVolume = 0;
    let cumulativeVolume = 0;
    let seedRows = 0;
    let firstSeedTime: number | null = null;
    let lastSeedTime: number | null = null;
    const seedStatement = database.prepare(`
      SELECT time, high, low, close, volume
        FROM klines_1m
       WHERE symbol = ? AND time >= ? AND time < ?
       ORDER BY time ASC
    `);
    for (const raw of seedStatement.iterate(
      options.symbol,
      sourceStart,
      options.inputStart,
    ) as Iterable<Pick<SourceRow, 'time' | 'high' | 'low' | 'close' | 'volume'>>) {
      if (!Number.isSafeInteger(raw.time)
          || (lastSeedTime !== null && raw.time <= lastSeedTime)
          || ![raw.high, raw.low, raw.close].every(
            (value) => typeof value === 'number' && Number.isFinite(value) && value > 0,
          )
          || raw.low > raw.high || !Number.isFinite(raw.volume) || raw.volume < 0) {
        throw new Error(`invalid cumulative VWAP seed row at ${String(raw.time)}`);
      }
      const typicalPrice = (raw.high + raw.low + raw.close) / 3;
      cumulativePriceVolume += typicalPrice * raw.volume;
      cumulativeVolume += raw.volume;
      firstSeedTime ??= raw.time;
      lastSeedTime = raw.time;
      seedRows += 1;
    }
    vwapSeed = {
      algorithm: 'NATIVE_CUMULATIVE_TYPICAL_PRICE_VOLUME_JS_ORDER_V1',
      source_start: sourceStart,
      input_start: options.inputStart,
      row_count: seedRows,
      first_time: firstSeedTime,
      last_time: lastSeedTime,
      cumulative_price_volume: cumulativePriceVolume,
      cumulative_volume: cumulativeVolume,
    };
    const statement = database.prepare(`
      SELECT symbol, time, open, high, low, close, volume, taker_buy, trade_count
        FROM klines_1m
       WHERE symbol = ? AND time >= ? AND time < ?
       ORDER BY time ASC
    `);
    own = statement.all(options.symbol, options.inputStart, options.verifyEnd) as SourceRow[];
    opposite = statement.all(oppositeSymbol, options.inputStart, options.verifyEnd) as SourceRow[];
    assertNoSqliteSidecars(options.db, 'during transaction');
    assertMainIdentity(options.db, before, 'during transaction');
    database.exec('COMMIT');
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch { /* transaction may not have started */ }
    throw error;
  } finally {
    database.close();
  }
  assertNoSqliteSidecars(options.db, 'after close');
  const after = fs.statSync(options.db, { bigint: true });
  if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
      || before.mtimeNs !== after.mtimeNs) {
    throw new Error('source snapshot changed while it was being read');
  }
  const afterSha = sha256File(options.db);
  assertMainIdentity(options.db, before, 'after final hash');
  assertNoSqliteSidecars(options.db, 'after final hash');
  if (afterSha !== snapshotSha) {
    throw new Error('source snapshot main-file SHA-256 changed while it was being read');
  }
  validateRows(own, options.symbol, options.inputStart, options.verifyEnd);
  validateRows(opposite, oppositeSymbol, options.inputStart, options.verifyEnd);
  if (!vwapSeed) throw new Error('cumulative VWAP seed was not initialized');
  return {
    own,
    opposite,
    sha256: snapshotSha,
    bytes: Number(before.size),
    vwapSeed,
  };
}

function toCandles(rows: SourceRow[]): Candle[] {
  return rows.map((row) => ({
    time: row.time * 1000,
    open: row.open,
    high: row.high,
    low: row.low,
    close: row.close,
    volume: row.volume,
    takerBuy: row.taker_buy,
    tradeCount: row.trade_count,
  }));
}

function attachSeededNativeVwap(
  context: StrategyContext,
  candles: Candle[],
  seed: VwapSeed,
): void {
  let cumulativePriceVolume = seed.cumulative_price_volume;
  let cumulativeVolume = seed.cumulative_volume;
  context.indicators.vwap = candles.map((candle) => {
    const typicalPrice = (candle.high + candle.low + candle.close) / 3;
    cumulativePriceVolume += typicalPrice * candle.volume;
    cumulativeVolume += candle.volume;
    return cumulativeVolume === 0
      ? candle.close
      : cumulativePriceVolume / cumulativeVolume;
  });
}

export function evaluateFactorInstances(
  index: number,
  context: StrategyContext,
  instances: FactorInstance[],
  factorLibrary: Record<string, FactorDef>,
): number[] {
  return instances.map((instance) => {
    const factor = factorLibrary[instance.factorId];
    if (!factor) throw new Error(`factor ${instance.factorId} is absent from StrategyEngine`);
    const result = factor.logic(index, context, instance.parameter);
    if (typeof result !== 'number' || !Number.isFinite(result)) {
      throw new Error(`factor ${instance.column} returned a non-finite cell at row ${index}`);
    }
    return result;
  });
}

function rangeOf(rows: SourceRow[]): { first_time: number | null; last_time: number | null } {
  return {
    first_time: rows.length ? rows[0].time : null,
    last_time: rows.length ? rows[rows.length - 1].time : null,
  };
}

function canonicalMetadata(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function fsyncFile(pathname: string): void {
  const descriptor = fs.openSync(pathname, 'r');
  try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
}

function fsyncDirectory(directory: string): void {
  const descriptor = fs.openSync(directory, fs.constants.O_RDONLY);
  try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
}

function inodeIdentity(pathname: string): InodeIdentity {
  const stat = fs.lstatSync(pathname, { bigint: true });
  return { dev: stat.dev, ino: stat.ino };
}

function sameInode(left: InodeIdentity, right: InodeIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function publishNoReplace(temporary: string, target: string): InodeIdentity {
  const owned = inodeIdentity(temporary);
  fs.linkSync(temporary, target);
  const published = inodeIdentity(target);
  if (!sameInode(owned, published)) {
    throw new Error(`published inode differs from staged inode: ${target}`);
  }
  fsyncDirectory(path.dirname(target));
  fs.unlinkSync(temporary);
  fsyncDirectory(path.dirname(temporary));
  return owned;
}

function unlinkIfOwned(pathname: string, owned: InodeIdentity | undefined): void {
  if (!owned) return;
  try {
    if (!sameInode(inodeIdentity(pathname), owned)) return;
    fs.unlinkSync(pathname);
    fsyncDirectory(path.dirname(pathname));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function exportSnapshot(options: CliOptions): Promise<void> {
  for (const pathname of [options.db, options.factors]) {
    if (!fs.existsSync(pathname) || !fs.statSync(pathname).isFile()) {
      throw new Error(`required input file is missing: ${pathname}`);
    }
  }
  for (const pathname of [options.out, options.metadataOut]) {
    if (fs.existsSync(pathname)) throw new Error(`output already exists: ${pathname}`);
    const parent = path.dirname(pathname);
    if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) {
      throw new Error(`output directory does not exist: ${parent}`);
    }
  }

  const { spec, bytes: factorBytes, instances } = loadFactorSpec(options.factors);
  const snapshot = readSnapshot(options);
  const candles = toCandles(snapshot.own);
  const context = strategyEngine.buildContext(candles);
  attachSeededNativeVwap(context, candles, snapshot.vwapSeed);
  strategyEngine.attachCrossContext(
    context,
    snapshot.opposite.map((row) => ({ time: row.time, close: row.close })),
  );
  const factorLibrary = strategyEngine.getFactorLibrary(context);
  for (const instance of instances) {
    if (!factorLibrary[instance.factorId]) {
      throw new Error(`factor ${instance.factorId} is absent from StrategyEngine`);
    }
  }

  const exporterPath = fileURLToPath(import.meta.url);
  const engineBundle = computeEngineBundleIdentity(options.factors);
  const columns = [...FIXED_COLUMNS, ...instances.map((instance) => instance.column)];
  const selected = snapshot.own.filter((row) => row.time >= options.coreStart);
  const coreRows = selected.filter((row) => row.time < options.coreEnd);
  const verifyRows = selected.filter((row) => row.time >= options.coreEnd);
  if (coreRows.length === 0) throw new Error('bounded export contains no CORE rows');

  const csvHash = createHash('sha256');
  let csvBytes = 0;
  const writeChunk = (value: string): Buffer => {
    const chunk = Buffer.from(value, 'utf8');
    csvHash.update(chunk);
    csvBytes += chunk.length;
    return chunk;
  };
  async function* csvChunks(): AsyncGenerator<Buffer> {
    yield writeChunk(`${columns.join(',')}\n`);
    let contextIndex = snapshot.own.length - selected.length;
    for (const row of selected) {
      const rowKind = row.time < options.coreEnd ? 'CORE' : 'VERIFY';
      const cells: Array<string | number> = [
        row.time,
        rowKind,
        row.open,
        row.high,
        row.low,
        row.close,
        row.volume,
        row.taker_buy,
        row.trade_count,
        String(context.indicators.regime[contextIndex]),
        String(context.indicators.session[contextIndex]),
        ...evaluateFactorInstances(contextIndex, context, instances, factorLibrary),
      ];
      yield writeChunk(`${cells.join(',')}\n`);
      contextIndex += 1;
    }
  }

  const token = `${process.pid}-${randomUUID()}`;
  const outputTemporary = path.join(path.dirname(options.out), `.${path.basename(options.out)}.tmp-${token}`);
  const metadataTemporary = path.join(
    path.dirname(options.metadataOut),
    `.${path.basename(options.metadataOut)}.tmp-${token}`,
  );
  let outputOwned: InodeIdentity | undefined;
  let metadataOwned: InodeIdentity | undefined;
  try {
    await pipeline(
      Readable.from(csvChunks()),
      zlib.createGzip({ level: 6 }),
      fs.createWriteStream(outputTemporary, { flags: 'wx' }),
    );
    fsyncFile(outputTemporary);
    const metadata = {
      schema: 'cryptopulse.factor-signals-snapshot',
      version: 1,
      boundaries: {
        input_start: options.inputStart,
        core_start: options.coreStart,
        core_end: options.coreEnd,
        verify_end: options.verifyEnd,
      },
      symbol: options.symbol,
      opposite_symbol: options.symbol === 'BTCUSDT' ? 'ETHUSDT' : 'BTCUSDT',
      source_snapshot: { sha256: snapshot.sha256, bytes: snapshot.bytes },
      factors: {
        sha256: sha256Bytes(factorBytes),
        bytes: factorBytes.length,
        version: spec.version,
        frozen: spec.frozen,
      },
      exporter: {
        compiled_js_sha256: sha256File(exporterPath),
        bytes: fs.statSync(exporterPath).size,
      },
      engine_bundle: engineBundle,
      vwap_seed: snapshot.vwapSeed,
      columns,
      factor_columns: instances.map((instance) => instance.column),
      instance_count: instances.length,
      input_rows: {
        symbol: { count: snapshot.own.length, ...rangeOf(snapshot.own) },
        opposite_symbol: { count: snapshot.opposite.length, ...rangeOf(snapshot.opposite) },
      },
      row_counts: {
        core: coreRows.length,
        verify: verifyRows.length,
        total: selected.length,
      },
      row_ranges: {
        core: rangeOf(coreRows),
        verify: rangeOf(verifyRows),
        total: rangeOf(selected),
      },
      decompressed_csv: { sha256: csvHash.digest('hex'), bytes: csvBytes },
      gzip_csv: {
        sha256: sha256File(outputTemporary),
        bytes: fs.statSync(outputTemporary).size,
      },
    };
    fs.writeFileSync(metadataTemporary, canonicalMetadata(metadata), { flag: 'wx' });
    fsyncFile(metadataTemporary);
    outputOwned = publishNoReplace(outputTemporary, options.out);
    metadataOwned = publishNoReplace(metadataTemporary, options.metadataOut);
  } catch (error) {
    unlinkIfOwned(options.out, outputOwned);
    unlinkIfOwned(options.metadataOut, metadataOwned);
    throw error;
  } finally {
    for (const pathname of [outputTemporary, metadataTemporary]) {
      try { fs.unlinkSync(pathname); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
}

async function main(): Promise<void> {
  const options = parseCli(process.argv.slice(2));
  await exportSnapshot(options);
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
