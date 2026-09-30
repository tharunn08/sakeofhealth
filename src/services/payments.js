const MOCK = process.env.PAYMENT_MOCK === 'true' || (!process.env.RAZORPAY_KEY_ID);

async function createRazorpayOrder(amount, currency, receipt, idempotencyKey) {
  const Razorpay = require('razorpay');
  const rz = new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
  return rz.orders.create({ amount: amount * 100, currency: currency, receipt: receipt, notes: { idempotencyKey: idempotencyKey } });
}

async function createCashfreeOrder(amount, currency, orderId) {
  const res = await fetch('https://sandbox.cashfree.com/pg/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-client-id': process.env.CASHFREE_APP_ID || '',
      'x-client-secret': process.env.CASHFREE_SECRET_KEY || '',
      'x-api-version': '2023-08-01',
    },
    body: JSON.stringify({ order_id: orderId, order_amount: amount, order_currency: currency }),
  });
  if (!res.ok) throw new Error('Cashfree order failed');
  return res.json();
}

async function createOrder({ amount, currency, receipt, idempotencyKey }) {
  currency = currency || 'INR';
  if (MOCK) {
    return { id: 'mock_' + idempotencyKey, amount: amount, currency: currency, gateway: 'mock', key: 'mock_key' };
  }
  try {
    const order = await createRazorpayOrder(amount, currency, receipt, idempotencyKey);
    return Object.assign({}, order, { gateway: 'razorpay', key: process.env.RAZORPAY_KEY_ID });
  } catch (e1) {
    try {
      const order = await createCashfreeOrder(amount, currency, 'cf_' + idempotencyKey);
      return Object.assign({}, order, { gateway: 'cashfree' });
    } catch (e2) {
      throw new Error('All payment gateways failed: Razorpay(' + e1.message + ') Cashfree(' + e2.message + ')');
    }
  }
}

async function verifySignature(gateway, params) {
  if (MOCK) return true;
  if (gateway === 'razorpay') {
    const { createHmac } = require('crypto');
    const body = params.orderId + '|' + params.paymentId;
    const expected = createHmac('sha256', process.env.RAZORPAY_KEY_SECRET || '').update(body).digest('hex');
    return expected === params.signature;
  }
  return false;
}

module.exports = { createOrder, verifySignature };
