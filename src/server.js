require('dotenv').config();
const express = require('express');
const compression = require('compression');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const path = require('path');

const trackRouter = require('./routes/track.js');
const checkoutRouter = require('./routes/checkout.js');
const blogRouter = require('./routes/blog.js');
const adminRouter = require('./routes/admin.js');
const shopRouter = require('./routes/shop.js');
const authRouter = require('./routes/auth.js');
const { db } = require('./services/db.js');

const PORT = process.env.PORT || 3000;
const isProd = process.env.NODE_ENV === 'production';
const FRONTEND = path.join(__dirname, '../frontend');

const app = express();

/* ── Security & compression ── */
app.use(compression());
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc:  ["'self'"],
      scriptSrc:   ["'self'", "'unsafe-inline'", "cdn.jsdelivr.net", "checkout.razorpay.com",
                    "api.fontshare.com", "unpkg.com", "maps.googleapis.com"],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc:    ["'self'", "'unsafe-inline'", "api.fontshare.com", "fonts.googleapis.com", "unpkg.com"],
      fontSrc:     ["'self'", "api.fontshare.com", "fonts.gstatic.com", "data:"],
      imgSrc:      ["'self'", "data:", "blob:", "upload.wikimedia.org",
                    "*.tile.openstreetmap.org", "*.basemaps.cartocdn.com",
                    "unpkg.com", "maps.googleapis.com", "maps.gstatic.com", "*.googleapis.com"],
      connectSrc:  ["'self'", "nominatim.openstreetmap.org", "maps.googleapis.com"],
      frameSrc:    ["'self'", "checkout.razorpay.com", "api.razorpay.com",
                    "www.google.com", "maps.google.com", "www.openstreetmap.org", "openstreetmap.org"],
      objectSrc:   ["'none'"],
      baseUri:     ["'self'"],
    },
  },
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: false,
}));
app.set('trust proxy', 1);

/* ── Body parsing ── */
// Review submissions may carry a photo (base64), so they get a larger limit.
app.use('/api/shop/reviews', express.json({ limit: '4mb' }));
app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: true, limit: '256kb' }));

/* ── Rate limits ── */
const apiLimit      = rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false });
const checkoutLimit = rateLimit({ windowMs: 60_000, max: 20,  standardHeaders: true, legacyHeaders: false });
const trackLimit    = rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false });
const blogLimit     = rateLimit({ windowMs: 60_000, max: 10,  standardHeaders: true, legacyHeaders: false, message: { error: 'Too many submissions — try again in a minute' } });
const adminLimit    = rateLimit({ windowMs: 60_000, max: 300, standardHeaders: true, legacyHeaders: false });
const loginLimit    = rateLimit({
  windowMs: 15 * 60_000, max: 10, standardHeaders: true, legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: 'Too many login attempts. Please wait 15 minutes and try again.' },
});
const orderLimit    = rateLimit({ windowMs: 60_000, max: 10, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many orders placed. Please wait a moment.' } });
const authLimit     = rateLimit({
  windowMs: 15 * 60_000, max: 20, standardHeaders: true, legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: 'Too many attempts. Please wait 15 minutes and try again.' },
});

/* ── Health check ── */
app.get('/health', function (req, res) {
  res.json({
    ok: true,
    env: isProd ? 'production' : 'development',
    orders: db.orders.count(),
    products: db.products.count(),
    paymentMock: process.env.PAYMENT_MOCK === 'true',
    ts: Date.now(),
  });
});

/* ── API routes ── */
app.use('/api/admin/login', loginLimit);
app.use('/api/admin',    adminLimit,    adminRouter);
app.use('/api/auth/signup', authLimit);
app.use('/api/auth/login',  authLimit);
app.use('/api/auth',     authRouter);
app.use('/api/shop/orders', orderLimit);
app.use('/api/shop',     apiLimit,      shopRouter);
app.use('/api/track',    trackLimit,    trackRouter);
app.use('/api/checkout', checkoutLimit, checkoutRouter);
app.use('/api/blog',     blogLimit,     blogRouter);

/* ── Runtime config for the frontend ── */
app.get('/config.js', function (req, res) {
  res.setHeader('Content-Type', 'application/javascript');
  res.setHeader('Cache-Control', 'no-cache');
  var settings = {};
  try {
    var storeRow = db.settings.findOne({ key: 'store' });
    settings = (storeRow && storeRow.value) || {};
  } catch (e) { settings = {}; }
  res.send('window.SOH_CONFIG=' + JSON.stringify({
    brand: process.env.BRAND_NAME || 'Sake of Health',
    currency: 'INR',
    mapsKey: process.env.GOOGLE_MAPS_API_KEY || '',
    razorpayKey: process.env.PAYMENT_MOCK === 'true' ? '' : (process.env.RAZORPAY_KEY_ID || ''),
    paymentMock: process.env.PAYMENT_MOCK === 'true',
    freeShippingAbove: Number(process.env.FREE_SHIPPING_ABOVE || 499),
    shippingFee: Number(process.env.SHIPPING_FEE || 49),
    codEnabled: false, // Cash on delivery is disabled — payment is required before delivery.
    couponDisplay: settings.couponDisplay || 'off', // 'off' | 'homepage' | 'products'
    supportPhone: process.env.SUPPORT_PHONE || '',
    supportEmail: process.env.SUPPORT_EMAIL || '',
  }) + ';');
});

/* ── Static frontend ── */
app.use(express.static(FRONTEND, {
  maxAge: isProd ? '7d' : 0,
  etag: true,
  index: 'index.html',
  setHeaders: function (res, filePath) {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('X-Content-Type-Options', 'nosniff');
    }
    if (/\.(png|jpg|jpeg|webp|svg)$/.test(filePath)) {
      res.setHeader('Cache-Control', isProd ? 'public, max-age=2592000' : 'no-cache');
    }
  },
}));

