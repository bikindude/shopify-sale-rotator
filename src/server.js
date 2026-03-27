require('dotenv').config();
const path = require('path');
const express = require('express');
const {
  initDb,
  getSettings,
  saveSettings,
  getExclusions,
  addExclusion,
  removeExclusion,
  getManualOverrides,
  upsertManualOverride,
  deleteManualOverride,
  getRecentSaleCycles,
  getRecentLogs,
  log
} = require('./db');
const { pingShopify, getShopInfo } = require('./shopify');
const { runAutoCycle, resetAutoCycle, applyManualOverride, restoreManualOverride } = require('./pricing');
const { startScheduler } = require('./scheduler');

const app = express();
const port = Number(process.env.PORT || 3000);

initDb();

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, '..', 'public')));

app.use((req, res, next) => {
  res.locals.message = req.query.message || '';
  res.locals.error = req.query.error || '';
  next();
});

app.get('/', async (req, res) => {
  let shop = null;
  try {
    shop = await getShopInfo();
  } catch (error) {
    shop = { name: 'Connection failed', myshopifyDomain: process.env.SHOPIFY_STORE_DOMAIN || '', currencyCode: '' };
  }

  res.render('index', {
    shop,
    settings: getSettings(),
    exclusions: getExclusions(),
    manualOverrides: getManualOverrides(),
    saleCycles: getRecentSaleCycles(12),
    logs: getRecentLogs(40)
  });
});

app.post('/settings', (req, res) => {
  try {
    saveSettings({
      enabled: req.body.enabled === 'on',
      frequency: req.body.frequency,
      runTime: req.body.runTime,
      runWeekday: Number(req.body.runWeekday || 1),
      timezone: req.body.timezone,
      selectionMode: req.body.selectionMode,
      selectionValue: Number(req.body.selectionValue || 0),
      minDiscountPercent: Number(req.body.minDiscountPercent || 0),
      maxDiscountPercent: Number(req.body.maxDiscountPercent || 0),
      roundMode: req.body.roundMode,
      minPriceFloor: Number(req.body.minPriceFloor || 0)
    });
    return res.redirect('/?message=' + encodeURIComponent('Settings saved.'));
  } catch (error) {
    return res.redirect('/?error=' + encodeURIComponent(error.message));
  }
});

app.post('/run-now', async (req, res) => {
  try {
    const result = await runAutoCycle('manual-run');
    return res.redirect('/?message=' + encodeURIComponent(`Auto sale ran. ${result.affectedProducts} products updated.`));
  } catch (error) {
    log('error', `Manual run failed: ${error.message}`);
    return res.redirect('/?error=' + encodeURIComponent(error.message));
  }
});

app.post('/reset-now', async (req, res) => {
  try {
    const result = await resetAutoCycle('manual-reset');
    return res.redirect('/?message=' + encodeURIComponent(`Auto sale reset. ${result.restoredProducts} products restored.`));
  } catch (error) {
    log('error', `Manual reset failed: ${error.message}`);
    return res.redirect('/?error=' + encodeURIComponent(error.message));
  }
});

app.post('/exclusions', (req, res) => {
  try {
    addExclusion(req.body.scopeType, req.body.value, req.body.notes);
    return res.redirect('/?message=' + encodeURIComponent('Exclusion saved.'));
  } catch (error) {
    return res.redirect('/?error=' + encodeURIComponent(error.message));
  }
});

app.post('/exclusions/:id/delete', (req, res) => {
  try {
    removeExclusion(Number(req.params.id));
    return res.redirect('/?message=' + encodeURIComponent('Exclusion removed.'));
  } catch (error) {
    return res.redirect('/?error=' + encodeURIComponent(error.message));
  }
});

app.post('/manual-overrides', (req, res) => {
  try {
    const pricingMode = req.body.pricingMode;
    const overrideId = upsertManualOverride({
      scope_type: req.body.scopeType,
      value: req.body.value,
      pricing_mode: pricingMode,
      percent_off: pricingMode === 'percent_off' ? Number(req.body.percentOff || 0) : null,
      fixed_price: pricingMode === 'fixed_price' ? Number(req.body.fixedPrice || 0) : null,
      active: req.body.active === 'on',
      notes: req.body.notes
    });
    return res.redirect('/?message=' + encodeURIComponent(`Manual override saved (ID ${overrideId}).`));
  } catch (error) {
    return res.redirect('/?error=' + encodeURIComponent(error.message));
  }
});

app.post('/manual-overrides/:id/apply', async (req, res) => {
  try {
    const result = await applyManualOverride(Number(req.params.id));
    return res.redirect('/?message=' + encodeURIComponent(`Manual override applied to ${result.affectedProducts} products.`));
  } catch (error) {
    log('error', `Apply manual override failed: ${error.message}`);
    return res.redirect('/?error=' + encodeURIComponent(error.message));
  }
});

app.post('/manual-overrides/:id/restore', async (req, res) => {
  try {
    const result = await restoreManualOverride(Number(req.params.id));
    return res.redirect('/?message=' + encodeURIComponent(`Manual override restored ${result.restoredProducts} products.`));
  } catch (error) {
    log('error', `Restore manual override failed: ${error.message}`);
    return res.redirect('/?error=' + encodeURIComponent(error.message));
  }
});

app.post('/manual-overrides/:id/delete', async (req, res) => {
  try {
    await restoreManualOverride(Number(req.params.id), false);
    deleteManualOverride(Number(req.params.id));
    return res.redirect('/?message=' + encodeURIComponent('Manual override deleted.'));
  } catch (error) {
    return res.redirect('/?error=' + encodeURIComponent(error.message));
  }
});

app.get('/health', (req, res) => {
  res.json({ ok: true });
});

async function start() {
  try {
    await pingShopify();
  } catch (error) {
    // Keep server running so the user can still fix env values.
  }

  startScheduler();
  app.listen(port, () => {
    log('info', `Sale Rotator listening on http://localhost:${port}`);
  });
}

start();
