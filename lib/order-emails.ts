// lib/order-emails.ts
import nodemailer from 'nodemailer';
import type { ServerOrder } from './server-orders';

export function escapeHtml(value: unknown): string {
  const str = String(value ?? '');
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeEmailHeader(value: unknown): string {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

export async function sendConfirmedCryptoOrderEmails(order: ServerOrder): Promise<{ sent: boolean; reason?: string }> {
  const zohoUser = process.env.ZOHO_EMAIL;
  const zohoPass = process.env.ZOHO_PASSWORD;
  const adminEmail = process.env.ADMIN_EMAIL || zohoUser;
  const smtpHost = process.env.ZOHO_SMTP_HOST || 'smtp.zoho.com';
  const smtpPort = Number(process.env.ZOHO_SMTP_PORT) || 465;

  if (!zohoUser || !zohoPass) {
    console.log(
      `[Zoho Mail] Skipping dispatch for confirmed crypto order #${order.orderNumber}: ZOHO_EMAIL / ZOHO_PASSWORD not configured.`
    );
    return { sent: false, reason: 'Zoho credentials not configured' };
  }

  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpPort === 465,
    auth: {
      user: zohoUser,
      pass: zohoPass,
    },
  });

  const safeOrderNumber = escapeHtml(order.orderNumber);
  const safeTxnId = escapeHtml(order.txnId || 'N/A');
  const safeFirstName = escapeHtml(order.customerInfo.firstName || 'Customer');
  const safeLastName = escapeHtml(order.customerInfo.lastName || '');
  const safeFullName = `${safeFirstName} ${safeLastName}`.trim();
  const safeEmail = escapeHtml(order.customerInfo.email);
  const safePhone = escapeHtml(order.customerInfo.phone || 'N/A');
  const safeAddress = escapeHtml(order.customerInfo.address || 'N/A');
  const safeCity = escapeHtml(order.customerInfo.city || 'N/A');
  const safePostcode = escapeHtml(order.customerInfo.postcode || 'N/A');
  const safeCountry = escapeHtml(order.customerInfo.country || 'United Kingdom');
  const safeShippingLabel = escapeHtml(order.shippingMethod?.label || 'Standard Shipping');
  const safeCoinSymbol = escapeHtml(order.depositDetails?.coin_symbol || order.coinSlug?.toUpperCase() || 'CRYPTO');
  const safeCoinAmount = escapeHtml(order.depositDetails?.coin_amount || '');
  const safeNetwork = escapeHtml(order.depositDetails?.network || 'On-Chain');

  const itemsListHtml = (order.items || [])
    .map(
      (item) =>
        `<li>${Number(item.quantity) || 1}x ${escapeHtml(item.name)} (${escapeHtml(item.color)}, ${escapeHtml(item.size)}) - &pound;${((Number(item.price) || 0) * (Number(item.quantity) || 1)).toFixed(2)}</li>`
    )
    .join('');

  const orderSummaryHtml = `
    <h3>Order Details</h3>
    <p><strong>Order Number:</strong> #${safeOrderNumber}</p>
    <p><strong>Payment Status:</strong> PAID &amp; CONFIRMED ON-CHAIN</p>
    <p><strong>Payment Method:</strong> Cryptocurrency (${safeCoinSymbol} &bull; ${safeNetwork})</p>
    ${safeCoinAmount ? `<p><strong>Crypto Paid:</strong> ${safeCoinAmount} ${safeCoinSymbol}</p>` : ''}
    <p><strong>Gateway Transaction ID:</strong> ${safeTxnId}</p>
    <p><strong>Name:</strong> ${safeFullName}</p>
    <p><strong>Email:</strong> ${safeEmail}</p>
    <p><strong>Phone:</strong> ${safePhone}</p>
    <p><strong>Shipping Address:</strong> ${safeAddress}, ${safeCity}, ${safePostcode}, ${safeCountry}</p>

    <h3>Order Summary</h3>
    <ul>${itemsListHtml}</ul>
    <p><strong>Subtotal:</strong> &pound;${Number(order.subtotal || 0).toFixed(2)}</p>
    ${order.discount > 0 ? `<p><strong>Christmas &amp; Crypto Discount:</strong> -&pound;${Number(order.discount).toFixed(2)}</p>` : ''}
    <p><strong>Shipping (${safeShippingLabel}):</strong> &pound;${Number(order.shippingCost || 0).toFixed(2)}</p>
    <p><strong>Total Paid:</strong> &pound;${Number(order.total || 0).toFixed(2)}</p>
  `;

  const hdrCustomerName = sanitizeEmailHeader(`${order.customerInfo.firstName} ${order.customerInfo.lastName}`).replace(/"/g, '');
  const hdrCustomerEmail = sanitizeEmailHeader(order.customerInfo.email);
  const hdrOrderNum = sanitizeEmailHeader(order.orderNumber);

  // 1. Store Admin Alert Email via Zoho SMTP
  await transporter.sendMail({
    from: `"CozyCorobes Store" <${zohoUser}>`,
    to: adminEmail,
    replyTo: `"${hdrCustomerName}" <${hdrCustomerEmail}>`,
    subject: `Confirmed Crypto Order Paid #${hdrOrderNum} (${sanitizeEmailHeader(order.depositDetails?.coin_symbol || 'Crypto')})`,
    html: `<h2>New Confirmed Cryptocurrency Order!</h2>
           <p>On-chain payment has been verified via PayerURL for order <strong>#${safeOrderNumber}</strong>.</p>
           ${orderSummaryHtml}`,
  });

  // 2. Customer Order Confirmation Email via Zoho SMTP
  await transporter.sendMail({
    from: `"CozyCorobes" <${zohoUser}>`,
    to: hdrCustomerEmail,
    subject: `Order Confirmation #${hdrOrderNum} - CozyCorobes`,
    html: `<h2>Thank you for your order!</h2>
           <p>Hi ${safeFirstName},</p>
           <p>We have confirmed your cryptocurrency payment on-chain for order <strong>#${safeOrderNumber}</strong> and are preparing your items for shipment.</p>
           ${orderSummaryHtml}
           <p>You can track your order anytime on our store. Thank you for shopping with CozyCorobes!</p>`,
  });

  return { sent: true };
}

export async function sendConfirmedCardOrderEmails(
  order: ServerOrder,
  paymentMeta?: {
    gateway?: string;
    reference?: string;
    channel?: string;
    chargedCurrency?: string;
    chargedAmount?: string;
  }
): Promise<{ sent: boolean; reason?: string }> {
  const zohoUser = process.env.ZOHO_EMAIL;
  const zohoPass = process.env.ZOHO_PASSWORD;
  const adminEmail = process.env.ADMIN_EMAIL || zohoUser;
  const smtpHost = process.env.ZOHO_SMTP_HOST || 'smtp.zoho.com';
  const smtpPort = Number(process.env.ZOHO_SMTP_PORT) || 465;

  if (!zohoUser || !zohoPass) {
    console.log(
      `[Zoho Mail] Skipping dispatch for confirmed card order #${order.orderNumber}: ZOHO_EMAIL / ZOHO_PASSWORD not configured.`
    );
    return { sent: false, reason: 'Zoho credentials not configured' };
  }

  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpPort === 465,
    auth: {
      user: zohoUser,
      pass: zohoPass,
    },
  });

  const gatewayName = paymentMeta?.gateway || 'Bachs';
  const safeGateway = escapeHtml(gatewayName);
  const safeGatewayUpper = escapeHtml(gatewayName.toUpperCase());
  const safeOrderNumber = escapeHtml(order.orderNumber);
  const safeRef = escapeHtml(paymentMeta?.reference || order.txnId || order.orderNumber);
  const safeChannel = escapeHtml(paymentMeta?.channel || 'Card');
  const safeFirstName = escapeHtml(order.customerInfo.firstName || 'Customer');
  const safeLastName = escapeHtml(order.customerInfo.lastName || '');
  const safeFullName = `${safeFirstName} ${safeLastName}`.trim();
  const safeEmail = escapeHtml(order.customerInfo.email);
  const safePhone = escapeHtml(order.customerInfo.phone || 'N/A');
  const safeAddress = escapeHtml(order.customerInfo.address || 'N/A');
  const safeCity = escapeHtml(order.customerInfo.city || 'N/A');
  const safePostcode = escapeHtml(order.customerInfo.postcode || 'N/A');
  const safeCountry = escapeHtml(order.customerInfo.country || 'United Kingdom');
  const safeShippingLabel = escapeHtml(order.shippingMethod?.label || 'Standard Shipping');
  const safeChargedCurrency = escapeHtml(paymentMeta?.chargedCurrency || order.chargedCurrency || '');
  const safeChargedAmount = escapeHtml(paymentMeta?.chargedAmount || order.chargedAmount || '');

  const itemsListHtml = (order.items || [])
    .map(
      (item) =>
        `<li>${Number(item.quantity) || 1}x ${escapeHtml(item.name)} (${escapeHtml(item.color)}, ${escapeHtml(item.size)}) - &pound;${((Number(item.price) || 0) * (Number(item.quantity) || 1)).toFixed(2)}</li>`
    )
    .join('');

  const orderSummaryHtml = `
    <h3>Order Details</h3>
    <p><strong>Order Number:</strong> #${safeOrderNumber}</p>
    <p><strong>Payment Status:</strong> PAID &amp; VERIFIED (${safeGatewayUpper})</p>
    <p><strong>Payment Method:</strong> Credit / Debit Card via ${safeGateway} (${safeChannel})</p>
    <p><strong>Gateway Reference:</strong> ${safeRef}</p>
    ${safeChargedCurrency && safeChargedAmount && safeChargedCurrency !== 'GBP' ? `<p><strong>Gateway Charge:</strong> ${safeChargedAmount} ${safeChargedCurrency}</p>` : ''}
    <p><strong>Name:</strong> ${safeFullName}</p>
    <p><strong>Email:</strong> ${safeEmail}</p>
    <p><strong>Phone:</strong> ${safePhone}</p>
    <p><strong>Shipping Address:</strong> ${safeAddress}, ${safeCity}, ${safePostcode}, ${safeCountry}</p>

    <h3>Order Summary</h3>
    <ul>${itemsListHtml}</ul>
    <p><strong>Subtotal:</strong> &pound;${Number(order.subtotal || 0).toFixed(2)}</p>
    ${order.discount > 0 ? `<p><strong>Discount:</strong> -&pound;${Number(order.discount).toFixed(2)}</p>` : ''}
    <p><strong>Shipping (${safeShippingLabel}):</strong> &pound;${Number(order.shippingCost || 0).toFixed(2)}</p>
    <p><strong>Total Paid:</strong> &pound;${Number(order.total || 0).toFixed(2)}</p>
  `;

  const hdrCardName = sanitizeEmailHeader(`${order.customerInfo.firstName} ${order.customerInfo.lastName}`).replace(/"/g, '');
  const hdrCardEmail = sanitizeEmailHeader(order.customerInfo.email);
  const hdrCardOrderNum = sanitizeEmailHeader(order.orderNumber);
  const hdrGateway = sanitizeEmailHeader(gatewayName);

  await transporter.sendMail({
    from: `"CozyCorobes Store" <${zohoUser}>`,
    to: adminEmail,
    replyTo: `"${hdrCardName}" <${hdrCardEmail}>`,
    subject: `Paid Order Received #${hdrCardOrderNum} (Card via ${hdrGateway})`,
    html: `<h2>New Paid Card Order!</h2>
           <p>${safeGateway} verified payment for order <strong>#${safeOrderNumber}</strong>.</p>
           ${orderSummaryHtml}`,
  });

  await transporter.sendMail({
    from: `"CozyCorobes" <${zohoUser}>`,
    to: hdrCardEmail,
    subject: `Order Confirmation #${hdrCardOrderNum} - CozyCorobes`,
    html: `<h2>Thank you for your order!</h2>
           <p>Hi ${safeFirstName},</p>
           <p>Your card payment was verified via ${safeGateway} and your order <strong>#${safeOrderNumber}</strong> is now being prepared for shipment.</p>
           ${orderSummaryHtml}
           <p>You can track your order anytime on our store. Thank you for shopping with CozyCorobes!</p>`,
  });

  return { sent: true };
}
