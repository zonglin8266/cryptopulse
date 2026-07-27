import 'server-only';

import { createCipheriv, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { loadHibtEndpointConfig } from './hibtConfig';

const {
  apiBase: HIBT_API_BASE,
  apiOrigin: HIBT_API_ORIGIN,
  webOrigin: HIBT_WEB_ORIGIN,
  webReferer: HIBT_WEB_REFERER,
} = loadHibtEndpointConfig();
const HIBT_AMOUNT = '5';
const HIBT_CAPTCHA_ID = 'e27f71150b07cc513c2d22b7bde2b6a3';
const HIBT_CONTAINER_STATE_DIR = '/app/hibt-state';
const PREVIEW_TTL_MS = 45 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;
const RESPONSE_LIMIT_BYTES = 256 * 1024;
const MARKET_CACHE_TTL_MS = 5_000;
const PREVIEW_KEY_MIN_BYTES = 32;
const MIN_PAYOUT_PERCENT = 80;
const MAX_PREVIEW_DRIFT_BPS = 2;
const ALLOWED_SYMBOLS = new Set(['btc_usdt', 'eth_usdt']);
const ALLOWED_DIRECTIONS = new Set([1, -1]);
const NONCE_PATTERN = /^[a-f0-9]{32}$/;
const CAPTCHA_FIELDS = ['lot_number', 'captcha_output', 'pass_token', 'gen_time'] as const;

export type HibtSymbol = 'btc_usdt' | 'eth_usdt';
export type HibtDirection = 1 | -1;

export interface HibtOrderInput {
  symbol: HibtSymbol;
  direction: HibtDirection;
  timeUnit: number;
}

export interface HibtPeriod {
  period: number;
  minAmount: number;
  maxAmount: number;
  callPayout: number;
  putPayout: number;
}

export interface HibtMarket {
  symbol: HibtSymbol;
  name: string;
  indexPrice: string;
  enableCall: boolean;
  enablePut: boolean;
  tradeType: number;
  periods: HibtPeriod[];
}

interface HibtCredentials {
  token: string;
  key: string;
  id: string;
}

interface HibtApiResponse<T = unknown> {
  code: number;
  message: string;
  data?: T;
}

interface PreviewPayload extends HibtOrderInput {
  amount: typeof HIBT_AMOUNT;
  payout: number;
  indexPrice: string;
  nonce: string;
  createdAt: number;
  expiresAt: number;
}

interface ProviderOrderRecord {
  orderId?: string | number;
  id?: string | number;
  amount?: string | number;
  openTime?: string | number;
  symbol?: string;
  direction?: string | number;
  timeUnit?: string | number;
  period?: string | number;
}

type ExecutionState = 'PREPARING' | 'SUBMITTING' | 'SUBMITTED' | 'UNKNOWN';

interface ExecutionRecord {
  version: 1;
  state: ExecutionState;
  nonce: string;
  symbol: HibtSymbol;
  direction: HibtDirection;
  timeUnit: number;
  amount: typeof HIBT_AMOUNT;
  providerOrderId: string | null;
  updatedAt: string;
}

interface MarketCache {
  expiresAt: number;
  markets: HibtMarket[];
  optionOpen: boolean;
}

interface SessionCache {
  expiresAt: number;
  ready: boolean;
}

export class HibtRequestError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
    public readonly code = 'HIBT_REQUEST_FAILED',
    public readonly unknown = false,
    public readonly retryAfter?: number,
  ) {
    super(message);
  }
}

const secretPaths = {
  token: process.env.HIBT_TOKEN_FILE || '/run/secrets/hibt_token',
  key: process.env.HIBT_KEY_FILE || '/run/secrets/hibt_key',
  id: process.env.HIBT_ID_FILE || '/run/secrets/hibt_id',
  previewKey: process.env.HIBT_PREVIEW_SIGNING_KEY_FILE || '/run/secrets/hibt_preview_signing_key',
};

let marketCache: MarketCache | null = null;
let sessionCache: SessionCache | null = null;
let sessionProbe: Promise<boolean> | null = null;

function commonHeaders(): Record<string, string> {
  return {
    accept: 'application/json, text/plain, */*',
    'client-type': 'web',
    'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
    future_source: '1',
    'hc-language': 'zh_CN',
    'hc-platform': 'web',
    lang: 'zh_CN',
    origin: HIBT_WEB_ORIGIN,
    platform: 'PC',
    referer: HIBT_WEB_REFERER,
  };
}

function safeMessage(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, 200) : '';
}

async function readSecret(filePath: string): Promise<string> {
  const stat = await fs.lstat(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`Secret is not a regular file: ${path.basename(filePath)}`);
  }
  const value = (await fs.readFile(filePath, 'utf8')).trim();
  if (!value) {
    throw new Error(`Secret file is empty: ${path.basename(filePath)}`);
  }
  return value;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(filePath);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

async function secretMeetsMinimum(filePath: string, minBytes: number): Promise<boolean> {
  try {
    return Buffer.byteLength(await readSecret(filePath), 'utf8') >= minBytes;
  } catch {
    return false;
  }
}

async function loadCredentials(): Promise<HibtCredentials> {
  const [token, key, id] = await Promise.all([
    readSecret(secretPaths.token),
    readSecret(secretPaths.key),
    readSecret(secretPaths.id),
  ]);
  const keyBytes = Buffer.byteLength(key, 'utf8');
  if (![16, 24, 32].includes(keyBytes)) {
    throw new HibtRequestError('HIBT 登录签名无效', 503, 'HIBT_INVALID_KEY');
  }
  return { token, key, id };
}

