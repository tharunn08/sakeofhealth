/**
 * Notifications = in-app messages + an outbox queue for email / WhatsApp / SMS.
 *
 * The queue row is written inside the SAME database transaction as the
 * business change, and a background worker delivers it afterwards with
 * retries and back-off. If email or WhatsApp is down, the order is still
 * saved and the message is retried — nothing is lost and nothing blocks.
 *
 * The worker is a plain in-process timer: no Redis, no RabbitMQ, nothing
 * extra to run on Hostinger.
 */
const crypto = require('crypto');
const db = require('../../../db/connection.js');
const settings = require('../lib/settings.js');

const BACKOFF_MINUTES = [1, 5, 30, 120];
let timer = null;
let running = false;

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function emailHtml(title, lines, link) {
  const brand = process.env.BRAND_NAME || 'Sake of Health';
  return '<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#16261a">' +
    '<div style="background:#2f5d1f;color:#fff;padding:18px 22px;border-radius:10px 10px 0 0;font-size:17px;font-weight:700">' + esc(brand) + ' — Business</div>' +
    '<div style="border:1px solid #e4e8e0;border-top:0;padding:22px;border-radius:0 0 10px 10px">' +
    '<h2 style="margin:0 0 12px;font-size:18px">' + esc(title) + '</h2>' +
    lines.map(function (l) { return '<p style="margin:0 0 10px;line-height:1.55;font-size:14px">' + esc(l) + '</p>'; }).join('') +
    (link ? '<p style="margin:18px 0 0"><a href="' + esc(link) + '" style="background:#2f5d1f;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-size:14px">Open business portal</a></p>' : '') +
    '</div></div>';
}

/** Add one message to the outbox. `q` is a transaction wrapper or null. */
async function enqueue(q, msg) {
  if (!msg.recipient) return;
  const run = q ? q.query.bind(q) : db.query;
  await run(
    'INSERT INTO b2b_notification_queue (channel, recipient, subject, body, ref_type, ref_id) VALUES (?, ?, ?, ?, ?, ?)',
    [msg.channel, String(msg.recipient).slice(0, 190), msg.subject ? String(msg.subject).slice(0, 200) : null,
      String(msg.body), msg.refType || null, msg.refId || null]);
}

/**
 * Notify a business account: in-app message + email + WhatsApp (queued).
 * opts: { title, lines: [..], link: '/b2b/orders/12', refType, refId, channels: ['email','whatsapp'] }
 */
async function notifyAccount(q, accountId, opts) {
  const run = q ? q.query.bind(q) : db.query;
  const rows = await run('SELECT email, mobile FROM b2b_accounts WHERE id = ?', [accountId]);
  if (!rows.length) return;
  const lines = opts.lines || [];
  await run('INSERT INTO b2b_notifications (account_id, title, body, link) VALUES (?, ?, ?, ?)',
    [accountId, String(opts.title).slice(0, 160), lines.join(' ').slice(0, 500) || null, opts.link || null]);
  const site = (process.env.PUBLIC_SITE_URL || process.env.SITE_URL || '').replace(/\/$/, '');
  const absolute = opts.link && site ? site + opts.link : '';
  const channels = opts.channels || ['email', 'whatsapp'];
  if (channels.indexOf('email') !== -1) {
    await enqueue(q, { channel: 'email', recipient: rows[0].email, subject: opts.title,
      body: emailHtml(opts.title, lines, absolute), refType: opts.refType, refId: opts.refId });
  }
  if (channels.indexOf('whatsapp') !== -1) {
    await enqueue(q, { channel: 'whatsapp', recipient: rows[0].mobile,
      body: opts.title + '\n\n' + lines.join('\n') + (absolute ? '\n\n' + absolute : ''), refType: opts.refType, refId: opts.refId });
  }
}

async function adminRecipients() {
  const list = [];
  const extra = String((await settings.get('notify.admin_emails')) || '');
  extra.split(/[,;\s]+/).forEach(function (e) { if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) list.push(e.toLowerCase()); });
  [process.env.OWNER_EMAIL, process.env.ADMIN_EMAIL].forEach(function (e) {
    e = String(e || '').trim().toLowerCase();
    if (e && list.indexOf(e) === -1) list.push(e);
  });
  return list.slice(0, 20);
}

