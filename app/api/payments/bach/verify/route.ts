import { NextRequest, NextResponse } from 'next/server';
import { verifyBachPayment, getGbpExchangeRate, BachGatewayError } from '@/lib/bach-payments';
import {
  finalizePaidOrder,
  getServerOrder,
  getServerOrderByTxnId,
  savePendingServerOrder,
} from '@/lib/server-orders';
import { PRODUCTS, DEFAULT_STORE_CONFIG } from '@/lib/store-data';
import { sendConfirmedCardOrderEmails } from '@/lib/order-emails';

function sanitizeCheckoutId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('{') || trimmed.includes('}')) {
    return '';
  }
  return trimmed;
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
    const { checkoutId, orderRef, orderData } = body;

    const cleanOrderRef =
      typeof orderRef === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(orderRef.trim())
        ? orderRef.trim()
        : typeof orderData?.id === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(orderData.id.trim())
        ? orderData.id.trim()
        : '';

    let resolvedCheckoutId = sanitizeCheckoutId(checkoutId);
    if (!resolvedCheckoutId && cleanOrderRef) {
      resolvedCheckoutId = sanitizeCheckoutId(getServerOrder(cleanOrderRef)?.txnId);
    }

    if (!resolvedCheckoutId) {
      return NextResponse.json(
        { success: false, verified: false, error: 'Missing or invalid checkoutId' },
        { status: 400 }
      );
    }

    const verification = await verifyBachPayment(resolvedCheckoutId);
    if (!verification.verified) {
      return NextResponse.json(
        {
          success: false,
          verified: false,
          status: verification.status,
          message: 'Payment not completed or verified yet.',
        },
        { status: 402 }
      );
    }

    let existingOrder =
      (verification.reference ? getServerOrder(verification.reference) : undefined) ||
      getServerOrderByTxnId(resolvedCheckoutId) ||
      (cleanOrderRef ? getServerOrder(cleanOrderRef) : undefined);

    // Prevent cross-order session replay / substitution
    if (
      verification.reference &&
      cleanOrderRef &&
      verification.reference.toUpperCase() !== cleanOrderRef.toUpperCase()
    ) {
      return NextResponse.json(
        {
          success: false,
          verified: false,
          status: 'reference_mismatch',
          message: 'Verified Bachs payment reference does not match this order.',
        },
        { status: 400 }
      );
    }

    if (
      existingOrder &&
      cleanOrderRef &&
      existingOrder.orderNumber.toUpperCase() !== cleanOrderRef.toUpperCase()
    ) {
      return NextResponse.json(
        {
          success: false,
          verified: false,
          status: 'reference_mismatch',
          message: 'Verified Bachs session belongs to a different order.',
        },
        { status: 400 }
      );
    }

    if (existingOrder) {
      if (
        existingOrder.chargedCurrency &&
        verification.currency &&
        existingOrder.chargedCurrency.toUpperCase() !== verification.currency.toUpperCase()
      ) {
        return NextResponse.json(
          {
            success: false,
            verified: false,
            status: 'currency_mismatch',
            message: 'Verified Bachs payment currency does not match expected currency.',
          },
          { status: 400 }
        );
      }

      if (existingOrder.chargedAmount && verification.amount !== undefined) {
        const expectedUsd = Number(existingOrder.chargedAmount);
        const actualUsd = Number(verification.amount);
        if (Number.isFinite(expectedUsd) && Number.isFinite(actualUsd) && actualUsd + 0.05 < expectedUsd) {
          return NextResponse.json(
            {
              success: false,
              verified: false,
              status: 'amount_mismatch',
              message: 'Verified Bachs payment amount does not match expected order total.',
            },
            { status: 400 }
          );
        }
      }
    } else if (orderData && cleanOrderRef) {
      // Server state may be absent after restart; reconstruct strictly using catalog pricing
      const rawItems = Array.isArray(orderData.items) ? orderData.items : [];
      if (rawItems.length === 0) {
        return NextResponse.json(
          { success: false, verified: false, error: 'Order items missing for verification.' },
          { status: 400 }
        );
      }

      const validatedItems = [];
      let authoritativeSubtotal = 0;
      for (const rawItem of rawItems) {
        const qty = Math.floor(Number(rawItem?.quantity));
        const catalogProduct = PRODUCTS.find(
          (p) => p.id === rawItem?.productId || p.name === rawItem?.name
        );
        if (!catalogProduct || !Number.isFinite(qty) || qty <= 0 || qty > 100) {
          return NextResponse.json(
            { success: false, verified: false, error: 'Invalid product or quantity in order verification.' },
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
      const parsedDiscount = Number(orderData.discount);
      const requestedDiscount =
        Number.isFinite(parsedDiscount) && parsedDiscount > 0 ? parsedDiscount : 0;
      const maxAllowedDiscount =
        authoritativeSubtotal >= 200 ? Math.round(authoritativeSubtotal * 0.1 * 100) / 100 : 0;
      const authoritativeDiscount = Math.min(requestedDiscount, maxAllowedDiscount);
      const shippingLabel = String(orderData.shippingMethod || 'Standard Shipping');
      const authoritativeShippingCost = computeAuthoritativeShipping(shippingLabel, authoritativeSubtotal);
      const authoritativeTotalGbp =
        Math.round((Math.max(0, authoritativeSubtotal - authoritativeDiscount) + authoritativeShippingCost) * 100) /
        100;

      const verifiedCurrency = (verification.currency || 'USD').toUpperCase();
      const allowedCurrencies = new Set(['USD', 'NGN', 'GHS', 'KES']);
      const rate = await getGbpExchangeRate(verifiedCurrency);
      const expectedCharged = Math.round(authoritativeTotalGbp * rate * 100) / 100;
      const actualCharged = Number(verification.amount);

      if (
        !allowedCurrencies.has(verifiedCurrency) ||
        !Number.isFinite(actualCharged) ||
        actualCharged + Math.max(0.5, expectedCharged * 0.08) < expectedCharged
      ) {
        return NextResponse.json(
          {
            success: false,
            verified: false,
            status: 'amount_mismatch',
            message: 'Verified Bachs payment amount does not match catalog order total.',
          },
          { status: 400 }
        );
      }

      const nameParts = String(orderData.customerName || 'Customer').trim().split(/\s+/);
      const firstName = nameParts[0] || 'Customer';
      const lastName = nameParts.slice(1).join(' ');

      existingOrder = savePendingServerOrder({
        orderNumber: cleanOrderRef,
        txnId: resolvedCheckoutId,
        paymentMethod: 'bach_card',
        paymentStatus: 'pending_payment',
        orderFinalized: false,
        paidNotificationSent: false,
        chargedCurrency: verification.currency || 'USD',
        chargedAmount: verification.amount ? String(verification.amount) : undefined,
        customerInfo: {
          firstName,
          lastName,
          email: String(orderData.email || ''),
          phone: String(orderData.phone || ''),
          address: String(orderData.shippingAddress?.address1 || ''),
          city: String(orderData.shippingAddress?.city || ''),
          postcode: String(orderData.shippingAddress?.postalCode || ''),
          country: String(orderData.shippingAddress?.country || 'United Kingdom'),
        },
        shippingMethod: {
          label: shippingLabel,
          cost: authoritativeShippingCost,
        },
        items: validatedItems,
        subtotal: authoritativeSubtotal,
        discount: authoritativeDiscount,
        shippingCost: authoritativeShippingCost,
        total: authoritativeTotalGbp,
        createdAt: new Date().toISOString(),
      });
    }

    if (!existingOrder) {
      return NextResponse.json(
        {
          success: false,
          verified: false,
          status: 'order_not_found',
          message: 'No matching pending order found for this payment session.',
        },
        { status: 404 }
      );
    }

    const { order, shouldSendNotification } = finalizePaidOrder(existingOrder.orderNumber);
    if (!order) {
      return NextResponse.json(
        {
          success: false,
          verified: false,
          status: 'order_not_found',
          message: 'Unable to finalize order record.',
        },
        { status: 404 }
      );
    }

    if (shouldSendNotification) {
      try {
        await sendConfirmedCardOrderEmails(order, {
          gateway: 'Bachs',
          reference: resolvedCheckoutId,
          channel: verification.channel || 'Card',
          chargedCurrency: verification.currency || order.chargedCurrency || 'USD',
          chargedAmount: verification.amount ? String(verification.amount) : order.chargedAmount,
        });
      } catch (emailErr) {
        console.error('Zoho Mail dispatch failed after Bachs verification:', emailErr);
      }
    }

    return NextResponse.json({
      success: true,
      verified: true,
      status: verification.status,
      orderNumber: order.orderNumber,
      checkoutId: resolvedCheckoutId,
      order: {
        id: order.orderNumber,
        email: order.customerInfo.email,
        customerName: `${order.customerInfo.firstName} ${order.customerInfo.lastName}`.trim(),
        phone: order.customerInfo.phone,
        shippingAddress: {
          address1: order.customerInfo.address,
          city: order.customerInfo.city,
          state: '',
          postalCode: order.customerInfo.postcode,
          country: order.customerInfo.country,
        },
        shippingMethod: order.shippingMethod.label,
        items: order.items,
        subtotal: order.subtotal,
        discount: order.discount,
        shippingCost: order.shippingCost,
        tax: 0,
        total: order.total,
      },
    });
  } catch (error: unknown) {
    if (error instanceof BachGatewayError) {
      return NextResponse.json(
        { success: false, verified: false, code: error.code, error: error.message },
        { status: error.status }
      );
    }

    const message = error instanceof Error ? error.message : 'Failed to verify Bach payment';
    console.error('Bachs Verification API Error:', error);
    return NextResponse.json(
      { success: false, verified: false, error: message },
      { status: 500 }
    );
  }
}