async function loadPreviewSigningKey(): Promise<string> {
  const key = await readSecret(secretPaths.previewKey);
  if (Buffer.byteLength(key, 'utf8') < PREVIEW_KEY_MIN_BYTES) {
    throw new HibtRequestError('下单确认签名密钥强度不足', 503, 'HIBT_PREVIEW_KEY_WEAK');
  }
  return key;
}

function createVSignature(key: string, id: string, timestamp: number): string {
  const keyBytes = Buffer.from(key, 'utf8');
  if (![16, 24, 32].includes(keyBytes.length)) {
    throw new HibtRequestError('HIBT 登录签名无效', 503, 'HIBT_INVALID_KEY');
  }
  const cipher = createCipheriv(`aes-${keyBytes.length * 8}-ecb`, keyBytes, null);
  cipher.setAutoPadding(true);
  return Buffer.concat([
    cipher.update(`${timestamp}-${id}`, 'utf8'),
    cipher.final(),
  ]).toString('base64');
}

function authenticatedHeaders(
  credentials: HibtCredentials,
  timestamp: number,
  nonce?: string,
): Record<string, string> {
  return {
    ...commonHeaders(),
    authorization: credentials.token,
    'x-auth-token': credentials.token,
    ...(nonce ? { 'x-nonce': nonce, 'x-timestamp': String(timestamp) } : {}),
  };
}

async function parseJsonResponse<T>(response: Response): Promise<HibtApiResponse<T>> {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > RESPONSE_LIMIT_BYTES) {
    throw new HibtRequestError('HIBT 响应过大', 502, 'HIBT_BAD_RESPONSE', true);
  }
  const body = await response.text();
  if (Buffer.byteLength(body, 'utf8') > RESPONSE_LIMIT_BYTES) {
    throw new HibtRequestError('HIBT 响应过大', 502, 'HIBT_BAD_RESPONSE', true);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    throw new HibtRequestError('HIBT 返回了无法识别的响应', 502, 'HIBT_BAD_RESPONSE', true);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HibtRequestError('HIBT 返回结构无效', 502, 'HIBT_BAD_RESPONSE', true);
  }
  const record = raw as Record<string, unknown>;
  const code = Number(record.code);
  if (!Number.isInteger(code)) {
    throw new HibtRequestError('HIBT 返回状态无效', 502, 'HIBT_BAD_RESPONSE', true);
  }
  const parsed: HibtApiResponse<T> = {
    code,
    message: safeMessage(record.message ?? record.msg),
    data: record.data as T,
  };
  if (!response.ok) {
    throw new HibtRequestError('HIBT 请求未获得可验证回执', 502, 'HIBT_HTTP_ERROR', true);
  }
  return parsed;
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.origin !== HIBT_API_ORIGIN || parsed.port) {
    throw new HibtRequestError('HIBT API 地址无效', 500, 'HIBT_INVALID_API_HOST');
  }
  return fetch(url, {
    ...init,
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

function parseFinite(value: unknown, label: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new HibtRequestError(`HIBT ${label}无效`, 502, 'HIBT_BAD_MARKET_DATA');
  }
  return parsed;
}

async function fetchMarketSnapshot(forceRefresh = false): Promise<MarketCache> {
  if (!forceRefresh && marketCache && marketCache.expiresAt > Date.now()) return marketCache;

  const [listResponse, switchResponse] = await Promise.all([
    fetchWithTimeout(`${HIBT_API_BASE}/option/option-coin/list?langCode=zh_CN`, {
      headers: commonHeaders(),
    }),
    fetchWithTimeout(`${HIBT_API_BASE}/option/option-coin/switch?langCode=zh_CN`, {
      headers: commonHeaders(),
    }),
  ]);
  const [listPayload, switchPayload] = await Promise.all([
    parseJsonResponse<unknown>(listResponse),
    parseJsonResponse<unknown>(switchResponse),
  ]);
  if (listPayload.code !== 0 || !Array.isArray(listPayload.data)) {
    throw new HibtRequestError('无法读取 HIBT 产品配置', 502, 'HIBT_BAD_MARKET_DATA');
  }
  if (switchPayload.code !== 0 || typeof switchPayload.data !== 'boolean') {
    throw new HibtRequestError('无法确认 HIBT 全局交易开关', 502, 'HIBT_BAD_MARKET_DATA');
  }

  const markets = listPayload.data
    .filter((value): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value))
    .filter((item) => ALLOWED_SYMBOLS.has(String(item.symbol)) && Number(item.enable) === 1)
    .map((item) => {
      if (!Array.isArray(item.periodInfoList)) {
        throw new HibtRequestError('HIBT 周期配置无效', 502, 'HIBT_BAD_MARKET_DATA');
      }
      return {
        symbol: String(item.symbol) as HibtSymbol,
        name: String(item.langSymbolName || item.symbol),
        indexPrice: String(item.indexPrice || ''),
        enableCall: Number(item.enableCall) === 1,
        enablePut: Number(item.enablePut) === 1,
        tradeType: parseFinite(item.tradeType, '交易状态'),
        periods: item.periodInfoList.map((value) => {
          if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new HibtRequestError('HIBT 周期配置无效', 502, 'HIBT_BAD_MARKET_DATA');
          }
          const period = value as Record<string, unknown>;
          return {
            period: parseFinite(period.period, '周期'),
            minAmount: parseFinite(period.minAmount, '最低金额'),
            maxAmount: parseFinite(period.maxAmount, '最高金额'),
            callPayout: parseFinite(period.bonusCallPayRate, '看涨收益率'),
            putPayout: parseFinite(period.bonusPutPayRate, '看跌收益率'),
          };
        }),
      } satisfies HibtMarket;
    });
  if (markets.length === 0) {
    throw new HibtRequestError('HIBT 当前没有可识别产品', 502, 'HIBT_BAD_MARKET_DATA');
  }

  marketCache = {
    markets,
    optionOpen: switchPayload.data,
    expiresAt: Date.now() + MARKET_CACHE_TTL_MS,
  };
  return marketCache;
}

