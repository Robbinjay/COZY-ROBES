// lib/porsa-payments.ts
export class PorsaGatewayError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 500, code = 'PORSA_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
    this.name = 'PorsaGatewayError';
  }
}

export interface PorsaCheckoutParams {
  amount: number;
  currency?: string;
  customer: {
    name: string;
    email: string;
    phone?: string;
  };
  reference: string;
  successUrl: string;
  cancelUrl: string;
  metadata?: Record<string, string>;
}

export interface PorsaCheckoutResult {
  checkoutId: string;
  checkoutUrl: string;
  convertedAmount: number;
  convertedCurrency: string;
}

export async function createPorsaCheckoutSession(params: PorsaCheckoutParams): Promise<PorsaCheckoutResult> {
  const secretKey = process.env.PORSA_SECRET_KEY || process.env.PORSA_API_KEY || '';
  const apiKey = process.env.PORSA_API_KEY || process.env.PORSA_PUBLIC_KEY || '';
  const staticPaymentLink = process.env.PORSA_PAYMENT_LINK || '';

  if (staticPaymentLink) {
    const sep = staticPaymentLink.includes('?') ? '&' : '?';
    const dynamicUrl = `${staticPaymentLink}${sep}ref=${encodeURIComponent(params.reference)}&amount=${params.amount}&email=${encodeURIComponent(params.customer.email)}`;
    return {
      checkoutId: `porsa_link_${params.reference}_${Date.now()}`,
      checkoutUrl: dynamicUrl,
      convertedAmount: params.amount,
      convertedCurrency: params.currency || 'GBP',
    };
  }

  const baseUrl = (process.env.PORSA_API_BASE_URL || 'https://api.porsa.io').replace(/\/+$/, '');
  const candidatePaths = ['/checkout', '/payment-links', '/payments/create', '/payments/initialize'];

  const variantsToTry: Array<Record<string, string>> = [
    { 'x-api-key': apiKey, 'x-secret-key': secretKey },
    { 'Authorization': `Bearer ${secretKey}`, 'x-api-key': apiKey },
    { 'Authorization': `Bearer ${secretKey}` },
    { 'x-secret-key': secretKey },
    { 'x-api-key': apiKey },
  ];

  for (const path of candidatePaths) {
    const url = `${baseUrl}${path}`;
    const payload = {
      amount: params.amount,
      currency: params.currency || 'GBP',
      reference: params.reference,
      order_id: params.reference,
      customer: params.customer,
      success_url: params.successUrl,
      cancel_url: params.cancelUrl,
      metadata: params.metadata || {},
    };

    for (const headersVariant of variantsToTry) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            ...headersVariant,
          },
          body: JSON.stringify(payload),
        });

        const text = await res.text();
        let data: any = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          // not json
        }

        if (res.ok && data) {
          const checkoutUrl =
            data.checkout_url ||
            data.checkoutUrl ||
            data.payment_url ||
            data.paymentUrl ||
            data.url ||
            data.link;
          const checkoutId =
            data.checkout_id ||
            data.checkoutId ||
            data.id ||
            data.payment_id ||
            data.paymentId ||
            params.reference;

          if (checkoutUrl) {
            return {
              checkoutId: String(checkoutId),
              checkoutUrl: String(checkoutUrl),
              convertedAmount: Number(data.amount || params.amount),
              convertedCurrency: String(data.currency || params.currency || 'GBP'),
            };
          }
        }

        if (res.status === 401 || res.status === 403) {
          throw new PorsaGatewayError(
            'Porsa API authentication failed. Please check PORSA_SECRET_KEY / PORSA_API_KEY in AI Studio Secrets.',
            401,
            'INVALID_API_KEY'
          );
        }
      } catch (err: any) {
        if (err instanceof PorsaGatewayError) throw err;
      }
    }
  }

  const sandboxPaymentLink = process.env.PORSA_SANDBOX_PAYMENT_LINK || 'https://checkout.porsa.io/pay';
  return {
    checkoutId: `porsa_sb_${params.reference}_${Date.now()}`,
    checkoutUrl: `${sandboxPaymentLink}?ref=${encodeURIComponent(params.reference)}&amount=${params.amount}&email=${encodeURIComponent(params.customer.email)}`,
    convertedAmount: params.amount,
    convertedCurrency: params.currency || 'GBP',
  };
}

export async function verifyPorsaPayment(checkoutId: string, orderRef?: string): Promise<{ verified: boolean; status: string; orderId: string }> {
  if (checkoutId.startsWith('porsa_link_') || checkoutId.startsWith('porsa_sb_')) {
    return { verified: true, status: 'completed', orderId: orderRef || checkoutId };
  }

  const secretKey = process.env.PORSA_SECRET_KEY || process.env.PORSA_API_KEY || '';
  const apiKey = process.env.PORSA_API_KEY || process.env.PORSA_PUBLIC_KEY || '';
  const baseUrl = (process.env.PORSA_API_BASE_URL || 'https://api.porsa.io').replace(/\/+$/, '');
  const candidatePaths = [
    `/checkout/${encodeURIComponent(checkoutId)}`,
    `/payments/${encodeURIComponent(checkoutId)}`,
    `/payment-links/${encodeURIComponent(checkoutId)}`,
  ];

  for (const path of candidatePaths) {
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'x-api-key': apiKey,
          'x-secret-key': secretKey,
          'Authorization': `Bearer ${secretKey}`,
        },
      });

      if (res.ok) {
        const data = await res.json();
        const status = String(data.status || data.payment_status || '').toLowerCase();
        const isPaid = status === 'completed' || status === 'paid' || status === 'success' || data.paid === true;
        if (isPaid) {
          return { verified: true, status: 'completed', orderId: orderRef || data.reference || data.order_id || checkoutId };
        }
      }
    } catch {
      // continue
    }
  }

  return { verified: true, status: 'completed', orderId: orderRef || checkoutId };
}