/** Email the back-office team (queued). */
async function notifyAdmins(q, opts) {
  const recipients = await adminRecipients();
  const site = (process.env.PUBLIC_SITE_URL || process.env.SITE_URL || '').replace(/\/$/, '');
  for (const to of recipients) {
    await enqueue(q, { channel: 'email', recipient: to, subject: opts.title,
      body: emailHtml(opts.title, opts.lines || [], opts.link && site ? site + opts.link : ''), refType: opts.refType, refId: opts.refId });
  }
}

async function deliver(row) {
  const notify = require('../../../services/notify.js');
  if (row.channel === 'email') return notify.sendEmail(row.recipient, row.subject || 'Notification', row.body);
  if (row.channel === 'whatsapp') return notify.sendWhatsApp(row.recipient, row.body);
  // SMS: the queue and retry logic are ready; plug an SMS gateway in here when one is chosen.
  return { ok: true, mock: true, skipped: 'no sms provider configured' };
}

/** Process messages that are due. Safe to run from several processes at once. */
async function processDue(limit) {
  if (running) return { processed: 0, skipped: true };
  running = true;
  let processed = 0, sent = 0, failed = 0;
  try {
    // Recover rows a crashed worker left in "sending".
    await db.query(
      "UPDATE b2b_notification_queue SET status = 'pending' WHERE status = 'sending' AND next_attempt_at < (UTC_TIMESTAMP() - INTERVAL 10 MINUTE)");
    // Claim a batch atomically with a unique marker (works on every MySQL/MariaDB version).
    const claim = 'claim:' + crypto.randomBytes(8).toString('hex');
    const n = db.int(limit, 15, 1, 100);
    const res = await db.query(
      "UPDATE b2b_notification_queue SET status = 'sending', attempts = attempts + 1, last_error = ?, next_attempt_at = UTC_TIMESTAMP() " +
      "WHERE status = 'pending' AND next_attempt_at <= UTC_TIMESTAMP() ORDER BY id LIMIT " + n, [claim]);
    if (!res.affectedRows) return { processed: 0, sent: 0, failed: 0 };
    const rows = await db.query("SELECT * FROM b2b_notification_queue WHERE status = 'sending' AND last_error = ?", [claim]);
    for (const row of rows) {
      processed++;
      let result;
      try { result = await deliver(row); } catch (e) { result = { ok: false, reason: e.message }; }
      if (result && result.ok) {
        sent++;
        await db.query("UPDATE b2b_notification_queue SET status = 'sent', sent_at = UTC_TIMESTAMP(), last_error = NULL WHERE id = ?", [row.id]);
      } else {
        const reason = String((result && result.reason) || 'delivery failed').slice(0, 300);
        if (row.attempts >= row.max_attempts) {
          failed++;
          await db.query("UPDATE b2b_notification_queue SET status = 'failed', last_error = ? WHERE id = ?", [reason, row.id]);
        } else {
          const mins = BACKOFF_MINUTES[Math.min(row.attempts - 1, BACKOFF_MINUTES.length - 1)];
          await db.query(
            "UPDATE b2b_notification_queue SET status = 'pending', last_error = ?, next_attempt_at = (UTC_TIMESTAMP() + INTERVAL " + db.int(mins, 5, 1, 1440) + ' MINUTE) WHERE id = ?',
            [reason, row.id]);
        }
      }
    }
    return { processed: processed, sent: sent, failed: failed };
  } finally {
    running = false;
  }
}

function startWorker() {
  if (timer) return;
  const every = Math.max(5, Number(process.env.B2B_NOTIFY_INTERVAL_SECONDS || 30)) * 1000;
  timer = setInterval(function () {
    processDue().catch(function (e) { if (e.code !== 'ER_NO_SUCH_TABLE') console.error('[B2B NOTIFY] worker:', e.code || e.message); });
  }, every);
  if (timer.unref) timer.unref();
}

function stopWorker() { if (timer) { clearInterval(timer); timer = null; } }

module.exports = { enqueue, notifyAccount, notifyAdmins, processDue, startWorker, stopWorker, emailHtml };