export async function getHibtMarkets(): Promise<HibtMarket[]> {
  return (await fetchMarketSnapshot()).markets;
}

function stateDirectory(): string {
  return process.env.HIBT_STATE_DIR?.trim() || '';
}

async function ensureStateDir(): Promise<string> {
  const stateDir = stateDirectory();
  if (!stateDir || !path.isAbsolute(stateDir)) {
    throw new HibtRequestError('持久化状态目录尚未配置', 503, 'HIBT_STATE_NOT_CONFIGURED');
  }
  if (process.platform === 'linux' && path.resolve(stateDir) !== HIBT_CONTAINER_STATE_DIR) {
    throw new HibtRequestError(`容器状态目录必须固定为 ${HIBT_CONTAINER_STATE_DIR}`, 503, 'HIBT_STATE_INVALID');
  }
  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
  let stat = await fs.lstat(stateDir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new HibtRequestError('持久化状态目录无效', 503, 'HIBT_STATE_INVALID');
  }
  await fs.chmod(stateDir, 0o700);
  stat = await fs.lstat(stateDir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) {
    throw new HibtRequestError('持久化状态目录无效', 503, 'HIBT_STATE_INVALID');
  }
  if (process.platform === 'linux') {
    const realStateDir = await fs.realpath(stateDir);
    const mountInfo = await fs.readFile('/proc/self/mountinfo', 'utf8');
    const isPersistentMountPoint = mountInfo.split('\n').some((line) => {
      const fields = line.split(' ');
      const separator = fields.indexOf('-');
      const mountPoint = fields[4]
        ?.replaceAll('\\040', ' ')
        .replaceAll('\\011', '\t')
        .replaceAll('\\012', '\n')
        .replaceAll('\\134', '\\');
      const fileSystem = separator >= 0 ? fields[separator + 1] : '';
      return Boolean(
        mountPoint &&
        path.resolve(mountPoint) === realStateDir &&
        fileSystem &&
        !['overlay', 'tmpfs', 'rootfs', 'proc', 'sysfs'].includes(fileSystem),
      );
    });
    if (!isPersistentMountPoint) {
      throw new HibtRequestError('状态目录不是独立持久挂载', 503, 'HIBT_STATE_NOT_PERSISTENT');
    }
  } else if (process.env.HIBT_HOST_STATE_PERSISTENCE_CONFIRMED !== 'true') {
    throw new HibtRequestError('主机状态目录持久性尚未确认', 503, 'HIBT_STATE_NOT_PERSISTENT');
  }
  return stateDir;
}

async function atomicWriteJson(filePath: string, value: unknown): Promise<void> {
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  const handle = await fs.open(temporaryPath, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(value), 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(temporaryPath, filePath);
}

async function readJsonFile<T>(filePath: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new HibtRequestError('本地下单状态损坏，已保持锁定', 503, 'HIBT_STATE_CORRUPT');
  }
}

function dateInShanghai(value: string | number | undefined): string {
  if (value === undefined || value === null || value === '') return '';
  const numeric = Number(value);
  let milliseconds: number;
  if (Number.isFinite(numeric)) {
    milliseconds = numeric < 10_000_000_000 ? numeric * 1000 : numeric;
  } else {
    milliseconds = Date.parse(String(value));
  }
  if (!Number.isFinite(milliseconds)) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(milliseconds));
}

function executionPath(stateDir: string): string {
  return path.join(stateDir, 'execution.json');
}

async function readExecution(stateDir: string): Promise<ExecutionRecord | null> {
  const execution = await readJsonFile<ExecutionRecord>(executionPath(stateDir));
  if (!execution) return null;
  assertExecutionRecord(execution);
  return execution;
}

function assertExecutionRecord(execution: ExecutionRecord): void {
  if (
    execution.version !== 1 ||
    !['PREPARING', 'SUBMITTING', 'SUBMITTED', 'UNKNOWN'].includes(execution.state) ||
    !NONCE_PATTERN.test(execution.nonce) ||
    !ALLOWED_SYMBOLS.has(execution.symbol) ||
    !ALLOWED_DIRECTIONS.has(execution.direction) ||
    !Number.isInteger(execution.timeUnit) ||
    execution.timeUnit <= 0 ||
    execution.amount !== HIBT_AMOUNT ||
    !Number.isFinite(Date.parse(execution.updatedAt)) ||
    (execution.state === 'SUBMITTED' && !execution.providerOrderId)
  ) {
    throw new HibtRequestError('本地下单状态损坏，已保持锁定', 503, 'HIBT_STATE_CORRUPT');
  }
}

async function probeHibtSession(credentials: HibtCredentials): Promise<boolean> {
  try {
    const response = await postAuthenticated<Record<string, unknown>>(
      '/uc/member/my-info',
      credentials,
      new URLSearchParams({ langCode: 'zh_CN' }),
    );
    if (response.code !== 0 || !response.data || typeof response.data !== 'object' || Array.isArray(response.data)) {
      return false;
    }
    const id = String(response.data.id ?? '').trim();
    const responseKey = typeof response.data.key === 'string' ? response.data.key : '';
    return Boolean(id) && id === credentials.id && (!responseKey || responseKey === credentials.key);
  } catch {
    return false;
  }
}

