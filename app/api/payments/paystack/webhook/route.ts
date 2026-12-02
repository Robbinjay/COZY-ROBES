import { NextRequest, NextResponse } from 'next/server';
import { verifyPaystackTransaction, verifyPaystackWebhookSignature } from '@/lib/paystack';
import { finalizePaidOrder, getServerOrder, getServerOrderByTxnId } from '@/lib/server-orders';
import { sendConfirmedCardOrderEmails } from '@/lib/order-emails';

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const signature = req.headers.get('x-paystack-signature');

    if (!verifyPaystackWebhookSignature(rawBody, signature)) {
      return NextResponse.json({ success: false, error: 'Invalid Paystack webhook signature' }, { status: 401 });
    }

    let event: any;
    try {
      event = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid JSON payload' }, { status: 400 });
    }

    if (event?.event !== 'charge.success') {
      return NextResponse.json({ success: true, ignored: true });
    }

    const reference = String(event?.data?.reference || '').trim();
    if (!reference) {
      return NextResponse.json({ success: false, error: 'Missing reference in webhook' }, { status: 400 });
    }

    const verification = await verifyPaystackTransaction(reference);
    if (!verification.verified) {
      return NextResponse.json({ success: false, verified: false }, { status: 400 });
    }

    const existing = getServerOrder(reference) || getServerOrderByTxnId(reference);
    if (
      (existing?.expectedAmountSubunit &&
        typeof verification.amountSubunit === 'number' &&
        verification.amountSubunit < existing.expectedAmountSubunit) ||
      (existing?.chargedCurrency &&
        verification.currency &&
        existing.chargedCurrency.toUpperCase() !== verification.currency.toUpperCase())
    ) {
      return NextResponse.json({ success: false, error: 'Amount or currency mismatch' }, { status: 400 });
    }

    const { order, shouldSendNotification } = finalizePaidOrder(existing?.orderNumber || reference);
    if (order && shouldSendNotification) {
      try {
        await sendConfirmedCardOrderEmails(order, {
          reference,
          channel: verification.channel,
          chargedCurrency: verification.currency || order.chargedCurrency,
          chargedAmount:
            typeof verification.amountSubunit === 'number'
              ? (verification.amountSubunit / 100).toFixed(2)
              : order.chargedAmount,
        });
      } catch (emailErr) {
        console.error('Zoho Mail webhook dispatch failed for Paystack:', emailErr);
      }
    }

    return NextResponse.json({ success: true, verified: true, reference });
  } catch (error: unknown) {
    console.error('Paystack Webhook Error:', error);
    return NextResponse.json({ success: false, error: 'Webhook processing failed' }, { status: 500 });
  }
}
