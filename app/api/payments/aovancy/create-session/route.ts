// app/api/payments/aovancy/create-session/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { createAovancyCheckoutSession, AovancyGatewayError } from '@/lib/aovancy-payments';
import { getServerOrder, savePendingServerOrder } from '@/lib/server-orders';
import { PRODUCTS, DEFAULT_STORE_CONFIG } from '@/lib/store-data';

function resolveBaseUrl(req: NextRequest): string {
  const origin = req.headers.get('origin');
  const forwardedHost = req.headers.get('x-forwarded-host');
  const host = req.headers.get('host');
  const protocol = req.headers.get('x-forwarded-proto') || 'https';

  const envUrl = process.env.APP_URL;
  if (envUrl && !envUrl.includes('localhost') && !envUrl.includes('MY_APP_URL')) {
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
      customer,
      customerInfo,
      shippingMethod,
      reference,
      cart,
      items,
      discount,
    } = body;

    const rawItems = Array.isArray(cart) ? cart : Array.isArray(items) ? items : [];
    if (rawItems.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Order must contain at least one valid product.' },
        { status: 400 }
      );
    }

    const validatedItems = [];
    let authoritativeSubtotal = 0;

    for (const rawItem of rawItems) {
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

    const parsedDiscount = Number(discount);
    const requestedDiscount =
      Number.isFinite(parsedDiscount) && parsedDiscount > 0 ? parsedDiscount : 0;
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

    const email = String(customer?.email || customerInfo?.email || '').trim();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json(
        { success: false, error: 'A valid customer email is required for card payment.' },
        { status: 400 }
      );
    }

    const orderNumber =
      typeof reference === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(reference.trim())
        ? reference.trim()
        : `CCR-${Math.floor(100000 + Math.random() * 900000)}`;

    const existingPaidOrder = getServerOrder(orderNumber);
    if (existingPaidOrder?.paymentStatus === 'paid' && existingPaidOrder?.orderFinalized) {
      return NextResponse.json(
        { success: false, error: 'This order reference has already been paid.' },
        { status: 409 }
      );
    }

    const firstName = String(customerInfo?.firstName || '').trim();
    const lastName = String(customerInfo?.lastName || '').trim();
    const customerName =
      String(customer?.name || `${firstName} ${lastName}`.trim() || 'Valued Customer').trim();
    const phone = String(customer?.phone || customerInfo?.phone || '+447402233804').trim();

    const baseUrl = resolveBaseUrl(req);
    const successUrl = `${baseUrl}/checkout?payment_status=success&provider=aovancy&session_id={checkout_id}&order_ref=${encodeURIComponent(orderNumber)}`;
    const cancelUrl = `${baseUrl}/checkout?payment_status=cancelled&provider=aovancy&order_ref=${encodeURIComponent(orderNumber)}`;

    const sessionResult = await createAovancyCheckoutSession({
      amount: totalGbp,
      currency: 'GBP',
      customer: {
        name: customerName,
        email,
        phone,
      },
      reference: orderNumber,
      successUrl,
      cancelUrl,
      metadata: {
        itemsCount: String(validatedItems.length),
        shippingCost: authoritativeShippingCost.toFixed(2),
        discount: authoritativeDiscount.toFixed(2),
      },
    });

    const nameParts = customerName.split(/\s+/);
    savePendingServerOrder({
      orderNumber,
      txnId: sessionResult.checkoutId,
      paymentMethod: 'aovancy_card',
      paymentStatus: 'pending_payment',
      orderFinalized: false,
      paidNotificationSent: false,
      chargedCurrency: sessionResult.convertedCurrency,
      chargedAmount: String(sessionResult.convertedAmount),
      customerInfo: {
        firstName: firstName || nameParts[0] || 'Customer',
        lastName: lastName || nameParts.slice(1).join(' '),
        email,
        phone,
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
      checkoutUrl: sessionResult.checkoutUrl,
      checkoutId: sessionResult.checkoutId,
      convertedAmount: sessionResult.convertedAmount,
      convertedCurrency: sessionResult.convertedCurrency,
    });
  } catch (error: unknown) {
    if (error instanceof AovancyGatewayError) {
      if (error.status >= 500) {
        console.error(`Aovancy Create Session Error [${error.code}]:`, error.message);
      } else {
        console.warn(`Aovancy Create Session Notice [${error.code}]:`, error.message);
      }
      return NextResponse.json(
        { success: false, code: error.code, error: error.message },
        { status: error.status }
      );
    }

    const message = error instanceof Error ? error.message : 'Failed to create Aovancy checkout session';
    console.error('Aovancy Create Session API Error:', error);
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}