async function probeHibtSessionCached(credentials: HibtCredentials): Promise<boolean> {
  if (sessionCache && sessionCache.expiresAt > Date.now()) return sessionCache.ready;
  if (sessionProbe) return sessionProbe;
  sessionProbe = probeHibtSession(credentials);
  try {
    const ready = await sessionProbe;
    sessionCache = {
      ready,
      expiresAt: Date.now() + (ready ? 15_000 : 3_000),
    };
    return ready;
  } finally {
    sessionProbe = null;
  }
}

export async function getHibtStatus() {
  const liveEnabled = process.env.HIBT_LIVE_ENABLED === 'true';
  const tlsSecure = process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0';
  const networkIsolated = process.env.HIBT_NETWORK_ISOLATED === 'true';
  const [tokenReady, keyReady, idReady, previewKeyReady] = await Promise.all([
    fileExists(secretPaths.token),
    secretMeetsMinimum(secretPaths.key, 16),
    fileExists(secretPaths.id),
    secretMeetsMinimum(secretPaths.previewKey, PREVIEW_KEY_MIN_BYTES),
  ]);
  const operatorPinReady = true;
  const credentialsReady = tokenReady && keyReady && idReady;

  let stateReady = false;
  let breakerActive = false;
  let dailyUsed = false;
  try {
    const stateDir = await ensureStateDir();
    stateReady = true;
    const execution = await readExecution(stateDir);
    breakerActive = execution?.state === 'UNKNOWN' || execution?.state === 'PREPARING' || execution?.state === 'SUBMITTING';
    dailyUsed = await fileExists(path.join(stateDir, `daily-${dateInShanghai(Date.now())}.lock`));
  } catch {
    stateReady = false;
  }

  let sessionReady = false;
  if (liveEnabled && tlsSecure && credentialsReady) {
    try {
      sessionReady = await probeHibtSessionCached(await loadCredentials());
    } catch {
      sessionReady = false;
    }
  }

  const missing: string[] = [];
  if (!liveEnabled) missing.push('实盘开关');
  if (!networkIsolated) missing.push('本机网络隔离确认');
  if (!credentialsReady) missing.push('HIBT 登录 token/key/id');
  if (!previewKeyReady) missing.push('独立预览签名密钥');
  if (!stateReady) missing.push('持久化状态目录');
  if (!tlsSecure) missing.push('TLS 证书校验');
  if (liveEnabled && credentialsReady && !sessionReady) missing.push('HIBT 会话校验');
  if (breakerActive) missing.push('未知订单待人工核对');
  if (dailyUsed) missing.push('今日 5U 测试额度已使用');

  return {
    amount: Number(HIBT_AMOUNT),
    captchaId: HIBT_CAPTCHA_ID,
    liveEnabled,
    networkIsolated,
    credentialsReady,
    operatorPinReady,
    previewKeyReady,
    stateReady,
    tlsSecure,
    sessionReady,
    breakerActive,
    dailyUsed,
    liveReady: missing.length === 0,
    missing,
  };
}

export async function assertHibtLiveReady(): Promise<void> {
  const status = await getHibtStatus();
  if (!status.liveReady) {
    throw new HibtRequestError(`HIBT 实盘尚未就绪：${status.missing.join('、')}`, 503, 'HIBT_NOT_READY');
  }
  if (!(await fetchMarketSnapshot()).optionOpen) {
    throw new HibtRequestError('HIBT 快速合约全局关闭', 409, 'HIBT_OPTIONS_CLOSED');
  }
}

export function assertAllowedOrigin(request: Request): void {
  const origin = request.headers.get('origin');
  const allowed = new Set(
    (process.env.HIBT_ALLOWED_ORIGINS || 'http://localhost:3006,http://127.0.0.1:3006')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  );
  const fetchSite = request.headers.get('sec-fetch-site');
  if (!origin || !allowed.has(origin) || (fetchSite && fetchSite !== 'same-origin')) {
    throw new HibtRequestError('请求来源不允许', 403, 'HIBT_ORIGIN_REJECTED');
  }
}

function validateOrderInput(value: unknown): HibtOrderInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HibtRequestError('订单参数无效');
  }
  const input = value as Record<string, unknown>;
  const symbol = String(input.symbol) as HibtSymbol;
  const direction = Number(input.direction) as HibtDirection;
  const timeUnit = Number(input.timeUnit);
  if (!ALLOWED_SYMBOLS.has(symbol)) {
    throw new HibtRequestError('仅支持 BTC/USDT 与 ETH/USDT');
  }
  if (!ALLOWED_DIRECTIONS.has(direction)) {
    throw new HibtRequestError('订单方向无效');
  }
  if (!Number.isInteger(timeUnit) || timeUnit <= 0 || timeUnit > 60) {
    throw new HibtRequestError('订单期限无效');
  }
  return { symbol, direction, timeUnit };
}

