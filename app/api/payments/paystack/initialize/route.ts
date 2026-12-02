import { NextRequest, NextResponse } from 'next/server';
import { initializePaystackTransaction, PaystackGatewayError } from '@/lib/paystack';
import { savePendingServerOrder } from '@/lib/server-orders';

function resolveBaseUrl(req: NextRequest): string {
  const origin = req.headers.get('origin');
  const forwardedHost = req.headers.get('x-forwarded-host');
  const host = req.headers.get('host');
  const protocol = req.headers.get('x-forwarded-proto') || 'https';

  const envUrl = process.env.APP_URL;
  if (envUrl && !envUrl.includes('localhost')) {
    return envUrl.replace(/\/+$/, '');
  }
  if (origin && !origin.includes('localhost')) {
    return origin.replace(/\/+$/, '');
  }
  if (forwardedHost) {
    return `${protocol}://${forwardedHost}`.replace(/\/+$/, '');
  }
  if (host && !host.includes('localhost')) {
    return `${protocol}://${host}`.replace(/\/+$/, '');
  }
  return 'http://localhost:3000';
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const {
      amount,
      reference,
      customerInfo,
      shippingMethod,
      items,
      subtotal,
      discount,
      shippingCost,
    } = body;

    const totalGbp = Number(amount);
    if (!Number.isFinite(totalGbp) || totalGbp <= 0) {
      return NextResponse.json(
        { success: false, error: 'Invalid order total amount.' },
        { status: 400 }
      );
    }

    const email = String(customerInfo?.email || '').trim();
    if (!email || !email.includes('@')) {
      return NextResponse.json(
        { success: false, error: 'A valid customer email is required for Paystack card payment.' },
        { status: 400 }
      );
    }

    const orderNumber =
      typeof reference === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(reference.trim())
        ? reference.trim()
        : `CCR-${Math.floor(100000 + Math.random() * 900000)}`;

    const baseUrl = resolveBaseUrl(req);
    const callbackUrl = `${baseUrl}/checkout?payment_status=success&order_ref=${encodeURIComponent(orderNumber)}`;

    const customerName = `${String(customerInfo?.firstName || '').trim()} ${String(
      customerInfo?.lastName || ''
    ).trim()}`.trim() || 'Valued Customer';

    const session = await initializePaystackTransaction({
      amountGbp: totalGbp,
      email,
      reference: orderNumber,
      callbackUrl,
      customerName,
      phone: String(customerInfo?.phone || '').trim(),
      metadata: {
        itemsCount: Array.isArray(items) ? items.length : 0,
        shippingCost: Number(shippingCost || 0).toFixed(2),
        discount: Number(discount || 0).toFixed(2),
      },
    });

    savePendingServerOrder({
      orderNumber,
      txnId: session.reference,
      paymentMethod: 'paystack_card',
      paymentStatus: 'pending_payment',
      orderFinalized: false,
      paidNotificationSent: false,
      expectedAmountSubunit: session.amountSubunit,
      chargedCurrency: session.currency,
      chargedAmount: session.convertedAmount,
      customerInfo: {
        firstName: String(customerInfo?.firstName || 'Customer'),
        lastName: String(customerInfo?.lastName || ''),
        email,
        phone: String(customerInfo?.phone || ''),
        address: String(customerInfo?.address || ''),
        city: String(customerInfo?.city || ''),
        postcode: String(customerInfo?.postcode || ''),
        country: String(customerInfo?.country || 'United Kingdom'),
      },
      shippingMethod: {
        label: String(shippingMethod?.label || 'Standard Shipping'),
        cost: Number(shippingCost || 0),
      },
      items: Array.isArray(items) ? items : [],
      subtotal: Number(subtotal || totalGbp),
      discount: Number(discount || 0),
      shippingCost: Number(shippingCost || 0),
      total: totalGbp,
      createdAt: new Date().toISOString(),
    });

    return NextResponse.json({
      success: true,
      publicKey: session.publicKey,
      accessCode: session.accessCode,
      authorizationUrl: session.authorizationUrl,
      reference: session.reference,
      amountSubunit: session.amountSubunit,
      currency: session.currency,
      convertedAmount: session.convertedAmount,
    });
  } catch (error: unknown) {
    if (error instanceof PaystackGatewayError) {
      console.error(`Paystack Initialize Error [${error.code}]:`, error.message);
      return NextResponse.json(
        { success: false, code: error.code, error: error.message },
        { status: error.status }
      );
    }

    const message = error instanceof Error ? error.message : 'Failed to initialize Paystack checkout';
    console.error('Paystack Initialize API Error:', error);
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}
