const { Router } = require('express');
const { randomUUID } = require('crypto');
const { idempotency } = require('../middleware/idempotency.js');
const { createOrder, verifySignature } = require('../services/payments.js');
const { priceCart } = require('../services/pricing.js');

const router = Router();

router.post('/order', idempotency, async function (req, res, next) {
  try {
    const { currency, receipt } = req.body;
    let amount = Number(req.body.amount);
    // When the cart is sent, the server decides the amount — the browser's
    // figure is ignored. (Orders are re-checked against what was actually
    // paid in /api/shop/orders either way.)
    if (Array.isArray(req.body.items) && req.body.items.length) {
      const quote = priceCart(req.body.items, req.body.couponCode || null);
      if (!quote.ok) return res.status(400).json({ error: quote.error });
      amount = quote.total;
    }
    if (!Number.isFinite(amount) || amount < 1) return res.status(400).json({ error: 'amount required' });
    const idempotencyKey = req.headers['idempotency-key'] || randomUUID();
    const order = await createOrder({ amount: amount, currency: 'INR', receipt: String(receipt || idempotencyKey).slice(0, 40), idempotencyKey: idempotencyKey });
    res.json(order);
  } catch (e) { next(e); }
});

router.post('/verify', async function (req, res, next) {
  try {
    const { gateway, orderId, paymentId, signature } = req.body;
    const valid = await verifySignature(gateway || 'razorpay', { orderId: orderId, paymentId: paymentId, signature: signature });
    if (!valid) return res.status(400).json({ error: 'signature mismatch' });
    res.json({ verified: true });
  } catch (e) { next(e); }
});

module.exports = router;