async function validateMarket(
  input: HibtOrderInput,
  forceRefresh = false,
): Promise<{ market: HibtMarket; period: HibtPeriod; payout: number }> {
  const snapshot = await fetchMarketSnapshot(forceRefresh);
  if (!snapshot.optionOpen) {
    throw new HibtRequestError('HIBT 快速合约全局关闭', 409, 'HIBT_OPTIONS_CLOSED');
  }
  const market = snapshot.markets.find((item) => item.symbol === input.symbol);
  if (!market || market.tradeType !== 0) {
    throw new HibtRequestError('HIBT 当前未开放该产品', 409, 'HIBT_MARKET_DISABLED');
  }
  if (input.direction === 1 && !market.enableCall) {
    throw new HibtRequestError('HIBT 当前暂停看涨订单', 409, 'HIBT_CALL_DISABLED');
  }
  if (input.direction === -1 && !market.enablePut) {
    throw new HibtRequestError('HIBT 当前暂停看跌订单', 409, 'HIBT_PUT_DISABLED');
  }
  const period = market.periods.find((item) => item.period === input.timeUnit);
  if (!period || Number(HIBT_AMOUNT) < period.minAmount || Number(HIBT_AMOUNT) > period.maxAmount) {
    throw new HibtRequestError('5 USDT 不在当前产品限额内', 409, 'HIBT_AMOUNT_DISABLED');
  }
  const payout = input.direction === 1 ? period.callPayout : period.putPayout;
  const configuredFloor = Number(process.env.HIBT_MIN_PAYOUT_PERCENT);
  const payoutFloor = Number.isFinite(configuredFloor)
    ? Math.max(MIN_PAYOUT_PERCENT, configuredFloor)
    : MIN_PAYOUT_PERCENT;
  if (!Number.isFinite(payout) || payout < payoutFloor) {
    throw new HibtRequestError(`HIBT 当前收益率低于 ${payoutFloor}%`, 409, 'HIBT_PAYOUT_TOO_LOW');
  }
  return { market, period, payout };
}

function encodePreview(payload: PreviewPayload, signingKey: string): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', signingKey).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

function decodePreview(token: string, signingKey: string, allowExpired = false): PreviewPayload {
  const [encoded, signature, extra] = token.split('.');
  if (!encoded || !signature || extra) {
    throw new HibtRequestError('下单确认已失效', 409, 'HIBT_PREVIEW_INVALID');
  }
  const expected = createHmac('sha256', signingKey).update(encoded).digest();
  const supplied = Buffer.from(signature, 'base64url');
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
    throw new HibtRequestError('下单确认已失效', 409, 'HIBT_PREVIEW_INVALID');
  }

  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    throw new HibtRequestError('下单确认已失效', 409, 'HIBT_PREVIEW_INVALID');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HibtRequestError('下单确认已失效', 409, 'HIBT_PREVIEW_INVALID');
  }
  const payload = raw as PreviewPayload;
  const input = validateOrderInput(payload);
  if (
    payload.amount !== HIBT_AMOUNT ||
    !NONCE_PATTERN.test(payload.nonce) ||
    !Number.isFinite(payload.createdAt) ||
    !Number.isFinite(payload.expiresAt) ||
    !Number.isFinite(payload.payout) ||
    typeof payload.indexPrice !== 'string' ||
    payload.expiresAt - payload.createdAt !== PREVIEW_TTL_MS
  ) {
    throw new HibtRequestError('下单确认已失效', 409, 'HIBT_PREVIEW_INVALID');
  }
  if (!allowExpired && payload.expiresAt <= Date.now()) {
    throw new HibtRequestError('下单确认已过期，请重新核对', 409, 'HIBT_PREVIEW_EXPIRED');
  }
  return { ...payload, ...input };
}

export async function createHibtPreview(value: unknown) {
  const input = validateOrderInput(value);
  const [{ market, payout }, signingKey] = await Promise.all([
    validateMarket(input, true),
    loadPreviewSigningKey(),
  ]);
  const createdAt = Date.now();
  const payload: PreviewPayload = {
    ...input,
    amount: HIBT_AMOUNT,
    payout,
    indexPrice: market.indexPrice,
    nonce: randomUUID().replaceAll('-', ''),
    createdAt,
    expiresAt: createdAt + PREVIEW_TTL_MS,
  };
  return {
    token: encodePreview(payload, signingKey),
    order: {
      symbol: payload.symbol,
      direction: payload.direction,
      timeUnit: payload.timeUnit,
      amount: Number(payload.amount),
      payout: payload.payout,
      indexPrice: payload.indexPrice,
      expiresAt: payload.expiresAt,
    },
  };
}

function signedUrl(endpoint: string, credentials: HibtCredentials, timestamp: number): string {
  const v = createVSignature(credentials.key, credentials.id, timestamp);
  return `${HIBT_API_BASE}${endpoint}?v=${encodeURIComponent(v)}`;
}

async function postAuthenticated<T>(
  endpoint: string,
  credentials: HibtCredentials,
  body: URLSearchParams,
  nonce?: string,
): Promise<HibtApiResponse<T>> {
  const timestamp = Date.now();
  const response = await fetchWithTimeout(signedUrl(endpoint, credentials, timestamp), {
    method: 'POST',
    headers: authenticatedHeaders(credentials, timestamp, nonce),
    body,
  });
  return parseJsonResponse<T>(response);
}

async function listOrderPage(
  credentials: HibtCredentials,
  status: 1 | 2,
  pageNo: number,
): Promise<{ records: ProviderOrderRecord[]; total: number }> {
  const response = await postAuthenticated<Record<string, unknown>>(
    '/event/event-order/list',
    credentials,
    new URLSearchParams({
      status: String(status),
      pageNo: String(pageNo),
      pageSize: '100',
      langCode: 'zh_CN',
    }),
  );
  if (response.code !== 0 || !response.data || typeof response.data !== 'object' || Array.isArray(response.data)) {
    throw new HibtRequestError('HIBT 查单失败', 502, 'HIBT_RECONCILE_FAILED');
  }
  const records = response.data.records;
  const total = Number(response.data.total);
  if (!Array.isArray(records) || !Number.isInteger(total) || total < 0) {
    throw new HibtRequestError('HIBT 查单响应无效', 502, 'HIBT_RECONCILE_FAILED');
  }
  return {
    records: records.filter(
      (value): value is ProviderOrderRecord => Boolean(value) && typeof value === 'object' && !Array.isArray(value),
    ),
    total,
  };
}

