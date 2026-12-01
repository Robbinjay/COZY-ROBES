// app/api/payments/payerurl/create-session/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { createPayerUrlPaymentSession } from '@/lib/payerurl';
import { savePendingServerOrder } from '@/lib/server-orders';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const {
      amount,
      currency,
      reference,
      coinSlug,
      customerEmail,
      customerInfo,
      shippingMethod,
      items,
      subtotal,
      discount,
      shippingCost,
    } = body;

    const orderNumber = reference || `CCR-${Math.floor(100000 + Math.random() * 900000)}`;
    const email = customerEmail || customerInfo?.email;

    if (!amount || !email) {
      return NextResponse.json(
        { success: false, error: 'Missing required payment amount or customer email' },
        { status: 400 }
      );
    }

    const reqOrigin = req.nextUrl?.origin;
    const appUrl = (process.env.APP_URL && !process.env.APP_URL.includes('MY_APP_URL'))
      ? process.env.APP_URL
      : reqOrigin || 'https://cozyrobe.co.uk';

    const successUrl = `${appUrl}/checkout?payment_status=success&order_ref=${encodeURIComponent(orderNumber)}`;
    const cancelUrl = `${appUrl}/checkout?payment_status=cancelled&order_ref=${encodeURIComponent(orderNumber)}`;
    const notifyUrl = `${appUrl}/api/payments/payerurl/webhook`;

    const session = await createPayerUrlPaymentSession({
      amount: Number(amount),
      currency: (currency || 'GBP').toLowerCase(),
      orderReference: orderNumber,
      coinSlug: coinSlug || 'usdt-trc20',
      customerEmail: email,
      firstName: customerInfo?.firstName,
      lastName: customerInfo?.lastName,
      notifyUrl,
      successUrl,
      cancelUrl,
    });

    // Save pending order on server (paymentStatus: 'pending_payment', orderFinalized: false)
    // Do NOT send Zoho confirmation or admin alert emails until on-chain confirmation!
    savePendingServerOrder({
      orderNumber,
      txnId: session.txn_id,
      coinSlug: coinSlug || 'usdt-trc20',
      paymentMethod: 'crypto',
      paymentStatus: 'pending_payment',
      orderFinalized: false,
      paidNotificationSent: false,
      customerInfo: {
        firstName: customerInfo?.firstName || '',
        lastName: customerInfo?.lastName || '',
        email,
        phone: customerInfo?.phone || '',
        address: customerInfo?.address || '',
        city: customerInfo?.city || '',
        postcode: customerInfo?.postcode || '',
        country: customerInfo?.country || 'United Kingdom',
      },
      shippingMethod: {
        label: shippingMethod?.label || 'Standard Shipping',
        cost: Number(shippingCost ?? 0),
      },
      items: Array.isArray(items) ? items : [],
      subtotal: Number(subtotal ?? amount),
      discount: Number(discount ?? 0),
      shippingCost: Number(shippingCost ?? 0),
      total: Number(amount),
      depositDetails: {
        deposit_address: session.deposit_address,
        coin_amount: session.coin_amount,
        coin_symbol: session.coin_symbol,
        network: session.network,
        expires_at: session.expires_at,
        sandbox: session.sandbox,
      },
      createdAt: new Date().toISOString(),
    });

    return NextResponse.json({
      success: true,
      orderNumber,
      paymentStatus: 'pending_payment',
      orderFinalized: false,
      txn_id: session.txn_id,
      deposit_address: session.deposit_address,
      coin_amount: session.coin_amount,
      coin_symbol: session.coin_symbol,
      network: session.network,
      expires_at: session.expires_at,
      sandbox: session.sandbox,
    });
  } catch (err: any) {
    console.error('PayerURL Create Session API Error:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Failed to create crypto payment session' },
      { status: 500 }
    );
  }
}
