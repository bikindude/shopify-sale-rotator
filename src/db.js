const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DEFAULT_SETTINGS = {
  enabled: false,
  frequency: 'weekly',
  runTime: '09:00',
  runWeekday: 1,
  timezone: process.env.APP_TIMEZONE || 'America/Denver',
  selectionMode: 'count',
  selectionValue: 10,
  minDiscountPercent: 10,
  maxDiscountPercent: 20,
  roundMode: 'x99',
  minPriceFloor: 0,
  lastScheduledRunAt: null
};

let db;

function initDb() {
  const dbPath = process.env.DATABASE_PATH || './data/app.db';
  const absolutePath = path.resolve(process.cwd(), dbPath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  db = new Database(absolutePath);
  db.pragma('journal_mode = WAL');

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      data TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS exclusions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope_type TEXT NOT NULL,
      value TEXT NOT NULL,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(scope_type, value)
    );

    CREATE TABLE IF NOT EXISTS manual_overrides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope_type TEXT NOT NULL,
      value TEXT NOT NULL,
      pricing_mode TEXT NOT NULL,
      percent_off REAL,
      fixed_price REAL,
      active INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(scope_type, value)
    );

    CREATE TABLE IF NOT EXISTS manual_override_variants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      override_id INTEGER NOT NULL,
      product_id TEXT NOT NULL,
      product_title TEXT NOT NULL,
      variant_id TEXT NOT NULL,
      variant_title TEXT NOT NULL,
      original_price TEXT NOT NULL,
      original_compare_at_price TEXT,
      applied_price TEXT NOT NULL,
      applied_at TEXT NOT NULL,
      UNIQUE(override_id, variant_id)
    );

    CREATE TABLE IF NOT EXISTS sale_cycles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cycle_type TEXT NOT NULL,
      schedule_reason TEXT NOT NULL,
      status TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      selection_mode TEXT NOT NULL,
      selection_value REAL NOT NULL,
      min_discount REAL NOT NULL,
      max_discount REAL NOT NULL,
      notes TEXT
    );

    CREATE TABLE IF NOT EXISTS sale_cycle_products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_cycle_id INTEGER NOT NULL,
      product_id TEXT NOT NULL,
      product_title TEXT NOT NULL,
      applied_discount REAL NOT NULL,
      status TEXT NOT NULL,
      UNIQUE(sale_cycle_id, product_id)
    );

    CREATE TABLE IF NOT EXISTS sale_cycle_variants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_cycle_id INTEGER NOT NULL,
      product_id TEXT NOT NULL,
      product_title TEXT NOT NULL,
      variant_id TEXT NOT NULL,
      variant_title TEXT NOT NULL,
      original_price TEXT NOT NULL,
      original_compare_at_price TEXT,
      sale_price TEXT NOT NULL,
      UNIQUE(sale_cycle_id, variant_id)
    );

    CREATE TABLE IF NOT EXISTS logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      level TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const existing = db.prepare('SELECT id FROM settings WHERE id = 1').get();
  if (!existing) {
    db.prepare('INSERT INTO settings (id, data) VALUES (1, ?)').run(JSON.stringify(DEFAULT_SETTINGS));
  }

  return db;
}

function getDb() {
  if (!db) initDb();
  return db;
}

function getSettings() {
  const row = getDb().prepare('SELECT data FROM settings WHERE id = 1').get();
  const parsed = row ? JSON.parse(row.data) : {};
  return { ...DEFAULT_SETTINGS, ...parsed };
}

function saveSettings(nextSettings) {
  const merged = { ...getSettings(), ...nextSettings };
  getDb().prepare('UPDATE settings SET data = ? WHERE id = 1').run(JSON.stringify(merged));
  return merged;
}

function getExclusions() {
  return getDb().prepare('SELECT * FROM exclusions ORDER BY scope_type, value').all();
}

function addExclusion(scopeType, value, notes = '') {
  const stmt = getDb().prepare(`
    INSERT INTO exclusions (scope_type, value, notes)
    VALUES (?, ?, ?)
    ON CONFLICT(scope_type, value) DO UPDATE SET notes = excluded.notes
  `);
  stmt.run(scopeType, normalizeValue(value), notes || '');
}

function removeExclusion(id) {
  getDb().prepare('DELETE FROM exclusions WHERE id = ?').run(id);
}

function getManualOverrides() {
  return getDb().prepare('SELECT * FROM manual_overrides ORDER BY scope_type, value').all();
}