async function listOrders(credentials: HibtCredentials, status: 1 | 2): Promise<ProviderOrderRecord[]> {
  const first = await listOrderPage(credentials, status, 1);
  if (first.total > 2_000) {
    throw new HibtRequestError('HIBT 查单数量超出安全上限', 502, 'HIBT_RECONCILE_FAILED');
  }
  const pages = Math.max(1, Math.ceil(first.total / 100));
  const records = [...first.records];
  for (let pageNo = 2; pageNo <= pages; pageNo += 1) {
    const page = await listOrderPage(credentials, status, pageNo);
    if (page.total !== first.total) {
      throw new HibtRequestError('HIBT 查单期间记录发生变化', 409, 'HIBT_RECONCILE_CHANGED');
    }
    records.push(...page.records);
  }
  if (records.length !== first.total) {
    throw new HibtRequestError('HIBT 查单结果不完整', 502, 'HIBT_RECONCILE_FAILED');
  }
  return records;
}

/** 每日下单上限: HIBT_DAILY_ORDER_LIMIT (默认 1 保持原"每日一笔测试"行为, 硬顶 50)。 */
function dailyOrderLimit(): number {
  const value = Number(process.env.HIBT_DAILY_ORDER_LIMIT);
  if (!Number.isInteger(value) || value < 1) return 1;
  return Math.min(value, 50);
}

async function assertProviderRiskLimits(credentials: HibtCredentials): Promise<void> {
  const [snapshot, openOrders, settledOrders] = await Promise.all([
    fetchMarketSnapshot(),
    listOrders(credentials, 1),
    listOrders(credentials, 2),
  ]);
  if (!snapshot.optionOpen) {
    throw new HibtRequestError('HIBT 快速合约全局关闭', 409, 'HIBT_OPTIONS_CLOSED');
  }
  if (openOrders.length > 0) {
    throw new HibtRequestError('HIBT 仍有未结算订单，禁止再次下单', 409, 'HIBT_OPEN_ORDER');
  }
  const limit = dailyOrderLimit();
  const today = dateInShanghai(Date.now());
  let todayCount = 0;
  for (const order of settledOrders) {
    const orderDate = dateInShanghai(order.openTime);
    if (!orderDate) {
      throw new HibtRequestError('HIBT 历史订单时间无效', 502, 'HIBT_RECONCILE_FAILED');
    }
    if (orderDate === today) todayCount += 1;
  }
  if (todayCount >= limit) {
    throw new HibtRequestError(
      limit === 1 ? '今日已经执行过一笔测试' : `今日 HIBT 下单已达上限 ${limit} 笔`,
      409,
      'HIBT_DAILY_LIMIT',
    );
  }
}

function providerOrderId(data: unknown): string | null {
  if (typeof data === 'string' || typeof data === 'number') {
    const value = String(data).trim();
    return value || null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  const value = record.orderId ?? record.id;
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() || null : null;
}

function recordOrderId(record: ProviderOrderRecord): string | null {
  const value = record.orderId ?? record.id;
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() || null : null;
}

function recordMatchesOrder(
  record: ProviderOrderRecord,
  order: Pick<PreviewPayload, 'symbol' | 'direction' | 'timeUnit'>,
  expectedId: string | null,
  referenceTime = Date.now(),
  timeWindowMs = 2 * 60 * 1000,
): boolean {
  const id = recordOrderId(record);
  if (!id || (expectedId && id !== expectedId)) return false;
  if (Number(record.amount) !== Number(HIBT_AMOUNT)) return false;
  const recordPeriod = record.timeUnit ?? record.period;
  if (record.symbol === undefined || record.direction === undefined || recordPeriod === undefined) return false;
  if (String(record.symbol).toLowerCase() !== order.symbol) return false;
  if (Number(record.direction) !== order.direction) return false;
  if (Number(recordPeriod) !== order.timeUnit) return false;
  const numericOpenedAt = Number(record.openTime);
  const openedAt = Number.isFinite(numericOpenedAt)
    ? (numericOpenedAt < 10_000_000_000 ? numericOpenedAt * 1000 : numericOpenedAt)
    : Date.parse(String(record.openTime ?? ''));
  if (!Number.isFinite(openedAt) || Math.abs(openedAt - referenceTime) > timeWindowMs) return false;
  return true;
}

async function reconcileSubmittedOrder(
  credentials: HibtCredentials,
  order: PreviewPayload,
  expectedId: string | null,
): Promise<string> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 300));
    const matches = (await listOrders(credentials, 1)).filter((record) => recordMatchesOrder(record, order, expectedId));
    if (matches.length === 1) {
      return recordOrderId(matches[0]) as string;
    }
    if (matches.length > 1) break;
  }
  throw new HibtRequestError('下单回执无法与唯一订单核对', 504, 'HIBT_ORDER_UNKNOWN', true);
}

function validateCaptcha(value: unknown): Record<(typeof CAPTCHA_FIELDS)[number], string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HibtRequestError('请先完成 HIBT 交易验证', 400, 'HIBT_CAPTCHA_REQUIRED');
  }
  const source = value as Record<string, unknown>;
  const result = {} as Record<(typeof CAPTCHA_FIELDS)[number], string>;
  for (const field of CAPTCHA_FIELDS) {
    const fieldValue = source[field];
    if (typeof fieldValue !== 'string' || fieldValue.length === 0 || fieldValue.length > 1_024) {
      throw new HibtRequestError('HIBT 交易验证数据无效', 400, 'HIBT_CAPTCHA_INVALID');
    }
    result[field] = fieldValue;
  }
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > 4_096) {
    throw new HibtRequestError('HIBT 交易验证数据过大', 400, 'HIBT_CAPTCHA_INVALID');
  }
  return result;
}

