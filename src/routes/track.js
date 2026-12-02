const { Router } = require('express');
const { store } = require('../services/store.js');
const { fanOut } = require('../services/analytics.js');

const router = Router();

router.post('/', async function (req, res) {
  res.status(202).end();

  const events = Array.isArray(req.body.events) ? req.body.events.slice(0, 25) : [];
  const user = (req.body.user && typeof req.body.user === 'object') ? req.body.user : {};
  if (events.length === 0) return;

  setImmediate(async function () {
    await store.appendEvents(events);
    const purchaseEvents = events.filter(function (e) { return e.name === 'purchase'; });
    if (purchaseEvents.length) await fanOut(purchaseEvents, user);
    else await fanOut(events.slice(0, 5), user);
  });
});

module.exports = router;
