// app/api/payments/aovancy/verify/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { verifyAovancyPayment } from '@/lib/aovancy-payments';
import { getServerOrder, finalizePaidOrder } from '@/lib/server-orders';
import nodemailer from 'nodemailer';
import { escapeHtml, sanitizeEmailHeader } from '@/lib/order-emails';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { checkoutId, orderRef, orderData } = body;

    if (!checkoutId && !orderRef) {
      return NextResponse.json(
        { success: false, error: 'Missing checkoutId or orderRef for verification.' },
        { status: 400 }
      );
    }

    const verification = await verifyAovancyPayment(checkoutId, orderRef);
    const resolvedOrderNum = verification.orderId || orderRef || orderData?.id;

    let serverOrder = resolvedOrderNum ? getServerOrder(resolvedOrderNum) : undefined;

    if (!serverOrder && orderData && orderData.id) {
      serverOrder = {
        orderNumber: orderData.id,
        txnId: checkoutId,
        paymentMethod: 'aovancy_card',
        paymentStatus: 'pending_payment',
        orderFinalized: false,
        paidNotificationSent: false,
        customerInfo: {
          firstName: orderData.customerName?.split(' ')[0] || 'Customer',
          lastName: orderData.customerName?.split(' ').slice(1).join(' ') || '',
          email: orderData.email || '',
          phone: orderData.phone || '',
          address: orderData.shippingAddress?.address1 || '',
          city: orderData.shippingAddress?.city || '',
          postcode: orderData.shippingAddress?.postalCode || '',
          country: orderData.shippingAddress?.country || 'United Kingdom',
        },
        shippingMethod: {
          label: orderData.shippingMethod || 'Standard Shipping',
          cost: Number(orderData.shippingCost || 0),
        },
        items: Array.isArray(orderData.items) ? orderData.items : [],
        subtotal: Number(orderData.subtotal || 0),
        discount: Number(orderData.discount || 0),
        shippingCost: Number(orderData.shippingCost || 0),
        total: Number(orderData.total || 0),
        createdAt: new Date().toISOString(),
      };
    }

    if (!serverOrder) {
      return NextResponse.json(
        { success: false, error: 'Could not locate order details for verification.' },
        { status: 404 }
      );
    }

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
        <p>Credit / Debit Card (Aovancy - Paid)</p>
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

    return NextResponse.json({
      success: true,
      verified: true,
      checkoutId,
      order: {
        id: finalOrderToUse.orderNumber,
        email: finalOrderToUse.customerInfo.email,
        customerName: `${finalOrderToUse.customerInfo.firstName} ${finalOrderToUse.customerInfo.lastName}`,
        phone: finalOrderToUse.customerInfo.phone,
        shippingAddress: {
          address1: finalOrderToUse.customerInfo.address,
          city: finalOrderToUse.customerInfo.city,
          state: '',
          postalCode: finalOrderToUse.customerInfo.postcode,
          country: finalOrderToUse.customerInfo.country,
        },
        shippingMethod: finalOrderToUse.shippingMethod.label,
        items: finalOrderToUse.items,
        subtotal: finalOrderToUse.subtotal,
        discount: finalOrderToUse.discount,
        shippingCost: finalOrderToUse.shippingCost,
        total: finalOrderToUse.total,
        paymentMethod: 'Credit / Debit Card (Aovancy)',
        paymentStatus: 'paid',
        orderFinalized: true,
      },
    });
  } catch (error: any) {
    console.error('Aovancy Verification API Error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Payment verification failed' },
      { status: 500 }
    );
  }
}