async function appendAudit(stateDir: string, entry: Record<string, unknown>): Promise<void> {
  await fs.appendFile(
    path.join(stateDir, 'orders.ndjson'),
    `${JSON.stringify({ ...entry, auditedAt: new Date().toISOString() })}\n`,
    { encoding: 'utf8', mode: 0o600 },
  );
}

function executionRecord(order: PreviewPayload, state: ExecutionState, providerOrderId: string | null): ExecutionRecord {
  return {
    version: 1,
    state,
    nonce: order.nonce,
    symbol: order.symbol,
    direction: order.direction,
    timeUnit: order.timeUnit,
    amount: HIBT_AMOUNT,
    providerOrderId,
    updatedAt: new Date().toISOString(),
  };
}

async function readIntent(filePath: string): Promise<ExecutionRecord | null> {
  const intent = await readJsonFile<ExecutionRecord>(filePath);
  if (intent) assertExecutionRecord(intent);
  return intent;
}

export async function reconcileHibtOrder() {
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new HibtRequestError('TLS 证书校验被关闭，禁止查单', 503, 'HIBT_TLS_INSECURE');
  }
  if (process.env.HIBT_NETWORK_ISOLATED !== 'true') {
    throw new HibtRequestError('本机网络隔离尚未确认', 503, 'HIBT_NETWORK_NOT_ISOLATED');
  }
  const stateDir = await ensureStateDir();
  const execution = await readExecution(stateDir);
  if (!execution) {
    throw new HibtRequestError('没有需要核对的 HIBT 订单', 404, 'HIBT_RECONCILE_NOT_FOUND');
  }
  if (execution.state === 'SUBMITTED' && execution.providerOrderId) {
    return {
      success: true,
      state: 'SUBMITTED' as const,
      orderId: execution.providerOrderId,
      order: {
        symbol: execution.symbol,
        direction: execution.direction,
        timeUnit: execution.timeUnit,
        amount: Number(execution.amount),
      },
    };
  }

  const credentials = await loadCredentials();
  if (!(await probeHibtSessionCached(credentials))) {
    throw new HibtRequestError('HIBT 会话校验失败，无法查单', 503, 'HIBT_SESSION_INVALID');
  }
  const [openOrders, settledOrders] = await Promise.all([
    listOrders(credentials, 1),
    listOrders(credentials, 2),
  ]);
  const referenceTime = Date.parse(execution.updatedAt);
  const matches = [...openOrders, ...settledOrders].filter((record) =>
    recordMatchesOrder(record, execution, null, referenceTime, 10 * 60 * 1000),
  );
  if (matches.length === 0) {
    return {
      success: true,
      state: 'UNKNOWN' as const,
      message: '暂未查到唯一订单，熔断保持不变',
    };
  }
  if (matches.length !== 1) {
    throw new HibtRequestError('查到多笔候选订单，必须人工核对', 409, 'HIBT_RECONCILE_AMBIGUOUS', true);
  }

  const orderId = recordOrderId(matches[0]);
  if (!orderId) {
    throw new HibtRequestError('候选订单缺少订单号，熔断保持不变', 409, 'HIBT_RECONCILE_INVALID', true);
  }
  const submitted: ExecutionRecord = {
    ...execution,
    state: 'SUBMITTED',
    providerOrderId: orderId,
    updatedAt: new Date().toISOString(),
  };
  await atomicWriteJson(executionPath(stateDir), submitted);
  await atomicWriteJson(path.join(stateDir, `intent-${execution.nonce}.json`), submitted);
  await atomicWriteJson(path.join(stateDir, `daily-${dateInShanghai(referenceTime)}.lock`), submitted);
  await appendAudit(stateDir, {
    nonce: execution.nonce,
    symbol: execution.symbol,
    direction: execution.direction,
    timeUnit: execution.timeUnit,
    amount: HIBT_AMOUNT,
    state: 'RECONCILED_SUBMITTED',
    providerOrderId: orderId,
  });
  return {
    success: true,
    state: 'SUBMITTED' as const,
    orderId,
    order: {
      symbol: execution.symbol,
      direction: execution.direction,
      timeUnit: execution.timeUnit,
      amount: Number(execution.amount),
    },
  };
}

