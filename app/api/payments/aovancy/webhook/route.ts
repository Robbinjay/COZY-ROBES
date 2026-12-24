// app/api/payments/aovancy/webhook/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { verifyAovancyWebhookSignature } from '@/lib/aovancy-payments';
import { getServerOrder, finalizePaidOrder } from '@/lib/server-orders';
import nodemailer from 'nodemailer';
import { escapeHtml, sanitizeEmailHeader } from '@/lib/order-emails';

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const headers = req.headers;

    if (!verifyAovancyWebhookSignature(rawBody, headers)) {
      return NextResponse.json({ success: false, error: 'Invalid webhook signature' }, { status: 401 });
    }

    let payload: any = {};
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid JSON payload' }, { status: 400 });
    }

    const eventType = payload.event || payload.type || '';
    const checkoutObj = payload.data || payload.checkout || payload;
    const checkoutId = checkoutObj?.id || checkoutObj?.checkout_id || '';
    const reference = checkoutObj?.reference || checkoutObj?.order_id || '';
    const status = String(checkoutObj?.status || checkoutObj?.payment_status || '').toLowerCase();

    const isPaidEvent =
      eventType === 'checkout.paid' ||
      eventType === 'payment.success' ||
      status === 'paid' ||
      status === 'completed' ||
      status === 'success';

    if (isPaidEvent && (reference || checkoutId)) {
      const serverOrder = getServerOrder(reference) || getServerOrder(checkoutId);
      if (serverOrder && !serverOrder.orderFinalized) {
        const { order: finalizedOrder, shouldSendNotification } = finalizePaidOrder(serverOrder.orderNumber);
        const finalOrderToUse = finalizedOrder || serverOrder;

        if (shouldSendNotification && process.env.ZOHO_EMAIL && process.env.ZOHO_PASSWORD) {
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

          const itemsListHtml = finalOrderToUse.items
            .map(
              (item: any) =>
                `<li>${Number(item.quantity) || 1}x ${escapeHtml(item.name)} (${escapeHtml(item.color)}, ${escapeHtml(item.size)}) - &pound;${((Number(item.price) || 0) * (Number(item.quantity) || 1)).toFixed(2)}</li>`
            )
            .join('');

          const safeOrderId = escapeHtml(finalOrderToUse.orderNumber);
          const safeFirst = escapeHtml(finalOrderToUse.customerInfo.firstName);
          const safeLast = escapeHtml(finalOrderToUse.customerInfo.lastName);
          const safeEmail = escapeHtml(finalOrderToUse.customerInfo.email);
          const safePhone = escapeHtml(finalOrderToUse.customerInfo.phone);
          const safeAddress = escapeHtml(finalOrderToUse.customerInfo.address);
          const safeCity = escapeHtml(finalOrderToUse.customerInfo.city);
          const safePostcode = escapeHtml(finalOrderToUse.customerInfo.postcode);
          const safeCountry = escapeHtml(finalOrderToUse.customerInfo.country);
          const safeShippingLabel = escapeHtml(finalOrderToUse.shippingMethod.label);

          const customerHtml = `
            <h3>Order Details</h3>
            <p><strong>Order Number:</strong> ${safeOrderId}</p>
            <p><strong>Name:</strong> ${safeFirst} ${safeLast}</p>
            <p><strong>Email:</strong> ${safeEmail}</p>
            <p><strong>Phone:</strong> ${safePhone}</p>
            <p><strong>Address:</strong> ${safeAddress}, ${safeCity}, ${safePostcode}, ${safeCountry}</p>
            
            <h3>Order Summary</h3>
            <ul>${itemsListHtml}</ul>
            <p><strong>Subtotal:</strong> &pound;${Number(finalOrderToUse.subtotal).toFixed(2)}</p>
            ${finalOrderToUse.discount > 0 ? `<p><strong>Christmas Discount:</strong> -&pound;${Number(finalOrderToUse.discount).toFixed(2)}</p>` : ''}
            <p><strong>Shipping (${safeShippingLabel}):</strong> &pound;${Number(finalOrderToUse.shippingCost).toFixed(2)}</p>
            <p><strong>Total Paid:</strong> &pound;${Number(finalOrderToUse.total).toFixed(2)}</p>
            
            <h3>Payment Method</h3>
            <p>Credit / Debit Card (Aovancy - Webhook Verified)</p>
          `;

          const adminEmail = process.env.ADMIN_EMAIL || process.env.ZOHO_EMAIL;
          const cleanHeaderName = sanitizeEmailHeader(`${finalOrderToUse.customerInfo.firstName} ${finalOrderToUse.customerInfo.lastName}`).replace(/"/g, '');
          const cleanHeaderEmail = sanitizeEmailHeader(finalOrderToUse.customerInfo.email);
          const cleanOrderIdHeader = sanitizeEmailHeader(finalOrderToUse.orderNumber);

          await transporter.sendMail({
            from: `"CozyCorobes Store" <${process.env.ZOHO_EMAIL}>`,
            to: adminEmail,
            replyTo: `"${cleanHeaderName}" <${cleanHeaderEmail}>`,
            subject: `Paid Order Received #${cleanOrderIdHeader} - ${cleanHeaderName}`,
            html: `<h2>New Paid Card Order Received!</h2>${customerHtml}`,
          });

          await transporter.sendMail({
            from: `"CozyCorobes" <${process.env.ZOHO_EMAIL}>`,
            to: cleanHeaderEmail,
            subject: `Order Confirmation #${cleanOrderIdHeader} - CozyCorobes`,
            html: `<h2>Thank you for your order!</h2>
                   <p>Hi ${safeFirst}, we have successfully confirmed your card payment for order <strong>#${safeOrderId}</strong> and are getting your items ready for shipment.</p>
                   ${customerHtml}`,
          });
        }
      }
    }

    return NextResponse.json({ success: true, received: true });
  } catch (error: any) {
    console.error('Aovancy Webhook Error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
