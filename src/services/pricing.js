/**
 * Server-side cart pricing — the single source of truth for what an order
 * costs. Used both when the payment is started (/api/checkout/order) and when
 * the order is saved (/api/shop/orders), so the amount charged and the amount
 * recorded can never drift apart, and nothing the browser sends about prices
 * is trusted.
 */
const { db } = require('./db.js');
const { validateCoupon } = require('./coupons.js');

const MAX_QTY_PER_ITEM = 99;
const MAX_LINES = 50;

function findProduct(id) {
  if (id == null) return null;
  const key = String(id);
  return db.products.findById(key) || db.products.findOne({ slug: key }) || null;
}

/**
 * @param {Array<{id:string, qty:number}>} items
 * @param {string|null} couponCode
 * @returns {{ok:true, priced, subtotal, discount, couponCode, shipping, total} | {ok:false, error:string}}
 */
function priceCart(items, couponCode) {
  if (!Array.isArray(items) || !items.length) return { ok: false, error: 'Your cart is empty' };
  if (items.length > MAX_LINES) return { ok: false, error: 'Too many items in the cart' };

  const priced = [];
  for (const item of items) {
    const p = findProduct(item && item.id);
    if (!p || p.active === false) {
      return { ok: false, error: 'An item in your cart is no longer available. Please remove it and try again.' };
    }
    const price = Number(p.price);
    if (!Number.isFinite(price) || price < 0) {
      return { ok: false, error: 'An item in your cart is no longer available. Please remove it and try again.' };
    }
    const qty = Math.floor(Number(item.qty) || 1);
    if (qty < 1 || qty > MAX_QTY_PER_ITEM) return { ok: false, error: 'Invalid quantity in cart' };
    priced.push({ id: p.id, name: p.name, price: price, qty: qty, image: p.image || '' });
  }

  const subtotal = priced.reduce((s, i) => s + i.price * i.qty, 0);

  let discount = 0, appliedCode = null, freeShipping = false;
  if (couponCode) {
    const cv = validateCoupon(couponCode, subtotal, priced);
    if (cv.valid) { discount = cv.discount; appliedCode = cv.coupon.code; freeShipping = cv.freeShipping; }
  }

  const threshold = Number(process.env.FREE_SHIPPING_ABOVE || 499);
  const shippingFee = Number(process.env.SHIPPING_FEE || 49);
  const shipping = (freeShipping || subtotal - discount >= threshold) ? 0 : shippingFee;
  const total = Math.max(0, subtotal - discount + shipping);

  return { ok: true, priced, subtotal, discount, couponCode: appliedCode, shipping, total };
}

module.exports = { priceCart };
