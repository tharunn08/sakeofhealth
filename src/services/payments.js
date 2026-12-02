const { createHmac, timingSafeEqual } = require('crypto');

// Test mode ONLY when explicitly switched on. (Previously a missing Razorpay
// key also meant "mock", which would mark unpaid orders as paid.)
function isMock() { return String(process.env.PAYMENT_MOCK || '').trim() === 'true'; }

function toPaise(amount) { return Math.round(Number(amount) * 100); }

async function createRazorpayOrder(amount, currency, receipt, idempotencyKey) {
  const Razorpay = require('razorpay');
  const rz = new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
  return rz.orders.create({ amount: toPaise(amount), currency: currency, receipt: receipt, notes: { idempotencyKey: idempotencyKey } });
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
  if (isMock()) {
    return { id: 'mock_' + idempotencyKey, amount: amount, currency: currency, gateway: 'mock', key: 'mock_key' };
  }
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
    throw new Error('Online payments are not configured');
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
  if (isMock()) return true;
  if (gateway === 'razorpay') {
    const keySecret = process.env.RAZORPAY_KEY_SECRET || '';
    if (!keySecret || !params.orderId || !params.paymentId || !params.signature) return false;
    const body = params.orderId + '|' + params.paymentId;
    const expected = Buffer.from(createHmac('sha256', keySecret).update(body).digest('hex'));
    const given = Buffer.from(String(params.signature));
    return given.length === expected.length && timingSafeEqual(given, expected);
  }
  return false;
}

/**
 * Ask Razorpay what was actually paid. A valid signature only proves the
 * payment belongs to the gateway order — not that the gateway order was for
 * the right amount (the browser chose that amount), so this check is required.
 * @returns {Promise<{ok:boolean, reason?:string, amountPaise?:number}>}
 */
async function confirmRazorpayPayment(paymentId, gatewayOrderId, expectedAmount) {
  const Razorpay = require('razorpay');
  const rz = new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
  const p = await rz.payments.fetch(paymentId);
  if (!p || p.order_id !== gatewayOrderId) return { ok: false, reason: 'payment does not belong to this order' };
  if (p.status !== 'captured' && p.status !== 'authorized') return { ok: false, reason: 'payment status is ' + p.status };
  if (String(p.currency || 'INR').toUpperCase() !== 'INR') return { ok: false, reason: 'unexpected currency ' + p.currency };
  const expected = toPaise(expectedAmount);
  if (Number(p.amount) < expected) {
    return { ok: false, reason: 'paid ' + p.amount + ' paise, expected ' + expected, amountPaise: Number(p.amount) };
  }
  return { ok: true, amountPaise: Number(p.amount) };
}

module.exports = { createOrder, verifySignature, confirmRazorpayPayment, isMock };
