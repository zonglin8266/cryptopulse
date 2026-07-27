import { NextResponse } from 'next/server';
import {
  assertAllowedOrigin,
  createHibtPreview,
} from '@/lib/server/hibt';
import { hibtErrorResponse, readJsonBody } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    assertAllowedOrigin(request);
    const body = await readJsonBody(request);
    const preview = await createHibtPreview(body);
    return NextResponse.json(
      { ...preview, success: true },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return hibtErrorResponse(error, '无法创建 HIBT 下单确认');
  }
}
