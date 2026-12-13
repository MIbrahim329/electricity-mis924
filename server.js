'use strict';

/**
 * Electricity Billing MIS — full tower / multi-shop version
 * ---------------------------------------------------------
 * Node.js + SQLite. No external packages.
 *
 * Core tables:
 *   units, tenants, meters, meter_readings, bills
 *
 * Run: node server.js
 * Open: http://localhost:3000
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DB_PATH = process.env.DB_PATH || path.join(ROOT, 'electricity.db');
const PDF_DIR = process.env.PDF_DIR || path.join(ROOT, 'pdfs');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON');
try { db.exec('PRAGMA journal_mode = WAL'); } catch { /* ok */ }

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fail(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  throw err;
}

function round2(value) {
  const n = Number(value) || 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function numberField(value, name, { min = 0, required = true } = {}) {
  if (value === '' || value === null || value === undefined) {
    if (required) fail(`${name} is required`);
    return 0;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) fail(`${name} must be a number`);
  if (n < min) fail(`${name} cannot be less than ${min}`);
  return n;
}

function integerField(value, name, { min = 0, required = true } = {}) {
  if (value === '' || value === null || value === undefined) {
    if (required) fail(`${name} is required`);
    return 0;
  }
  const n = Number(value);
  if (!Number.isInteger(n)) fail(`${name} must be a whole number`);
  if (n < min) fail(`${name} cannot be less than ${min}`);
  return n;
}

function stringField(value, name, { required = false, maxLength = 500 } = {}) {
  const s = value === null || value === undefined ? '' : String(value).trim();
  if (required && !s) fail(`${name} is required`);
  if (s.length > maxLength) fail(`${name} is too long`);
  return s;
}

function monthField(value, name = 'month') {
  const s = stringField(value, name, { required: true });
  const m = /^(\d{4})-(\d{2})$/.exec(s);
  if (!m) fail(`${name} must be in YYYY-MM format`);
  const monthNum = Number(m[2]);
  if (monthNum < 1 || monthNum > 12) fail(`${name} has an invalid month`);
  return s;
}

function dateField(value, name = 'date', { required = false } = {}) {
  const s = stringField(value, name, { required });
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) fail(`${name} must be in YYYY-MM-DD format`);
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) fail(`${name} is not a valid date`);
  return s;
}

function positiveInt(value, name = 'id') {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) fail(`${name} must be a positive integer`);
  return n;
}

function currentMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function todayISO() { return new Date().toISOString().slice(0, 10); }

function monthStart(month) { return `${month}-01`; }

function monthEnd(month) {
  const [year, mon] = month.split('-').map(Number);
  return new Date(Date.UTC(year, mon, 0)).toISOString().slice(0, 10);
}

function dueDateForMonth(month) {
  const d = new Date(`${monthEnd(month)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 10);
  return d.toISOString().slice(0, 10);
}

function transaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
}

function boolField(value, defaultValue = false) {
  if (value === undefined || value === null) return defaultValue;
  return value === true || value === 1 || value === '1' || value === 'true' || value === 'on';
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS units (
      unit_id          INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_number      TEXT NOT NULL UNIQUE,
      unit_name        TEXT NOT NULL DEFAULT '',
      floor_number     INTEGER NOT NULL DEFAULT 0,
      unit_type        TEXT NOT NULL DEFAULT 'Commercial',
      status           TEXT NOT NULL DEFAULT 'Vacant',
      rate_per_unit    REAL NOT NULL DEFAULT 0,
      fixed_service_fee REAL NOT NULL DEFAULT 0,
      created_at       TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS tenants (
      tenant_id    INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_id      INTEGER NOT NULL REFERENCES units(unit_id) ON DELETE CASCADE,
      full_name    TEXT NOT NULL,
      phone_number TEXT NOT NULL DEFAULT '',
      email        TEXT NOT NULL DEFAULT '',
      move_in_date TEXT,
      move_out_date TEXT,
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS meters (
      meter_id        INTEGER PRIMARY KEY AUTOINCREMENT,
      meter_serial_no TEXT NOT NULL UNIQUE,
      meter_type      TEXT NOT NULL DEFAULT 'Grid',
      unit_id         INTEGER NOT NULL REFERENCES units(unit_id) ON DELETE CASCADE,
      is_active       INTEGER NOT NULL DEFAULT 1,
      initial_reading REAL NOT NULL DEFAULT 0,
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS meter_readings (
      reading_id       INTEGER PRIMARY KEY AUTOINCREMENT,
      meter_id         INTEGER NOT NULL REFERENCES meters(meter_id) ON DELETE CASCADE,
      reading_date     TEXT NOT NULL,
      billing_month    TEXT NOT NULL,
      previous_reading REAL NOT NULL DEFAULT 0,
      current_reading  REAL NOT NULL DEFAULT 0,
      units_consumed   REAL NOT NULL DEFAULT 0,
      meter_reset      INTEGER NOT NULL DEFAULT 0,
      created_at       TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(meter_id, billing_month)
    );

    CREATE TABLE IF NOT EXISTS bills (
      bill_id           INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_id           INTEGER NOT NULL REFERENCES units(unit_id) ON DELETE CASCADE,
      tenant_id         INTEGER REFERENCES tenants(tenant_id) ON DELETE SET NULL,
      billing_month     TEXT NOT NULL,
      units_consumed    REAL NOT NULL DEFAULT 0,
      rate_per_unit     REAL NOT NULL DEFAULT 0,
      fixed_service_fee REAL NOT NULL DEFAULT 0,
      total_amount      REAL NOT NULL DEFAULT 0,
      arrears           REAL NOT NULL DEFAULT 0,
      amount_due        REAL NOT NULL DEFAULT 0,
      due_date          TEXT,
      payment_status    TEXT NOT NULL DEFAULT 'Unpaid',
      paid_amount       REAL NOT NULL DEFAULT 0,
      paid_date         TEXT,
      created_at        TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(unit_id, billing_month)
    );

    CREATE INDEX IF NOT EXISTS idx_tenants_unit ON tenants(unit_id);
    CREATE INDEX IF NOT EXISTS idx_meters_unit ON meters(unit_id);
    CREATE INDEX IF NOT EXISTS idx_readings_meter_month ON meter_readings(meter_id, billing_month);
    CREATE INDEX IF NOT EXISTS idx_readings_month ON meter_readings(billing_month);
    CREATE INDEX IF NOT EXISTS idx_bills_month ON bills(billing_month);
    CREATE INDEX IF NOT EXISTS idx_bills_unit ON bills(unit_id);
    CREATE INDEX IF NOT EXISTS idx_bills_due ON bills(due_date, payment_status);

    CREATE TABLE IF NOT EXISTS users (
      user_id    INTEGER PRIMARY KEY AUTOINCREMENT,
      username   TEXT NOT NULL UNIQUE,
      password   TEXT NOT NULL,
      role       TEXT NOT NULL DEFAULT 'staff',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token      TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS agent_audit (
      audit_id   INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER REFERENCES users(user_id) ON DELETE SET NULL,
      username   TEXT NOT NULL DEFAULT '',
      command    TEXT NOT NULL,
      response   TEXT NOT NULL DEFAULT '',
      success    INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_agent_audit_created ON agent_audit(created_at DESC);
  `);

  const settingDefaults = { building_name: 'My Building', address: '', currency: '؋' };
  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [key, value] of Object.entries(settingDefaults)) insertSetting.run(key, value);
  // Afghani is the default only when no currency has been chosen; never overwrite a user's choice.
  db.prepare("UPDATE settings SET value = '؋' WHERE key = 'currency' AND value = ''").run();

  const userCount = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (Number(userCount) === 0) {
    const insertUser = db.prepare('INSERT INTO users (username, password, role) VALUES (?, ?, ?)');
    insertUser.run('admin', hashPassword('admin123'), 'admin');
    insertUser.run('staff', hashPassword('staff123'), 'staff');
  }
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(String(password), salt, 64).toString('hex');
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(candidate, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

initDb();

// Saved PDFs live outside public/ and are served only through authenticated API routes.
fs.mkdirSync(PDF_DIR, { recursive: true });
try { fs.chmodSync(PDF_DIR, 0o700); } catch { /* Windows ACLs are used instead */ }

// ---------------------------------------------------------------------------
// Authentication & roles
// ---------------------------------------------------------------------------

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    try { out[key] = decodeURIComponent(value); } catch { out[key] = value; }
  }
  return out;
}

function publicUser(row) {
  return row ? { user_id: row.user_id, username: row.username, role: row.role } : null;
}

function currentUser(req) {
  const token = parseCookies(req).emis_session;
  if (!token) return null;
  const row = db.prepare(`
    SELECT u.user_id, u.username, u.role
    FROM sessions s JOIN users u ON u.user_id = s.user_id
    WHERE s.token = ? AND s.expires_at > ?
  `).get(token, Date.now());
  return publicUser(row);
}

function requireUser(req) {
  const user = currentUser(req);
  if (!user) fail('Please log in.', 401);
  return user;
}

function requireAdmin(req) {
  const user = requireUser(req);
  if (user.role !== 'admin') fail('Admin permission required.', 403);
  return user;
}

function login(body) {
  const username = stringField(body?.username, 'username', { required: true, maxLength: 80 });
  const password = String(body?.password || '');
  const row = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username);
  if (!row || !verifyPassword(password, row.password)) fail('Wrong username or password.', 401);

  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)')
    .run(token, row.user_id, Date.now() + SESSION_TTL_MS);
  return { token, user: publicUser(row) };
}

function logout(req) {
  const token = parseCookies(req).emis_session;
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

function sessionCookie(token, maxAgeSeconds) {
  return `emis_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

function listUsers() {
  return db.prepare('SELECT user_id, username, role, created_at FROM users ORDER BY username COLLATE NOCASE').all();
}

function createUser(body) {
  const username = stringField(body?.username, 'username', { required: true, maxLength: 80 });
  const password = String(body?.password || '');
  if (password.length < 6) fail('Password must be at least 6 characters.');
  const role = body?.role === 'admin' ? 'admin' : 'staff';
  try {
    const result = db.prepare('INSERT INTO users (username, password, role) VALUES (?, ?, ?)')
      .run(username, hashPassword(password), role);
    return listUsers().find((u) => u.user_id === Number(result.lastInsertRowid));
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) fail('Username already exists.', 409);
    throw err;
  }
}

function changePassword(req, body) {
  const user = requireUser(req);
  const currentPassword = String(body?.current_password || '');
  const newPassword = String(body?.new_password || '');
  if (newPassword.length < 6) fail('New password must be at least 6 characters.');
  const row = db.prepare('SELECT * FROM users WHERE user_id = ?').get(user.user_id);
  if (!row || !verifyPassword(currentPassword, row.password)) fail('Current password is wrong.');
  db.prepare('UPDATE users SET password = ? WHERE user_id = ?').run(hashPassword(newPassword), user.user_id);
  return { changed: true };
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = { building_name: '', address: '', currency: '' };
  for (const row of rows) out[row.key] = row.value;
  return out;
}

function updateSettings(body) {
  const current = getSettings();
  const next = {
    building_name: stringField(body?.building_name ?? current.building_name, 'building_name', { maxLength: 120 }),
    address: stringField(body?.address ?? current.address, 'address', { maxLength: 240 }),
    currency: stringField(body?.currency ?? current.currency, 'currency', { maxLength: 12 }),
  };
  const upsert = db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  return transaction(() => {
    for (const [key, value] of Object.entries(next)) upsert.run(key, value);
    return getSettings();
  });
}

// ---------------------------------------------------------------------------
// Units (apartments, shops, offices)
// ---------------------------------------------------------------------------

function getUnit(id) {
  const unitId = positiveInt(id, 'unit id');
  const row = db.prepare('SELECT * FROM units WHERE unit_id = ?').get(unitId);
  return row || null;
}

function listUnits() {
  return db.prepare('SELECT * FROM units ORDER BY floor_number, unit_number COLLATE NOCASE').all();
}

function validateUnit(body) {
  const unitType = stringField(body?.unit_type || 'Commercial', 'unit type', { maxLength: 50 });
  const status = ['Occupied', 'Vacant'].includes(body?.status) ? body.status : 'Vacant';
  return {
    unit_number: stringField(body?.unit_number, 'unit number', { required: true, maxLength: 50 }),
    unit_name: stringField(body?.unit_name, 'unit name', { maxLength: 100 }),
    floor_number: integerField(body?.floor_number ?? 0, 'floor number', { min: -10 }),
    unit_type: unitType,
    status,
    rate_per_unit: numberField(body?.rate_per_unit ?? 0, 'rate per unit', { min: 0 }),
    fixed_service_fee: numberField(body?.fixed_service_fee ?? 0, 'fixed service fee', { min: 0 }),
  };
}

function assertUniqueUnitNumber(unitNumber, excludeId = null) {
  const row = excludeId
    ? db.prepare('SELECT unit_id FROM units WHERE unit_number = ? COLLATE NOCASE AND unit_id != ?').get(unitNumber, excludeId)
    : db.prepare('SELECT unit_id FROM units WHERE unit_number = ? COLLATE NOCASE').get(unitNumber);
  if (row) fail(`Unit "${unitNumber}" already exists.`, 409);
}

function createUnit(body) {
  const unit = validateUnit(body || {});
  assertUniqueUnitNumber(unit.unit_number);
  const result = db.prepare(`
    INSERT INTO units (unit_number, unit_name, floor_number, unit_type, status, rate_per_unit, fixed_service_fee)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    unit.unit_number, unit.unit_name, unit.floor_number, unit.unit_type, unit.status,
    unit.rate_per_unit, unit.fixed_service_fee
  );
  return getUnit(Number(result.lastInsertRowid));
}

function updateUnit(id, body) {
  const unitId = positiveInt(id, 'unit id');
  const existing = getUnit(unitId);
  if (!existing) fail('Unit not found.', 404);
  const unit = validateUnit(body || {});
  assertUniqueUnitNumber(unit.unit_number, unitId);
  return transaction(() => {
    db.prepare(`
      UPDATE units
      SET unit_number=?, unit_name=?, floor_number=?, unit_type=?, status=?, rate_per_unit=?, fixed_service_fee=?
      WHERE unit_id=?
    `).run(
      unit.unit_number, unit.unit_name, unit.floor_number, unit.unit_type, unit.status,
      unit.rate_per_unit, unit.fixed_service_fee, unitId
    );
    recalcUnitBills(unitId);
    return getUnit(unitId);
  });
}

function deleteUnit(id, force = false) {
  const unitId = positiveInt(id, 'unit id');
  if (!getUnit(unitId)) fail('Unit not found.', 404);
  const readings = db.prepare(`
    SELECT COUNT(*) AS n FROM meter_readings mr JOIN meters m ON m.meter_id=mr.meter_id WHERE m.unit_id=?
  `).get(unitId).n;
  const bills = db.prepare('SELECT COUNT(*) AS n FROM bills WHERE unit_id=?').get(unitId).n;
  if ((Number(readings) || Number(bills)) && !force) fail('Cannot delete a unit with readings or bills unless force=true.', 409);
  transaction(() => db.prepare('DELETE FROM units WHERE unit_id=?').run(unitId)); // meters, readings, tenants & bills cascade
  return { deleted: unitId, permanently_removed_readings_and_bills: force };
}

function activeTenantForUnit(unitId) {
  return db.prepare(`
    SELECT * FROM tenants WHERE unit_id=? AND move_out_date IS NULL
    ORDER BY move_in_date DESC, tenant_id DESC LIMIT 1
  `).get(unitId);
}

function findTenantForMonth(unitId, month) {
  const start = monthStart(month);
  const end = monthEnd(month);
  return db.prepare(`
    SELECT * FROM tenants
    WHERE unit_id=?
      AND (move_in_date IS NULL OR move_in_date <= ?)
      AND (move_out_date IS NULL OR move_out_date >= ?)
    ORDER BY move_in_date DESC, tenant_id DESC LIMIT 1
  `).get(unitId, end, start);
}

// ---------------------------------------------------------------------------
// Tenants (history preserved when tenants change)
// ---------------------------------------------------------------------------

function listTenants(unitId = null) {
  if (unitId) {
    positiveInt(unitId, 'unit id');
    return db.prepare(`
      SELECT t.*, u.unit_number FROM tenants t JOIN units u ON u.unit_id=t.unit_id
      WHERE t.unit_id=? ORDER BY t.move_in_date DESC, t.tenant_id DESC
    `).all(unitId);
  }
  return db.prepare(`
    SELECT t.*, u.unit_number FROM tenants t JOIN units u ON u.unit_id=t.unit_id
    ORDER BY u.floor_number, u.unit_number COLLATE NOCASE, t.move_in_date DESC
  `).all();
}

