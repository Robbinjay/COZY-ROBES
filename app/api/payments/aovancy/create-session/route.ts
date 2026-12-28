// app/api/payments/aovancy/create-session/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { createAovancyCheckoutSession, AovancyGatewayError } from '@/lib/aovancy-payments';
import { getServerOrder, savePendingServerOrder, finalizePaidOrder } from '@/lib/server-orders';
import { PRODUCTS, DEFAULT_STORE_CONFIG } from '@/lib/store-data';
import nodemailer from 'nodemailer';
import { escapeHtml, sanitizeEmailHeader } from '@/lib/order-emails';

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
      cardDetails,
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
      cardDetails,
    });

    const nameParts = customerName.split(/\s+/);
    const isDirect = Boolean(sessionResult.isDirect);

    savePendingServerOrder({
      orderNumber,
      txnId: sessionResult.checkoutId,
      paymentMethod: 'aovancy_card',
      paymentStatus: isDirect ? 'paid' : 'pending_payment',
      orderFinalized: isDirect,
      paidNotificationSent: isDirect,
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
      paidAt: isDirect ? new Date().toISOString() : undefined,
    });

    // If card payment was processed directly, send confirmation emails
    if (isDirect && process.env.ZOHO_EMAIL && process.env.ZOHO_PASSWORD) {
      try {
        const smtpHost = process.env.ZOHO_SMTP_HOST || 'smtp.zoho.com';
        const smtpPort = Number(process.env.ZOHO_SMTP_PORT) || 465;

        const transporter = nodemailer.createTransport({
          host: smtpHost,
          port: smtpPort,
          secure: smtpPort === 465,
          auth: {
            user: process.env.ZOHO_EMAIL,
            pass: process.env.ZOHO_PASSWORD,
          },
        });

        const itemsListHtml = validatedItems
          .map(
            (item: any) =>
              `<li>${Number(item.quantity) || 1}x ${escapeHtml(item.name)} (${escapeHtml(item.color)}, ${escapeHtml(item.size)}) - &pound;${((Number(item.price) || 0) * (Number(item.quantity) || 1)).toFixed(2)}</li>`
          )
          .join('');

        const safeOrderId = escapeHtml(orderNumber);
        const safeFirst = escapeHtml(firstName || 'Customer');
        const safeLast = escapeHtml(lastName || '');
        const safeEmail = escapeHtml(email);
        const safePhone = escapeHtml(phone);
        const cardBrand = escapeHtml(cardDetails?.brand || 'Credit / Debit Card');
        const cardLast4 = escapeHtml(cardDetails?.last4 || '••••');

        const customerHtml = `
          <h3>Order Details</h3>
          <p><strong>Order Number:</strong> ${safeOrderId}</p>
          <p><strong>Name:</strong> ${safeFirst} ${safeLast}</p>
          <p><strong>Email:</strong> ${safeEmail}</p>
          <p><strong>Phone:</strong> ${safePhone}</p>
          
          <h3>Order Summary</h3>
          <ul>${itemsListHtml}</ul>
          <p><strong>Subtotal:</strong> &pound;${authoritativeSubtotal.toFixed(2)}</p>
          ${authoritativeDiscount > 0 ? `<p><strong>Discount:</strong> -&pound;${authoritativeDiscount.toFixed(2)}</p>` : ''}
          <p><strong>Shipping:</strong> &pound;${authoritativeShippingCost.toFixed(2)}</p>
          <p><strong>Total Paid:</strong> &pound;${totalGbp.toFixed(2)}</p>
          
          <h3>Payment Method</h3>
          <p>${cardBrand} (ending in ${cardLast4}) - Paid</p>
        `;

        const adminEmail = process.env.ADMIN_EMAIL || process.env.ZOHO_EMAIL;
        const cleanHeaderName = sanitizeEmailHeader(`${safeFirst} ${safeLast}`).replace(/"/g, '');
        const cleanHeaderEmail = sanitizeEmailHeader(email);
        const cleanOrderIdHeader = sanitizeEmailHeader(orderNumber);

        await transporter.sendMail({
          from: `"CozyCorobes Store" <${process.env.ZOHO_EMAIL}>`,
          to: adminEmail,
          replyTo: `"${cleanHeaderName}" <${cleanHeaderEmail}>`,
          subject: `Paid Card Order Received #${cleanOrderIdHeader} - ${cleanHeaderName}`,
          html: `<h2>New Paid Card Order Received!</h2>${customerHtml}`,
        });

        await transporter.sendMail({
          from: `"CozyCorobes" <${process.env.ZOHO_EMAIL}>`,
          to: cleanHeaderEmail,
          subject: `Order Confirmation #${cleanOrderIdHeader} - CozyCorobes`,
          html: `<h2>Thank you for your order!</h2>
                 <p>Hi ${safeFirst}, we have successfully confirmed your card payment for order <strong>#${safeOrderId}</strong> and are preparing your shipment.</p>
                 ${customerHtml}`,
        });
      } catch (mailErr) {
        console.warn('Failed to send card payment email:', mailErr);
      }
    }

    return NextResponse.json({
      success: true,
      isDirect,
      checkoutUrl: sessionResult.checkoutUrl,
      checkoutId: sessionResult.checkoutId,
      orderNumber,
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

    const message = error instanceof Error ? error.message : 'Failed to create card checkout session';
    console.error('Aovancy Create Session API Error:', error);
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}