export async function placeHibtOrder(previewToken: string, validate: unknown) {
  const [signingKey, stateDir] = await Promise.all([
    loadPreviewSigningKey(),
    ensureStateDir(),
  ]);
  const order = decodePreview(previewToken, signingKey, true);
  const intentPath = path.join(stateDir, `intent-${order.nonce}.json`);
  const existingIntent = await readIntent(intentPath);
  if (existingIntent) {
    if (existingIntent.state === 'SUBMITTED' && existingIntent.providerOrderId) {
      return {
        success: true,
        state: 'SUBMITTED' as const,
        orderId: existingIntent.providerOrderId,
        order: {
          symbol: existingIntent.symbol,
          direction: existingIntent.direction,
          timeUnit: existingIntent.timeUnit,
          amount: Number(existingIntent.amount),
        },
      };
    }
    throw new HibtRequestError('该下单确认结果未知，禁止重试', 409, 'HIBT_ORDER_UNKNOWN', true);
  }
  if (order.expiresAt <= Date.now()) {
    throw new HibtRequestError('下单确认已过期，请重新核对', 409, 'HIBT_PREVIEW_EXPIRED');
  }

  try {
    await assertHibtLiveReady();
  } catch (error) {
    if (error instanceof HibtRequestError && !error.unknown) throw error;
    throw new HibtRequestError('无法完成 HIBT 下单前状态检查，未发送订单', 503, 'HIBT_PREFLIGHT_FAILED');
  }
  const credentials = await loadCredentials();
  const captcha = validateCaptcha(validate);
  let currentMarket: Awaited<ReturnType<typeof validateMarket>>;
  try {
    currentMarket = await validateMarket(order, true);
  } catch (error) {
    if (error instanceof HibtRequestError && !error.unknown) throw error;
    throw new HibtRequestError('无法完成 HIBT 市场检查，未发送订单', 503, 'HIBT_PREFLIGHT_FAILED');
  }
  if (currentMarket.payout !== order.payout) {
    throw new HibtRequestError('收益率已变化，请重新核对订单', 409, 'HIBT_PAYOUT_CHANGED');
  }
  const previewPrice = Number(order.indexPrice);
  const currentPrice = Number(currentMarket.market.indexPrice);
  const configuredDrift = Number(process.env.HIBT_MAX_PREVIEW_DRIFT_BPS);
  const maxDriftBps = Number.isFinite(configuredDrift)
    ? Math.min(MAX_PREVIEW_DRIFT_BPS, Math.max(0, configuredDrift))
    : MAX_PREVIEW_DRIFT_BPS;
  const driftBps = Math.abs(currentPrice - previewPrice) / previewPrice * 10_000;
  if (!Number.isFinite(driftBps) || previewPrice <= 0 || currentPrice <= 0 || driftBps > maxDriftBps) {
    throw new HibtRequestError('指数价已偏离预览，请重新核对订单', 409, 'HIBT_PRICE_CHANGED');
  }
  try {
    await assertProviderRiskLimits(credentials);
  } catch (error) {
    if (error instanceof HibtRequestError && !error.unknown) throw error;
    throw new HibtRequestError('无法完成 HIBT 查单检查，未发送订单', 503, 'HIBT_PREFLIGHT_FAILED');
  }

  const dailyDate = dateInShanghai(Date.now());
  // 上限=1 时保留跨进程互斥锁语义; >1 时锁按 nonce 独立, 日限由查单计数把守。
  const dailyPath = path.join(
    stateDir,
    dailyOrderLimit() > 1 ? `daily-${dailyDate}-${order.nonce}.lock` : `daily-${dailyDate}.lock`,
  );

  let intentHandle;
  try {
    intentHandle = await fs.open(intentPath, 'wx', 0o600);
    await intentHandle.writeFile(JSON.stringify(executionRecord(order, 'PREPARING', null)), 'utf8');
    await intentHandle.sync();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new HibtRequestError('该下单确认已经使用，禁止重复提交', 409, 'HIBT_DUPLICATE_INTENT', true);
    }
    throw error;
  } finally {
    await intentHandle?.close();
  }

  let dailyHandle;
  try {
    dailyHandle = await fs.open(dailyPath, 'wx', 0o600);
    await dailyHandle.writeFile(JSON.stringify(executionRecord(order, 'PREPARING', null)), 'utf8');
    await dailyHandle.sync();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new HibtRequestError('今日 5U 实盘测试已被锁定', 409, 'HIBT_DAILY_LIMIT');
    }
    throw error;
  } finally {
    await dailyHandle?.close();
  }

  const preparing = executionRecord(order, 'PREPARING', null);
  await atomicWriteJson(executionPath(stateDir), preparing);
  await atomicWriteJson(intentPath, preparing);
  let requestStarted = false;
  try {
    const submitting = executionRecord(order, 'SUBMITTING', null);
    await atomicWriteJson(executionPath(stateDir), submitting);
    await atomicWriteJson(intentPath, submitting);
    requestStarted = true;

    const response = await postAuthenticated<unknown>(
      '/event/event-order/v2/place-web',
      credentials,
      new URLSearchParams({
        amount: HIBT_AMOUNT,
        direction: String(order.direction),
        symbol: order.symbol,
        timeUnit: String(order.timeUnit),
        validate: JSON.stringify(captcha),
        langCode: 'zh_CN',
      }),
      order.nonce,
    );
    if (response.code !== 0) {
      throw new HibtRequestError('HIBT 未返回可确认的成交回执', 504, 'HIBT_ORDER_UNKNOWN', true);
    }

    const orderId = await reconcileSubmittedOrder(credentials, order, providerOrderId(response.data));
    const submitted = executionRecord(order, 'SUBMITTED', orderId);
    await atomicWriteJson(executionPath(stateDir), submitted);
    await atomicWriteJson(intentPath, submitted);
    await atomicWriteJson(dailyPath, submitted);
    await appendAudit(stateDir, {
      nonce: order.nonce,
      symbol: order.symbol,
      direction: order.direction,
      timeUnit: order.timeUnit,
      amount: HIBT_AMOUNT,
      state: 'SUBMITTED',
      providerOrderId: orderId,
    });
    return {
      success: true,
      state: 'SUBMITTED' as const,
      orderId,
      order: {
        symbol: order.symbol,
        direction: order.direction,
        timeUnit: order.timeUnit,
        amount: Number(HIBT_AMOUNT),
      },
    };
  } catch (error) {
    if (!requestStarted) throw error;
    const unknown = executionRecord(order, 'UNKNOWN', null);
    await atomicWriteJson(executionPath(stateDir), unknown).catch(() => {});
    await atomicWriteJson(intentPath, unknown).catch(() => {});
    await atomicWriteJson(dailyPath, unknown).catch(() => {});
    await appendAudit(stateDir, {
      nonce: order.nonce,
      symbol: order.symbol,
      direction: order.direction,
      timeUnit: order.timeUnit,
      amount: HIBT_AMOUNT,
      state: 'UNKNOWN',
    }).catch(() => {});
    throw new HibtRequestError(
      '下单结果未知，已永久熔断；必须先在 HIBT 查单，禁止重试',
      504,
      'HIBT_ORDER_UNKNOWN',
      true,
    );
  }
}
