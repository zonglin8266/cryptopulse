import { NextResponse } from 'next/server';
import { HibtRequestError } from '@/lib/server/hibt';

export function hibtErrorResponse(error: unknown, fallback: string) {
  const isHibt = error instanceof HibtRequestError;
  const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
  if (isHibt && error.retryAfter) headers['Retry-After'] = String(error.retryAfter);
  return NextResponse.json(
    {
      success: false,
      error: isHibt ? error.message : fallback,
      code: isHibt ? error.code : 'HIBT_REQUEST_FAILED',
      unknown: isHibt ? error.unknown : true,
    },
    {
      status: isHibt ? error.status : 500,
      headers,
    },
  );
}

export async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new HibtRequestError('请求体无效', 400, 'HIBT_BAD_REQUEST');
  }
}
