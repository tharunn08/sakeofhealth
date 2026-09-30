const { Router } = require('express');
const { randomUUID } = require('crypto');
const { idempotency } = require('../middleware/idempotency.js');
const { createOrder, verifySignature } = require('../services/payments.js');

const router = Router();

router.post('/order', idempotency, async function (req, res, next) {
  try {
    const { amount, currency, receipt } = req.body;
    if (!amount || amount < 1) return res.status(400).json({ error: 'amount required' });
    const idempotencyKey = req.headers['idempotency-key'] || randomUUID();
    const order = await createOrder({ amount: amount, currency: currency || 'INR', receipt: receipt || idempotencyKey, idempotencyKey: idempotencyKey });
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