function upsertManualOverride(override) {
  const normalizedValue = normalizeValue(override.value);
  const existing = getDb()
    .prepare('SELECT id FROM manual_overrides WHERE scope_type = ? AND value = ?')
    .get(override.scope_type, normalizedValue);

  if (existing) {
    getDb().prepare(`
      UPDATE manual_overrides
      SET pricing_mode = ?,
          percent_off = ?,
          fixed_price = ?,
          active = ?,
          notes = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      override.pricing_mode,
      nullableNumber(override.percent_off),
      nullableNumber(override.fixed_price),
      override.active ? 1 : 0,
      override.notes || '',
      existing.id
    );
    return existing.id;
  }

  const result = getDb().prepare(`
    INSERT INTO manual_overrides (scope_type, value, pricing_mode, percent_off, fixed_price, active, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    override.scope_type,
    normalizedValue,
    override.pricing_mode,
    nullableNumber(override.percent_off),
    nullableNumber(override.fixed_price),
    override.active ? 1 : 0,
    override.notes || ''
  );
  return result.lastInsertRowid;
}

function deleteManualOverride(id) {
  getDb().prepare('DELETE FROM manual_override_variants WHERE override_id = ?').run(id);
  getDb().prepare('DELETE FROM manual_overrides WHERE id = ?').run(id);
}

function getManualOverrideById(id) {
  return getDb().prepare('SELECT * FROM manual_overrides WHERE id = ?').get(id);
}

function getManualOverrideApplications(overrideId) {
  return getDb()
    .prepare('SELECT * FROM manual_override_variants WHERE override_id = ? ORDER BY product_title, variant_title')
    .all(overrideId);
}

function clearManualOverrideApplications(overrideId) {
  getDb().prepare('DELETE FROM manual_override_variants WHERE override_id = ?').run(overrideId);
}

function saveManualOverrideApplication(row) {
  getDb().prepare(`
    INSERT OR REPLACE INTO manual_override_variants (
      override_id, product_id, product_title, variant_id, variant_title,
      original_price, original_compare_at_price, applied_price, applied_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    row.override_id,
    row.product_id,
    row.product_title,
    row.variant_id,
    row.variant_title,
    row.original_price,
    row.original_compare_at_price,
    row.applied_price,
    row.applied_at
  );
}

function createSaleCycle(data) {
  const result = getDb().prepare(`
    INSERT INTO sale_cycles (
      cycle_type, schedule_reason, status, is_active, started_at,
      selection_mode, selection_value, min_discount, max_discount, notes
    ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
  `).run(
    data.cycle_type,
    data.schedule_reason,
    data.status,
    data.started_at,
    data.selection_mode,
    data.selection_value,
    data.min_discount,
    data.max_discount,
    data.notes || ''
  );
  return result.lastInsertRowid;
}

function getActiveSaleCycle() {
  return getDb()
    .prepare('SELECT * FROM sale_cycles WHERE is_active = 1 ORDER BY id DESC LIMIT 1')
    .get();
}

function getRecentSaleCycles(limit = 10) {
  return getDb().prepare('SELECT * FROM sale_cycles ORDER BY id DESC LIMIT ?').all(limit);
}

function completeSaleCycle(id, status = 'completed') {
  getDb().prepare(`
    UPDATE sale_cycles
    SET status = ?, is_active = 0, completed_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(status, id);
}

function addSaleCycleProduct(row) {
  getDb().prepare(`
    INSERT OR REPLACE INTO sale_cycle_products (
      sale_cycle_id, product_id, product_title, applied_discount, status
    ) VALUES (?, ?, ?, ?, ?)
  `).run(row.sale_cycle_id, row.product_id, row.product_title, row.applied_discount, row.status);
}

function addSaleCycleVariant(row) {
  getDb().prepare(`
    INSERT OR REPLACE INTO sale_cycle_variants (
      sale_cycle_id, product_id, product_title, variant_id, variant_title,
      original_price, original_compare_at_price, sale_price
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    row.sale_cycle_id,
    row.product_id,
    row.product_title,
    row.variant_id,
    row.variant_title,
    row.original_price,
    row.original_compare_at_price,
    row.sale_price
  );
}

function getSaleCycleVariants(saleCycleId) {
  return getDb()
    .prepare('SELECT * FROM sale_cycle_variants WHERE sale_cycle_id = ? ORDER BY product_title, variant_title')
    .all(saleCycleId);
}

function removeProductsFromActiveCycle(saleCycleId, productIds) {
  const tx = getDb().transaction((ids) => {
    for (const productId of ids) {
      getDb().prepare('DELETE FROM sale_cycle_variants WHERE sale_cycle_id = ? AND product_id = ?').run(saleCycleId, productId);
      getDb().prepare('DELETE FROM sale_cycle_products WHERE sale_cycle_id = ? AND product_id = ?').run(saleCycleId, productId);
    }
  });
  tx(productIds);
}

function getRecentLogs(limit = 50) {
  return getDb().prepare('SELECT * FROM logs ORDER BY id DESC LIMIT ?').all(limit);
}

function log(level, message) {
  console.log(`[${level.toUpperCase()}] ${message}`);
  getDb().prepare('INSERT INTO logs (level, message) VALUES (?, ?)').run(level, message);
}

function normalizeValue(value) {
  return String(value || '').trim().toLowerCase();
}

function nullableNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

module.exports = {
  DEFAULT_SETTINGS,
  initDb,
  getDb,
  getSettings,
  saveSettings,
  getExclusions,
  addExclusion,
  removeExclusion,
  getManualOverrides,
  upsertManualOverride,
  deleteManualOverride,
  getManualOverrideById,
  getManualOverrideApplications,
  clearManualOverrideApplications,
  saveManualOverrideApplication,
  createSaleCycle,
  getActiveSaleCycle,
  getRecentSaleCycles,
  completeSaleCycle,
  addSaleCycleProduct,
  addSaleCycleVariant,
  getSaleCycleVariants,
  removeProductsFromActiveCycle,
  getRecentLogs,
  log,
  normalizeValue
};
