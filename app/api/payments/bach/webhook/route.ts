import { NextRequest, NextResponse } from 'next/server';
import { Bachs, BachsSignatureVerificationError } from 'bachs-sdk';
import { getConfiguredBachsKeys, verifyBachPayment } from '@/lib/bach-payments';
import {
  finalizePaidOrder,
  getServerOrder,
  getServerOrderByTxnId,
} from '@/lib/server-orders';
import { sendConfirmedCardOrderEmails } from '@/lib/order-emails';

export async function POST(req: NextRequest) {
  try {
    const rawWebhookSecret = process.env.BACHS_WEBHOOK_SECRET || '';
    const webhookSecret = rawWebhookSecret.trim().replace(/^["']|["']$/g, '');
    if (!webhookSecret || webhookSecret.includes('your_bachs')) {
      return NextResponse.json(
        { success: false, error: 'Bachs webhook secret is not configured.' },
        { status: 503 }
      );
    }

    const keys = getConfiguredBachsKeys();
    const apiKey = keys[0];
    if (!apiKey) {
      return NextResponse.json(
        { success: false, error: 'Bachs API key is not configured.' },
        { status: 503 }
      );
    }

    const rawBody = await req.text();
    const bachs = new Bachs({ apiKey });

    let event;
    try {
      event = await bachs.webhooks.constructEvent({
        payload: rawBody,
        secret: webhookSecret,
        headers: req.headers,
        toleranceSeconds: 300,
      });
    } catch (err: unknown) {
      const msg =
        err instanceof BachsSignatureVerificationError
          ? err.message
          : 'Invalid Bachs webhook signature';
      return NextResponse.json({ success: false, error: msg }, { status: 401 });
    }

    if (event.type !== 'checkout.completed' && event.type !== 'collection.succeeded') {
      return NextResponse.json({ received: true, ignored: event.type });
    }

    const checkoutId =
      typeof event.data?.checkout_id === 'string' ? event.data.checkout_id.trim() : '';
    const reference =
      typeof event.data?.reference === 'string' ? event.data.reference.trim() : '';

    if (!checkoutId) {
      return NextResponse.json({ received: true, skipped: 'missing_checkout_id' });
    }

    // Re-verify directly against Bachs API before finalizing
    const verification = await verifyBachPayment(checkoutId);
    if (!verification.verified) {
      return NextResponse.json({
        received: true,
        verified: false,
        status: verification.status,
      });
    }

    const existingOrder =
      (verification.reference ? getServerOrder(verification.reference) : undefined) ||
      (reference ? getServerOrder(reference) : undefined) ||
      getServerOrderByTxnId(checkoutId);

    if (!existingOrder) {
      return NextResponse.json({ received: true, status: 'order_not_found' });
    }

    if (
      existingOrder.chargedCurrency &&
      verification.currency &&
      existingOrder.chargedCurrency.toUpperCase() !== verification.currency.toUpperCase()
    ) {
      return NextResponse.json(
        { received: false, error: 'currency_mismatch' },
        { status: 400 }
      );
    }

    if (existingOrder.chargedAmount && verification.amount !== undefined) {
      const expectedUsd = Number(existingOrder.chargedAmount);
      const actualUsd = Number(verification.amount);
      if (Number.isFinite(expectedUsd) && Number.isFinite(actualUsd) && actualUsd + 0.05 < expectedUsd) {
        return NextResponse.json(
          { received: false, error: 'amount_mismatch' },
          { status: 400 }
        );
      }
    }

    const { order, shouldSendNotification } = finalizePaidOrder(existingOrder.orderNumber);
    if (order && shouldSendNotification) {
      try {
        await sendConfirmedCardOrderEmails(order, {
          gateway: 'Bachs',
          reference: checkoutId,
          channel: verification.channel || 'Card',
          chargedCurrency: verification.currency || order.chargedCurrency || 'USD',
          chargedAmount: verification.amount ? String(verification.amount) : order.chargedAmount,
        });
      } catch (emailErr) {
        console.error('Zoho Mail dispatch failed on Bachs webhook:', emailErr);
      }
    }

    return NextResponse.json({
      received: true,
      verified: true,
      orderNumber: order?.orderNumber,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Bachs webhook error';
    console.error('Bachs Webhook Error:', error);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