function getTenant(id) {
  return db.prepare('SELECT * FROM tenants WHERE tenant_id=?').get(positiveInt(id, 'tenant id'));
}

function validateTenant(body) {
  return {
    unit_id: positiveInt(body?.unit_id, 'unit id'),
    full_name: stringField(body?.full_name, 'full name', { required: true, maxLength: 120 }),
    phone_number: stringField(body?.phone_number, 'phone number', { maxLength: 50 }),
    email: stringField(body?.email, 'email', { maxLength: 120 }),
    move_in_date: dateField(body?.move_in_date, 'move in date'),
    move_out_date: dateField(body?.move_out_date, 'move out date'),
  };
}

function createTenant(body) {
  const tenant = validateTenant(body || {});
  if (!getUnit(tenant.unit_id)) fail('Unit not found.', 404);
  if (tenant.move_in_date && tenant.move_out_date && tenant.move_out_date < tenant.move_in_date) {
    fail('Move-out date cannot be before move-in date.');
  }
  return transaction(() => {
    // Close currently active tenant, but never delete historical tenants.
    if (!tenant.move_out_date) {
      const currentlyActive = activeTenantForUnit(tenant.unit_id);
      if (currentlyActive) {
        const moveOut = tenant.move_in_date || todayISO();
        db.prepare('UPDATE tenants SET move_out_date=? WHERE tenant_id=?')
          .run(moveOut, currentlyActive.tenant_id);
      }
    }
    const result = db.prepare(`
      INSERT INTO tenants (unit_id, full_name, phone_number, email, move_in_date, move_out_date)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      tenant.unit_id, tenant.full_name, tenant.phone_number, tenant.email,
      tenant.move_in_date, tenant.move_out_date
    );
    if (!tenant.move_out_date) db.prepare("UPDATE units SET status='Occupied' WHERE unit_id=?").run(tenant.unit_id);
    return getTenant(Number(result.lastInsertRowid));
  });
}

function updateTenant(id, body) {
  const tenantId = positiveInt(id, 'tenant id');
  const existing = getTenant(tenantId);
  if (!existing) fail('Tenant not found.', 404);
  const unitId = existing.unit_id;
  const unitIdFromBody = body?.unit_id ? positiveInt(body.unit_id, 'unit id') : unitId;
  if (unitIdFromBody !== unitId) fail('Cannot move a tenant record to another unit. Create a new tenant instead.');
  const fullName = stringField(body?.full_name ?? existing.full_name, 'full name', { required: true, maxLength: 120 });
  const phone = stringField(body?.phone_number ?? existing.phone_number, 'phone number', { maxLength: 50 });
  const email = stringField(body?.email ?? existing.email, 'email', { maxLength: 120 });
  const moveIn = body?.move_in_date === undefined ? existing.move_in_date : dateField(body.move_in_date, 'move in date');
  const moveOut = body?.move_out_date === undefined ? existing.move_out_date : dateField(body.move_out_date, 'move out date');
  if (moveIn && moveOut && moveOut < moveIn) fail('Move-out date cannot be before move-in date.');
  db.prepare(`
    UPDATE tenants SET full_name=?, phone_number=?, email=?, move_in_date=?, move_out_date=? WHERE tenant_id=?
  `).run(fullName, phone, email, moveIn, moveOut, tenantId);
  return getTenant(tenantId);
}

function deleteTenant(id) {
  const tenantId = positiveInt(id, 'tenant id');
  const tenant = getTenant(tenantId);
  if (!tenant) fail('Tenant not found.', 404);
  const linkedBills = Number(db.prepare('SELECT COUNT(*) AS n FROM bills WHERE tenant_id=?').get(tenantId).n) || 0;
  transaction(() => db.prepare('DELETE FROM tenants WHERE tenant_id=?').run(tenantId)); // generated bills remain; tenant links clear
  if (!activeTenantForUnit(tenant.unit_id)) db.prepare("UPDATE units SET status='Vacant' WHERE unit_id=?").run(tenant.unit_id);
  return { deleted: tenantId, bills_retained_tenant_link_cleared: linkedBills };
}

function moveOutTenant(id, body = {}) {
  const tenantId = positiveInt(id, 'tenant id');
  const tenant = getTenant(tenantId);
  if (!tenant) fail('Tenant not found.', 404);
  const moveOutDate = body.move_out_date ? dateField(body.move_out_date, 'move out date') : todayISO();
  const moveIn = tenant.move_in_date;
  if (moveIn && moveOutDate < moveIn) fail('Move-out date cannot be before move-in date.');
  return transaction(() => {
    db.prepare('UPDATE tenants SET move_out_date=? WHERE tenant_id=?').run(moveOutDate, tenantId);
    const stillActive = activeTenantForUnit(tenant.unit_id);
    if (!stillActive) db.prepare("UPDATE units SET status='Vacant' WHERE unit_id=?").run(tenant.unit_id);
    return getTenant(tenantId);
  });
}

// ---------------------------------------------------------------------------
// Meters (multiple meters per unit, grid + backup generator)
// ---------------------------------------------------------------------------

function getMeter(id) {
  return db.prepare('SELECT * FROM meters WHERE meter_id=?').get(positiveInt(id, 'meter id'));
}

function listMeters(unitId = null) {
  if (unitId) {
    positiveInt(unitId, 'unit id');
    return db.prepare(`
      SELECT m.*, u.unit_number, u.unit_name, u.floor_number, u.unit_type
      FROM meters m JOIN units u ON u.unit_id=m.unit_id
      WHERE m.unit_id=? ORDER BY m.meter_serial_no COLLATE NOCASE
    `).all(unitId);
  }
  return db.prepare(`
    SELECT m.*, u.unit_number, u.unit_name, u.floor_number, u.unit_type
    FROM meters m JOIN units u ON u.unit_id=m.unit_id
    ORDER BY u.floor_number, u.unit_number COLLATE NOCASE, m.meter_serial_no COLLATE NOCASE
  `).all();
}

function validateMeter(body, existing = null) {
  return {
    meter_serial_no: stringField(body?.meter_serial_no ?? existing?.meter_serial_no, 'meter serial number', { required: true, maxLength: 80 }),
    meter_type: stringField(body?.meter_type ?? existing?.meter_type ?? 'Grid', 'meter type', { maxLength: 50 }),
    unit_id: positiveInt(body?.unit_id ?? existing?.unit_id, 'unit id'),
    is_active: boolField(body?.is_active, existing ? !!existing.is_active : true) ? 1 : 0,
    initial_reading: numberField(body?.initial_reading ?? existing?.initial_reading ?? 0, 'initial reading', { min: 0 }),
  };
}

function assertUniqueMeterSerial(serial, excludeId = null) {
  const row = excludeId
    ? db.prepare('SELECT meter_id FROM meters WHERE meter_serial_no=? COLLATE NOCASE AND meter_id != ?').get(serial, excludeId)
    : db.prepare('SELECT meter_id FROM meters WHERE meter_serial_no=? COLLATE NOCASE').get(serial);
  if (row) fail(`Meter serial "${serial}" already exists.`, 409);
}

function createMeter(body) {
  const meter = validateMeter(body || {});
  if (!getUnit(meter.unit_id)) fail('Unit not found.', 404);
  assertUniqueMeterSerial(meter.meter_serial_no);
  const result = db.prepare(`
    INSERT INTO meters (meter_serial_no, meter_type, unit_id, is_active, initial_reading)
    VALUES (?, ?, ?, ?, ?)
  `).run(meter.meter_serial_no, meter.meter_type, meter.unit_id, meter.is_active, meter.initial_reading);
  return getMeter(Number(result.lastInsertRowid));
}

function updateMeter(id, body) {
  const meterId = positiveInt(id, 'meter id');
  const existing = getMeter(meterId);
  if (!existing) fail('Meter not found.', 404);
  const meter = validateMeter(body || {}, existing);
  if (!getUnit(meter.unit_id)) fail('Unit not found.', 404);
  assertUniqueMeterSerial(meter.meter_serial_no, meterId);
  const readingCount = Number(db.prepare('SELECT COUNT(*) AS n FROM meter_readings WHERE meter_id=?').get(meterId).n);
  if (readingCount > 0 && meter.unit_id !== existing.unit_id) fail('Cannot move a meter with readings to another unit.', 409);
  const oldUnitId = existing.unit_id;
  return transaction(() => {
    db.prepare(`
      UPDATE meters SET meter_serial_no=?, meter_type=?, unit_id=?, is_active=?, initial_reading=? WHERE meter_id=?
    `).run(meter.meter_serial_no, meter.meter_type, meter.unit_id, meter.is_active, meter.initial_reading, meterId);
    if (readingCount > 0) recalcMeterReadings(meterId);
    recalcUnitBills(oldUnitId);
    if (meter.unit_id !== oldUnitId) recalcUnitBills(meter.unit_id);
    return getMeter(meterId);
  });
}

function deleteMeter(id, force = false) {
  const meterId = positiveInt(id, 'meter id');
  const meter = getMeter(meterId);
  if (!meter) fail('Meter not found.', 404);
  const readings = Number(db.prepare('SELECT COUNT(*) AS n FROM meter_readings WHERE meter_id=?').get(meterId).n);
  if (readings > 0 && !force) fail('Cannot delete a meter with readings unless force=true. Mark it inactive instead.', 409);
  transaction(() => {
    db.prepare('DELETE FROM meters WHERE meter_id=?').run(meterId); // readings cascade
    recalcUnitBills(meter.unit_id);
  });
  return { deleted: meterId, readings_removed: readings };
}

// ---------------------------------------------------------------------------
// Reading calculation & validation
// ---------------------------------------------------------------------------

function readingMonthFromBody(body) {
  return monthField(body?.billing_month || body?.month, 'billing month');
}

function findPreviousReading(meterId, month, currentValue = null) {
  const row = db.prepare(`
    SELECT current_reading FROM meter_readings
    WHERE meter_id=? AND billing_month < ?
    ORDER BY billing_month DESC LIMIT 1
  `).get(meterId, month);
  if (row) return Number(row.current_reading) || 0;
  const meter = getMeter(meterId);
  return Number(meter?.initial_reading) || 0;
}

function validateReading(meterId, month, value, meterReset = false) {
  const meter = getMeter(meterId);
  if (!meter) fail('Meter not found.', 404);

  const prev = findPreviousReading(meterId, month);
  if (!meterReset && value < prev) {
    fail(
      `Reading for meter ${meter.meter_serial_no} (${month}) is ${value}, lower than previous reading ${prev}. ` +
      'Correct it, or mark "meter reset / replaced".'
    );
  }

  const nextRow = db.prepare(`
    SELECT current_reading, meter_reset FROM meter_readings
    WHERE meter_id=? AND billing_month > ?
    ORDER BY billing_month ASC LIMIT 1
  `).get(meterId, month);
  if (nextRow && !Number(nextRow.meter_reset) && value > Number(nextRow.current_reading)) {
    fail(
      `Reading for meter ${meter.meter_serial_no} (${month}) is ${value}, higher than next recorded reading ` +
      `${Number(nextRow.current_reading)}. Correct the earlier/later readings.`
    );
  }
}

function recalcMeterReadings(meterId) {
  const meter = getMeter(meterId);
  if (!meter) return;
  const readings = db.prepare(`
    SELECT * FROM meter_readings WHERE meter_id=? ORDER BY billing_month ASC
  `).all(meterId);

  let prev = Number(meter.initial_reading) || 0;
  const update = db.prepare('UPDATE meter_readings SET previous_reading=?, units_consumed=? WHERE reading_id=?');

  for (const r of readings) {
    const curr = Number(r.current_reading) || 0;
    const reset = !!r.meter_reset;
    // With a reset/replacement, automatic consumption can't infer old-meter
    // residue + new-meter usage. We conservatively count current reading from 0.
    const units = reset ? round2(Math.max(0, curr)) : round2(Math.max(0, curr - prev));
    update.run(round2(prev), units, r.reading_id);
    prev = curr;
  }
}

function submitReadings(body) {
  const month = readingMonthFromBody(body);
  let items = [];
  if (Array.isArray(body?.readings)) items = body.readings;
  else if (body?.meter_id !== undefined) items = [{ meter_id: body.meter_id, current_reading: body.current_reading, meter_reset: body.meter_reset }];
  else fail('Provide readings: [{ meter_id, current_reading }, ...].');

  if (items.length === 0) fail('No readings provided.');

  return transaction(() => {
    const seen = new Set();
    const parsed = items.map((item, index) => {
      const meterId = positiveInt(item?.meter_id, `readings[${index}].meter_id`);
      if (seen.has(meterId)) fail(`Duplicate reading for meter id ${meterId}.`);
      seen.add(meterId);
      const currentReading = numberField(item?.current_reading ?? item?.reading, `readings[${index}].current_reading`, { min: 0 });
      const meterReset = boolField(item?.meter_reset, false);
      const readingDate =
        dateField(item?.reading_date, `readings[${index}].reading_date`) ||
        dateField(body?.reading_date, 'reading date') ||
        monthEnd(month);
      return { meterId, currentReading, meterReset, readingDate };
    });

    for (const { meterId, currentReading, meterReset } of parsed) validateReading(meterId, month, currentReading, meterReset);

    const upsert = db.prepare(`
      INSERT INTO meter_readings (meter_id, reading_date, billing_month, current_reading, meter_reset)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(meter_id, billing_month) DO UPDATE SET
        reading_date=excluded.reading_date,
        current_reading=excluded.current_reading,
        meter_reset=excluded.meter_reset
    `);

    for (const { meterId, currentReading, meterReset, readingDate } of parsed) {
      upsert.run(meterId, readingDate, month, currentReading, meterReset ? 1 : 0);
    }

    const unitIds = new Set();
    for (const { meterId } of parsed) {
      recalcMeterReadings(meterId);
      const meter = getMeter(meterId);
      if (meter) unitIds.add(meter.unit_id);
    }
    for (const unitId of unitIds) recalcUnitBills(unitId);

    return { saved: parsed.length, month };
  });
}

function deleteReading(meterIdRaw, monthRaw) {
  const meterId = positiveInt(meterIdRaw, 'meter id');
  const month = monthField(monthRaw, 'billing month');
  const meter = getMeter(meterId);
  if (!meter) fail('Meter not found.', 404);
  return transaction(() => {
    const result = db.prepare('DELETE FROM meter_readings WHERE meter_id=? AND billing_month=?').run(meterId, month);
    if (result.changes === 0) fail('Reading not found.', 404);
    recalcMeterReadings(meterId);
    recalcUnitBills(meter.unit_id);
    return { deleted: true };
  });
}

function readingsForMonth(monthRaw, floorRaw = null) {
  const month = monthField(monthRaw, 'billing month');
  let sql = `
    SELECT m.*, u.unit_number, u.unit_name, u.floor_number, u.unit_type
    FROM meters m JOIN units u ON u.unit_id=m.unit_id
  `;
  const params = [];
  const clauses = [];
  if (floorRaw !== null && floorRaw !== '' && floorRaw !== undefined) {
    clauses.push('u.floor_number = ?');
    params.push(Number(floorRaw));
  }
  if (clauses.length) sql += ' WHERE ' + clauses.join(' AND ');
  sql += ' ORDER BY u.floor_number, u.unit_number COLLATE NOCASE, m.meter_serial_no COLLATE NOCASE';

  const meters = db.prepare(sql).all(...params);
  const existing = new Set(
    db.prepare('SELECT meter_id FROM meter_readings WHERE billing_month=?').all(month).map((r) => r.meter_id)
  );
  // Inactive meters are shown only if they have a reading this month.
  const filtered = meters.filter((m) => !!m.is_active || existing.has(m.meter_id));

  return filtered.map((m) => {
    const currRow = db.prepare(`
      SELECT current_reading, meter_reset FROM meter_readings WHERE meter_id=? AND billing_month=?
    `).get(m.meter_id, month);
    const prevReading = findPreviousReading(m.meter_id, month);
    const currReading = currRow ? Number(currRow.current_reading) : null;
    const meterReset = currRow ? !!currRow.meter_reset : false;
    let units = 0;
    if (currReading !== null) units = meterReset ? Math.max(0, currReading) : Math.max(0, currReading - prevReading);
    return {
      ...m,
      previous_reading: round2(prevReading),
      current_reading: currReading,
      units_consumed: round2(units),
      meter_reset: meterReset,
      has_reading: currReading !== null,
    };
  });
}

// ---------------------------------------------------------------------------
// Billing
// ---------------------------------------------------------------------------

function paymentStatus(amountDue, paidAmount, dueDate, today = todayISO()) {
  if (paidAmount >= amountDue && amountDue >= 0) return 'Paid';
  if (paidAmount > 0) return 'Partial';
  if (dueDate && dueDate < today) return 'Overdue';
  return 'Unpaid';
}

function isOverdue(bill, today = todayISO()) {
  return !!bill.due_date && bill.due_date < today && numOutstanding(bill) > 0;
}

function numOutstanding(bill) {
  return round2((Number(bill.amount_due) || 0) - (Number(bill.paid_amount) || 0));
}

function decorateBill(bill) {
  const outstanding = numOutstanding(bill);
  return {
    ...bill,
    shop_active: true,
    is_overdue: isOverdue(bill),
    outstanding,
    current_charges: Number(bill.total_amount) || 0,
    payment_status: paymentStatus(Number(bill.amount_due) || 0, Number(bill.paid_amount) || 0, bill.due_date),
  };
}

function recalcUnitBills(unitId) {
  const unit = getUnit(unitId);
  if (!unit) return;

  const readings = db.prepare(`
    SELECT mr.*, m.unit_id
    FROM meter_readings mr JOIN meters m ON m.meter_id=mr.meter_id
    WHERE m.unit_id=?
    ORDER BY mr.billing_month ASC
  `).all(unitId);

  const monthlyUnits = new Map();
  for (const r of readings) {
    const month = r.billing_month;
    monthlyUnits.set(month, round2((monthlyUnits.get(month) || 0) + (Number(r.units_consumed) || 0)));
  }

  const months = Array.from(monthlyUnits.keys()).sort();
  const existing = db.prepare('SELECT * FROM bills WHERE unit_id=?').all(unitId);
  const existingByMonth = new Map(existing.map((b) => [b.billing_month, b]));

  // Preserve stable bill_id / invoice numbers. Only remove bills whose readings
  // disappeared; update existing months and insert only new months.
  const currentMonths = new Set(months);
  for (const old of existing) {
    if (!currentMonths.has(old.billing_month)) db.prepare('DELETE FROM bills WHERE bill_id=?').run(old.bill_id);
  }

  const insert = db.prepare(`
    INSERT INTO bills (
      unit_id, tenant_id, billing_month, units_consumed, rate_per_unit, fixed_service_fee,
      total_amount, arrears, amount_due, due_date, payment_status, paid_amount, paid_date
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(unit_id, billing_month) DO UPDATE SET
      tenant_id=excluded.tenant_id,
      units_consumed=excluded.units_consumed,
      rate_per_unit=excluded.rate_per_unit,
      fixed_service_fee=excluded.fixed_service_fee,
      total_amount=excluded.total_amount,
      arrears=excluded.arrears,
      amount_due=excluded.amount_due,
      due_date=excluded.due_date,
      payment_status=excluded.payment_status,
      paid_amount=excluded.paid_amount,
      paid_date=excluded.paid_date
  `);

  let carried = 0;
  const rate = Number(unit.rate_per_unit) || 0;
  const fixed = Number(unit.fixed_service_fee) || 0;

  for (const month of months) {
    const units = round2(monthlyUnits.get(month) || 0);
    const currentCharges = round2(units * rate + fixed);
    const arrears = round2(carried);
    const amountDue = round2(currentCharges + arrears);
    const old = existingByMonth.get(month) || {};
    const paidAmount = Number(old.paid_amount) || 0;
    const dueDate = old.due_date || dueDateForMonth(month);
    const tenant = old.tenant_id
      ? db.prepare('SELECT tenant_id FROM tenants WHERE tenant_id=?').get(old.tenant_id)
      : findTenantForMonth(unitId, month);
    const tenantId = old.tenant_id || (tenant ? tenant.tenant_id : null);
    const status = paymentStatus(amountDue, paidAmount, dueDate);

    insert.run(
      unitId, tenantId, month, units, rate, fixed, currentCharges, arrears, amountDue,
      dueDate, status, round2(paidAmount), old.paid_date || null
    );

    carried = round2(Math.max(0, amountDue - paidAmount));
  }

  // Re-derive status for any paid/partial rows without changing amounts.
  for (const b of db.prepare('SELECT * FROM bills WHERE unit_id=?').all(unitId)) {
    const status = paymentStatus(Number(b.amount_due) || 0, Number(b.paid_amount) || 0, b.due_date);
    db.prepare('UPDATE bills SET payment_status=? WHERE bill_id=?').run(status, b.bill_id);
  }
}

const BILL_SELECT = `
  SELECT b.*,
         u.unit_number, u.unit_name, u.floor_number, u.unit_type,
         t.full_name AS tenant_name, t.phone_number AS tenant_phone, t.email AS tenant_email
  FROM bills b
  JOIN units u ON u.unit_id=b.unit_id
  LEFT JOIN tenants t ON t.tenant_id=b.tenant_id
`;

function listBills({ month, unitId } = {}) {
  let sql = BILL_SELECT;
  const params = [];
  const clauses = [];
  if (month) { clauses.push('b.billing_month=?'); params.push(monthField(month, 'billing month')); }
  if (unitId) { clauses.push('b.unit_id=?'); params.push(positiveInt(unitId, 'unit id')); }
  if (clauses.length) sql += ' WHERE ' + clauses.join(' AND ');
  sql += ' ORDER BY b.billing_month DESC, u.floor_number, u.unit_number COLLATE NOCASE';
  return db.prepare(sql).all(...params).map(decorateBill);
}

function getBill(id) {
  const row = db.prepare(BILL_SELECT + ' WHERE b.bill_id=?').get(positiveInt(id, 'bill id'));
  return row ? decorateBill(row) : null;
}

function meterDetailsForUnitMonth(unitId, month) {
  const meters = db.prepare(`
    SELECT m.*, mr.previous_reading, mr.current_reading, mr.units_consumed, mr.meter_reset, mr.reading_date
    FROM meters m
    LEFT JOIN meter_readings mr ON mr.meter_id=m.meter_id AND mr.billing_month=?
    WHERE m.unit_id=?
    ORDER BY m.meter_serial_no COLLATE NOCASE
  `).all(month, unitId);
  return meters.map((m) => ({
    meter_id: m.meter_id,
    meter_serial_no: m.meter_serial_no,
    meter_type: m.meter_type,
    previous_reading: Number(m.previous_reading) || 0,
    current_reading: Number(m.current_reading) || 0,
    units_consumed: Number(m.units_consumed) || 0,
    meter_reset: !!m.meter_reset,
    reading_date: m.reading_date,
  }));
}

function billWithInvoiceDetails(id) {
  const bill = getBill(id);
  if (!bill) return null;
  return {
    ...bill,
    meter_details: meterDetailsForUnitMonth(bill.unit_id, bill.billing_month),
    settings: getSettings(),
  };
}

function payBill(id, body = {}) {
  const billId = positiveInt(id, 'bill id');
  const bill = getBill(billId);
  if (!bill) fail('Bill not found.', 404);

  const amountDue = Number(bill.amount_due) || 0;
  const paidAmount =
    body.paid_amount === undefined || body.paid_amount === null || body.paid_amount === ''
      ? amountDue
      : numberField(body.paid_amount, 'paid amount', { min: 0 });
  if (paidAmount > amountDue + 0.001) fail(`Paid amount cannot exceed amount due (${amountDue}).`);
  const paidDate = body.paid_date ? dateField(body.paid_date, 'paid date') : todayISO();

  return transaction(() => {
    db.prepare(`
      UPDATE bills SET paid_amount=?, paid_date=?, payment_status=? WHERE bill_id=?
    `).run(
      round2(paidAmount),
      paidAmount > 0 ? paidDate : null,
      paymentStatus(amountDue, paidAmount, bill.due_date),
      billId
    );
    recalcUnitBills(bill.unit_id); // refresh arrears + status for later months
    return getBill(billId);
  });
}

function markBillUnpaid(id) {
  const billId = positiveInt(id, 'bill id');
  const bill = getBill(billId);
  if (!bill) fail('Bill not found.', 404);
  return transaction(() => {
    db.prepare(`UPDATE bills SET payment_status='Unpaid', paid_amount=0, paid_date=NULL WHERE bill_id=?`).run(billId);
    recalcUnitBills(bill.unit_id);
    return getBill(billId);
  });
}

function deleteBill(id) {
  const billId = positiveInt(id, 'bill id');
  const bill = getBill(billId);
  if (!bill) fail('Bill not found.', 404);
  return transaction(() => {
    db.prepare(`
      DELETE FROM meter_readings
      WHERE billing_month=? AND meter_id IN (SELECT meter_id FROM meters WHERE unit_id=?)
    `).run(bill.billing_month, bill.unit_id);
    recalcUnitBills(bill.unit_id); // removes this month if no readings remain and recalculates later arrears
    return { deleted: billId, unit_id: bill.unit_id, billing_month: bill.billing_month };
  });
}

function billTotals(bills) {
  const totals = {
    count: bills.length,
    total_units: 0,
    total_amount: 0,
    total_paid: 0,
    total_outstanding: 0,
    total_arrears: 0,
    overdue_amount: 0,
    paid_count: 0,
    partial_count: 0,
    unpaid_count: 0,
    overdue_count: 0,
  };
  for (const b of bills) {
    totals.total_units = round2(totals.total_units + (Number(b.units_consumed) || 0));
    totals.total_amount = round2(totals.total_amount + (Number(b.total_amount) || 0));
    totals.total_paid = round2(totals.total_paid + (Number(b.paid_amount) || 0));
    totals.total_outstanding = round2(totals.total_outstanding + (Number(b.outstanding) || 0));
    totals.total_arrears = round2(totals.total_arrears + (Number(b.arrears) || 0));
    if (b.is_overdue) totals.overdue_amount = round2(totals.overdue_amount + (Number(b.outstanding) || 0));
    if (b.payment_status === 'Paid') totals.paid_count++;
    else if (b.payment_status === 'Partial') totals.partial_count++;
    else totals.unpaid_count++;
    if (b.is_overdue) totals.overdue_count++;
  }
  return totals;
}

function monthlyReport(monthRaw) {
  const month = monthField(monthRaw, 'billing month');
  const bills = listBills({ month });
  const totals = billTotals(bills);
  const allUnits = listUnits();
  const billedUnitIds = new Set(bills.map((b) => b.unit_id));
  const unbilledUnits = allUnits.filter((u) => !billedUnitIds.has(u.unit_id));
  const meterUnitsRow = db.prepare(`
    SELECT COALESCE(SUM(mr.units_consumed),0) AS units
    FROM meter_readings mr WHERE mr.billing_month=?
  `).get(month);
  const meterUnits = round2(meterUnitsRow?.units || 0);
  const unitsBilled = totals.total_units;
  const byFloor = {};
  for (const b of bills) {
    const key = String(b.floor_number ?? 0);
    byFloor[key] = byFloor[key] || { floor_number: Number(key), total_amount: 0, total_units: 0, outstanding: 0 };
    byFloor[key].total_amount = round2(byFloor[key].total_amount + (Number(b.total_amount) || 0));
    byFloor[key].total_units = round2(byFloor[key].total_units + (Number(b.units_consumed) || 0));
    byFloor[key].outstanding = round2(byFloor[key].outstanding + (Number(b.outstanding) || 0));
  }
  return {
    month,
    total_shops: allUnits.length,
    total_units_count: allUnits.length,
    billed_shops: bills.length,
    totals,
    meter_units_consumed: meterUnits,
    units_billed_to_tenants: unitsBilled,
    unbilled_difference: round2(meterUnits - unitsBilled),
    total_billed: totals.total_amount,
    total_collected: totals.total_paid,
    total_outstanding: totals.total_outstanding,
    bills,
    unbilled_shops: unbilledUnits,
    unbilled_units: unbilledUnits,
    by_floor: Object.values(byFloor).sort((a, b) => a.floor_number - b.floor_number),
  };
}

function dashboard(monthRaw) {
  const month = monthField(monthRaw || currentMonth(), 'billing month');
  const report = monthlyReport(month);
  const occupied = Number(db.prepare("SELECT COUNT(*) AS n FROM units WHERE status='Occupied'").get().n) || 0;
  const vacant = Number(db.prepare("SELECT COUNT(*) AS n FROM units WHERE status='Vacant'").get().n) || 0;
  const floorsRow = db.prepare('SELECT COUNT(DISTINCT floor_number) AS n FROM units').get();
  const meterCount = Number(db.prepare('SELECT COUNT(*) AS n FROM meters WHERE is_active=1').get().n) || 0;
  const allOutstandingRow = db.prepare('SELECT COALESCE(SUM(amount_due - paid_amount),0) AS outstanding FROM bills').get();
  const overdueRow = db.prepare(`
    SELECT COALESCE(SUM(amount_due - paid_amount),0) AS overdue
    FROM bills WHERE due_date < ? AND amount_due - paid_amount > 0
  `).get(todayISO());
  return {
    ...report,
    occupied_units: occupied,
    vacant_units: vacant,
    floors: Number(floorsRow?.n) || 0,
    active_meters: meterCount,
    total_units: report.total_shops,
    total_billed_this_month: report.totals.total_amount,
    total_collected_this_month: report.totals.total_paid,
    outstanding_this_month: report.totals.total_outstanding,
    total_arrears_all_time: round2(allOutstandingRow?.outstanding || 0),
    overdue_amount_all_time: round2(overdueRow?.overdue || 0),
  };
}

function shopLedger(unitIdRaw) {
  const unitId = positiveInt(unitIdRaw, 'unit id');
  const unit = getUnit(unitId);
  if (!unit) fail('Unit not found.', 404);
  const bills = listBills({ unitId }).sort((a, b) => a.billing_month.localeCompare(b.billing_month));
  const readings = db.prepare(`
    SELECT mr.*, m.meter_serial_no, m.meter_type
    FROM meter_readings mr JOIN meters m ON m.meter_id=mr.meter_id
    WHERE m.unit_id=? ORDER BY mr.billing_month ASC, m.meter_serial_no COLLATE NOCASE
  `).all(unitId);
  const totals = billTotals(bills);
  const tenantHistory = listTenants(unitId);
  return { unit, shop: unit, readings, bills, totals, tenant_history: tenantHistory };
}

function availableMonths() {
  const rows = db.prepare('SELECT DISTINCT billing_month AS month FROM meter_readings ORDER BY billing_month DESC').all();
  const months = rows.map((r) => r.month);
  const cur = currentMonth();
  if (!months.includes(cur)) months.unshift(cur);
  return months;
}

// ---------------------------------------------------------------------------
// Offline Senior Electricity MIS Agent — safe tools, expert profile, audit
// ---------------------------------------------------------------------------

const AGENT_PROFILE = {
  name: 'Senior Electricity MIS Agent',
  type: 'offline-rule-based-ai-agent',
  experience_profile_years: 10,
  offline: true,
  external_ai_required: false,
  admin_only: true,
  expertise: [
    'Multi-shop electricity meter readings and monthly billing', 'kWh consumption checks', 'rate per kWh and fixed charges',
    'arrears, partial payments, overdue tracking, and recalculation', 'multiple meters and backup generators', 'tenant changes and history',
    'meter resets, corrections, unusual readings, and dispute review', 'monthly separate records', 'Dari / English building workflows',
    'Afghani (AFN / ؋) and other currency display', 'secure PDF and CSV reports', 'SQLite backup and recovery', 'role-based access',
  ],
  safeguards: [
    'No arbitrary SQL or code execution', 'No external AI or internet calls', 'Admin authentication', 'Input validation',
    'Reading order checks', 'Automatic bill recalculation', 'Explicit confirmation for permanent deletion', 'Audit log',
    'No payment overbooking', 'No invented readings or totals',
  ],
};

function agentMoney(value) { const cur = (getSettings().currency || '').trim(); return `${cur ? cur + ' ' : ''}${pdfNumber(value)}`; }
function findUnitByRef(ref) {
  const value = String(ref || '').trim(); if (!value) return null;
  if (/^\d+$/.test(value)) return getUnit(Number(value));
  return db.prepare('SELECT * FROM units WHERE unit_number=? COLLATE NOCASE').get(value) || null;
}
function findMeterByRef(ref) {
  const value = String(ref || '').trim(); if (!value) return null;
  if (/^\d+$/.test(value)) return getMeter(Number(value));
  return db.prepare('SELECT * FROM meters WHERE meter_serial_no=? COLLATE NOCASE').get(value) || null;
}
function findTenantByRef(ref) {
  const value = String(ref || '').trim(); if (!value) return null;
  if (/^\d+$/.test(value)) return getTenant(Number(value));
  return db.prepare('SELECT * FROM tenants WHERE full_name=? COLLATE NOCASE ORDER BY tenant_id DESC LIMIT 1').get(value) || null;
}
function findUnitBill(unitId, month) { return db.prepare('SELECT * FROM bills WHERE unit_id=? AND billing_month=?').get(unitId, monthField(month, 'billing month')) || null; }
function escapeRegex(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function flagString(text, name) {
  const n = escapeRegex(name);
  const patterns = [
    new RegExp(`\\b${n}\\s*=\\s*"([^"]+)"`, 'i'), new RegExp(`\\b${n}\\s*=\\s*'([^']+)'`, 'i'),
    new RegExp(`\\b${n}\\s*=\\s*([^\\s]+)`, 'i'), new RegExp(`\\b${n}\\s+"([^"]+)"`, 'i'),
    new RegExp(`\\b${n}\\s+'([^']+)'`, 'i'), new RegExp(`\\b${n}\\s+([^\\s]+)`, 'i'),
  ];
  for (const pattern of patterns) { const match = pattern.exec(text); if (match) return match[1].trim(); }
  return '';
}
function flagNumber(text, names, fallback = 0) {
  for (const name of names) { const value = flagString(text, name); if (value !== '') { const n = Number(value); if (Number.isFinite(n)) return n; } }
  return fallback;
}
function agentConfirmed(message) { return /\bCONFIRM(?:\s+DELETE)?\b/i.test(message); }
function agentConfirmation(command, reason, suggestedCommand = null) {
  const suggested = suggestedCommand || `${command.replace(/\s+CONFIRM(?:\s+DELETE)?\s*$/i, '')} CONFIRM`;
  return { ok: false, requires_confirmation: true, reply: `${reason} Nothing was deleted. Repeat this command with CONFIRM at the end if you are sure:\n\n${suggested}`, suggested_command: suggested };
}
function agentUnitSummary(u) { return { unit_id: u.unit_id, unit_number: u.unit_number, name: u.unit_name, floor: u.floor_number, type: u.unit_type, status: u.status, rate_per_kwh: u.rate_per_unit, fixed_monthly_charge: u.fixed_service_fee }; }
function agentBillSummary(b) { return { bill_id: b.bill_id, month: b.billing_month, unit: b.unit_number, shop: b.unit_name, tenant: b.tenant_name || '', units_kwh: b.units_consumed, current_charges: b.total_amount, arrears: b.arrears, amount_due: b.amount_due, paid: b.paid_amount, outstanding: b.outstanding, status: b.payment_status, due_date: b.due_date, is_overdue: b.is_overdue ?? isOverdue(b) }; }

const AGENT_HELP = `**Senior Electricity MIS Agent — offline 10-year-experience profile**

I can inspect and control the system through safe tools. I am a local rule-based AI agent, not an external generative model.

**Setup**
- \`list shops\`
- \`add shop Shop-01 name="Karachi Cafe" rate=10 fixed=50 floor=1 type=Shop\`
- \`rename shop Shop-01 Karachi Cafe\`
- \`set rate Shop-01 12\`
- \`set fixed Shop-01 50\`
- \`set tariff Shop-01 rate=10 fixed=50\`
- \`set floor Shop-01 1\`
- \`set type Shop-01 Shop\`
- \`set status Shop-01 Occupied\`
- \`list tenants\`
- \`add tenant Shop-01 name="Ali Khan" phone=123 email=ali@example.com move-in=2026-01-01\`
- \`move out Shop-01 date=2026-12-10\`
- \`list meters\`
- \`add meter Shop-01 serial=M1 type=Grid initial=1000\`
- \`set building name="Al-Hamra Plaza"\` *(use the Settings screen for address/currency)*
- \`set currency ؋\` *(AFN / افغانی / ؋ supported)*

**Monthly readings & bills**
- \`reading M1 2026-12 1100\`
- \`reading Shop-01 2026-12 1100\` *(only if the shop has one meter)*
- \`reading M1 2026-12 1100 reset\`
- \`list readings 2026-12\`
- \`list bills 2026-12\`
- \`monthly 2026-12\`
- \`report 2026-12\`
- \`dashboard 2026-12\`
- \`unit ledger Shop-01\`
- \`overdue\`
- \`unpaid\`
- \`arrears\`
- \`correct reading M1 2026-12 1095\` *(same validation + recalculation)*

**Payments**
- \`pay shop Shop-01 2026-12\`
- \`pay shop Shop-01 2026-12 amount 500\` *(500 = total paid, not an extra increment)*
- \`pay bill 123\`
- \`reset payment Shop-01 2026-12\`

**PDF, printing, exports, backup**
- \`pdf monthly 2026-12\`
- \`pdf every month\`
- \`pdf report 2026-12\`
- \`pdf shop Shop-01\`
- \`pdf bill 123\`
- \`pdf all\`
- \`pdf shops\` / \`pdf tenants\` / \`pdf meters\` / \`pdf readings\` / \`pdf bills\`
- \`pdf dashboard 2026-12\`
- \`print4 2026-12\`
- \`print monthly 2026-12\`
- \`print bill 123\`
- \`csv bills 2026-12\`
- \`backup\`

**Permanent deletion — explicit CONFIRM required**
- \`delete shop Shop-01 CONFIRM\`
- \`delete meter M1 CONFIRM\`
- \`delete tenant "Ali Khan" CONFIRM\`
- \`delete reading M1 2026-12 CONFIRM\`
- \`delete bill 123 CONFIRM\`

Deletion is irreversible. Keep an SQLite backup. Staff cannot use this agent; admin only.`;

const EXPERT_NOTES = [
  { keys: ['reading', 'previous', 'current'], answer: 'For accurate kWh, enter the meter’s total kWh reading at month-end, not consumption used. Units = current − previous. Check meter serial, unit, month, previous reading, and order. Correct earlier/later conflicts before saving; later bills recalculate.' },
  { keys: ['meter reset', 'replaced', 'reset'], answer: 'A lower reading is normally blocked. Mark reset/replaced only for a reset or new meter. The current simple reset calculation can’t infer old-meter residue + new-meter usage; verify reset-month kWh manually. Keep old meter history and add a new serial for replacement.' },
  { keys: ['arrears', 'outstanding', 'partial', 'paid'], answer: 'Amount due = current charges + earlier outstanding. Partial payments are recorded as total paid on a bill, not increments. Outstanding = amount due − paid. Payments on earlier months recalculate later arrears.' },
  { keys: ['overdue', 'due'], answer: 'Overdue means outstanding balance and due date in the past. Check due date, paid amount, partial payments, and billing month. Due dates default to 10 days after month-end.' },
  { keys: ['rate', 'tariff', 'fixed'], answer: 'Current charges = total kWh × rate per kWh + fixed monthly charge. Rates and fixed charges can differ per shop. Changing a shop rate/fixed charge recalculates its generated bills. Slab tiers, tax, penalties, and discounts aren’t included.' },
  { keys: ['generator'], answer: 'Multiple grid and backup-generator meters per shop are supported. kWh from all meters is added. A separate generator tariff isn’t currently calculated.' },
  { keys: ['tenant', 'move out', 'replace'], answer: 'Adding a replacement tenant closes the active tenant; old tenants and bills remain. Move out preserves history. Permanent tenant deletion clears links but leaves generated bills; it isn’t normal move-out.' },
  { keys: ['backup'], answer: 'Stop the server and copy electricity.db for authoritative backup. Saved PDFs in pdfs/ are snapshots. Use PDF all for readable complete backup. Stop/remove stale WAL/SHM only when restoring while server is stopped.' },
  { keys: ['dari', 'afghani', 'currency'], answer: 'Use the English / دری toggle and RTL Dari interface. Afghani can be ؋, AFN, or افغانی. Existing currency isn’t overwritten.' },
];

async function agentCommand(messageRaw, user) {
  const message = stringField(messageRaw, 'message', { required: true, maxLength: 5000 });
  const msg = message.trim(); const lower = msg.toLowerCase(); const profile = AGENT_PROFILE;
  const base = { profile, offline: true, external_ai_used: false };
  const reply = (text, extra = {}) => ({ ok: true, reply: text, ...base, ...extra });

  if (!msg) return reply(AGENT_HELP);
  if (/^(help|\?|commands|what can you do)$/i.test(msg)) return reply(AGENT_HELP);
  if (/^(profile|who are you|about|experience)$/i.test(lower)) return reply(`**${profile.name}** — an offline local command agent with a 10-year electricity-billing expert profile. No external AI model is called. Expertise: ${profile.expertise.join('; ')}.`, { profile });

  // Language + settings
  if (/^set\s+currency\s+(.+)$/i.test(msg)) { const value = /^set\s+currency\s+(.+)$/i.exec(msg)[1].trim().slice(0, 12); const settings = updateSettings({ currency: value }); return reply(`Currency set to ${settings.currency}.`, { settings }); }
  if (/^set\s+(?:building|building name)\s+(.+)$/i.test(msg)) { let value = /^set\s+(?:building|building name)\s+(.+)$/i.exec(msg)[1].trim(); value = value.replace(/^name\s*=\s*/i, '').replace(/^["']|["']$/g, ''); const settings = updateSettings({ building_name: value }); return reply(`Building name set to ${settings.building_name}.`, { settings }); }
  if (/^set\s+address\s+(.+)$/i.test(msg)) { const value = /^set\s+address\s+(.+)$/i.exec(msg)[1].trim().replace(/^["']|["']$/g, ''); const settings = updateSettings({ address: value }); return reply('Address updated.', { settings }); }

  // Unit / shop management
  if (/^(?:list|show)\s+(?:shops?|units?)$/i.test(msg)) { const data = listUnits().map(agentUnitSummary); return reply(`${data.length} shop/unit record(s).`, { data }); }
  const addShopMatch = /^add\s+(?:shop|unit)\s+(\S+)(.*)$/i.exec(msg);
  if (addShopMatch) {
    const unitNumber = addShopMatch[1]; const rest = addShopMatch[2] || '';
    const unitName = flagString(rest, 'name') || flagString(rest, 'shop') || flagString(rest, 'unit_name') || '';
    const unitType = flagString(rest, 'type') || flagString(rest, 'unit_type') || 'Shop'; const status = flagString(rest, 'status') || 'Vacant';
    const created = createUnit({
      unit_number: unitNumber, unit_name: unitName, floor_number: flagNumber(rest, ['floor', 'floor_number'], 0),
      unit_type: unitType, status: status === 'Occupied' ? 'Occupied' : 'Vacant', rate_per_unit: flagNumber(rest, ['rate', 'rate_per_kwh', 'rate_per_unit', 'tariff'], 0),
      fixed_service_fee: flagNumber(rest, ['fixed', 'fixed_charge', 'fixed_service_fee', 'fee'], 0),
    });
    return reply(`Added shop/unit **${created.unit_number}**. Rate ${agentMoney(created.rate_per_unit)}/kWh + ${agentMoney(created.fixed_service_fee)} fixed.`, { data: agentUnitSummary(created) });
  }
  const renameMatch = /^rename\s+(?:shop|unit)\s+(\S+)\s+(.+)$/i.exec(msg);
  if (renameMatch) { const u=findUnitByRef(renameMatch[1]); if(!u) fail(`Unit ${renameMatch[1]} not found.`,404); const updated=updateUnit(u.unit_id,{...u,unit_name:renameMatch[2].replace(/^["']|["']$/g,'').trim()}); return reply(`Unit name updated to ${updated.unit_name}.`,{data:agentUnitSummary(updated)}); }
  const setUnitNumMatch = /^set\s+(rate|fixed|floor|type|status)\s+(\S+)\s+(.+)$/i.exec(msg);
  if (setUnitNumMatch) {
    const operation=setUnitNumMatch[1].toLowerCase(); const unit=findUnitByRef(setUnitNumMatch[2]); if(!unit) fail(`Unit ${setUnitNumMatch[2]} not found.`,404); const value=setUnitNumMatch[3].trim(); let updated;
    if(operation==='rate') updated=updateUnit(unit.unit_id,{...unit,rate_per_unit:numberField(value,'rate per kWh',{min:0})});
    else if(operation==='fixed') updated=updateUnit(unit.unit_id,{...unit,fixed_service_fee:numberField(value,'fixed charge',{min:0})});
    else if(operation==='floor') updated=updateUnit(unit.unit_id,{...unit,floor_number:integerField(value,'floor number',{min:-10})});
    else if(operation==='type') updated=updateUnit(unit.unit_id,{...unit,unit_type:value.replace(/^["']|["']$/g,'')});
    else updated=updateUnit(unit.unit_id,{...unit,status:value.toLowerCase()==='occupied'?'Occupied':'Vacant'});
    return reply(`${operation} updated for ${updated.unit_number}. Bills recalculated.`,{data:agentUnitSummary(updated)});
  }
  const tariffMatch = /^set\s+tariff\s+(\S+)(.*)$/i.exec(msg);
  if (tariffMatch) { const unit=findUnitByRef(tariffMatch[1]);if(!unit)fail(`Unit ${tariffMatch[1]} not found.`,404);const rest=tariffMatch[2]||'';const updated=updateUnit(unit.unit_id,{...unit,rate_per_unit:flagNumber(rest,['rate','rate_per_kwh','rate_per_unit'],unit.rate_per_unit),fixed_service_fee:flagNumber(rest,['fixed','fixed_charge','fixed_service_fee'],unit.fixed_service_fee)});return reply(`Tariff updated for ${updated.unit_number}: ${agentMoney(updated.rate_per_unit)}/kWh + ${agentMoney(updated.fixed_service_fee)} fixed.`,{data:agentUnitSummary(updated)}); }

  // Tenants
  if (/^(?:list|show)\s+tenants?$/i.test(msg)) { const data=listTenants(); return reply(`${data.length} tenant history record(s).`,{data}); }
  const addTenantMatch=/^add\s+tenant\s+(\S+)(.*)$/i.exec(msg);
  if(addTenantMatch){const unit=findUnitByRef(addTenantMatch[1]);if(!unit)fail(`Unit ${addTenantMatch[1]} not found.`,404);const rest=addTenantMatch[2]||'';const fullName=flagString(rest,'name')||flagString(rest,'full_name')||rest.replace(/\b(?:phone|email|move-in|move-out|move_in|move_out)\s+\S+/ig,'').trim();if(!fullName)fail('Tenant name is required.');const tenant=createTenant({unit_id:unit.unit_id,full_name:fullName,phone_number:flagString(rest,'phone')||flagString(rest,'phone_number'),email:flagString(rest,'email'),move_in_date:flagString(rest,'move-in')||flagString(rest,'move_in')||flagString(rest,'move_in_date')||null,move_out_date:flagString(rest,'move-out')||flagString(rest,'move_out')||flagString(rest,'move_out_date')||null});return reply(`Tenant **${tenant.full_name}** added to ${unit.unit_number}. Old tenant history is preserved.`,{data:tenant});}
  const moveOutMatch=/^move\s+out\s+(\S+)(?:\s+date(?:=|\s+)(\d{4}-\d{2}-\d{2}))?(?:\s+on\s+(\d{4}-\d{2}-\d{2}))?$/i.exec(msg);
  if(moveOutMatch){const unit=findUnitByRef(moveOutMatch[1]);if(!unit)fail(`Unit ${moveOutMatch[1]} not found.`,404);const active=activeTenantForUnit(unit.unit_id);if(!active)fail('No currently active tenant.',404);const moved=moveOutTenant(active.tenant_id,{move_out_date:moveOutMatch[2]||moveOutMatch[3]||todayISO()});return reply(`Tenant ${moved.full_name} moved out ${moved.move_out_date}.`,{data:moved});}

  // Meters
  if(/^(?:list|show)\s+meters?$/i.test(msg)){const data=listMeters();return reply(`${data.length} meter record(s).`,{data});}
  const addMeterMatch=/^add\s+meter\s+(\S+)(.*)$/i.exec(msg);
  if(addMeterMatch){const unit=findUnitByRef(addMeterMatch[1]);if(!unit)fail(`Unit ${addMeterMatch[1]} not found.`,404);const rest=addMeterMatch[2]||'';const serial=flagString(rest,'serial')||flagString(rest,'serial_no')||flagString(rest,'meter_serial_no')||flagString(rest,'meter');if(!serial)fail('Meter serial number is required.');const meter=createMeter({unit_id:unit.unit_id,meter_serial_no:serial,meter_type:flagString(rest,'type')||flagString(rest,'meter_type')||'Grid',initial_reading:flagNumber(rest,['initial','initial_reading','opening','opening_reading'],0),is_active:!/\binactive\b/i.test(rest)});return reply(`Meter **${meter.meter_serial_no}** added to ${unit.unit_number}.`,{data:meter});}

  // Monthly readings
  const readingMatch=/^(?:add\s+reading|reading|enter\s+reading|correct\s+reading)\s+(?:meter\s+)?(\S+)\s+(\d{4}-\d{2})\s+([-+]?\d+(?:\.\d+)?)(\s+reset)?$/i.exec(msg);
  if(readingMatch){
    const token=readingMatch[1];const month=monthField(readingMatch[2],'billing month');const currentReading=numberField(readingMatch[3],'current reading',{min:0});let meter=findMeterByRef(token);let unit=null;
    if(!meter){unit=findUnitByRef(token);if(unit){const shopMeters=db.prepare('SELECT * FROM meters WHERE unit_id=? AND is_active=1 ORDER BY meter_id').all(unit.unit_id);if(shopMeters.length===1)meter=shopMeters[0];else if(shopMeters.length===0)fail(`No active meter for ${unit.unit_number}.`);else fail(`Shop has multiple meters. Choose serial: ${shopMeters.map((m)=>m.meter_serial_no).join(', ')}.`);}}
    if(!meter)fail(`Meter or shop ${token} not found.`,404);const result=submitReadings({month,readings:[{meter_id:meter.meter_id,current_reading:currentReading,meter_reset:!!readingMatch[4]||/\breset\b/i.test(msg.replace(readingMatch[0],''))}]});return reply(`Saved reading for ${meter.meter_serial_no} in ${month}. Bills recalculated.`,{data:result});
  }
  const listReadingsMatch=/^(?:list|show)\s+readings?(?:\s+(\d{4}-\d{2}))?$/i.exec(msg);if(listReadingsMatch){const month=listReadingsMatch[1]||currentMonth();const data=readingsForMonth(month);return reply(`${data.filter((m)=>m.has_reading).length} reading(s) recorded in ${month}; ${data.length} meter(s) listed.`,{data});}

  // Billing inspection
  const monthlyMatch=/^(?:monthly|monthly records|monthly separate records)(?:\s+(\d{4}-\d{2}))?$/i.exec(msg);if(monthlyMatch){const month=monthlyMatch[1]||currentMonth();const data=monthlyReport(month);return reply(`**${monthTitle(month)} — separate monthly record**\n\n${data.bills.length} shop bill(s); ${data.totals.total_units} kWh; billed ${agentMoney(data.totals.total_amount)}; paid ${agentMoney(data.totals.total_paid)}; outstanding ${agentMoney(data.totals.total_outstanding)}.`,{data});}
  const listBillsMatch=/^(?:list|show)\s+bills?(?:\s+(\d{4}-\d{2}))?$/i.exec(msg);if(listBillsMatch){const month=listBillsMatch[1];const data=listBills(month?{month}:{});return reply(`${data.length} bill(s).`,{data:data.map(agentBillSummary)});}
  const reportMatch=/^(?:report|monthly\s+report)(?:\s+(\d{4}-\d{2}))?$/i.exec(msg);if(reportMatch){const month=reportMatch[1]||currentMonth();const data=monthlyReport(month);return reply(`Monthly report for ${monthTitle(month)}.`,{data});}
  const dashboardMatch=/^dashboard(?:\s+(\d{4}-\d{2}))?$/i.exec(msg);if(dashboardMatch){const month=dashboardMatch[1]||currentMonth();const data=dashboard(month);return reply(`Dashboard for ${monthTitle(month)}: ${data.total_units} units, ${data.occupied_units} occupied, ${data.vacant_units} vacant, ${data.active_meters} active meters; billed ${agentMoney(data.total_billed_this_month)}; collected ${agentMoney(data.total_collected_this_month)}; outstanding ${agentMoney(data.total_outstanding_this_month)}; arrears ${agentMoney(data.total_arrears_all_time)}.`,{data});}
  const unitLedgerMatch=/^(?:unit|shop|shop\s+ledger|unit\s+ledger|ledger)\s+(?:ledger\s+)?(\S+)$/i.exec(msg);if(unitLedgerMatch&&!/^list/.test(lower)){const unit=findUnitByRef(unitLedgerMatch[1]);if(!unit)fail(`Unit ${unitLedgerMatch[1]} not found.`,404);const data=shopLedger(unit.unit_id);return reply(`Ledger for ${unit.unit_number}: ${data.totals.count} bill(s), outstanding ${agentMoney(data.totals.total_outstanding)}.`,{data});}
  if(/^(?:overdue|show\s+overdue|list\s+overdue)$/i.test(msg)){const data=listBills().filter((b)=>b.is_overdue).map(agentBillSummary);const total=round2(data.reduce((a,b)=>a+numOutstanding(b),0));return reply(`${data.length} overdue bill(s); overdue outstanding ${agentMoney(total)}.`,{data});}
  if(/^(?:unpaid|show\s+unpaid|list\s+unpaid)$/i.test(msg)){const data=listBills().filter((b)=>b.payment_status!=='Paid').map(agentBillSummary);return reply(`${data.length} unpaid/partial/overdue bill(s).`,{data});}
  if(/^(?:arrears|show\s+arrears|list\s+arrears)$/i.test(msg)){const data=listBills().filter((b)=>numOutstanding(b)>0).map(agentBillSummary);return reply(`${data.length} bill(s) with outstanding; total ${agentMoney(round2(data.reduce((a,b)=>a+numOutstanding(b),0)))}.`,{data});}

  // Payments
  const payBillMatch=/^pay\s+bill\s+(\d+)(?:\s+amount\s+([\d.]+))?(?:\s+date\s+(\d{4}-\d{2}-\d{2}))?$/i.exec(msg);
  if(payBillMatch){const paidAmount=payBillMatch[2]===undefined?undefined:numberField(payBillMatch[2],'paid amount',{min:0});const result=payBill(Number(payBillMatch[1]),{...(paidAmount===undefined?{}:{paid_amount:paidAmount}),...(payBillMatch[3]?{paid_date:payBillMatch[3]}:{})});return reply(`Payment recorded for bill ${result.bill_id}; paid ${agentMoney(result.paid_amount)}; outstanding ${agentMoney(result.outstanding)}; arrears recalculated.`,{data:agentBillSummary(result)});}
  const payShopMatch=/^pay(?:\s+(?:shop|unit))?\s+(\S+)(?:\s+(\d{4}-\d{2}))?(?:\s+(?:amount|paid)\s+([\d.]+))?$/i.exec(msg);
  if(payShopMatch){const unit=findUnitByRef(payShopMatch[1]);if(!unit)fail(`Unit ${payShopMatch[1]} not found.`,404);const month=payShopMatch[2]||currentMonth();const bill=findUnitBill(unit.unit_id,month);if(!bill)fail(`No bill for ${unit.unit_number} in ${month}.`,404);const paidAmount=payShopMatch[3]===undefined?undefined:numberField(payShopMatch[3],'paid amount',{min:0});const result=payBill(bill.bill_id,paidAmount===undefined?{}:{paid_amount:paidAmount});return reply(`Payment recorded for ${unit.unit_number} ${month}; paid ${agentMoney(result.paid_amount)}; outstanding ${agentMoney(result.outstanding)}.`,{data:agentBillSummary(result)});}
  const resetPaymentMatch=/^reset\s+payment\s+(?:(?:shop|unit)\s+)?(\S+)(?:\s+(\d{4}-\d{2}))?$/i.exec(msg);if(resetPaymentMatch){const unit=findUnitByRef(resetPaymentMatch[1]);if(!unit)fail(`Unit ${resetPaymentMatch[1]} not found.`,404);const month=resetPaymentMatch[2]||currentMonth();const bill=findUnitBill(unit.unit_id,month);if(!bill)fail(`No bill for ${unit.unit_number} in ${month}.`,404);const result=markBillUnpaid(bill.bill_id);return reply(`Payment reset for ${unit.unit_number} ${month}.`,{data:agentBillSummary(result)});}

  // PDFs + printing + exports + backup
  if(/^pdf\s+(?:every\s+month|all\s+months|monthly\s+separate)$/i.test(msg)){const saved=await saveGeneratedPdf('monthly-all-months','Monthly Separate Records',renderMonthlyPdf(),{landscape:true});return reply(`Saved **${saved.file_name}** with independent sections for every recorded month.`,{pdf:saved,download_url:`/api/pdfs/${encodeURIComponent(saved.file_name)}`});}
  const pdfMonthlyMatch=/^pdf\s+monthly\s+(\d{4}-\d{2})$/i.exec(msg);if(pdfMonthlyMatch){const month=monthField(pdfMonthlyMatch[1]);const saved=await saveGeneratedPdf(`monthly-${month}`,`Monthly ${month}`,renderMonthlyPdf(month),{landscape:true});return reply(`Saved monthly PDF **${saved.file_name}**.`,{pdf:saved,download_url:`/api/pdfs/${encodeURIComponent(saved.file_name)}`});}
  const pdfReportMatch=/^pdf\s+report\s+(\d{4}-\d{2})$/i.exec(msg);if(pdfReportMatch){const month=monthField(pdfReportMatch[1]);const saved=await saveGeneratedPdf(`monthly-report-${month}`,`Monthly Summary ${month}`,renderMonthlyReportPdf(month),{landscape:true});return reply(`Saved monthly summary **${saved.file_name}**.`,{pdf:saved,download_url:`/api/pdfs/${encodeURIComponent(saved.file_name)}`});}
  const pdfUnitMatch=/^pdf\s+(?:shop|unit)\s+(\S+)$/i.exec(msg);if(pdfUnitMatch){const unit=findUnitByRef(pdfUnitMatch[1]);if(!unit)fail(`Unit ${pdfUnitMatch[1]} not found.`,404);const saved=await saveGeneratedPdf(`unit-ledger-${unit.unit_id}`,`Unit Ledger ${unit.unit_number}`,renderUnitLedgerPdf(unit.unit_id));return reply(`Saved unit ledger **${saved.file_name}**.`,{pdf:saved,download_url:`/api/pdfs/${encodeURIComponent(saved.file_name)}`});}
  const pdfBillMatch=/^pdf\s+bill\s+(\d+)$/i.exec(msg);if(pdfBillMatch){const id=Number(pdfBillMatch[1]);const bill=getBill(id);if(!bill)fail('Bill not found.',404);const saved=await saveGeneratedPdf(`bill-${id}`,`Bill ${id}`,renderBillPdfHTML(id));return reply(`Saved invoice **${saved.file_name}**.`,{pdf:saved,download_url:`/api/pdfs/${encodeURIComponent(saved.file_name)}`});}
  if(/^pdf\s+(?:all|complete|complete\s+backup)$/i.test(msg)){const saved=await saveGeneratedPdf('complete-records-reports','Complete Building Records & Reports',renderCompletePdf(),{landscape:true});return reply(`Saved complete PDF backup **${saved.file_name}**.`,{pdf:saved,download_url:`/api/pdfs/${encodeURIComponent(saved.file_name)}`});}
  const pdfSimpleMatch=/^pdf\s+(units|shops|tenants|meters|readings|bills|dashboard)(?:\s+(\d{4}-\d{2}))?$/i.exec(msg);if(pdfSimpleMatch){const what=pdfSimpleMatch[1].toLowerCase();let html;let title;let landscape=true;if(what==='units'||what==='shops'){html=renderUnitsPdf();title='All Units';}else if(what==='tenants'){html=renderTenantsPdf();title='Tenant History';}else if(what==='meters'){html=renderMetersPdf();title='Meter Registry';}else if(what==='readings'){html=renderReadingsPdf();title='All Readings';}else if(what==='bills'){html=renderBillsPdf();title='All Bills';}else{html=renderDashboardPdf(pdfSimpleMatch[2]||currentMonth());title='Dashboard';}const saved=await saveGeneratedPdf(what,title,html,{landscape});return reply(`Saved **${saved.file_name}**.`,{pdf:saved,download_url:`/api/pdfs/${encodeURIComponent(saved.file_name)}`});}

  const print4Match=/^print\s*4(?:\s+per\s+page)?(?:\s+(\d{4}-\d{2}))?$/i.exec(msg);if(print4Match){const month=print4Match[1]||currentMonth();return reply(`Opening print 4 per page for ${month}.`,{client_action:'print4',month});}
  const printMonthlyMatch=/^print\s+monthly\s+(\d{4}-\d{2})$/i.exec(msg);if(printMonthlyMatch){const month=monthField(printMonthlyMatch[1]);return reply(`Opening printed records for ${month}.`,{client_action:'printMonth',month});}
  const printBillMatch=/^print\s+bill\s+(\d+)$/i.exec(msg);if(printBillMatch){return reply(`Opening bill ${printBillMatch[1]}.`,{client_action:'printBill',bill_id:Number(printBillMatch[1])});}
  const csvMatch=/^csv\s+(bills|shops|units|tenants|meters|readings)(?:\s+(\d{4}-\d{2}))?$/i.exec(msg);if(csvMatch){const what=csvMatch[1]==='units'?'shops':csvMatch[1];let href=`/api/export/${what}.csv`;if(what==='bills'&&csvMatch[2])href+=`?month=${csvMatch[2]}`;if(what==='shops')href='/api/export/units.csv';return reply(`CSV export ready.`,{download_url:href});}
  if(/^backup$/i.test(msg)){const saved=await saveGeneratedPdf('complete-records-reports','Complete Building Records & Reports',renderCompletePdf(),{landscape:true});return reply(`Created readable complete PDF. **Authoritative backup:** stop server and copy electricity.db${saved?`; readable PDF saved as ${saved.file_name}`:''}.`,{pdf:saved,download_url:`/api/pdfs/${encodeURIComponent(saved.file_name)}`,database_path:DB_PATH});}

  // Confirmation-protected permanent deletion
  if(/^delete\s+(?:shop|unit)\s+\S+/i.test(msg)||/^delete\s+meter\s+\S+/i.test(msg)||/^delete\s+tenant\s+/i.test(msg)||/^delete\s+reading\s+\S+\s+\d{4}-\d{2}/i.test(msg)||/^delete\s+bill\s+\d+/i.test(msg)){
    const confirmed=agentConfirmed(msg);
    if(/^delete\s+(?:shop|unit)\s+\S+/i.test(msg)){const unit=findUnitByRef(/^delete\s+(?:shop|unit)\s+(\S+)/i.exec(msg)[1]);if(!unit)fail(`Unit ${/^delete\s+(?:shop|unit)\s+(\S+)/i.exec(msg)[1]} not found.`,404);if(!confirmed)return {...base,...agentConfirmation(msg,'Permanent unit deletion removes meters, tenants, readings, payments, and bills.'),ok:false};const result=deleteUnit(unit.unit_id,true);return reply(`Permanently deleted unit ${unit.unit_number}.`,{data:result});}
    if(/^delete\s+meter\s+\S+/i.test(msg)){const meter=findMeterByRef(/^delete\s+meter\s+(\S+)/i.exec(msg)[1]);if(!meter)fail('Meter not found.',404);if(!confirmed)return{...base,...agentConfirmation(msg,'Permanent meter deletion removes readings and recalculates bills.'),ok:false};const result=deleteMeter(meter.meter_id,true);return reply(`Permanently deleted meter ${meter.meter_serial_no}.`,{data:result});}
    if(/^delete\s+tenant\s+/i.test(msg)){const ref=/^delete\s+tenant\s+(?:"([^"]+)"|'([^']+)'|(\S+))/i.exec(msg);const token=ref?.[1]||ref?.[2]||ref?.[3]||'';const tenant=findTenantByRef(token);if(!tenant)fail(`Tenant ${token} not found.`,404);if(!confirmed)return{...base,...agentConfirmation(msg,'Permanent tenant deletion clears tenant links; generated bills remain.'),ok:false};const result=deleteTenant(tenant.tenant_id);return reply(`Permanently deleted tenant ${tenant.full_name}.`,{data:result});}
    if(/^delete\s+reading\s+\S+\s+\d{4}-\d{2}/i.test(msg)){const match=/^delete\s+reading\s+(\S+)\s+(\d{4}-\d{2})/i.exec(msg);const meter=findMeterByRef(match[1]);if(!meter)fail('Meter not found.',404);if(!confirmed)return{...base,...agentConfirmation(msg,'Permanent reading deletion removes this reading and recalculates bills.'),ok:false};const result=deleteReading(meter.meter_id,match[2]);return reply(`Deleted reading for ${meter.meter_serial_no} ${match[2]}.`,{data:result});}
    if(/^delete\s+bill\s+\d+/i.test(msg)){const id=Number(/^delete\s+bill\s+(\d+)/i.exec(msg)[1]);if(!getBill(id))fail('Bill not found.',404);if(!confirmed)return{...base,...agentConfirmation(msg,'Permanent bill deletion removes readings for that unit + month and recalculates arrears.'),ok:false};const result=deleteBill(id);return reply(`Permanently deleted generated bill ${id}.`,{data:result});}
  }

  // Senior practical expert guidance for unrecognized questions
  const note=EXPERT_NOTES.find((n)=>n.keys.some((key)=>lower.includes(key)));
  if(note){return reply(`**Senior checklist**\n\n${note.answer}\n\nNo data was changed. Type \`help\` for executable commands.`,{changed:false});}
  return {ok:false,reply:`I couldn’t safely match that instruction, and **no data was changed**.\n\n${AGENT_HELP}`,changed:false,...base};
}

function listAgentAudit(limit=100){return db.prepare('SELECT * FROM agent_audit ORDER BY audit_id DESC LIMIT ?').all(Math.max(1,Math.min(500,Number(limit)||100)));}
function logAgentAudit(user,command,result,success){const response=String(result?.reply||result?.error||'').slice(0,4000);db.prepare('INSERT INTO agent_audit(user_id,username,command,response,success) VALUES(?,?,?,?,?)').run(user?.user_id||null,user?.username||'',String(command||'').slice(0,5000),response,success?1:0);}

// ---------------------------------------------------------------------------
// Saved PDF reports — local rendering, protected storage & retrieval
// ---------------------------------------------------------------------------

function htmlEsc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

function pdfNumber(value, digits = 2) { return (Number(value) || 0).toFixed(digits); }
function pdfMoney(value) { const cur = (getSettings().currency || '').trim(); return `${cur ? cur + ' ' : ''}${pdfNumber(value)}`; }
function safeSlug(value) { return String(value || 'report').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'report'; }

function monthTitle(month) {
  const [year, mon] = String(month).split('-').map(Number);
  if (!year || !mon) return String(month || '');
  return new Date(Date.UTC(year, mon - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function pdfTable(headers, rows, { empty = 'No records.' } = {}) {
  if (!rows.length) return `<p class="empty">${htmlEsc(empty)}</p>`;
  return `<table><thead><tr>${headers.map((h) => `<th${h.num ? ' class="num"' : ''}>${htmlEsc(h.label ?? h)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td${cell?.num ? ' class="num"' : ''}>${cell?.html ? cell.html : htmlEsc(cell?.text ?? cell ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function pdfDocument(title, body, { landscape = false } = {}) {
  const settings = getSettings(); const generated = new Date().toLocaleString('en-US');
  return `<!doctype html><html lang="en" dir="ltr"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;"><title>${htmlEsc(title)}</title><style>
    @page { size:A4 ${landscape ? 'landscape' : 'portrait'}; margin:11mm; }
    * { box-sizing:border-box; } body { font-family:"Segoe UI","Vazirmatn","Tahoma",Arial,sans-serif; color:#12221c; margin:0; font-size:10.5px; }
    header.report-head { border-bottom:3px solid #d9a441; padding-bottom:10px; margin-bottom:16px; } h1 { color:#0b2b23; font-size:23px; margin:0 0 4px; } h2 { color:#0f766e; font-size:17px; margin:14px 0 8px; } h3 { color:#115e59; font-size:14px; margin:12px 0 6px; } p { margin:4px 0; } .muted { color:#5e7269; } .num { text-align:right; font-variant-numeric:tabular-nums; } .right { text-align:right; }
    table { width:100%; border-collapse:collapse; margin:7px 0 12px; } th { background:#e7f3ef; color:#0b2b23; text-align:left; } th,td { border:1px solid #cad8d2; padding:4px 5px; vertical-align:top; overflow-wrap:anywhere; } tfoot { font-weight:bold; background:#f3f7f5; } .empty { color:#66788a; font-style:italic; padding:8px; }
    .stats { display:grid; grid-template-columns:repeat(4,1fr); gap:6px; margin:8px 0; } .stat { border:1px solid #dbe5df; border-radius:6px; padding:7px; } .stat strong { display:block; font-size:13px; } .stat span { color:#5e7269; }
    .page-break { break-before:page; page-break-before:always; } .page-break:first-child { break-before:auto; page-break-before:auto; } .avoid-break { break-inside:avoid; page-break-inside:avoid; } .section { margin-bottom:14px; }
    .monthly-record { border-top:2px solid #0f766e; margin-top:12px; padding-top:10px; } .month-head { display:flex; justify-content:space-between; gap:12px; align-items:end; } .month-head h2 { margin:0; }
    .footer-note { margin-top:18px; color:#66788a; border-top:1px solid #dbe5df; padding-top:7px; }
  </style></head><body><header class="report-head"><h1>${htmlEsc(title)}</h1><p><strong>${htmlEsc(settings.building_name || 'Building')}</strong>${settings.address ? ` · ${htmlEsc(settings.address)}` : ''}</p><p class="muted">Generated locally ${htmlEsc(generated)} · Offline record</p></header>${body}<p class="footer-note">Electricity Billing MIS · Confidential building records · ${htmlEsc(generated)}</p></body></html>`;
}

function renderBillPdfHTML(id) {
  const bill = billWithInvoiceDetails(id); if (!bill) fail('Bill not found.', 404);
  const meterRows = (bill.meter_details || []).map((m) => [
    m.meter_serial_no || '', m.meter_type || '', { text: pdfNumber(m.previous_reading), num: true }, { text: pdfNumber(m.current_reading), num: true }, { text: pdfNumber(m.units_consumed), num: true },
  ]);
  const body = `
    <section class="section avoid-break"><h2>Bill ${htmlEsc(invoiceNumber(bill))}</h2>
    <p><strong>Unit:</strong> ${htmlEsc(bill.unit_number)} ${htmlEsc(bill.unit_name)} · <strong>Floor:</strong> ${htmlEsc(bill.floor_number)} · <strong>Type:</strong> ${htmlEsc(bill.unit_type)}</p>
    <p><strong>Tenant:</strong> ${htmlEsc(bill.tenant_name)}${bill.tenant_phone ? ` · <strong>Phone:</strong> ${htmlEsc(bill.tenant_phone)}` : ''}${bill.tenant_email ? ` · <strong>Email:</strong> ${htmlEsc(bill.tenant_email)}` : ''}</p>
    <p><strong>Billing month:</strong> ${htmlEsc(monthTitle(bill.billing_month))} (${htmlEsc(bill.billing_month)}) · <strong>Due date:</strong> ${htmlEsc(bill.due_date || '—')} · <strong>Status:</strong> ${htmlEsc(bill.payment_status)}</p></section>
    ${meterRows.length ? `<h3>Meter readings</h3>${pdfTable(['Meter', 'Type', { label: 'Previous', num: true }, { label: 'Current', num: true }, { label: 'Units kWh', num: true }], meterRows)}` : ''}
    <h3>Charges</h3><table><tbody>
      <tr><td>Units consumed</td><td class="num">${pdfNumber(bill.units_consumed)} kWh</td></tr>
      <tr><td>Rate per kWh</td><td class="num">${htmlEsc(pdfMoney(bill.rate_per_unit))}</td></tr>
      <tr><td>Fixed service fee</td><td class="num">${htmlEsc(pdfMoney(bill.fixed_service_fee))}</td></tr>
      <tr><td>Current charges</td><td class="num">${htmlEsc(pdfMoney(bill.total_amount))}</td></tr>
      <tr><td>Previous arrears</td><td class="num">${htmlEsc(pdfMoney(bill.arrears))}</td></tr>
      <tr><td><strong>Total amount due</strong></td><td class="num"><strong>${htmlEsc(pdfMoney(bill.amount_due))}</strong></td></tr>
      <tr><td>Paid</td><td class="num">${htmlEsc(pdfMoney(bill.paid_amount))}</td></tr>
      <tr><td><strong>Outstanding</strong></td><td class="num"><strong>${htmlEsc(pdfMoney(bill.outstanding))}</strong></td></tr>
    </tbody></table>${bill.paid_date ? `<p><strong>Paid date:</strong> ${htmlEsc(bill.paid_date)}</p>` : ''}`;
  return pdfDocument(`Electricity Bill ${invoiceNumber(bill)}`, body);
}

function invoiceNumber(bill) { return 'EB-' + String(bill.bill_id ?? bill.id ?? 0).padStart(5, '0'); }

function renderMonthlySection(month, { pageBreak = true } = {}) {
  const report = monthlyReport(month); const t = report.totals; const bills = report.bills.slice().sort((a, b) => String(a.unit_number).localeCompare(String(b.unit_number)));
  const rows = bills.map((b) => [
    b.unit_number, b.unit_name || '', b.tenant_name || '', { text: pdfNumber(b.units_consumed), num: true },
    { text: pdfMoney(b.total_amount), num: true }, { text: pdfMoney(b.arrears), num: true }, { text: pdfMoney(b.amount_due), num: true },
    { text: pdfMoney(b.paid_amount), num: true }, { text: pdfMoney(b.outstanding), num: true }, b.payment_status,
  ]);
  const totalsRow = bills.length ? `<tfoot><tr><td colspan="3">Monthly total</td><td class="num">${pdfNumber(t.total_units)}</td><td class="num">${htmlEsc(pdfMoney(t.total_amount))}</td><td class="num">${htmlEsc(pdfMoney(t.total_arrears))}</td><td class="num">${htmlEsc(pdfMoney(round2(t.total_amount + t.total_arrears)))}</td><td class="num">${htmlEsc(pdfMoney(t.total_paid))}</td><td class="num">${htmlEsc(pdfMoney(t.total_outstanding))}</td><td></td></tr></tfoot>` : '';
  // pdfTable cannot append tfoot; render a standalone independently-totalled table for clarity.
  let table = '<p class="empty">No bills generated this month.</p>';
  if (bills.length) {
    const headers = ['Shop / unit', 'Name', 'Tenant', 'Units', 'Current', 'Arrears', 'Amount due', 'Paid', 'Outstanding', 'Status'];
    table = `<table><thead><tr>${headers.map((h, i) => `<th${i >= 3 && i <= 8 ? ' class="num"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell, i) => `<td${cell?.num || (i >= 3 && i <= 8) ? ' class="num"' : ''}>${cell?.html ? cell.html : htmlEsc(cell?.text ?? cell ?? '')}</td>`).join('')}</tr>`).join('')}</tbody>${totalsRow}</table>`;
  }
  const unbilled = report.unbilled_shops.length ? `<p class="muted"><strong>Unbilled units:</strong> ${report.unbilled_shops.map((u) => htmlEsc(u.unit_number)).join(', ')}</p>` : '';
  return `<section class="monthly-record${pageBreak ? ' page-break' : ''}"><div class="month-head"><h2>${htmlEsc(monthTitle(month))}</h2><span class="muted">${htmlEsc(month)} · ${bills.length} shop(s)</span></div>
    <div class="stats"><div class="stat"><strong>${htmlEsc(pdfMoney(t.total_amount))}</strong><span>Current charges</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(t.total_arrears))}</strong><span>Arrears</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(t.total_paid))}</strong><span>Paid</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(t.total_outstanding))}</strong><span>Outstanding</span></div></div>${table}${unbilled}</section>`;
}

function recordedMonths() {
  const readingMonths = db.prepare('SELECT DISTINCT billing_month AS month FROM meter_readings').all().map((r) => r.month);
  const billMonths = db.prepare('SELECT DISTINCT billing_month AS month FROM bills').all().map((r) => r.month);
  return Array.from(new Set([...readingMonths, ...billMonths].filter(Boolean))).sort();
}

function renderMonthlyPdf(monthRaw = null) {
  const months = monthRaw ? [monthField(monthRaw, 'billing month')] : recordedMonths();
  const body = months.length ? months.map((m, i) => renderMonthlySection(m, { pageBreak: i > 0 })).join('') : '<p class="empty">No monthly records.</p>';
  return pdfDocument(monthRaw ? `Monthly Separate Records — ${monthTitle(months[0])}` : 'Monthly Separate Records — Every Month', body, { landscape: true });
}

function renderMonthlyReportPdf(monthRaw) {
  const month = monthField(monthRaw, 'billing month'); const report = monthlyReport(month); const t = report.totals;
  const body = `<div class="stats"><div class="stat"><strong>${report.total_shops}</strong><span>Units</span></div><div class="stat"><strong>${report.billed_shops}</strong><span>Bills</span></div><div class="stat"><strong>${pdfNumber(report.meter_units_consumed)}</strong><span>kWh read</span></div><div class="stat"><strong>${pdfNumber(report.units_billed_to_tenants)}</strong><span>kWh billed</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(t.total_amount))}</strong><span>Current charges</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(t.total_paid))}</strong><span>Collected</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(t.total_outstanding))}</strong><span>Outstanding</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(t.overdue_amount))}</strong><span>Overdue</span></div></div>${renderMonthlySection(month, { pageBreak: false }).replace(/^<section[^>]*><div class="month-head">.*?<\/div>/, '<section>').replace(/<\/section>$/, '</section>')}<h3>Monthly summary</h3><p>Unbilled: ${report.unbilled_shops.length}; Overdue: ${t.overdue_count}; Partial: ${t.partial_count}; Paid: ${t.paid_count}; Unpaid: ${t.unpaid_count}.</p><p>Arrears: ${htmlEsc(pdfMoney(t.total_arrears))}; Amount due incl. arrears: ${htmlEsc(pdfMoney(round2(t.total_amount + t.total_arrears)))}.</p>`;
  return pdfDocument(`Monthly Summary — ${monthTitle(month)}`, body, { landscape: true });
}

function renderUnitLedgerSection(unitId, { pageBreak = true } = {}) {
  const ledger = shopLedger(unitId); const u = ledger.unit; const t = ledger.totals; const bills = ledger.bills;
  const rows = bills.map((b) => [b.billing_month, { text: pdfNumber(b.units_consumed), num: true }, { text: pdfMoney(b.total_amount), num: true }, { text: pdfMoney(b.arrears), num: true }, { text: pdfMoney(b.amount_due), num: true }, { text: pdfMoney(b.paid_amount), num: true }, { text: pdfMoney(b.outstanding), num: true }, b.payment_status]);
  const table = pdfTable(['Month', 'Units', 'Current', 'Arrears', 'Due', 'Paid', 'Outstanding', 'Status'], rows, { empty: 'No bills for this unit.' });
  return `<section class="${pageBreak ? 'page-break' : ''}"><h2>${htmlEsc(u.unit_number)} ${htmlEsc(u.unit_name)}</h2><p class="muted">Floor ${htmlEsc(u.floor_number)} · ${htmlEsc(u.unit_type)} · Rate ${htmlEsc(pdfMoney(u.rate_per_unit))} + ${htmlEsc(pdfMoney(u.fixed_service_fee))} fixed</p>${table}<p><strong>Totals:</strong> ${pdfNumber(t.total_units)} kWh · Billed ${htmlEsc(pdfMoney(t.total_amount))} · Paid ${htmlEsc(pdfMoney(t.total_paid))} · Outstanding ${htmlEsc(pdfMoney(t.total_outstanding))}</p></section>`;
}

function renderUnitLedgerPdf(unitId) { return pdfDocument(`Unit Ledger — ${shopLedger(unitId).unit.unit_number}`, renderUnitLedgerSection(unitId, { pageBreak: false })); }

function renderDashboardPdf(monthRaw) {
  const month = monthField(monthRaw || currentMonth(), 'billing month'); const d = dashboard(month); const t = d.totals;
  const body = `<h2>${htmlEsc(monthTitle(month))}</h2><div class="stats"><div class="stat"><strong>${d.total_units}</strong><span>Units</span></div><div class="stat"><strong>${d.occupied_units}</strong><span>Occupied</span></div><div class="stat"><strong>${d.vacant_units}</strong><span>Vacant</span></div><div class="stat"><strong>${d.active_meters}</strong><span>Active meters</span></div><div class="stat"><strong>${pdfNumber(d.meter_units_consumed)}</strong><span>kWh read</span></div><div class="stat"><strong>${pdfNumber(d.units_billed_to_tenants)}</strong><span>kWh billed</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(d.total_billed_this_month))}</strong><span>Billed</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(d.total_collected_this_month))}</strong><span>Collected</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(d.outstanding_this_month))}</strong><span>Outstanding</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(d.total_arrears_all_time))}</strong><span>Total arrears</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(d.overdue_amount_all_time))}</strong><span>Overdue</span></div><div class="stat"><strong>${d.unbilled_shops.length}</strong><span>Unbilled</span></div></div><h3>By floor</h3>${pdfTable(['Floor', 'Units', 'Billed', 'Outstanding'], (d.by_floor || []).map((f) => [f.floor_number, { text: pdfNumber(f.total_units), num: true }, { text: pdfMoney(f.total_amount), num: true }, { text: pdfMoney(f.outstanding), num: true }]))}`;
  return pdfDocument(`Dashboard — ${monthTitle(month)}`, body, { landscape: true });
}

function renderCompletePdf() {
  const units = listUnits(); const tenants = listTenants(); const meters = listMeters();
  const readings = db.prepare(`
    SELECT mr.*, m.meter_serial_no, m.meter_type, u.unit_number, u.unit_name
    FROM meter_readings mr JOIN meters m ON m.meter_id=mr.meter_id JOIN units u ON u.unit_id=m.unit_id
    ORDER BY mr.billing_month, u.unit_number COLLATE NOCASE, m.meter_serial_no COLLATE NOCASE
  `).all();
  const bills = listBills(); const months = recordedMonths();
  const unitRows = units.map((u) => [u.unit_id, u.unit_number, u.unit_name, u.floor_number, u.unit_type, u.status, { text: pdfMoney(u.rate_per_unit), num: true }, { text: pdfMoney(u.fixed_service_fee), num: true }]);
  const tenantRows = tenants.map((x) => [x.tenant_id, x.unit_number, x.full_name, x.phone_number, x.email, x.move_in_date || '', x.move_out_date || 'Currently occupying']);
  const meterRows = meters.map((m) => [m.meter_id, m.meter_serial_no, m.meter_type, m.unit_number, m.is_active ? 'Yes' : 'No', { text: pdfNumber(m.initial_reading), num: true }]);
  const readingRows = readings.map((r) => [r.billing_month, r.unit_number, r.meter_serial_no, r.meter_type, { text: pdfNumber(r.previous_reading), num: true }, { text: pdfNumber(r.current_reading), num: true }, { text: pdfNumber(r.units_consumed), num: true }, r.reading_date]);
  const billRows = bills.slice().sort((a, b) => a.billing_month.localeCompare(b.billing_month)).map((b) => [b.billing_month, b.unit_number, b.tenant_name || '', { text: pdfNumber(b.units_consumed), num: true }, { text: pdfMoney(b.amount_due), num: true }, { text: pdfMoney(b.paid_amount), num: true }, { text: pdfMoney(b.outstanding), num: true }, b.payment_status]);

  const d = dashboard(currentMonth()); const t = d.totals;
  const dashboardSection = `<section class="section page-break"><h2>Dashboard report — ${htmlEsc(monthTitle(currentMonth()))}</h2><div class="stats"><div class="stat"><strong>${d.total_units}</strong><span>Units</span></div><div class="stat"><strong>${d.occupied_units}</strong><span>Occupied</span></div><div class="stat"><strong>${d.vacant_units}</strong><span>Vacant</span></div><div class="stat"><strong>${d.active_meters}</strong><span>Active meters</span></div><div class="stat"><strong>${pdfNumber(d.meter_units_consumed)}</strong><span>kWh read</span></div><div class="stat"><strong>${pdfNumber(d.units_billed_to_tenants)}</strong><span>kWh billed</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(d.total_billed_this_month))}</strong><span>Billed</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(d.total_collected_this_month))}</strong><span>Collected</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(d.outstanding_this_month))}</strong><span>Outstanding</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(d.total_arrears_all_time))}</strong><span>Total arrears</span></div><div class="stat"><strong>${htmlEsc(pdfMoney(d.overdue_amount_all_time))}</strong><span>Overdue</span></div><div class="stat"><strong>${d.unbilled_shops.length}</strong><span>Unbilled</span></div></div><p>Arrears ${htmlEsc(pdfMoney(t.total_arrears))}; overdue count ${t.overdue_count || 0}.</p></section>`;

  const body = `
    <section class="section"><h2>1. Complete shop / unit records</h2>${pdfTable(['ID', 'Unit', 'Name', 'Floor', 'Type', 'Status', 'Rate', 'Fixed'], unitRows)}</section>
    <section class="section page-break"><h2>2. Tenant history</h2>${pdfTable(['ID', 'Unit', 'Full name', 'Phone', 'Email', 'Move in', 'Move out'], tenantRows)}</section>
    <section class="section page-break"><h2>3. Meter registry</h2>${pdfTable(['ID', 'Serial', 'Type', 'Unit', 'Active', 'Initial reading'], meterRows)}</section>
    <section class="section page-break"><h2>4. All meter readings</h2>${pdfTable(['Month', 'Unit', 'Meter', 'Type', 'Previous', 'Current', 'Units', 'Reading date'], readingRows)}</section>
    <section class="section page-break"><h2>5. All generated bills</h2>${pdfTable(['Month', 'Unit', 'Tenant', 'Units', 'Due', 'Paid', 'Outstanding', 'Status'], billRows)}</section>
    ${months.map((m) => renderMonthlySection(m)).join('')}
    ${units.map((u) => renderUnitLedgerSection(u.unit_id)).join('')}
    ${dashboardSection}`;
  return pdfDocument('Complete Building Records & Reports', body, { landscape: true });
}

function renderUnitsPdf() {
  const units = listUnits();
  return pdfDocument('All Shops / Units', pdfTable(['ID', 'Unit', 'Name', 'Floor', 'Type', 'Status', 'Rate per kWh', 'Fixed', 'Created'], units.map((u) => [u.unit_id, u.unit_number, u.unit_name, u.floor_number, u.unit_type, u.status, { text: pdfMoney(u.rate_per_unit), num: true }, { text: pdfMoney(u.fixed_service_fee), num: true }, u.created_at])), { landscape: true });
}

function renderTenantsPdf() {
  const tenants = listTenants();
  return pdfDocument('Tenant History', pdfTable(['ID', 'Unit', 'Full name', 'Phone', 'Email', 'Move in', 'Move out', 'Created'], tenants.map((x) => [x.tenant_id, x.unit_number, x.full_name, x.phone_number, x.email, x.move_in_date || '', x.move_out_date || 'Currently occupying', x.created_at])), { landscape: true });
}

function renderMetersPdf() {
  const meters = listMeters();
  return pdfDocument('Meter Registry', pdfTable(['ID', 'Serial', 'Type', 'Unit', 'Unit name', 'Floor', 'Active', 'Initial reading'], meters.map((m) => [m.meter_id, m.meter_serial_no, m.meter_type, m.unit_number, m.unit_name, m.floor_number, m.is_active ? 'Yes' : 'No', { text: pdfNumber(m.initial_reading), num: true }])), { landscape: true });
}

function renderReadingsPdf() {
  const readings = db.prepare(`
    SELECT mr.*, m.meter_serial_no, m.meter_type, u.unit_number, u.unit_name
    FROM meter_readings mr JOIN meters m ON m.meter_id=mr.meter_id JOIN units u ON u.unit_id=m.unit_id
    ORDER BY mr.billing_month DESC, u.unit_number COLLATE NOCASE, m.meter_serial_no COLLATE NOCASE
  `).all();
  return pdfDocument('All Meter Readings', pdfTable(['Month', 'Unit', 'Shop name', 'Meter', 'Type', 'Previous', 'Current', 'Units', 'Reset', 'Reading date'], readings.map((r) => [r.billing_month, r.unit_number, r.unit_name, r.meter_serial_no, r.meter_type, { text: pdfNumber(r.previous_reading), num: true }, { text: pdfNumber(r.current_reading), num: true }, { text: pdfNumber(r.units_consumed), num: true }, r.meter_reset ? 'Yes' : 'No', r.reading_date])), { landscape: true });
}

function renderBillsPdf() {
  const bills = listBills();
  return pdfDocument('All Bills & Payments', pdfTable(['Bill', 'Month', 'Unit', 'Tenant', 'Units', 'Current', 'Arrears', 'Due amount', 'Paid', 'Outstanding', 'Due date', 'Paid date', 'Status'], bills.map((b) => [invoiceNumber(b), b.billing_month, b.unit_number, b.tenant_name || '', { text: pdfNumber(b.units_consumed), num: true }, { text: pdfMoney(b.total_amount), num: true }, { text: pdfMoney(b.arrears), num: true }, { text: pdfMoney(b.amount_due), num: true }, { text: pdfMoney(b.paid_amount), num: true }, { text: pdfMoney(b.outstanding), num: true }, b.due_date || '', b.paid_date || '', b.payment_status])), { landscape: true });
}

function findPdfBrowser() {
  if (process.env.PDF_BROWSER) return process.env.PDF_BROWSER;
  const programFiles = process.env.PROGRAMFILES || 'C:\\Program Files';
  const programFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidates = [
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    path.join(programFilesX86, 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(programFiles, 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(localAppData, 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(programFiles, 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(programFilesX86, 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(localAppData, 'Google\\Chrome\\Application\\chrome.exe'),
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || 'msedge';
}

function runPdfBrowser(command, args, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = ''; let stdout = ''; let settled = false;
    const timer = setTimeout(() => { child.kill(); finish(new Error('PDF renderer timed out.')); }, timeoutMs);
    function finish(err) { if (settled) return; settled = true; clearTimeout(timer); err ? reject(err) : resolve({ stdout, stderr }); }
    child.stdout.on('data', (d) => { stdout += d; if (stdout.length > 20000) stdout = stdout.slice(-20000); });
    child.stderr.on('data', (d) => { stderr += d; if (stderr.length > 20000) stderr = stderr.slice(-20000); });
    child.on('error', (err) => finish(new Error(`Could not start PDF browser: ${err.message}`)));
    child.on('close', (code) => { if (code === 0) finish(); else finish(new Error(`PDF browser exited ${code}: ${stderr || stdout}`)); });
  });
}

async function renderHtmlToPdfFile(html, outputPath, { landscape = false } = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emis-pdf-'));
  const htmlPath = path.join(tempDir, 'report.html'); const tempPdfPath = path.join(tempDir, 'report.pdf'); const profileDir = path.join(tempDir, 'browser-profile');
  fs.writeFileSync(htmlPath, html, 'utf8');
  try {
    const args = [
      '--headless=new', '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update',
      '--disable-sync', '--disable-javascript', '--no-first-run', '--no-default-browser-check', '--no-pdf-header-footer',
      '--hide-scrollbars', `--host-resolver-rules=MAP * ~NOTFOUND`, `--user-data-dir=${profileDir}`, `--print-to-pdf=${tempPdfPath}`,
      ...(landscape ? ['--landscape'] : []), pathToFileURL(htmlPath).href,
    ];
    await runPdfBrowser(findPdfBrowser(), args);
    if (!fs.existsSync(tempPdfPath)) throw new Error('PDF browser finished but no PDF file was created.');
    const header = Buffer.alloc(4); const fd = fs.openSync(tempPdfPath, 'r'); fs.readSync(fd, header, 0, 4, 0); fs.closeSync(fd);
    if (header.toString('utf8') !== '%PDF') throw new Error('Renderer output was not a PDF.');
    fs.renameSync(tempPdfPath, outputPath);
    try { fs.chmodSync(outputPath, 0o600); } catch { /* Windows ACLs */ }
  } finally { fs.rmSync(tempDir, { recursive: true, force: true }); }
}

function makePdfFilename(prefix) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace(/T/g, '-').slice(0, 19);
  return `${safeSlug(prefix)}-${stamp}-${crypto.randomBytes(3).toString('hex')}.pdf`;
}

async function saveGeneratedPdf(prefix, title, html, options = {}) {
  const fileName = makePdfFilename(prefix); const outputPath = safePdfPath(fileName, { allowMissing: true });
  await renderHtmlToPdfFile(html, outputPath, options);
  return { file_name: fileName, title, saved_at: new Date().toISOString(), bytes: fs.statSync(outputPath).size };
}

function safePdfName(name) {
  const base = path.basename(String(name || ''));
  if (base !== name || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,140}\.pdf$/i.test(base)) fail('Invalid PDF filename.', 400);
  return base;
}

function safePdfPath(name, { allowMissing = false } = {}) {
  const base = safePdfName(name); const root = path.resolve(PDF_DIR); const resolved = path.resolve(root, base);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) fail('Forbidden.', 403);
  if (!allowMissing && !fs.existsSync(resolved)) fail('PDF not found.', 404);
  return resolved;
}

function listSavedPdfs() {
  const root = path.resolve(PDF_DIR);
  return fs.readdirSync(root).filter((name) => name.toLowerCase().endsWith('.pdf')).map((name) => {
    let stat; try { stat = fs.statSync(path.join(root, name)); } catch { return null; }
    return { file_name: name, bytes: stat.size, saved_at: stat.mtime.toISOString() };
  }).filter(Boolean).sort((a, b) => b.saved_at.localeCompare(a.saved_at));
}

function sendPdf(res, name, { inline = false } = {}) {
  const base = safePdfName(name); const filePath = safePdfPath(base); const body = fs.readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': 'application/pdf', 'Content-Length': body.length,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${base}"`,
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

async function generateSavedPdf(prefix, title, html, options = {}) { return saveGeneratedPdf(prefix, title, html, options); }

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

function csvCell(value) {
  if (value === null || value === undefined) return '';
  let s = String(value);
  // Avoid spreadsheet formula injection in exported text cells.
  if (typeof value === 'string' && /^[=+\-@]/.test(s)) s = "'" + s;
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function toCsv(rows, columns) {
  const header = columns.map(([, label]) => csvCell(label)).join(',');
  const lines = rows.map((row) => columns.map(([key]) => csvCell(row[key])).join(','));
  return '\uFEFF' + [header, ...lines].join('\r\n') + '\r\n';
}

function sendCsv(res, filename, csv) {
  const body = Buffer.from(csv, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Content-Length': body.length,
  });
  res.end(body);
}

function billsCsv(month) {
  const rows = listBills(month ? { month } : {});
  return toCsv(rows, [
    ['bill_id', 'Bill No'], ['billing_month', 'Billing Month'], ['unit_id', 'Unit ID'],
    ['unit_number', 'Unit No'], ['unit_name', 'Unit Name'], ['unit_type', 'Unit Type'], ['floor_number', 'Floor'],
    ['tenant_id', 'Tenant ID'], ['tenant_name', 'Tenant'], ['tenant_phone', 'Phone'], ['tenant_email', 'Email'],
    ['units_consumed', 'Units (kWh)'], ['rate_per_unit', 'Rate per Unit'], ['fixed_service_fee', 'Fixed Service Fee'],
    ['total_amount', 'Current Charges'], ['arrears', 'Arrears'], ['amount_due', 'Total Amount Due'],
    ['due_date', 'Due Date'], ['payment_status', 'Payment Status'], ['paid_amount', 'Paid'], ['outstanding', 'Outstanding'],
    ['paid_date', 'Paid Date'], ['is_overdue', 'Overdue'],
  ]);
}

function unitsCsv() {
  return toCsv(listUnits(), [
    ['unit_id', 'Unit ID'], ['unit_number', 'Unit No'], ['unit_name', 'Unit Name'], ['floor_number', 'Floor'],
    ['unit_type', 'Unit Type'], ['status', 'Status'], ['rate_per_unit', 'Rate per Unit'],
    ['fixed_service_fee', 'Fixed Service Fee'], ['created_at', 'Created At'],
  ]);
}

function tenantsCsv() {
  return toCsv(listTenants(), [
    ['tenant_id', 'Tenant ID'], ['unit_id', 'Unit ID'], ['unit_number', 'Unit No'], ['full_name', 'Full Name'],
    ['phone_number', 'Phone'], ['email', 'Email'], ['move_in_date', 'Move In'], ['move_out_date', 'Move Out'],
    ['created_at', 'Created At'],
  ]);
}

function metersCsv() {
  return toCsv(listMeters(), [
    ['meter_id', 'Meter ID'], ['meter_serial_no', 'Serial No'], ['meter_type', 'Meter Type'], ['unit_id', 'Unit ID'],
    ['unit_number', 'Unit No'], ['unit_name', 'Unit Name'], ['floor_number', 'Floor'], ['is_active', 'Active'],
    ['initial_reading', 'Initial Reading'], ['created_at', 'Created At'],
  ]);
}

function readingsCsv() {
  const rows = db.prepare(`
    SELECT mr.*, m.meter_serial_no, m.meter_type, u.unit_number, u.unit_name
    FROM meter_readings mr
    JOIN meters m ON m.meter_id=mr.meter_id
    JOIN units u ON u.unit_id=m.unit_id
    ORDER BY mr.billing_month, u.unit_number COLLATE NOCASE, m.meter_serial_no COLLATE NOCASE
  `).all();
  return toCsv(rows, [
    ['reading_id', 'Reading ID'], ['meter_id', 'Meter ID'], ['meter_serial_no', 'Meter Serial'],
    ['meter_type', 'Meter Type'], ['unit_number', 'Unit No'], ['unit_name', 'Unit Name'], ['billing_month', 'Billing Month'],
    ['reading_date', 'Reading Date'], ['previous_reading', 'Previous Reading'], ['current_reading', 'Current Reading'],
    ['units_consumed', 'Units Consumed'], ['meter_reset', 'Meter Reset'], ['created_at', 'Created At'],
  ]);
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function sendJson(res, status, payload, headers = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, ...headers });
  res.end(body);
}

function sendError(res, err) {
  const status = Number(err.status) || 500;
  if (status >= 500) console.error(err);
  sendJson(res, status, { error: err.message || 'Internal server error' });
}

const MAX_BODY = 5 * 1024 * 1024;

async function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('Request body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(Object.assign(new Error('Invalid JSON body'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

function serveStatic(req, res, url) {
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { return sendJson(res, 400, { error: 'Bad request' }); }
  if (pathname === '/') pathname = '/index.html';
  const publicRoot = path.resolve(PUBLIC_DIR);
  const resolved = path.resolve(publicRoot, '.' + pathname);
  if (resolved !== publicRoot && !resolved.startsWith(publicRoot + path.sep)) return sendJson(res, 403, { error: 'Forbidden' });
  fs.readFile(resolved, (err, data) => {
    if (err) return sendJson(res, 404, { error: 'Not found' });
    const type = CONTENT_TYPES[path.extname(resolved).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length });
    if (req.method === 'HEAD') return res.end();
    res.end(data);
  });
}

// --------------------------- API routing ------------------------------------

async function handleApi(req, res, url) {
  const method = req.method || 'GET';
  const parts = url.pathname.split('/').filter(Boolean);
  const section = parts[1] || '';
  const q = url.searchParams;

  if (method === 'GET' && section === 'health' && parts.length === 2) return sendJson(res, 200, { ok: true });

  // --- auth -----------------------------------------------------------------
  if (section === 'login' && method === 'POST' && parts.length === 2) {
    const result = login(await readJson(req));
    return sendJson(res, 200, { user: result.user }, {
      'Set-Cookie': sessionCookie(result.token, Math.floor(SESSION_TTL_MS / 1000)),
    });
  }
  if (section === 'logout' && method === 'POST' && parts.length === 2) {
    logout(req);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }
  if (section === 'me' && method === 'GET' && parts.length === 2) return sendJson(res, 200, { user: currentUser(req) });
  if (section === 'change-password' && method === 'POST' && parts.length === 2) return sendJson(res, 200, changePassword(req, await readJson(req)));

  const user = requireUser(req);
  const adminOnly = () => requireAdmin(req);

  // --- settings --------------------------------------------------------------
  if (section === 'settings' && parts.length === 2) {
    if (method === 'GET') return sendJson(res, 200, getSettings());
    if (method === 'PUT') { adminOnly(); return sendJson(res, 200, updateSettings(await readJson(req))); }
  }

  // --- users -----------------------------------------------------------------
  if (section === 'users') {
    adminOnly();
    if (method === 'GET' && parts.length === 2) return sendJson(res, 200, listUsers());
    if (method === 'POST' && parts.length === 2) return sendJson(res, 201, createUser(await readJson(req)));
    if (method === 'DELETE' && parts.length === 3) {
      const id = positiveInt(parts[2], 'user id');
      if (id === user.user_id) fail('You cannot delete your own account.');
      db.prepare('DELETE FROM users WHERE user_id=?').run(id);
      return sendJson(res, 200, { deleted: id });
    }
  }

  // --- units (shops / apartments / offices) -----------------------------------
  if (section === 'units' || section === 'shops') {
    if (method === 'GET' && parts.length === 2) return sendJson(res, 200, listUnits());
    if (method === 'GET' && parts.length === 3) { const unit = getUnit(parts[2]); if (!unit) fail('Unit not found.', 404); return sendJson(res, 200, unit); }
    if (method === 'POST' && parts.length === 2) { adminOnly(); return sendJson(res, 201, createUnit(await readJson(req))); }
    if (method === 'PUT' && parts.length === 3) { adminOnly(); return sendJson(res, 200, updateUnit(parts[2], await readJson(req))); }
    if (method === 'DELETE' && parts.length === 3) { adminOnly(); const force = q.get('force') === 'true' || q.get('force') === '1'; return sendJson(res, 200, deleteUnit(parts[2], force)); }
  }

  // --- tenants ---------------------------------------------------------------
  if (section === 'tenants') {
    adminOnly();
    if (method === 'GET' && parts.length === 2) return sendJson(res, 200, listTenants(q.get('unit_id') || null));
    if (method === 'GET' && parts.length === 3) { const t = getTenant(parts[2]); if (!t) fail('Tenant not found.', 404); return sendJson(res, 200, t); }
    if (method === 'POST' && parts.length === 2) return sendJson(res, 201, createTenant(await readJson(req)));
    if (method === 'PUT' && parts.length === 3) return sendJson(res, 200, updateTenant(parts[2], await readJson(req)));
    if (method === 'DELETE' && parts.length === 3) return sendJson(res, 200, deleteTenant(parts[2]));
    if (method === 'POST' && parts.length === 4 && parts[3] === 'move-out') return sendJson(res, 200, moveOutTenant(parts[2], await readJson(req)));
  }

  // --- meters ----------------------------------------------------------------
  if (section === 'meters') {
    if (method === 'GET' && parts.length === 2) return sendJson(res, 200, listMeters(q.get('unit_id') || null));
    if (method === 'GET' && parts.length === 3) { const m = getMeter(parts[2]); if (!m) fail('Meter not found.', 404); return sendJson(res, 200, m); }
    if (method === 'POST' && parts.length === 2) { adminOnly(); return sendJson(res, 201, createMeter(await readJson(req))); }
    if (method === 'PUT' && parts.length === 3) { adminOnly(); return sendJson(res, 200, updateMeter(parts[2], await readJson(req))); }
    if (method === 'DELETE' && parts.length === 3) { adminOnly(); const force = q.get('force') === 'true' || q.get('force') === '1'; return sendJson(res, 200, deleteMeter(parts[2], force)); }
  }

  // --- readings ---------------------------------------------------------------
  if (section === 'readings' || section === 'meter-readings') {
    if (method === 'GET' && parts.length === 2) {
      const month = monthField(q.get('month') || q.get('billing_month') || currentMonth(), 'billing month');
      return sendJson(res, 200, readingsForMonth(month, q.get('floor')));
    }
    if (method === 'POST' && parts.length === 2) return sendJson(res, 200, submitReadings(await readJson(req)));
    if (method === 'DELETE' && parts.length === 2) { adminOnly(); return sendJson(res, 200, deleteReading(q.get('meter_id'), q.get('month') || q.get('billing_month'))); }
  }

  // --- bills ------------------------------------------------------------------
  if (section === 'bills') {
    if (method === 'GET' && parts.length === 2) {
      const month = q.get('month') || q.get('billing_month');
      const unitId = q.get('unit_id') || q.get('shop_id');
      return sendJson(res, 200, listBills({ month: month || undefined, unitId: unitId || undefined }));
    }
    if (method === 'GET' && parts.length === 3) { const b = billWithInvoiceDetails(parts[2]); if (!b) fail('Bill not found.', 404); return sendJson(res, 200, b); }
    if (method === 'POST' && parts.length === 4 && parts[3] === 'pay') return sendJson(res, 200, payBill(parts[2], await readJson(req)));
    if (method === 'POST' && parts.length === 4 && parts[3] === 'unpaid') return sendJson(res, 200, markBillUnpaid(parts[2]));
    if (method === 'DELETE' && parts.length === 3) { adminOnly(); return sendJson(res, 200, deleteBill(parts[2])); }
  }

  // --- reports ----------------------------------------------------------------
  if (section === 'months' && method === 'GET' && parts.length === 2) return sendJson(res, 200, availableMonths());
  if (section === 'floors' && method === 'GET' && parts.length === 2) {
    const rows = db.prepare('SELECT DISTINCT floor_number FROM units ORDER BY floor_number').all();
    return sendJson(res, 200, rows.map((r) => r.floor_number));
  }
  if (section === 'dashboard' && method === 'GET' && parts.length === 2) { adminOnly(); return sendJson(res, 200, dashboard(q.get('month') || currentMonth())); }
  if (section === 'report' && method === 'GET' && parts[2] === 'monthly' && parts.length === 3) { adminOnly(); return sendJson(res, 200, monthlyReport(q.get('month') || currentMonth())); }
  if (section === 'report' && method === 'GET' && parts[2] === 'shop' && parts.length === 4) { adminOnly(); return sendJson(res, 200, shopLedger(parts[3])); }
  if (section === 'report' && method === 'GET' && parts[2] === 'unit' && parts.length === 4) { adminOnly(); return sendJson(res, 200, shopLedger(parts[3])); }

  // --- offline Senior Electricity MIS Agent ------------------------------------
  if (section === 'agent') {
    const agentUser = adminOnly();
    if (method === 'GET' && parts.length === 2) return sendJson(res, 200, { profile: AGENT_PROFILE, help: AGENT_HELP });
    if (method === 'GET' && parts[2] === 'profile' && parts.length === 3) return sendJson(res, 200, AGENT_PROFILE);
    if (method === 'GET' && parts[2] === 'audit' && parts.length === 3) return sendJson(res, 200, listAgentAudit(q.get('limit') || 100));
    if (method === 'POST' && parts.length === 2) {
      const body = await readJson(req); const command = stringField(body?.message ?? body?.command, 'message', { required: true, maxLength: 5000 });
      try { const result = await agentCommand(command, agentUser); logAgentAudit(agentUser, command, result, result?.ok !== false); return sendJson(res, 200, result); }
      catch (err) { logAgentAudit(agentUser, command, { error: err.message }, false); throw err; }
    }
  }

  // --- saved PDF reports -------------------------------------------------------
  if (section === 'pdf' && method === 'GET') {
    adminOnly();
    const which = parts[2] || ''; const rest = parts[3] || '';

    async function emit(prefix, title, html, options = {}) {
      const saved = await saveGeneratedPdf(prefix, title, html, options);
      return sendPdf(res, saved.file_name);
    }

    // One bill
    if (which === 'bill' && rest && parts.length === 4) return emit(`bill-${rest}`, `Electricity Bill ${rest}`, renderBillPdfHTML(rest));
    // Separate records for one month / every month
    if (which === 'monthly' && parts.length === 3) return emit('monthly-all-months', 'Monthly Separate Records', renderMonthlyPdf(), { landscape: true });
    if (which === 'monthly' && rest && parts.length === 4) {
      const month = monthField(rest, 'billing month');
      return emit(`monthly-${month}`, `Monthly Separate Records ${month}`, renderMonthlyPdf(month), { landscape: true });
    }
    if (which === 'monthly-separate' && parts.length === 3) return emit('monthly-all-months', 'Monthly Separate Records', renderMonthlyPdf(), { landscape: true });
    // Monthly + per-unit + dashboard reports
    if (which === 'report' && rest === 'monthly' && parts[4] && parts.length === 5) {
      const month = monthField(parts[4], 'billing month');
      return emit(`monthly-report-${month}`, `Monthly Summary ${month}`, renderMonthlyReportPdf(month), { landscape: true });
    }
    if (which === 'report' && rest === 'unit' && parts[4] && parts.length === 5) return emit(`unit-ledger-${parts[4]}`, `Unit Ledger ${parts[4]}`, renderUnitLedgerPdf(parts[4]));
    if (which === 'report' && rest === 'shop' && parts[4] && parts.length === 5) return emit(`unit-ledger-${parts[4]}`, `Unit Ledger ${parts[4]}`, renderUnitLedgerPdf(parts[4]));
    if (which === 'report' && rest === 'dashboard' && parts.length === 4) return emit('dashboard', 'Dashboard', renderDashboardPdf(q.get('month') || currentMonth()), { landscape: true });
    if (which === 'dashboard' && parts.length === 3) return emit('dashboard', 'Dashboard', renderDashboardPdf(q.get('month') || currentMonth()), { landscape: true });
    // Raw records
    if (which === 'units' && parts.length === 3) return emit('units', 'All Units', renderUnitsPdf(), { landscape: true });
    if (which === 'shops' && parts.length === 3) return emit('units', 'All Units', renderUnitsPdf(), { landscape: true });
    if (which === 'tenants' && parts.length === 3) return emit('tenants', 'Tenant History', renderTenantsPdf(), { landscape: true });
    if (which === 'meters' && parts.length === 3) return emit('meters', 'Meter Registry', renderMetersPdf(), { landscape: true });
    if (which === 'readings' && parts.length === 3) return emit('readings', 'All Meter Readings', renderReadingsPdf(), { landscape: true });
    if (which === 'bills' && parts.length === 3) return emit('bills', 'All Bills', renderBillsPdf(), { landscape: true });
    // Complete secure offline backup
    if ((which === 'all' || which === 'complete') && parts.length === 3) return emit('complete-records-reports', 'Complete Building Records & Reports', renderCompletePdf(), { landscape: true });
  }

  if (section === 'pdfs' && method === 'GET') {
    adminOnly();
    if (parts.length === 2) return sendJson(res, 200, listSavedPdfs());
    if (parts.length === 3) return sendPdf(res, safePdfName(parts[2]));
  }

  // --- CSV --------------------------------------------------------------------
  if (section === 'export' && method === 'GET') {
    adminOnly();
    const what = parts[2] || '';
    if (what === 'bills.csv' && parts.length === 3) {
      const month = q.get('month');
      if (month) monthField(month, 'billing month');
      return sendCsv(res, month ? `electricity-bills-${month}.csv` : 'electricity-bills.csv', billsCsv(month || undefined));
    }
    if (what === 'units.csv' && parts.length === 3) return sendCsv(res, 'units.csv', unitsCsv());
    if (what === 'shops.csv' && parts.length === 3) return sendCsv(res, 'units.csv', unitsCsv());
    if (what === 'tenants.csv' && parts.length === 3) return sendCsv(res, 'tenants.csv', tenantsCsv());
    if (what === 'meters.csv' && parts.length === 3) return sendCsv(res, 'meters.csv', metersCsv());
    if (what === 'readings.csv' && parts.length === 3) return sendCsv(res, 'meter-readings.csv', readingsCsv());
  }

  fail('Not found', 404);
}

function appUrl() { return `http://${HOST === '0.0.0.0' || HOST === '::' ? 'localhost' : HOST}:${PORT}`; }

function findChromeExecutable() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const programFiles = process.env.PROGRAMFILES || 'C:\\Program Files';
  const programFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    path.join(programFiles, 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(programFilesX86, 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(localAppData, 'Google\\Chrome\\Application\\chrome.exe'),
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || null;
}

function openInChrome(url) {
  if (['0', 'false', 'no', 'off'].includes(String(process.env.OPEN_BROWSER || '').toLowerCase())) return;
  try {
    const chrome = findChromeExecutable();
    if (chrome) {
      const child = spawn(chrome, [url], { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', (err) => console.log(`Could not open Google Chrome automatically: ${err.message}`)); child.unref(); return;
    }
    // Windows can resolve Chrome through PATH / App Paths when no standard install path was found.
    if (process.platform === 'win32') {
      const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'start', '""', 'chrome', `"${url}"`], { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => {}); child.unref(); return;
    }
    const command = process.platform === 'darwin' ? 'open' : 'xdg-open';
    const args = process.platform === 'darwin' ? ['-a', 'Google Chrome', url] : [url];
    const child = spawn(command, args, { detached: true, stdio: 'ignore' }); child.on('error', () => {}); child.unref();
  } catch (err) { console.log(`Could not open Google Chrome automatically: ${err.message}`); }
}

async function handleRequest(req, res) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) { await handleApi(req, res, url); return; }
    if (req.method === 'GET' || req.method === 'HEAD') { serveStatic(req, res, url); return; }
    sendJson(res, 404, { error: 'Not found' });
  } catch (err) { sendError(res, err); }
}

function startServer() {
  const server = http.createServer(handleRequest);
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.log(`\n  Port ${PORT} is already in use; opening the existing app in Google Chrome.\n  ${appUrl()}\n`);
      openInChrome(appUrl()); return;
    }
    console.error(err); process.exitCode = 1;
  });

  server.listen(PORT, HOST, () => {
    const url = appUrl();
    console.log('\n  Electricity Billing MIS — Full Version');
    console.log('  -------------------------------------');
    console.log(`  Open: ${url}`);
    console.log(`  Database: ${DB_PATH}`);
    console.log('  Default admin: admin / admin123');
    console.log('  Default staff: staff / staff123');
    console.log('  Change seeded passwords after testing.');
    console.log('  Opening Google Chrome automatically...\n');
    openInChrome(url);
  });
}

// Only start listening when run directly (node server.js).
// When imported (e.g., by a Vercel serverless function), the caller decides when to listen.
if (require.main === module) startServer();

module.exports = { handleRequest, startServer };
