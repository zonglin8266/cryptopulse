import { NextResponse } from 'next/server';
import {
  assertAllowedOrigin,
  HibtRequestError,
  placeHibtOrder,
} from '@/lib/server/hibt';
import { hibtErrorResponse, readJsonBody } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    assertAllowedOrigin(request);
    const body = await readJsonBody(request);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HibtRequestError('请求体无效', 400, 'HIBT_BAD_REQUEST');
    }
    const payload = body as Record<string, unknown>;
    if (typeof payload.previewToken !== 'string') {
      throw new HibtRequestError('缺少下单确认', 400, 'HIBT_PREVIEW_REQUIRED');
    }
    const result = await placeHibtOrder(payload.previewToken, payload.validate);
    return NextResponse.json(
      result,
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return hibtErrorResponse(error, '无法提交 HIBT 订单');
  }
}