/* ── Unknown API routes should 404 as JSON, not HTML ── */
app.use('/api', function (req, res) {
  res.status(404).json({ error: 'Endpoint not found' });
});

/* ── SPA fallback ── */
app.get('*', function (req, res) {
  res.sendFile(path.join(FRONTEND, 'index.html'));
});

/* ── Error handler ── */
app.use(function (err, req, res, _next) {
  if (isProd) console.error('[ERROR] ' + req.method + ' ' + req.path, err.message);
  else console.error(err);
  res.status(500).json({ error: 'Something went wrong on our end. Please try again.' });
});

/* ── Boot ── */
if (db.products.count() === 0 && String(process.env.AUTO_SEED || 'true') === 'true') {
  console.warn('\n⚠️  [SEED] Products collection is empty — auto-seeding demo data now.');
  console.warn('⚠️  [SEED] If you previously created real staff, products, or orders and');
  console.warn('⚠️  [SEED] they are missing, your data directory was wiped — most likely');
  console.warn('⚠️  [SEED] because a redeploy replaced the folder it was stored in. Check');
  console.warn('⚠️  [SEED] the "[DB] Using data directory" line above/below this message.\n');
  try {
    const { seed } = require('./seed.js');
    seed();
    console.log('✓ Database auto-seeded with demo catalogue and orders');
  } catch (e) {
    console.warn('[SEED] skipped:', e.message);
  }
}

const server = app.listen(PORT, '0.0.0.0', function () {
  console.log('\n  ' + (process.env.BRAND_NAME || 'Sake of Health'));
  console.log('  Server:     http://localhost:' + PORT);
  console.log('  Admin:      http://localhost:' + PORT + '/admin/');
  console.log('  Track:      http://localhost:' + PORT + '/track.html');
  console.log('  Payments:   ' + (process.env.PAYMENT_MOCK === 'true' ? 'TEST MODE (mock)' : 'LIVE'));
  console.log('  Orders in DB: ' + db.orders.count() + '\n');
});
server.on('error', function (err) {
  console.log('[LISTEN ERROR] ' + err.message + ' ' + err.code);
  process.exit(1);
});

module.exports = app;
