import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import { computeEngineBundleIdentity, evaluateFactorInstances, normalizeParameter, } from './export-factor-signals-snapshot.js';
const BASE_TIME = 1_704_067_200;
const CORE_OFFSET = 1_500;
const CORE_ROWS = 5;
const VERIFY_ROWS = 5;
const TOTAL_ROWS = CORE_OFFSET + CORE_ROWS + VERIFY_ROWS;
const REQUIRED_SOURCE_COLUMNS = [
    'symbol', 'time', 'open', 'high', 'low', 'close', 'volume',
    'taker_buy', 'trade_count',
];
const FIXED_COLUMNS = [
    'time', 'row_kind', 'open', 'high', 'low', 'close', 'volume',
    'taker_buy', 'trade_count', 'regime', 'session',
];
function sha256(data) {
    return createHash('sha256').update(data).digest('hex');
}
function findEngineRoot() {
    let cursor = path.dirname(fileURLToPath(import.meta.url));
    for (;;) {
        const packagePath = path.join(cursor, 'package.json');
        if (fs.existsSync(packagePath)) {
            const parsed = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
            if (Array.isArray(parsed.workspaces) && parsed.workspaces.includes('apps/*')) {
                return cursor;
            }
        }
        const parent = path.dirname(cursor);
        if (parent === cursor)
            throw new Error('cannot locate CryptoPulse root');
        cursor = parent;
    }
}
const ENGINE_ROOT = findEngineRoot();
const SERVER_ROOT = path.join(ENGINE_ROOT, 'apps', 'server');
const EXPORTER = path.join(SERVER_ROOT, 'dist-factor-export', 'scripts', 'export-factor-signals-snapshot.js');
const FACTORS = path.resolve(ENGINE_ROOT, '..', 'newguess', 'factors-v4.json');
function sourceRow(symbol, index) {
    const base = symbol === 'BTCUSDT' ? 40_000 : 2_000;
    const wave = ((index % 17) - 8) * 0.13;
    const open = base + index * 0.07 + wave;
    const close = open + ((index % 5) - 2) * 0.11;
    const high = Math.max(open, close) + 0.5;
    const low = Math.min(open, close) - 0.5;
    const volume = 10 + (index % 23);
    return [
        symbol,
        BASE_TIME + index * 60,
        open,
        high,
        low,
        close,
        volume,
        volume * 0.4,
        20 + (index % 11),
    ];
}
function createFixture(pathname, options = {}) {
    const database = new Database(pathname);
    const tradeCount = options.missingTradeCount ? '' : ', trade_count INTEGER NOT NULL';
    database.exec(`
    CREATE TABLE klines_1m (
      symbol TEXT NOT NULL,
      time INTEGER NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL NOT NULL,
      taker_buy REAL NOT NULL
      ${tradeCount},
      PRIMARY KEY(symbol, time)
    ) WITHOUT ROWID
  `);
    if (!options.missingTradeCount) {
        const insert = database.prepare('INSERT INTO klines_1m VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        const transaction = database.transaction(() => {
            for (const symbol of ['BTCUSDT', 'ETHUSDT']) {
                for (let index = 0; index < TOTAL_ROWS; index += 1) {
                    insert.run(...sourceRow(symbol, index));
                }
            }
        });
        transaction();
    }
    database.close();
}
function objectList(databasePath) {
    const database = new Database(databasePath, { readonly: true, fileMustExist: true });
    try {
        return database.prepare(`SELECT type, name, tbl_name, sql
         FROM sqlite_master
        ORDER BY type, name`).all();
    }
    finally {
        database.close();
    }
}
function cliArgs(databasePath, out, metadataOut, factors = FACTORS) {
    return [
        '--db', databasePath,
        '--factors', factors,
        '--symbol', 'BTCUSDT',
        '--input-start', String(BASE_TIME),
        '--core-start', String(BASE_TIME + CORE_OFFSET * 60),
        '--core-end', String(BASE_TIME + (CORE_OFFSET + CORE_ROWS) * 60),
        '--verify-end', String(BASE_TIME + TOTAL_ROWS * 60),
        '--out', out,
        '--metadata-out', metadataOut,
    ];
}
function runExporter(args) {
    return spawnSync(process.execPath, [EXPORTER, ...args], {
        cwd: SERVER_ROOT,
        encoding: 'utf8',
        env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=5120' },
        timeout: 120_000,
    });
}
function runExporterAsync(args) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [EXPORTER, ...args], {
            cwd: SERVER_ROOT,
            env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=5120' },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk) => { stdout += chunk; });
        child.stderr.on('data', (chunk) => { stderr += chunk; });
        child.on('error', reject);
        child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
}
function assertNoPartials(directory) {
    const names = fs.readdirSync(directory);
    assert.equal(names.some((name) => name.includes('.tmp-')), false, names.join('\n'));
}
test('normalizes finite parameters to the Python plain-decimal contract', () => {
    assert.equal(normalizeParameter(-0), '0');
    assert.equal(normalizeParameter(1.5000), '1.5');
    assert.equal(normalizeParameter(1e-7), '0.0000001');
    assert.throws(() => normalizeParameter(1e21), /magnitude/);
    assert.throws(() => normalizeParameter(Number.NaN), /finite/);
    assert.throws(() => normalizeParameter(Number.POSITIVE_INFINITY), /finite/);
});
test('factor exceptions propagate instead of becoming zero cells', () => {
    const expected = new Error('injected factor failure');
    assert.throws(() => evaluateFactorInstances(4, {}, [{ column: 'FAIL@1', factorId: 'FAIL', parameter: 1 }], {
        FAIL: {
            id: 'FAIL',
            name: 'failure fixture',
            logic: () => { throw expected; },
        },
    }), (error) => error === expected);
});
test('compiled CLI exports a deterministic read-only 167-factor snapshot', (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'factor-export-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const databasePath = path.join(directory, 'source.sqlite3');
    createFixture(databasePath);
    const beforeBytes = fs.readFileSync(databasePath);
    const beforeObjects = objectList(databasePath);
    const firstOut = path.join(directory, 'first.csv.gz');
    const firstMetadata = path.join(directory, 'first.metadata.json');
    const first = runExporter(cliArgs(databasePath, firstOut, firstMetadata));
    assert.equal(first.status, 0, `${first.stderr}\n${first.stdout}`);
    assert.deepEqual(objectList(databasePath), beforeObjects);
    assert.equal(sha256(fs.readFileSync(databasePath)), sha256(beforeBytes));
    assert.equal(fs.existsSync(path.join(SERVER_ROOT, 'dist-factor-export', 'services', 'KlineSqliteService.js')), false);
    const csvBytes = zlib.gunzipSync(fs.readFileSync(firstOut));
    const lines = csvBytes.toString('utf8').trimEnd().split('\n');
    const header = lines[0].split(',');
    const factorColumns = header.slice(FIXED_COLUMNS.length);
    assert.deepEqual(header.slice(0, FIXED_COLUMNS.length), FIXED_COLUMNS);
    assert.equal(factorColumns.length, 167);
    assert.deepEqual(factorColumns, [...factorColumns].sort());
    assert.equal(new Set(factorColumns).size, 167);
    assert.equal(lines.length, 1 + CORE_ROWS + VERIFY_ROWS);
    assert.deepEqual(lines.slice(1).map((line) => line.split(',')[1]), [
        ...new Array(CORE_ROWS).fill('CORE'),
        ...new Array(VERIFY_ROWS).fill('VERIFY'),
    ]);
    assert.equal(Number(lines[1].split(',')[0]), BASE_TIME + CORE_OFFSET * 60);
    assert.equal(Number(lines.at(-1).split(',')[0]), BASE_TIME + (TOTAL_ROWS - 1) * 60);
    const metadata = JSON.parse(fs.readFileSync(firstMetadata, 'utf8'));
    assert.equal(metadata.schema, 'cryptopulse.factor-signals-snapshot');
    assert.equal(metadata.version, 1);
    assert.deepEqual(metadata.boundaries, {
        input_start: BASE_TIME,
        core_start: BASE_TIME + CORE_OFFSET * 60,
        core_end: BASE_TIME + (CORE_OFFSET + CORE_ROWS) * 60,
        verify_end: BASE_TIME + TOTAL_ROWS * 60,
    });
    assert.equal(metadata.symbol, 'BTCUSDT');
    assert.equal(metadata.opposite_symbol, 'ETHUSDT');
    assert.equal(metadata.source_snapshot.sha256, sha256(beforeBytes));
    assert.equal(metadata.factors.sha256, sha256(fs.readFileSync(FACTORS)));
    assert.equal(metadata.instance_count, 167);
    assert.deepEqual(metadata.columns, header);
    assert.deepEqual(metadata.factor_columns, factorColumns);
    assert.deepEqual(metadata.row_counts, {
        core: CORE_ROWS,
        verify: VERIFY_ROWS,
        total: CORE_ROWS + VERIFY_ROWS,
    });
    assert.equal(metadata.decompressed_csv.sha256, sha256(csvBytes));
    assert.equal(metadata.decompressed_csv.bytes, csvBytes.byteLength);
    assert.equal(metadata.exporter.compiled_js_sha256, sha256(fs.readFileSync(EXPORTER)));
    assert.equal(metadata.engine_bundle.hash, computeEngineBundleIdentity(FACTORS).hash);
    assert.deepEqual(metadata.engine_bundle.files.map((item) => item.name), [
        'apps/server/dist-factor-export/config/index.js',
        'apps/server/dist-factor-export/config/regime.js',
        'apps/server/dist-factor-export/services/StrategyEngine.js',
        'apps/server/dist-factor-export/utils/logger.js',
        'factors-v4.json',
        'package-lock.json',
    ]);
    assert.deepEqual(metadata.vwap_seed, {
        algorithm: 'NATIVE_CUMULATIVE_TYPICAL_PRICE_VOLUME_JS_ORDER_V1',
        source_start: BASE_TIME,
        input_start: BASE_TIME,
        row_count: 0,
        first_time: null,
        last_time: null,
        cumulative_price_volume: 0,
        cumulative_volume: 0,
    });
    const replayOut = path.join(directory, 'replay.csv.gz');
    const replayMetadata = path.join(directory, 'replay.metadata.json');
    const replay = runExporter(cliArgs(databasePath, replayOut, replayMetadata));
    assert.equal(replay.status, 0, `${replay.stderr}\n${replay.stdout}`);
    assert.equal(sha256(zlib.gunzipSync(fs.readFileSync(replayOut))), sha256(csvBytes));
    assert.deepEqual(JSON.parse(fs.readFileSync(replayMetadata, 'utf8')), metadata);
    const seededOut = path.join(directory, 'seeded.csv.gz');
    const seededMetadataPath = path.join(directory, 'seeded.metadata.json');
    const seededArgs = cliArgs(databasePath, seededOut, seededMetadataPath);
    seededArgs[seededArgs.indexOf('--input-start') + 1] = String(BASE_TIME + 100 * 60);
    const seeded = runExporter(seededArgs);
    assert.equal(seeded.status, 0, `${seeded.stderr}\n${seeded.stdout}`);
    const seededMetadata = JSON.parse(fs.readFileSync(seededMetadataPath, 'utf8'));
    assert.equal(seededMetadata.vwap_seed.source_start, BASE_TIME);
    assert.equal(seededMetadata.vwap_seed.input_start, BASE_TIME + 100 * 60);
    assert.equal(seededMetadata.vwap_seed.row_count, 100);
    assert.equal(seededMetadata.vwap_seed.first_time, BASE_TIME);
    assert.equal(seededMetadata.vwap_seed.last_time, BASE_TIME + 99 * 60);
    const seededLines = zlib.gunzipSync(fs.readFileSync(seededOut))
        .toString('utf8').trimEnd().split('\n');
    const vwapIndexes = factorColumns
        .map((column, index) => [column, index + FIXED_COLUMNS.length])
        .filter(([column]) => column.startsWith('VWAP_'))
        .map(([, index]) => index);
    assert.equal(vwapIndexes.length, 4);
    for (let rowIndex = 1; rowIndex < lines.length; rowIndex += 1) {
        const originalCells = lines[rowIndex].split(',');
        const seededCells = seededLines[rowIndex].split(',');
        for (const index of vwapIndexes) {
            assert.equal(seededCells[index], originalCells[index]);
        }
    }
    assertNoPartials(directory);
});
test('CLI rejects missing, duplicate, extra, and invalid boundary flags', (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'factor-cli-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const databasePath = path.join(directory, 'source.sqlite3');
    createFixture(databasePath);
    const base = cliArgs(databasePath, path.join(directory, 'matrix.csv.gz'), path.join(directory, 'metadata.json'));
    const cases = [
        { name: 'missing', args: base.slice(2), pattern: /--db/ },
        { name: 'duplicate', args: [...base, '--db', databasePath], pattern: /duplicate.*--db/i },
        { name: 'extra', args: [...base, '--unexpected', 'x'], pattern: /unknown.*--unexpected/i },
        {
            name: 'boundaries',
            args: base.map((value, index) => base[index - 1] === '--core-end'
                ? String(BASE_TIME + CORE_OFFSET * 60) : value),
            pattern: /input-start.*core-start.*core-end.*verify-end/i,
        },
        {
            name: 'minute-boundary',
            args: base.map((value, index) => base[index - 1] === '--input-start'
                ? String(BASE_TIME + 1) : value),
            pattern: /minute boundary/i,
        },
    ];
    for (const fixture of cases) {
        const result = runExporter(fixture.args);
        assert.notEqual(result.status, 0, fixture.name);
        assert.match(result.stderr, fixture.pattern, fixture.name);
    }
    assert.equal(fs.existsSync(path.join(directory, 'matrix.csv.gz')), false);
    assert.equal(fs.existsSync(path.join(directory, 'metadata.json')), false);
    assertNoPartials(directory);
});
test('schema and absent-engine-factor errors leave no output or partial files', (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'factor-errors-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const badSchema = path.join(directory, 'bad-schema.sqlite3');
    createFixture(badSchema, { missingTradeCount: true });
    const schemaOut = path.join(directory, 'schema.csv.gz');
    const schemaMetadata = path.join(directory, 'schema.json');
    const schemaResult = runExporter(cliArgs(badSchema, schemaOut, schemaMetadata));
    assert.notEqual(schemaResult.status, 0);
    assert.match(schemaResult.stderr, /schema.*trade_count/i);
    assert.equal(fs.existsSync(schemaOut), false);
    assert.equal(fs.existsSync(schemaMetadata), false);
    const validDb = path.join(directory, 'valid.sqlite3');
    createFixture(validDb);
    const changedFactors = JSON.parse(fs.readFileSync(FACTORS, 'utf8'));
    const firstFactor = Object.keys(changedFactors.factors)[0];
    changedFactors.factors.NOT_IN_ENGINE = changedFactors.factors[firstFactor];
    delete changedFactors.factors[firstFactor];
    const changedFactorsPath = path.join(directory, 'unknown-factor.json');
    fs.writeFileSync(changedFactorsPath, `${JSON.stringify(changedFactors)}\n`);
    const factorOut = path.join(directory, 'factor.csv.gz');
    const factorMetadata = path.join(directory, 'factor.json');
    const factorResult = runExporter(cliArgs(validDb, factorOut, factorMetadata, changedFactorsPath));
    assert.notEqual(factorResult.status, 0);
    assert.match(factorResult.stderr, /NOT_IN_ENGINE.*StrategyEngine/i);
    assert.equal(fs.existsSync(factorOut), false);
    assert.equal(fs.existsSync(factorMetadata), false);
    const duplicateFactorsPath = path.join(directory, 'duplicate-factor-key.json');
    const duplicateFactors = fs.readFileSync(FACTORS, 'utf8').replace(/^\s*\{/, '{"version":4,');
    fs.writeFileSync(duplicateFactorsPath, duplicateFactors);
    const duplicateOut = path.join(directory, 'duplicate.csv.gz');
    const duplicateMetadata = path.join(directory, 'duplicate.json');
    const duplicateResult = runExporter(cliArgs(validDb, duplicateOut, duplicateMetadata, duplicateFactorsPath));
    assert.notEqual(duplicateResult.status, 0);
    assert.match(duplicateResult.stderr, /duplicate JSON key.*version/i);
    assert.equal(fs.existsSync(duplicateOut), false);
    assert.equal(fs.existsSync(duplicateMetadata), false);
    assertNoPartials(directory);
});
test('rejects a committed WAL row even when the main DB identity is unchanged', (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'factor-wal-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const databasePath = path.join(directory, 'source.sqlite3');
    createFixture(databasePath);
    const writer = new Database(databasePath);
    t.after(() => writer.close());
    assert.equal(writer.pragma('journal_mode = WAL', { simple: true }), 'wal');
    writer.pragma('wal_autocheckpoint = 0');
    writer.pragma('wal_checkpoint(TRUNCATE)');
    const beforeStat = fs.statSync(databasePath, { bigint: true });
    const beforeHash = sha256(fs.readFileSync(databasePath));
    writer.prepare('UPDATE klines_1m SET close = close + 0.01 WHERE symbol = ? AND time = ?').run('BTCUSDT', BASE_TIME + CORE_OFFSET * 60);
    const afterStat = fs.statSync(databasePath, { bigint: true });
    assert.equal(sha256(fs.readFileSync(databasePath)), beforeHash);
    assert.equal(afterStat.dev, beforeStat.dev);
    assert.equal(afterStat.ino, beforeStat.ino);
    assert.equal(afterStat.size, beforeStat.size);
    assert.equal(afterStat.mtimeNs, beforeStat.mtimeNs);
    assert.equal(fs.existsSync(`${databasePath}-wal`), true);
    const out = path.join(directory, 'wal.csv.gz');
    const metadata = path.join(directory, 'wal.json');
    const result = runExporter(cliArgs(databasePath, out, metadata));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /WAL|sidecar|journal_mode.*DELETE/i);
    assert.equal(fs.existsSync(out), false);
    assert.equal(fs.existsSync(metadata), false);
});
test('concurrent standalone publishers cannot overwrite or remove the winner', async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'factor-race-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const databasePath = path.join(directory, 'source.sqlite3');
    createFixture(databasePath);
    const out = path.join(directory, 'matrix.csv.gz');
    const metadata = path.join(directory, 'metadata.json');
    const args = cliArgs(databasePath, out, metadata);
    const results = await Promise.all([runExporterAsync(args), runExporterAsync(args)]);
    assert.deepEqual(results.map((result) => result.status).sort(), [0, 1]);
    assert.equal(fs.existsSync(out), true);
    assert.equal(fs.existsSync(metadata), true);
    const persisted = JSON.parse(fs.readFileSync(metadata, 'utf8'));
    assert.equal(persisted.gzip_csv.sha256, sha256(fs.readFileSync(out)));
    assertNoPartials(directory);
});
test('existing output paths are never overwritten', (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'factor-existing-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const databasePath = path.join(directory, 'source.sqlite3');
    createFixture(databasePath);
    const out = path.join(directory, 'matrix.csv.gz');
    const metadata = path.join(directory, 'metadata.json');
    fs.writeFileSync(out, 'owned');
    const result = runExporter(cliArgs(databasePath, out, metadata));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /already exists/i);
    assert.equal(fs.readFileSync(out, 'utf8'), 'owned');
    assert.equal(fs.existsSync(metadata), false);
    assertNoPartials(directory);
});
test('the fixture schema documents the exact required source order', () => {
    assert.deepEqual(REQUIRED_SOURCE_COLUMNS, [
        'symbol', 'time', 'open', 'high', 'low', 'close', 'volume',
        'taker_buy', 'trade_count',
    ]);
});
