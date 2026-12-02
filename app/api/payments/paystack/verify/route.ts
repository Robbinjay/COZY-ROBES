import { NextRequest, NextResponse } from 'next/server';
import { verifyPaystackTransaction, PaystackGatewayError } from '@/lib/paystack';
import {
  finalizePaidOrder,
  getServerOrder,
  getServerOrderByTxnId,
  savePendingServerOrder,
} from '@/lib/server-orders';
import { sendConfirmedCardOrderEmails } from '@/lib/order-emails';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { reference, orderData } = body;

    if (!reference || typeof reference !== 'string') {
      return NextResponse.json(
        { success: false, verified: false, error: 'Missing Paystack transaction reference' },
        { status: 400 }
      );
    }

    const verification = await verifyPaystackTransaction(reference);
    if (!verification.verified) {
      return NextResponse.json(
        {
          success: false,
          verified: false,
          status: verification.status,
          message: verification.message || 'Card payment has not been completed yet.',
        },
        { status: 402 }
      );
    }

    let existingOrder = getServerOrder(reference) || getServerOrderByTxnId(reference);

    if (
      (existingOrder?.expectedAmountSubunit &&
        typeof verification.amountSubunit === 'number' &&
        verification.amountSubunit < existingOrder.expectedAmountSubunit) ||
      (existingOrder?.chargedCurrency &&
        verification.currency &&
        existingOrder.chargedCurrency.toUpperCase() !== verification.currency.toUpperCase())
    ) {
      return NextResponse.json(
        {
          success: false,
          verified: false,
          status: 'amount_mismatch',
          message: 'Verified Paystack amount or currency does not match expected order total.',
        },
        { status: 400 }
      );
    }

    if (!existingOrder && orderData && orderData.id) {
      const nameParts = String(orderData.customerName || 'Customer').trim().split(/\s+/);
      const firstName = nameParts[0] || 'Customer';
      const lastName = nameParts.slice(1).join(' ');

      existingOrder = savePendingServerOrder({
        orderNumber: String(orderData.id),
        txnId: reference.trim(),
        paymentMethod: 'paystack_card',
        paymentStatus: 'pending_payment',
        orderFinalized: false,
        paidNotificationSent: false,
        chargedCurrency: verification.currency,
        chargedAmount:
          typeof verification.amountSubunit === 'number'
            ? (verification.amountSubunit / 100).toFixed(2)
            : undefined,
        customerInfo: {
          firstName,
          lastName,
          email: String(orderData.email || verification.customerEmail || ''),
          phone: String(orderData.phone || ''),
          address: String(orderData.shippingAddress?.address1 || ''),
          city: String(orderData.shippingAddress?.city || ''),
          postcode: String(orderData.shippingAddress?.postalCode || ''),
          country: String(orderData.shippingAddress?.country || 'United Kingdom'),
        },
        shippingMethod: {
          label: String(orderData.shippingMethod || 'Standard Shipping'),
          cost: Number(orderData.shippingCost || 0),
        },
        items: Array.isArray(orderData.items) ? orderData.items : [],
        subtotal: Number(orderData.subtotal || 0),
        discount: Number(orderData.discount || 0),
        shippingCost: Number(orderData.shippingCost || 0),
        total: Number(orderData.total || 0),
        createdAt: new Date().toISOString(),
      });
    }

    const { order, shouldSendNotification } = finalizePaidOrder(
      existingOrder?.orderNumber || reference.trim()
    );

    if (order && shouldSendNotification) {
      try {
        await sendConfirmedCardOrderEmails(order, {
          reference: verification.reference || reference,
          channel: verification.channel,
          chargedCurrency: verification.currency || order.chargedCurrency,
          chargedAmount:
            typeof verification.amountSubunit === 'number'
              ? (verification.amountSubunit / 100).toFixed(2)
              : order.chargedAmount,
        });
      } catch (emailErr) {
        console.error('Zoho Mail dispatch failed after Paystack verification:', emailErr);
      }
    }

    return NextResponse.json({
      success: true,
      verified: true,
      status: verification.status,
      reference: verification.reference || reference,
      orderNumber: order?.orderNumber || existingOrder?.orderNumber || reference,
    });
  } catch (error: unknown) {
    if (error instanceof PaystackGatewayError) {
      return NextResponse.json(
        { success: false, verified: false, code: error.code, error: error.message },
        { status: error.status }
      );
    }

    const message = error instanceof Error ? error.message : 'Failed to verify Paystack payment';
    console.error('Paystack Verify API Error:', error);
    return NextResponse.json(
      { success: false, verified: false, error: message },
      { status: 500 }
    );
  }
}
