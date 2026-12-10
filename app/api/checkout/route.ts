import { NextResponse } from 'next/server';
import nodemailer from 'nodemailer';
import { escapeHtml, sanitizeEmailHeader } from '@/lib/order-emails';

export async function POST(req: Request) {
  try {
    const data = await req.json();
    const {
      orderId,
      customerInfo,
      shippingMethod,
      paymentMethod,
      paymentStatus,
      cart,
      cartSubtotal,
      discount,
      shippingCost,
      orderTotal,
    } = data;

    if (!customerInfo || typeof customerInfo !== 'object' || !customerInfo.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(customerInfo.email).trim())) {
      return NextResponse.json(
        { success: false, error: 'Missing or invalid customer email address.' },
        { status: 400 }
      );
    }

    if (!Array.isArray(cart) || cart.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Order cart cannot be empty.' },
        { status: 400 }
      );
    }

    // Safeguard: Automated Crypto and Bachs gateway orders must NEVER send Zoho Mail before verification
    const methodLabel = String(paymentMethod?.label || '').toLowerCase();
    const methodType = String(paymentMethod?.type || '').toLowerCase();
    const isManualPaymentLink = methodType === 'card_payment_link';
    const isDeferredGateway =
      !isManualPaymentLink &&
      (methodType === 'crypto' ||
        methodType === 'bach_card' ||
        methodType === 'card' ||
        methodLabel.includes('crypto') ||
        methodLabel.includes('payerurl') ||
        methodLabel.includes('bach') ||
        methodLabel.includes('card'));

    if (isDeferredGateway && paymentStatus !== 'paid') {
      return NextResponse.json({
        success: true,
        emailSkipped: true,
        message: 'Gateway order pending payment verification. Zoho email deferred until confirmed.',
      });
    }

    const smtpHost = process.env.ZOHO_SMTP_HOST || 'smtp.zoho.com';
    const smtpPort = Number(process.env.ZOHO_SMTP_PORT) || 465;

    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpPort === 465,
      auth: {
        user: process.env.ZOHO_EMAIL || 'test@example.com',
        pass: process.env.ZOHO_PASSWORD || 'password',
      },
    });

    const itemsListHtml = cart
      .map(
        (item: any) =>
          `<li>${Number(item.quantity) || 1}x ${escapeHtml(item.name)} (${escapeHtml(item.color)}, ${escapeHtml(item.size)}) - &pound;${((Number(item.price) || 0) * (Number(item.quantity) || 1)).toFixed(2)}</li>`
      )
      .join('');

    const safeOrderId = escapeHtml(orderId || 'N/A');
    const safeFirst = escapeHtml(customerInfo?.firstName);
    const safeLast = escapeHtml(customerInfo?.lastName);
    const safeEmail = escapeHtml(customerInfo?.email);
    const safePhone = escapeHtml(customerInfo?.phone);
    const safeAddress = escapeHtml(customerInfo?.address);
    const safeCity = escapeHtml(customerInfo?.city);
    const safePostcode = escapeHtml(customerInfo?.postcode);
    const safeCountry = escapeHtml(customerInfo?.country);
    const safeShippingLabel = escapeHtml(shippingMethod?.label);
    const safePaymentLabel = escapeHtml(paymentMethod?.label);

    const customerHtml = `
      <h3>Order Details</h3>
      <p><strong>Order Number:</strong> ${safeOrderId}</p>
      <p><strong>Name:</strong> ${safeFirst} ${safeLast}</p>
      <p><strong>Email:</strong> ${safeEmail}</p>
      <p><strong>Phone:</strong> ${safePhone}</p>
      <p><strong>Address:</strong> ${safeAddress}, ${safeCity}, ${safePostcode}, ${safeCountry}</p>
      
      <h3>Order Summary</h3>
      <ul>${itemsListHtml}</ul>
      <p><strong>Subtotal:</strong> &pound;${Number(cartSubtotal || 0).toFixed(2)}</p>
      ${discount && discount > 0 ? `<p><strong>Christmas Discount (COZY-CHRISTMAS):</strong> -&pound;${Number(discount).toFixed(2)}</p>` : ''}
      <p><strong>Shipping (${safeShippingLabel}):</strong> &pound;${Number(shippingCost || 0).toFixed(2)}</p>
      <p><strong>Total:</strong> &pound;${Number(orderTotal || 0).toFixed(2)}</p>
      
      <h3>Payment Method</h3>
      <p>${safePaymentLabel}</p>
    `;

    if (process.env.ZOHO_EMAIL && process.env.ZOHO_PASSWORD) {
      const adminEmail = process.env.ADMIN_EMAIL || process.env.ZOHO_EMAIL;
      const cleanHeaderName = sanitizeEmailHeader(`${customerInfo.firstName || ''} ${customerInfo.lastName || ''}`).replace(/"/g, '');
      const cleanHeaderEmail = sanitizeEmailHeader(customerInfo.email);
      const cleanOrderIdHeader = sanitizeEmailHeader(orderId || '');

      await transporter.sendMail({
        from: `"CozyCorobes Store" <${process.env.ZOHO_EMAIL}>`,
        to: adminEmail,
        replyTo: `"${cleanHeaderName}" <${cleanHeaderEmail}>`,
        subject: `New Order Received #${cleanOrderIdHeader} - ${cleanHeaderName}`,
        html: `<h2>New Order Received!</h2>${customerHtml}`,
      });

      const customerPaymentNote = isManualPaymentLink
        ? `Our team will email your secure credit / debit card payment link to <strong>${safeEmail}</strong> shortly so you can complete payment for your order.`
        : `Our team will contact you shortly with instructions to complete your payment via ${safePaymentLabel}.`;

      await transporter.sendMail({
        from: `"CozyCorobes" <${process.env.ZOHO_EMAIL}>`,
        to: cleanHeaderEmail,
        subject: `Order Confirmation #${cleanOrderIdHeader} - CozyCorobes`,
        html: `<h2>Thank you for your order!</h2>
               <p>Hi ${safeFirst}, we have received your order <strong>#${safeOrderId}</strong> and are getting it ready for shipment.</p>
               ${customerHtml}
               <p>${customerPaymentNote}</p>`,
      });
    } else {
      console.log('Skipping email dispatch: Zoho credentials not found in environment.');
    }

    return NextResponse.json({ success: true, message: 'Order created successfully' });
  } catch (error: any) {
    console.error('Checkout API Error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
