import { NextResponse } from 'next/server';
import {
  assertAllowedOrigin,
  reconcileHibtOrder,
} from '@/lib/server/hibt';
import { hibtErrorResponse } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    assertAllowedOrigin(request);
    const result = await reconcileHibtOrder();
    return NextResponse.json(
      result,
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return hibtErrorResponse(error, '无法核对 HIBT 订单');
  }
}
