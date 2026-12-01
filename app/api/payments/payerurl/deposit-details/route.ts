// app/api/payments/payerurl/deposit-details/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { getPayerUrlDepositDetails } from '@/lib/payerurl';
import { getServerOrderByTxnId } from '@/lib/server-orders';

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const coinSlug = searchParams.get('coin');
    const txnId = searchParams.get('txn_id');
    const amountParam = Number(searchParams.get('amount') || 0);

    if (!coinSlug || !txnId) {
      return NextResponse.json({ success: false, error: 'Missing coin or txn_id' }, { status: 400 });
    }

    const serverOrder = getServerOrderByTxnId(txnId);
    const fiatAmount = amountParam > 0 ? amountParam : Number(serverOrder?.total || 0);

    const details = await getPayerUrlDepositDetails(coinSlug, txnId, fiatAmount);
    return NextResponse.json(details);
  } catch (err: any) {
    console.error('PayerURL Deposit Details API Error:', err);
    return NextResponse.json({ success: false, error: err.message || 'Failed to fetch deposit details' }, { status: 500 });
  }
}
