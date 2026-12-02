/**
 * Order lifecycle: creation, status transitions, customer aggregation.
 */
const { db } = require('./db.js');
const { notifyOrderPlaced, notifyStatusChange } = require('./notify.js');

const STATUS_FLOW = ['pending', 'accepted', 'prepared', 'out_for_delivery', 'delivered'];
const ALL_STATUSES = STATUS_FLOW.concat(['cancelled']);

const STATUS_LABEL = {
  pending: 'Pending',
  accepted: 'Order Accepted',
  prepared: 'Order Prepared',
  out_for_delivery: 'Out for Delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

/** Human-friendly sequential order ID: SOH-20260724-0007 */
function generateOrderId() {
  const d = new Date();
  const datePart = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  const prefix = process.env.ORDER_PREFIX || 'SOH';
  const stem = prefix + '-' + datePart + '-';
  // Highest number used today + 1 (a count would repeat an ID after an order is deleted).
  let max = 0;
  for (const o of db.orders.all()) {
    const id = String(o.orderId || '');
    if (id.indexOf(stem) === 0) {
      const n = parseInt(id.slice(stem.length), 10);
      if (n > max) max = n;
    }
  }
  return stem + String(max + 1).padStart(4, '0');
}

function sanitisePhone(p) {
  return String(p || '').replace(/[^\d]/g, '').slice(-10);
}

/** Create and persist an order, then fire notifications. */
async function createOrder(input) {
  const items = (input.items || []).map(i => ({
    id: i.id,
    name: i.name,
    price: Number(i.price) || 0,
    qty: Math.max(1, Number(i.qty) || 1),
    image: i.image || '',
  }));
  if (!items.length) throw new Error('Cart is empty');

  const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);
  const discount = Number(input.discount) || 0;
  const shipping = Number(input.shipping) || 0;
  const total = Math.max(0, subtotal - discount + shipping);

  const order = db.orders.insert({
    orderId: generateOrderId(),
    items: items,
    subtotal: subtotal,
    discount: discount,
    couponCode: input.couponCode || null,
    shipping: shipping,
    total: total,
    currency: input.currency || 'INR',
    customer: {
      name: String(input.customer.name || '').trim(),
      email: String(input.customer.email || '').trim().toLowerCase(),
      phone: sanitisePhone(input.customer.phone),
    },
    address: {
      doorNo: input.address.doorNo || '',
      line1: input.address.line1 || '',
      line2: input.address.line2 || '',
      city: input.address.city || '',
      state: input.address.state || '',
      pincode: input.address.pincode || '',
      landmark: input.address.landmark || '',
    },
    location: input.location && input.location.lat ? {
      lat: Number(input.location.lat),
      lng: Number(input.location.lng),
      accuracy: input.location.accuracy || null,
      source: input.location.source || 'unknown',
      formatted: input.location.formatted || '',
      capturedAt: new Date().toISOString(),
    } : null,
    payment: {
      method: input.payment && input.payment.method || 'online',
      status: input.payment && input.payment.status || 'pending',
      gateway: input.payment && input.payment.gateway || null,
      paymentId: input.payment && input.payment.paymentId || null,
      gatewayOrderId: input.payment && input.payment.gatewayOrderId || null,
    },
    status: 'pending',
    timeline: [{ status: 'pending', at: new Date().toISOString(), by: 'system', note: 'Order placed' }],
    notes: input.notes || '',
    assignedTo: null,
  });

  upsertCustomer(order);
  incrementCouponUse(order.couponCode);

  // Fire and forget — never block the checkout response
  setImmediate(() => {
    notifyOrderPlaced(order).catch(e => console.error('[NOTIFY] order placed:', e.message));
  });

  return order;
}

/** Move an order to a new status, append timeline, notify customer. */
async function updateStatus(orderId, status, actor, note) {
  if (ALL_STATUSES.indexOf(status) === -1) throw new Error('Invalid status: ' + status);
  const order = db.orders.findOne({ id: orderId }) || db.orders.findOne({ orderId: orderId });
  if (!order) throw new Error('Order not found');
  if (order.status === status) return order;

  const timeline = (order.timeline || []).concat([{
    status: status,
    at: new Date().toISOString(),
    by: actor || 'admin',
    note: note || '',
  }]);

  const patch = { status: status, timeline: timeline };
  if (status === 'delivered') {
    patch.deliveredAt = new Date().toISOString();
    patch.payment = Object.assign({}, order.payment, { status: 'paid' });
  }
  if (status === 'cancelled') patch.cancelledAt = new Date().toISOString();

  const updated = db.orders.update(order.id, patch);

  setImmediate(() => {
    notifyStatusChange(updated, status).catch(e => console.error('[NOTIFY] status:', e.message));
  });

  return updated;
}

/** Maintain a rolled-up customer record for the CRM view. */
function upsertCustomer(order) {
  const email = order.customer.email;
  const phone = order.customer.phone;
  let customer = email ? db.customers.findOne({ email: email }) : null;
  if (!customer && phone) customer = db.customers.findOne({ phone: phone });

  if (customer) {
    db.customers.update(customer.id, {
      name: order.customer.name || customer.name,
      phone: phone || customer.phone,
      email: email || customer.email,
      orderCount: (customer.orderCount || 0) + 1,
      totalSpent: (customer.totalSpent || 0) + order.total,
      lastOrderAt: order.createdAt,
      lastAddress: order.address,
      lastLocation: order.location || customer.lastLocation,
    });
  } else {
    db.customers.insert({
      name: order.customer.name,
      email: email,
      phone: phone,
      orderCount: 1,
      totalSpent: order.total,
      firstOrderAt: order.createdAt,
      lastOrderAt: order.createdAt,
      lastAddress: order.address,
      lastLocation: order.location,
      tags: [],
    });
  }
}

function incrementCouponUse(code) {
  if (!code) return;
  const coupon = db.coupons.findOne({ code: String(code).toUpperCase() });
  if (coupon) db.coupons.update(coupon.id, { usedCount: (coupon.usedCount || 0) + 1 });
}

/** Public tracking — requires order ID AND matching phone number. */
function trackOrder(orderId, phone) {
  const id = String(orderId || '').trim().toUpperCase();
  const ph = sanitisePhone(phone);
  if (!id || ph.length < 10) return null;

  const order = db.orders.all().find(o =>
    (String(o.orderId).toUpperCase() === id || String(o.id).toUpperCase() === id) &&
    o.customer.phone === ph
  );
  if (!order) return null;

  return {
    orderId: order.orderId,
    status: order.status,
    statusLabel: STATUS_LABEL[order.status],
    placedAt: order.createdAt,
    deliveredAt: order.deliveredAt || null,
    items: order.items.map(i => ({ name: i.name, qty: i.qty, image: i.image })),
    total: order.total,
    currency: order.currency,
    paymentStatus: order.payment.status,
    address: order.address,
    timeline: (order.timeline || []).map(t => ({
      status: t.status,
      label: STATUS_LABEL[t.status] || t.status,
      at: t.at,
      note: t.note,
    })),
    flow: STATUS_FLOW,
    estimatedDelivery: estimateDelivery(order),
  };
}

function estimateDelivery(order) {
  if (order.status === 'delivered' || order.status === 'cancelled') return null;
  const placed = new Date(order.createdAt).getTime();
  const days = Number(process.env.DELIVERY_DAYS || 4);
  return new Date(placed + days * 86400000).toISOString();
}

module.exports = {
  createOrder, updateStatus, trackOrder, upsertCustomer,
  STATUS_FLOW, ALL_STATUSES, STATUS_LABEL, generateOrderId,
};
