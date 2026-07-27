import { NextResponse } from 'next/server';
import { getHibtMarkets, getHibtStatus, HibtRequestError } from '@/lib/server/hibt';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [status, markets] = await Promise.all([getHibtStatus(), getHibtMarkets()]);
    return NextResponse.json(
      { success: true, status, markets },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    const message = error instanceof HibtRequestError ? error.message : 'HIBT 市场状态暂时不可用';
    const status = error instanceof HibtRequestError ? error.status : 502;
    return NextResponse.json(
      { success: false, error: message },
      { status, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
