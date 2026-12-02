import { NextRequest, NextResponse } from 'next/server';
import { initializePaystackTransaction, PaystackGatewayError } from '@/lib/paystack';
import { savePendingServerOrder } from '@/lib/server-orders';
import { PRODUCTS, DEFAULT_STORE_CONFIG } from '@/lib/store-data';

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

function computeAuthoritativeShipping(label: string, subtotal: number): number {
  const isFreeAll = subtotal >= DEFAULT_STORE_CONFIG.shipping.freeShippingThreshold;
  const lower = label.toLowerCase();
  if (lower.includes('ultra')) return DEFAULT_STORE_CONFIG.shipping.ultraFastRate;
  if (lower.includes('international')) return isFreeAll ? 0 : DEFAULT_STORE_CONFIG.shipping.internationalRate;
  if (lower.includes('express')) return isFreeAll ? 0 : DEFAULT_STORE_CONFIG.shipping.expressShippingRate;
  return isFreeAll ? 0 : DEFAULT_STORE_CONFIG.shipping.standardShippingRate;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const {
      reference,
      customerInfo,
      shippingMethod,
      items,
      discount,
    } = body;

    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Order must contain at least one valid product.' },
        { status: 400 }
      );
    }

    const validatedItems = [];
    let authoritativeSubtotal = 0;

    for (const rawItem of items) {
      const qty = Math.floor(Number(rawItem?.quantity));
      if (!Number.isFinite(qty) || qty <= 0 || qty > 100) {
        return NextResponse.json(
          { success: false, error: 'Invalid item quantity in checkout payload.' },
          { status: 400 }
        );
      }

      const catalogProduct = PRODUCTS.find(
        (p) => p.id === rawItem?.productId || p.name === rawItem?.name
      );
      if (!catalogProduct) {
        return NextResponse.json(
          { success: false, error: 'Checkout payload contains an unrecognized product.' },
          { status: 400 }
        );
      }

      authoritativeSubtotal += catalogProduct.price * qty;
      validatedItems.push({
        productId: catalogProduct.id,
        name: catalogProduct.name,
        color: String(rawItem?.color || catalogProduct.colors[0]?.name || 'Standard'),
        size: String(rawItem?.size || catalogProduct.sizes[0] || 'One Size'),
        quantity: qty,
        price: catalogProduct.price,
        image: catalogProduct.images[0] || String(rawItem?.image || ''),
      });
    }

    authoritativeSubtotal = Math.round(authoritativeSubtotal * 100) / 100;

    // Max card discount is COZY-CHRISTMAS 10% on orders >= £200
    const requestedDiscount = Math.max(0, Number(discount || 0));
    const maxAllowedDiscount =
      authoritativeSubtotal >= 200 ? Math.round(authoritativeSubtotal * 0.1 * 100) / 100 : 0;
    const authoritativeDiscount = Math.min(requestedDiscount, maxAllowedDiscount);

    const shippingLabel = String(shippingMethod?.label || 'Standard Shipping');
    const authoritativeShippingCost = computeAuthoritativeShipping(shippingLabel, authoritativeSubtotal);
    const totalGbp =
      Math.round((Math.max(0, authoritativeSubtotal - authoritativeDiscount) + authoritativeShippingCost) * 100) / 100;

    if (!Number.isFinite(totalGbp) || totalGbp <= 0) {
      return NextResponse.json(
        { success: false, error: 'Invalid order total amount.' },
        { status: 400 }
      );
    }

    const email = String(customerInfo?.email || '').trim();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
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
        itemsCount: validatedItems.length,
        shippingCost: authoritativeShippingCost.toFixed(2),
        discount: authoritativeDiscount.toFixed(2),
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
        label: shippingLabel,
        cost: authoritativeShippingCost,
      },
      items: validatedItems,
      subtotal: authoritativeSubtotal,
      discount: authoritativeDiscount,
      shippingCost: authoritativeShippingCost,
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
