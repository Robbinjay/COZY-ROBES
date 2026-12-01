// app/api/payments/payerurl/webhook/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { isPayerUrlSandbox, verifyPayerUrlWebhookSignature } from '@/lib/payerurl';
import { finalizeCryptoOrder, getServerOrder, getServerOrderByTxnId } from '@/lib/server-orders';
import { sendConfirmedCryptoOrderEmails } from '@/lib/order-emails';

function parseWebhookBody(rawBody: string, contentType: string): Record<string, any> {
  if (!rawBody) return {};
  if (contentType.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(rawBody);
    const obj: Record<string, any> = {};
    params.forEach((value, key) => {
      obj[key] = value;
    });
    return obj;
  }
  try {
    return JSON.parse(rawBody);
  } catch {
    // Fallback to URLSearchParams if not valid JSON
    const params = new URLSearchParams(rawBody);
    const obj: Record<string, any> = {};
    params.forEach((value, key) => {
      obj[key] = value;
    });
    return obj;
  }
}

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const contentType = req.headers.get('content-type') || '';
    const payload = parseWebhookBody(rawBody, contentType);

    const txnId = String(
      payload.txn_id || payload.transaction_id || payload.id || payload.data?.txn_id || ''
    ).trim();
    const reference = String(
      payload.order_id || payload.reference || payload.order_reference || payload.data?.order_id || payload.data?.reference || ''
    ).trim();

    const isSandboxConfirmation =
      isPayerUrlSandbox() &&
      Boolean(txnId.startsWith('txn_payerurl_sandbox_')) &&
      payload.sandbox_simulate === true;

    if (!isSandboxConfirmation) {
      const isValid = verifyPayerUrlWebhookSignature(rawBody, req.headers, payload);
      if (!isValid) {
        console.warn('Rejected PayerURL webhook with invalid HMAC-SHA256 signature');
        return NextResponse.json({ success: false, error: 'Invalid signature' }, { status: 401 });
      }
    }

    const rawStatus = payload.status ?? payload.status_code ?? payload.data?.status ?? '0';
    const statusStr = String(rawStatus).toLowerCase();
    const isPaid =
      statusStr === '1' ||
      statusStr === '200' ||
      statusStr === 'paid' ||
      statusStr === 'completed' ||
      statusStr === 'success' ||
      payload.paid === true;

    if (!isPaid) {
      return NextResponse.json({
        success: true,
        received: true,
        status: statusStr || 'pending',
        orderFinalized: false,
      });
    }

    const targetOrder =
      (reference ? getServerOrder(reference) : undefined) ||
      (txnId ? getServerOrderByTxnId(txnId) : undefined);

    if (!targetOrder) {
      return NextResponse.json(
        { success: false, error: 'Matching pending order not found on server' },
        { status: 404 }
      );
    }

    const { order, shouldSendNotification } = finalizeCryptoOrder(targetOrder.orderNumber);

    let emailResult: { sent: boolean; reason?: string } = { sent: false, reason: 'Already sent' };
    if (order && shouldSendNotification) {
      try {
        emailResult = await sendConfirmedCryptoOrderEmails(order);
      } catch (emailErr) {
        console.error('Zoho Mail dispatch error in PayerURL webhook:', emailErr);
      }
    }

    return NextResponse.json({
      success: true,
      received: true,
      orderNumber: order?.orderNumber,
      paymentStatus: order?.paymentStatus || 'paid',
      orderFinalized: Boolean(order?.orderFinalized),
      emailDispatched: emailResult.sent,
    });
  } catch (err: any) {
    console.error('PayerURL Webhook Error:', err);
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}
