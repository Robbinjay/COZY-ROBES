import { NextRequest, NextResponse } from 'next/server';
import { finalizePaidOrder } from '@/lib/server-orders';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const eventType = String(body.event || body.event_type || body.type || '').toLowerCase();
    const checkoutId = String(body.checkout_id || body.checkoutId || body.id || body.payment_id || '').trim();
    const reference = String(body.reference || body.order_id || body.orderNumber || '').trim();
    const status = String(body.status || body.payment_status || '').toLowerCase();

    const isPaid =
      eventType.includes('success') ||
      eventType.includes('completed') ||
      eventType.includes('paid') ||
      status === 'completed' ||
      status === 'paid' ||
      status === 'success' ||
      body.paid === true;

    if (isPaid && (reference || checkoutId)) {
      const identifier = reference || checkoutId;
      finalizePaidOrder(identifier);
    }

    return NextResponse.json({ success: true, received: true });
  } catch (error: any) {
    console.error('Porsa Webhook Error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
