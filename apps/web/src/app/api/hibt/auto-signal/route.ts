import { createHash, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import {
  createHibtPreview,
  HibtRequestError,
  placeHibtOrder,
} from '@/lib/server/hibt';
import {
  captchaSupplied,
  validateAutoSignalInput,
} from '@/lib/server/hibtAutoSignal';
import { hibtErrorResponse, readJsonBody } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function readSecret(filePath: string): Promise<string> {
  const stat = await fs.lstat(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new HibtRequestError('自动下单密钥配置无效', 503, 'HIBT_AUTO_KEY_INVALID');
  }
  const value = (await fs.readFile(filePath, 'utf8')).trim();
  if (!value) throw new HibtRequestError('自动下单密钥为空', 503, 'HIBT_AUTO_KEY_INVALID');
  return value;
}

async function autoKey(): Promise<string> {
  const inline = process.env.HIBT_AUTO_ORDER_KEY?.trim();
  if (inline) return inline;
  const keyFile = process.env.HIBT_AUTO_ORDER_KEY_FILE?.trim();
  if (!keyFile) {
    throw new HibtRequestError('自动下单密钥尚未配置', 503, 'HIBT_AUTO_KEY_MISSING');
  }
  return readSecret(keyFile);
}

async function assertAutoAuthorized(request: Request): Promise<void> {
  if (process.env.HIBT_AUTO_ORDER_ENABLED !== 'true') {
    throw new HibtRequestError('HIBT 自动下单未启用', 503, 'HIBT_AUTO_DISABLED');
  }
  const auth = request.headers.get('authorization') || '';
  const supplied = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const expected = await autoKey();
  const suppliedBytes = Buffer.from(supplied, 'utf8');
  const expectedBytes = Buffer.from(expected, 'utf8');
  if (
    suppliedBytes.length === 0 ||
    suppliedBytes.length !== expectedBytes.length ||
    !timingSafeEqual(suppliedBytes, expectedBytes)
  ) {
    throw new HibtRequestError('自动下单请求未授权', 401, 'HIBT_AUTO_UNAUTHORIZED');
  }
}

function autoLockPath(signalId: string): string {
  const stateDir = process.env.HIBT_STATE_DIR?.trim();
  if (!stateDir || !path.isAbsolute(stateDir)) {
    throw new HibtRequestError('持久化状态目录尚未配置', 503, 'HIBT_STATE_NOT_CONFIGURED');
  }
  const digest = createHash('sha256').update(signalId).digest('hex');
  return path.join(stateDir, `auto-signal-${digest}.json`);
}

async function reserveSignal(signalId: string, source: unknown): Promise<string | null> {
  const filePath = autoLockPath(signalId);
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  let handle;
  try {
    handle = await fs.open(filePath, 'wx', 0o600);
    await handle.writeFile(JSON.stringify({
      signalId,
      source,
      state: 'PREPARING',
      createdAt: new Date().toISOString(),
    }));
    await handle.sync();
    return filePath;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return null;
    throw error;
  } finally {
    await handle?.close();
  }
}

async function updateSignalLock(filePath: string, value: Record<string, unknown>): Promise<void> {
  await fs.writeFile(filePath, JSON.stringify({
    ...value,
    updatedAt: new Date().toISOString(),
  }), { encoding: 'utf8', mode: 0o600 });
}

export async function POST(request: Request) {
  let lockPath: string | null = null;
  try {
    await assertAutoAuthorized(request);
    const body = await readJsonBody(request);
    const autoSignal = validateAutoSignalInput(body);
    if (!captchaSupplied(autoSignal.validate)) {
      throw new HibtRequestError('HIBT 自动下单缺少 GeeTest 交易验证', 409, 'HIBT_CAPTCHA_REQUIRED');
    }

    lockPath = await reserveSignal(autoSignal.signalId, autoSignal.source);
    if (!lockPath) {
      return NextResponse.json(
        {
          success: true,
          state: 'DUPLICATE',
          signalId: autoSignal.signalId,
        },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const preview = await createHibtPreview(autoSignal.order);
    const result = await placeHibtOrder(preview.token, autoSignal.validate);
    await updateSignalLock(lockPath, {
      signalId: autoSignal.signalId,
      source: autoSignal.source,
      state: result.state,
      orderId: result.orderId,
    });
    return NextResponse.json(
      {
        ...result,
        signalId: autoSignal.signalId,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    if (lockPath && error instanceof HibtRequestError && !error.unknown) {
      await fs.unlink(lockPath).catch(() => {});
    }
    return hibtErrorResponse(error, '无法自动提交 HIBT 订单');
  }
}
