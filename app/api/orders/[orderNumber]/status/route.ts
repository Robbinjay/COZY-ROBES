// app/api/orders/[orderNumber]/status/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { checkPayerUrlStatus } from '@/lib/payerurl';
import { finalizeCryptoOrder, getServerOrder, getServerOrderByTxnId } from '@/lib/server-orders';
import { sendConfirmedCryptoOrderEmails } from '@/lib/order-emails';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ orderNumber: string }> }
) {
  try {
    const { orderNumber } = await params;
    const { searchParams } = new URL(req.url);
    const txnIdParam = searchParams.get('txn_id');

    const existingOrder =
      getServerOrder(orderNumber) || (txnIdParam ? getServerOrderByTxnId(txnIdParam) : undefined);

    const txnId = txnIdParam || existingOrder?.txnId;

    if (!txnId) {
      return NextResponse.json({ success: false, error: 'Missing txn_id parameter' }, { status: 400 });
    }

    // If order is already finalized by webhook or prior poll, return immediately
    if (existingOrder?.orderFinalized && existingOrder?.paymentStatus === 'paid') {
      return NextResponse.json({
        success: true,
        orderNumber: existingOrder.orderNumber,
        txn_id: txnId,
        status: '1',
        paid: true,
        paymentStatus: 'paid',
        orderFinalized: true,
      });
    }

    const verification = await checkPayerUrlStatus(txnId, existingOrder?.orderNumber || orderNumber);

    if (verification.paid || verification.status === '1') {
      const { order, shouldSendNotification } = finalizeCryptoOrder(
        existingOrder?.orderNumber || txnId
      );

      if (order && shouldSendNotification) {
        try {
          await sendConfirmedCryptoOrderEmails(order);
        } catch (emailErr) {
          console.error('Zoho Mail dispatch error after status confirmation:', emailErr);
        }
      }

      return NextResponse.json({
        success: true,
        orderNumber: order?.orderNumber || orderNumber,
        txn_id: txnId,
        status: '1',
        paid: true,
        paymentStatus: 'paid',
        orderFinalized: true,
      });
    }

    return NextResponse.json({
      success: true,
      orderNumber: existingOrder?.orderNumber || orderNumber,
      txn_id: txnId,
      status: verification.status || '0',
      paid: false,
      paymentStatus: existingOrder?.paymentStatus || 'pending_payment',
      orderFinalized: false,
    });
  } catch (err: any) {
    console.error('Order Status API Error:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Failed to check order status' },
      { status: 500 }
    );
  }
}
