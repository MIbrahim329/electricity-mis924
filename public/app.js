'use strict';

/* Electricity Billing MIS — full version. No frameworks. */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

let currentUser = null;
let settings = { building_name: '', address: '', currency: '' };
let units = [];
let tenants = [];
let meters = [];
let currentLanguage = (typeof localStorage !== 'undefined' && localStorage.getItem('emis-language') === 'fa') ? 'fa' : 'en';

const isAdmin = () => currentUser?.role === 'admin';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

function num(value) { const n = Number(value); return Number.isFinite(n) ? n : 0; }
function toFaDigits(value) { return String(value).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]); }
function fmt(value) { const s = num(value).toFixed(2); return currentLanguage === 'fa' ? toFaDigits(s) : s; }
function round2(n) { return Math.round((num(n) + Number.EPSILON) * 100) / 100; }
function moneyText(value) { const cur = (settings.currency || '').trim(); return (cur ? cur + ' ' : '') + fmt(value); }
function moneyHTML(value) { return esc(moneyText(value)); }
function todayMonth() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; }
function todayISO() { return new Date().toISOString().slice(0, 10); }

async function api(method, url, body) {
  const options = { method, headers: {} };
  if (body !== undefined) { options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(body); }
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(data.error || `Request failed (${res.status})`); err.status = res.status; throw err; }
  return data;
}

function t(text) {
  const key = String(text ?? '');
  if (currentLanguage !== 'fa') return key;
  return window.EMIS_TRANSLATIONS?.fa?.[key] || key;
}

function applyLanguage() {
  const fa = currentLanguage === 'fa';
  const translations = window.EMIS_TRANSLATIONS?.fa || {};
  document.documentElement.lang = fa ? 'fa' : 'en';
  document.documentElement.dir = fa ? 'rtl' : 'ltr';
  document.title = fa ? 'سامانه مدیریت اطلاعات برق' : 'Electricity Billing MIS';

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) { return node.parentElement?.closest('script,style,.no-translate') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT; },
  });
  const textNodes = []; let node; while ((node = walker.nextNode())) textNodes.push(node);
  for (const textNode of textNodes) {
    if (textNode.__originalText === undefined) textNode.__originalText = textNode.textContent || '';
    const original = textNode.__originalText;
    const leading = original.match(/^\s*/)?.[0] || '';
    const trailing = original.match(/\s*$/)?.[0] || '';
    const core = original.trim(); if (!core) continue;
    const translated = fa ? (translations[core] || core) : core;
    textNode.textContent = leading + translated + trailing;
  }

  $$('[placeholder]').forEach((el) => {
    if (el.__originalPlaceholder === undefined) el.__originalPlaceholder = el.getAttribute('placeholder') || '';
    const original = el.__originalPlaceholder;
    el.setAttribute('placeholder', fa ? (translations[original] || original) : original);
  });
  $$('[aria-label]').forEach((el) => {
    if (el.closest('.no-translate')) return;
    if (el.__originalAriaLabel === undefined) el.__originalAriaLabel = el.getAttribute('aria-label') || '';
    const original = el.__originalAriaLabel;
    el.setAttribute('aria-label', fa ? (translations[original] || original) : original);
  });
  $$('[title]').forEach((el) => {
    if (el.__originalTitle === undefined) el.__originalTitle = el.getAttribute('title') || '';
    const original = el.__originalTitle;
    el.setAttribute('title', fa ? (translations[original] || original) : original);
  });
  $$('[alt]').forEach((el) => {
    if (el.__originalAlt === undefined) el.__originalAlt = el.getAttribute('alt') || '';
    const original = el.__originalAlt;
    el.setAttribute('alt', fa ? (translations[original] || original) : original);
  });

  const toggle = $('#languageToggle');
  if (toggle) toggle.textContent = fa ? 'English' : 'دری';
}

let messageTimer = null;
function showMessage(text, type = 'ok') {
  const el = $('#message'); el.textContent = t(text); el.className = `message ${type}`; el.hidden = false;
  clearTimeout(messageTimer); messageTimer = setTimeout(() => { el.hidden = true; }, type === 'error' ? 9000 : 4000);
}
function showError(err) { showMessage(err.message || String(err), 'error'); }

function invoiceNo(bill) { return 'EB-' + String(bill.bill_id ?? bill.id ?? 0).padStart(5, '0'); }
function statusPill(status) {
  const s = String(status || 'Unpaid').toLowerCase().replace(/\s+/g, '-');
  return `<span class="pill ${esc(s)}">${esc(status || 'Unpaid')}</span>`;
}

$('#languageToggle').addEventListener('click', () => {
  currentLanguage = currentLanguage === 'fa' ? 'en' : 'fa';
  localStorage.setItem('emis-language', currentLanguage);
  applyLanguage();
  const activeView = document.querySelector('.tab.active')?.dataset.view || 'dashboard';
  showView(activeView);
});

// ---------------------------------------------------------------------------
// Auth & views
// ---------------------------------------------------------------------------

function applyRole() {
  const admin = isAdmin();
  $$('.admin-only').forEach((el) => { el.hidden = !admin; });
  $$('.tab[data-role="admin"]').forEach((el) => { el.hidden = !admin; });
  $('#currentUser').textContent = currentUser ? `${currentUser.username} (${currentUser.role})` : '';
}

function showView(name) {
  if (!isAdmin() && ['dashboard', 'tenants', 'reports', 'agent'].includes(name)) name = 'units';
  $$('.view').forEach((v) => { v.hidden = v.id !== `view-${name}`; });
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === name));
  applyRole();
  refreshView(name).catch(showError);
}

async function refreshView(name) {
  if (name === 'dashboard') await renderDashboard();
  if (name === 'units') { await loadUnits(); }
  if (name === 'tenants') { await loadUnits(); await renderTenants(); }
  if (name === 'meters') { await loadUnits(); await renderMeters(); }
  if (name === 'readings') { await loadUnits(); await renderReadings(); }
  if (name === 'bills') await renderBills();
  if (name === 'monthly') { await renderMonthlySeparate(); if (isAdmin()) await renderSavedPdfs(); }
  if (name === 'reports') { await renderMonthlyReport(); await renderShopLedger(); }
  if (name === 'agent') await renderAgent();
  if (name === 'settings') { await renderSettings(); }
}

$$('.tab').forEach((btn) => btn.addEventListener('click', () => showView(btn.dataset.view)));

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginError').hidden = true;
  try {
    const result = await api('POST', '/api/login', { username: $('#loginUsername').value, password: $('#loginPassword').value });
    currentUser = result.user;
    $('#loginPassword').value = '';
    await bootApp();
  } catch (err) {
    $('#loginError').textContent = t(err.message || String(err)); $('#loginError').hidden = false;
  }
});

$('#logoutButton').addEventListener('click', async () => {
  try { await api('POST', '/api/logout', {}); } catch { /* ignore */ }
  currentUser = null;
  $('#appShell').hidden = true; $('#loginScreen').hidden = false;
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

async function loadSettings() {
  settings = await api('GET', '/api/settings');
  $('#buildingTitle').textContent = settings.building_name || 'Electricity Billing';
}

async function renderSettings() {
  await loadSettings();
  if (!isAdmin()) { applyLanguage(); return; }
  $('#buildingName').value = settings.building_name || '';
  $('#address').value = settings.address || '';
  $('#currency').value = settings.currency || '';
  await renderUsers();
  applyLanguage();
}

$('#settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    settings = await api('PUT', '/api/settings', { building_name: $('#buildingName').value, address: $('#address').value, currency: $('#currency').value });
    $('#buildingTitle').textContent = settings.building_name || 'Electricity Billing'; showMessage('Settings saved');
  } catch (err) { showError(err); }
});

$('#passwordForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('POST', '/api/change-password', { current_password: $('#currentPassword').value, new_password: $('#newPassword').value });
    $('#passwordForm').reset(); showMessage('Password changed');
  } catch (err) { showError(err); }
});

async function renderUsers() {
  const users = await api('GET', '/api/users');
  $('#usersTable tbody').innerHTML = users.map((u) => `<tr><td>${esc(u.username)}</td><td>${esc(u.role)}</td><td class="no-print"><button class="small danger" data-delete-user="${u.user_id}">Delete</button></td></tr>`).join('');
  $$('[data-delete-user]').forEach((btn) => btn.addEventListener('click', async () => {
    if (!confirm(t('Delete this user?'))) return;
    try { await api('DELETE', `/api/users/${btn.dataset.deleteUser}`); await renderUsers(); } catch (err) { showError(err); }
  }));
  applyLanguage();
}

$('#userForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('POST', '/api/users', { username: $('#newUsername').value, password: $('#newUserPassword').value, role: $('#newUserRole').value });
    $('#userForm').reset(); await renderUsers(); showMessage('User added');
  } catch (err) { showError(err); }
});

// ---------------------------------------------------------------------------
// Units / shops
// ---------------------------------------------------------------------------

async function loadUnits() { units = await api('GET', '/api/units'); renderUnits(); populateUnitPickers(); }

function populateUnitPickers() {
  const options = units.map((u) => `<option value="${u.unit_id}">${esc(u.unit_number)}${u.unit_name ? ' — ' + esc(u.unit_name) : ''}</option>`).join('');
  const placeholders = {
    tenantUnit: '<option value="">Choose unit</option>',
    meterUnit: '<option value="">Choose unit</option>',
    tenantUnitFilter: '<option value="">All units</option>',
    meterUnitFilter: '<option value="">All units</option>',
  };
  for (const id of ['tenantUnit', 'meterUnit', 'tenantUnitFilter', 'meterUnitFilter']) {
    const el = $('#' + id); if (!el) continue; const current = el.value; el.innerHTML = (placeholders[id] || '') + options; if (current) el.value = current;
  }
  const ledger = $('#ledgerUnit');
  if (ledger) { const current = ledger.value; ledger.innerHTML = options; if (current) ledger.value = current; }
}

function renderUnits() {
  $('#unitsEmpty').hidden = units.length > 0;
  const tbody = $('#unitsTable tbody');
  tbody.innerHTML = units.map((u) => `<tr class="${u.status === 'Vacant' ? 'inactive' : ''}">
    <td data-label="Unit"><strong>${esc(u.unit_number)}</strong></td><td data-label="Name">${esc(u.unit_name)}</td><td data-label="Floor">${u.floor_number}</td><td data-label="Type">${esc(u.unit_type)}</td>
    <td data-label="Status">${u.status === 'Occupied' ? '<span class="pill paid">Occupied</span>' : '<span class="pill muted">Vacant</span>'}</td>
    <td class="num" data-label="Rate">${fmt(u.rate_per_unit)}</td><td class="num" data-label="Fixed">${fmt(u.fixed_service_fee)}</td>
    ${isAdmin() ? `<td class="no-print actions admin-only"><button class="small" data-edit-unit="${u.unit_id}">Edit</button><button class="small danger" data-delete-unit="${u.unit_id}">Delete</button></td>` : ''}
  </tr>`).join('');
  if (isAdmin()) {
    tbody.querySelectorAll('[data-edit-unit]').forEach((btn) => btn.addEventListener('click', () => editUnit(Number(btn.dataset.editUnit))));
    tbody.querySelectorAll('[data-delete-unit]').forEach((btn) => btn.addEventListener('click', () => deleteUnit(Number(btn.dataset.deleteUnit))));
  }
  applyLanguage();
}

function resetUnitForm() { $('#unitForm').reset(); $('#unitId').value = ''; $('#unitFormTitle').textContent = 'Add shop / unit'; $('#floorNumber').value = 0; $('#ratePerUnit').value = 0; $('#fixedServiceFee').value = 0; }

function editUnit(id) {
  const u = units.find((x) => x.unit_id === id); if (!u) return;
  $('#unitId').value = u.unit_id; $('#unitNumber').value = u.unit_number; $('#unitName').value = u.unit_name; $('#floorNumber').value = u.floor_number; $('#unitType').value = u.unit_type; $('#unitStatus').value = u.status; $('#ratePerUnit').value = u.rate_per_unit; $('#fixedServiceFee').value = u.fixed_service_fee; $('#unitFormTitle').textContent = `Edit ${u.unit_number}`;
}

async function deleteUnit(id) {
  const u = units.find((x) => x.unit_id === id); if (!u) return;
  const warning = `${t('Permanently delete unit')} ${u.unit_number}? ${t('This removes all meters, tenants, readings, payments, and bills. This cannot be undone.')}`;
  if (!confirm(warning)) return;
  try { await api('DELETE', `/api/units/${id}?force=true`); showMessage('Unit permanently deleted'); await loadUnits(); } catch (err) { showError(err); }
}

$('#cancelUnitEdit').addEventListener('click', resetUnitForm);
$('#unitForm').addEventListener('submit', async (e) => {
  e.preventDefault(); if (!isAdmin()) return;
  const id = $('#unitId').value;
  const payload = { unit_number: $('#unitNumber').value.trim(), unit_name: $('#unitName').value.trim(), floor_number: Number($('#floorNumber').value || 0), unit_type: $('#unitType').value, status: $('#unitStatus').value, rate_per_unit: num($('#ratePerUnit').value), fixed_service_fee: num($('#fixedServiceFee').value) };
  try { if (id) await api('PUT', `/api/units/${id}`, payload); else await api('POST', '/api/units', payload); resetUnitForm(); await loadUnits(); showMessage('Unit saved'); } catch (err) { showError(err); }
});

// ---------------------------------------------------------------------------
// Tenants
// ---------------------------------------------------------------------------

async function renderTenants() {
  const filter = $('#tenantUnitFilter').value;
  const query = filter ? `?unit_id=${filter}` : '';
  tenants = await api('GET', `/api/tenants${query}`);
  $('#tenantsEmpty').hidden = tenants.length > 0;
  const tbody = $('#tenantsTable tbody');
  tbody.innerHTML = tenants.map((t) => `<tr class="${t.move_out_date ? 'inactive' : ''}"><td>${esc(t.unit_number)}</td><td><strong>${esc(t.full_name)}</strong></td><td>${esc(t.phone_number)}</td><td>${esc(t.email)}</td><td>${esc(t.move_in_date || '—')}</td><td>${esc(t.move_out_date || '—')}</td><td>${t.move_out_date ? '<span class="pill muted">Past</span>' : '<span class="pill paid">Current</span>'}</td><td class="no-print actions"><button class="small" data-edit-tenant="${t.tenant_id}">Edit</button>${!t.move_out_date ? `<button class="small" data-move-out="${t.tenant_id}">Move out</button>` : ''}<button class="small danger" data-delete-tenant="${t.tenant_id}">Delete permanently</button></td></tr>`).join('');
  tbody.querySelectorAll('[data-edit-tenant]').forEach((btn) => btn.addEventListener('click', () => editTenant(Number(btn.dataset.editTenant))));
  tbody.querySelectorAll('[data-move-out]').forEach((btn) => btn.addEventListener('click', () => moveOut(Number(btn.dataset.moveOut))));
  tbody.querySelectorAll('[data-delete-tenant]').forEach((btn) => btn.addEventListener('click', () => deleteTenant(Number(btn.dataset.deleteTenant))));
  applyLanguage();
}

function resetTenantForm() { $('#tenantForm').reset(); $('#tenantId').value = ''; }

function editTenant(id) {
  const t = tenants.find((x) => x.tenant_id === id); if (!t) return;
  $('#tenantId').value = t.tenant_id; $('#tenantUnit').value = String(t.unit_id); $('#tenantName').value = t.full_name; $('#tenantPhone').value = t.phone_number; $('#tenantEmail').value = t.email; $('#tenantMoveIn').value = t.move_in_date || ''; $('#tenantMoveOut').value = t.move_out_date || '';
}

async function deleteTenant(id) {
  const tenant = tenants.find((x) => x.tenant_id === id); if (!tenant) return;
  if (!confirm(`${t('Permanently delete tenant')} ${tenant.full_name}? ${t('Generated bills remain, but tenant links are cleared. This cannot be undone.')}`)) return;
  try { await api('DELETE', `/api/tenants/${id}`); await renderTenants(); await loadUnits(); showMessage('Tenant permanently deleted'); } catch (err) { showError(err); }
}

async function moveOut(id) {
  const date = prompt(t('Move-out date (YYYY-MM-DD):'), todayISO()); if (!date) return;
  try { await api('POST', `/api/tenants/${id}/move-out`, { move_out_date: date }); await renderTenants(); await loadUnits(); } catch (err) { showError(err); }
}

$('#cancelTenantEdit').addEventListener('click', resetTenantForm);
$('#tenantUnitFilter').addEventListener('change', () => renderTenants().catch(showError));
$('#tenantForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('#tenantId').value;
  const payload = { unit_id: Number($('#tenantUnit').value), full_name: $('#tenantName').value.trim(), phone_number: $('#tenantPhone').value.trim(), email: $('#tenantEmail').value.trim(), move_in_date: $('#tenantMoveIn').value || null, move_out_date: $('#tenantMoveOut').value || null };
  try { if (id) await api('PUT', `/api/tenants/${id}`, payload); else await api('POST', '/api/tenants', payload); resetTenantForm(); await renderTenants(); await loadUnits(); showMessage('Tenant saved'); } catch (err) { showError(err); }
});

// ---------------------------------------------------------------------------
// Meters
// ---------------------------------------------------------------------------

async function renderMeters() {
  const filter = $('#meterUnitFilter').value;
  meters = await api('GET', `/api/meters${filter ? `?unit_id=${filter}` : ''}`);
  $('#metersEmpty').hidden = meters.length > 0;
  const tbody = $('#metersTable tbody');
  tbody.innerHTML = meters.map((m) => `<tr class="${m.is_active ? '' : 'inactive'}"><td><strong>${esc(m.meter_serial_no)}</strong></td><td>${esc(m.meter_type)}</td><td>${esc(m.unit_number)}${m.unit_name ? ' — ' + esc(m.unit_name) : ''}</td><td>${m.floor_number}</td><td>${m.is_active ? 'Yes' : 'No'}</td><td class="num">${fmt(m.initial_reading)}</td>${isAdmin() ? `<td class="no-print actions admin-only"><button class="small" data-edit-meter="${m.meter_id}">Edit</button><button class="small danger" data-delete-meter="${m.meter_id}">Delete</button></td>` : ''}</tr>`).join('');
  if (isAdmin()) {
    tbody.querySelectorAll('[data-edit-meter]').forEach((btn) => btn.addEventListener('click', () => editMeter(Number(btn.dataset.editMeter))));
    tbody.querySelectorAll('[data-delete-meter]').forEach((btn) => btn.addEventListener('click', () => deleteMeter(Number(btn.dataset.deleteMeter))));
  }
  applyLanguage();
}

function resetMeterForm() { $('#meterForm').reset(); $('#meterId').value = ''; $('#meterFormTitle').textContent = 'Add meter'; $('#meterActive').checked = true; $('#meterInitial').value = 0; }

function editMeter(id) {
  // Ensure full list if currently filtered.
  const m = meters.find((x) => x.meter_id === id); if (!m) return;
  $('#meterId').value = m.meter_id; $('#meterUnit').value = String(m.unit_id); $('#meterSerial').value = m.meter_serial_no; $('#meterType').value = m.meter_type; $('#meterInitial').value = m.initial_reading; $('#meterActive').checked = !!m.is_active; $('#meterFormTitle').textContent = `Edit meter ${m.meter_serial_no}`;
}

async function deleteMeter(id) {
  const meter = meters.find((x) => x.meter_id === id); if (!meter) return;
  if (!confirm(`${t('Permanently delete meter')} ${meter.meter_serial_no}? ${t('All readings for this meter are removed, affected bills are recalculated, and this cannot be undone.')}`)) return;
  try { await api('DELETE', `/api/meters/${id}?force=true`); await renderMeters(); showMessage('Meter permanently deleted'); } catch (err) { showError(err); }
}

$('#cancelMeterEdit').addEventListener('click', resetMeterForm);
$('#meterUnitFilter').addEventListener('change', () => renderMeters().catch(showError));
$('#meterForm').addEventListener('submit', async (e) => {
  e.preventDefault(); if (!isAdmin()) return;
  const id = $('#meterId').value;
  const payload = { unit_id: Number($('#meterUnit').value), meter_serial_no: $('#meterSerial').value.trim(), meter_type: $('#meterType').value, initial_reading: num($('#meterInitial').value), is_active: $('#meterActive').checked };
  try { if (id) await api('PUT', `/api/meters/${id}`, payload); else await api('POST', '/api/meters', payload); resetMeterForm(); await renderMeters(); showMessage('Meter saved'); } catch (err) { showError(err); }
});

// ---------------------------------------------------------------------------
// Monthly readings
// ---------------------------------------------------------------------------

async function loadFloors() {
  const floors = await api('GET', '/api/floors');
  const sel = $('#readingsFloor'); const current = sel.value; sel.innerHTML = '<option value="">All floors</option>' + floors.map((f) => `<option value="${f}">Floor ${f}</option>`).join(''); if (current) sel.value = current;
}

function recomputeReadingRow(row) {
  const input = row.querySelector('.curr-reading'); const reset = row.querySelector('.meter-reset').checked;
  const prev = num(row.dataset.prev); const currRaw = input.value; const curr = currRaw === '' ? null : num(currRaw);
  const valid = curr !== null && Number.isFinite(Number(currRaw)) && (reset || curr >= prev); input.classList.toggle('invalid', curr !== null && !valid);
  let units = 0; if (curr !== null && valid) units = reset ? Math.max(0, curr) : curr - prev;
  row.querySelector('.units').textContent = fmt(units); updateReadingsTotal();
}

function updateReadingsTotal() {
  let total = 0;
  $$('#readingsTable tbody tr').forEach((row) => { const v = row.querySelector('.units').textContent; total += num(v); });
  $('#readingsTotal').textContent = fmt(total);
}

async function deleteReading(meterId) {
  const month = $('#readingsMonth').value; if (!month) return;
  if (!confirm(t('Permanently delete this reading? Affected bills will be recalculated.'))) return;
  try { await api('DELETE', `/api/readings?meter_id=${meterId}&month=${encodeURIComponent(month)}`); await renderReadings(); showMessage('Reading deleted'); } catch (err) { showError(err); }
}

async function renderReadings() {
  const monthInput = $('#readingsMonth'); if (!monthInput.value) monthInput.value = todayMonth(); const month = monthInput.value;
  await loadFloors(); const floor = $('#readingsFloor').value;
  const rows = await api('GET', `/api/readings?month=${encodeURIComponent(month)}${floor ? `&floor=${encodeURIComponent(floor)}` : ''}`);
  $('#readingsEmpty').hidden = rows.length > 0;
  const tbody = $('#readingsTable tbody');
  tbody.innerHTML = rows.map((r) => `<tr data-meter-id="${r.meter_id}" data-prev="${num(r.previous_reading)}">
    <td data-label="Floor">${r.floor_number}</td><td data-label="Unit"><strong>${esc(r.unit_number)}</strong>${r.unit_name ? '<br><span class="muted">' + esc(r.unit_name) + '</span>' : ''}</td><td data-label="Meter">${esc(r.meter_serial_no)}</td><td data-label="Type">${esc(r.meter_type)}</td><td class="num" data-label="Previous">${fmt(r.previous_reading)}</td>
    <td class="num" data-label="Current reading"><input type="number" class="curr-reading" min="0" step="0.01" placeholder="—" value="${r.current_reading === null ? '' : esc(r.current_reading)}" aria-label="Current reading ${esc(r.meter_serial_no)}"></td><td class="num units" data-label="Units">${fmt(r.units_consumed)}</td><td data-label="Reset?"><input type="checkbox" class="meter-reset" ${r.meter_reset ? 'checked' : ''} aria-label="Meter reset ${esc(r.meter_serial_no)}">${r.has_reading ? `<button type="button" class="small danger" data-delete-reading="${r.meter_id}">Delete reading</button>` : ''}</td>
  </tr>`).join('');
  tbody.querySelectorAll('.curr-reading,.meter-reset').forEach((input) => input.addEventListener('input', () => recomputeReadingRow(input.closest('tr'))));
  tbody.querySelectorAll('.meter-reset').forEach((input) => input.addEventListener('change', () => recomputeReadingRow(input.closest('tr'))));
  tbody.querySelectorAll('[data-delete-reading]').forEach((btn) => btn.addEventListener('click', () => deleteReading(Number(btn.dataset.deleteReading))));
  tbody.querySelectorAll('tr').forEach(recomputeReadingRow);
  applyLanguage();
}

$('#refreshReadings').addEventListener('click', () => renderReadings().catch(showError));
$('#readingsMonth').addEventListener('change', () => renderReadings().catch(showError));
$('#readingsFloor').addEventListener('change', () => renderReadings().catch(showError));
$('#saveReadings').addEventListener('click', async () => {
  const month = $('#readingsMonth').value || todayMonth(); const readings = []; let invalid = false;
  $$('#readingsTable tbody tr').forEach((row) => {
    const input = row.querySelector('.curr-reading'); if (input.value === '') return; const value = Number(input.value); const prev = num(row.dataset.prev); const reset = row.querySelector('.meter-reset').checked;
    if (!Number.isFinite(value) || value < 0 || (!reset && value < prev)) { invalid = true; return; }
    readings.push({ meter_id: Number(row.dataset.meterId), current_reading: value, meter_reset: reset });
  });
  if (invalid) { showMessage('Fix readings lower than previous. Use "Meter reset / replaced" only if appropriate.', 'error'); return; }
  if (!readings.length) { showMessage('No readings entered.', 'error'); return; }
  try { const result = await api('POST', '/api/readings', { billing_month: month, readings }); showMessage(`Saved ${result.saved} readings for ${month}`); await renderReadings(); } catch (err) { showError(err); }
});

// ---------------------------------------------------------------------------
// Bills & invoices
// ---------------------------------------------------------------------------

async function renderBills() {
  const month = $('#billsMonth').value; const query = month ? `?month=${encodeURIComponent(month)}` : ''; const bills = await api('GET', `/api/bills${query}`);
  const t = bills.reduce((a, b) => { a.units += num(b.units_consumed); a.current += num(b.total_amount); a.arrears += num(b.arrears); a.due += num(b.amount_due); a.paid += num(b.paid_amount); a.outstanding += num(b.outstanding); a.overdue += b.is_overdue ? num(b.outstanding) : 0; return a; }, { units: 0, current: 0, arrears: 0, due: 0, paid: 0, outstanding: 0, overdue: 0 });
  $('#billsTotals').innerHTML = `
    <div class="stat"><span class="stat-value">${bills.length}</span><span class="stat-label">Bills</span></div>
    <div class="stat"><span class="stat-value">${fmt(t.units)}</span><span class="stat-label">Units</span></div>
    <div class="stat"><span class="stat-value">${moneyHTML(t.due)}</span><span class="stat-label">Amount due</span></div>
    <div class="stat"><span class="stat-value">${moneyHTML(t.paid)}</span><span class="stat-label">Paid</span></div>
    <div class="stat"><span class="stat-value">${moneyHTML(t.outstanding)}</span><span class="stat-label">Outstanding</span></div>
    <div class="stat"><span class="stat-value">${moneyHTML(t.overdue)}</span><span class="stat-label">Overdue</span></div>`;
  $('#billsEmpty').hidden = bills.length > 0;
  const tbody = $('#billsTable tbody');
  tbody.innerHTML = bills.map((b) => `<tr>
    <td>${invoiceNo(b)}</td><td>${esc(b.billing_month)}</td><td><strong>${esc(b.unit_number)}</strong></td><td>${esc(b.unit_name || b.shop_name)}</td><td>${esc(b.tenant_name)}</td><td class="num">${fmt(b.units_consumed)}</td><td class="num">${moneyHTML(b.total_amount)}</td><td class="num">${moneyHTML(b.arrears)}</td><td class="num">${moneyHTML(b.amount_due)}</td><td class="num">${moneyHTML(b.paid_amount)}</td><td class="num">${moneyHTML(b.outstanding)}</td><td>${esc(b.due_date || '—')}</td><td>${statusPill(b.payment_status)}${b.is_overdue ? '<span class="pill overdue">Overdue</span>' : ''}</td>
    <td class="no-print actions">
      ${b.payment_status === 'Paid' ? `<button class="small" data-unpaid="${b.bill_id}">Undo paid</button>` : `<button class="small primary" data-pay="${b.bill_id}">Mark paid</button><button class="small" data-partial="${b.bill_id}">Partial</button>`}
      <button class="small" data-print="${b.bill_id}">Print</button>
      ${isAdmin() ? `<button class="small danger" data-delete-bill="${b.bill_id}">Delete</button>` : ''}
    </td></tr>`).join('');
  tbody.querySelectorAll('[data-pay]').forEach((btn) => btn.addEventListener('click', () => payBill(Number(btn.dataset.pay))));
  tbody.querySelectorAll('[data-partial]').forEach((btn) => btn.addEventListener('click', () => payBillPartial(Number(btn.dataset.partial))));
  tbody.querySelectorAll('[data-unpaid]').forEach((btn) => btn.addEventListener('click', () => markUnpaid(Number(btn.dataset.unpaid))));
  tbody.querySelectorAll('[data-print]').forEach((btn) => btn.addEventListener('click', () => printBill(Number(btn.dataset.print))));
  tbody.querySelectorAll('[data-delete-bill]').forEach((btn) => btn.addEventListener('click', () => deleteBill(Number(btn.dataset.deleteBill))));
  if (isAdmin()) $('#exportBillsCsv').href = '/api/export/bills.csv' + (month ? `?month=${encodeURIComponent(month)}` : '');
  applyLanguage();
}

async function payBill(id) { try { await api('POST', `/api/bills/${id}/pay`, {}); showMessage('Bill marked paid'); await renderBills(); } catch (err) { showError(err); } }
async function payBillPartial(id) {
  try { const bill = await api('GET', `/api/bills/${id}`); const answer = prompt(`${t('Total paid amount for this bill')} (${t('Amount due')} ${fmt(bill.amount_due)}):`, fmt(bill.paid_amount)); if (answer === null) return; const paidAmount = Number(answer); if (!Number.isFinite(paidAmount) || paidAmount < 0) throw new Error('Invalid paid amount.'); await api('POST', `/api/bills/${id}/pay`, { paid_amount: paidAmount }); showMessage('Payment recorded'); await renderBills(); } catch (err) { showError(err); }
}
async function markUnpaid(id) { try { await api('POST', `/api/bills/${id}/unpaid`, {}); await renderBills(); } catch (err) { showError(err); } }

async function deleteBill(id) {
  if (!confirm(t('Permanently delete this generated bill? All readings for that unit and month are removed, payment data is lost, and later arrears are recalculated.'))) return;
  try { await api('DELETE', `/api/bills/${id}`); await renderBills(); showMessage('Bill permanently deleted'); } catch (err) { showError(err); }
}

function invoiceHTML(bill, compact = false) {
  const s = bill.settings || settings; const building = esc(s.building_name || 'Building'); const address = esc(s.address || ''); const cur = settings; settings = s;
  const energy = num(bill.units_consumed) * num(bill.rate_per_unit); const meterRows = (bill.meter_details || []).map((m) => `<tr><td>${esc(m.meter_serial_no)}</td><td>${esc(m.meter_type)}</td><td class="num">${fmt(m.previous_reading)}</td><td class="num">${fmt(m.current_reading)}</td><td class="num">${fmt(m.units_consumed)}</td></tr>`).join('');
  if (compact) {
    const html = `<div class="invoice compact"><div class="invoice-head"><div><h1>Electricity Bill</h1><p class="muted">${building}</p><p><strong>${esc(bill.unit_number)}</strong> ${esc(bill.unit_name)}</p></div><div class="invoice-meta"><p><strong>Bill No:</strong> ${invoiceNo(bill)}</p><p>${esc(bill.billing_month)}</p><p>${esc(bill.payment_status)}</p></div></div>
      <table class="invoice-shop"><tr><td><strong>Tenant</strong></td><td>${esc(bill.tenant_name)}</td><td><strong>Floor</strong></td><td>${bill.floor_number}</td></tr><tr><td><strong>Unit type</strong></td><td>${esc(bill.unit_type)}</td><td><strong>Phone</strong></td><td>${esc(bill.tenant_phone)}</td></tr></table>
      <table class="invoice-lines"><tbody><tr><td>Units consumed</td><td class="num">${fmt(bill.units_consumed)} kWh</td></tr><tr><td>Rate per kWh + fixed</td><td class="num">${moneyHTML(bill.rate_per_unit)} + ${moneyHTML(bill.fixed_service_fee)}</td></tr><tr><td>Current charges</td><td class="num">${moneyHTML(bill.total_amount)}</td></tr><tr><td>Arrears</td><td class="num">${moneyHTML(bill.arrears)}</td></tr><tr><td><strong>Amount due</strong></td><td class="num"><strong>${moneyHTML(bill.amount_due)}</strong></td></tr><tr><td>Paid</td><td class="num">${moneyHTML(bill.paid_amount)}</td></tr><tr><td><strong>Outstanding</strong></td><td class="num"><strong>${moneyHTML(bill.outstanding)}</strong></td></tr></tbody></table>
      <p><strong>Due date:</strong> ${esc(bill.due_date || '—')}</p></div>`;
    settings = cur; return html;
  }
  const html = `<div class="invoice"><div class="invoice-head"><div><h1>Electricity Bill</h1><p class="muted">${building}</p>${address ? `<p class="muted">${address}</p>` : ''}</div><div class="invoice-meta"><p><strong>Bill No:</strong> ${invoiceNo(bill)}</p><p><strong>Billing month:</strong> ${esc(bill.billing_month)}</p><p><strong>Status:</strong> ${esc(bill.payment_status)}</p></div></div>
    <table class="invoice-shop"><tr><td><strong>Unit</strong></td><td>${esc(bill.unit_number)}</td><td><strong>Shop / unit name</strong></td><td>${esc(bill.unit_name)}</td></tr><tr><td><strong>Floor</strong></td><td>${bill.floor_number}</td><td><strong>Unit type</strong></td><td>${esc(bill.unit_type)}</td></tr><tr><td><strong>Tenant</strong></td><td>${esc(bill.tenant_name)}</td><td><strong>Phone</strong></td><td>${esc(bill.tenant_phone)}</td></tr></table>
    ${meterRows ? `<h2>Meter readings</h2><table class="invoice-lines"><thead><tr><th>Meter</th><th>Type</th><th class="num">Previous</th><th class="num">Current</th><th class="num">Units kWh</th></tr></thead><tbody>${meterRows}</tbody></table>` : ''}
    <table class="invoice-lines"><thead><tr><th>Description</th><th class="num">Detail</th><th class="num">Amount</th></tr></thead><tbody><tr><td>Electricity consumption</td><td class="num">${fmt(bill.units_consumed)} kWh × ${moneyHTML(bill.rate_per_unit)}</td><td class="num">${moneyHTML(round2(energy))}</td></tr>${num(bill.fixed_service_fee) ? `<tr><td>Fixed service fee</td><td class="num">—</td><td class="num">${moneyHTML(bill.fixed_service_fee)}</td></tr>` : ''}</tbody><tfoot><tr><td colspan="2">Current charges</td><td class="num">${moneyHTML(bill.total_amount)}</td></tr><tr><td colspan="2">Previous arrears</td><td class="num">${moneyHTML(bill.arrears)}</td></tr><tr><td colspan="2"><strong>Total amount due</strong></td><td class="num"><strong>${moneyHTML(bill.amount_due)}</strong></td></tr><tr><td colspan="2">Paid</td><td class="num">${moneyHTML(bill.paid_amount)}</td></tr><tr><td colspan="2"><strong>Outstanding</strong></td><td class="num"><strong>${moneyHTML(bill.outstanding)}</strong></td></tr></tfoot></table>
    <p><strong>Due date:</strong> ${esc(bill.due_date || '—')}${bill.paid_date ? ` · <strong>Paid date:</strong> ${esc(bill.paid_date)}` : ''}</p></div>`;
  settings = cur; return html;
}

async function printBill(id) { try { const bill = await api('GET', `/api/bills/${id}`); const printArea = $('#printArea'); printArea.classList.remove('multi-print'); printArea.innerHTML = invoiceHTML(bill); applyLanguage(); window.print(); } catch (err) { showError(err); } }

async function printFourPerPage(monthOverride = null) {
  try {
    const month = monthOverride ?? $('#billsMonth').value; const query = month ? `?month=${encodeURIComponent(month)}` : ''; const bills = await api('GET', `/api/bills${query}`);
    if (!bills.length) { showMessage('No bills to print.', 'error'); return; }
    const detailed = await Promise.all(bills.map((bill) => api('GET', `/api/bills/${bill.bill_id}`)));
    const chunks = []; for (let i = 0; i < detailed.length; i += 4) chunks.push(detailed.slice(i, i + 4));
    const pages = chunks.map((chunk) => `<section class="print-page">${chunk.map((bill) => invoiceHTML(bill, true)).join('')}</section>`).join('');
    const printArea = $('#printArea'); printArea.classList.add('multi-print'); printArea.innerHTML = pages; applyLanguage(); window.print();
  } catch (err) { showError(err); }
}

$('#printFourPerPage').addEventListener('click', () => printFourPerPage());
$('#refreshBills').addEventListener('click', () => renderBills().catch(showError));
$('#billsMonth').addEventListener('change', () => renderBills().catch(showError));
$('#clearBillsMonth').addEventListener('click', () => { $('#billsMonth').value = ''; renderBills(); });
$('#billsMonth').value = todayMonth();

// ---------------------------------------------------------------------------
// Offline Senior Electricity MIS Agent
// ---------------------------------------------------------------------------

function formatAgentMarkdown(text) { return esc(text || '').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\n/g, '<br>'); }

function appendAgentMessage(role, result) {
  const chat = $('#agentChat'); if (!chat) return;
  const text = typeof result === 'string' ? result : (result.reply || ''); const id = `agent-msg-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let extra = '';
  if (result?.download_url) { const href=result.download_url; const label=result.pdf ? 'Open / Download PDF' : 'Download export'; extra += `<p><a class="button primary" href="${esc(href)}" ${result.pdf ? 'download' : 'download'}>${label}</a></p>`; }
  if (result?.pdf?.file_name) extra += `<p class="hint">Saved securely: <code>${esc(result.pdf.file_name)}</code> · ${fmt((result.pdf.bytes || 0) / 1024)} KB</p>`;
  if (result?.suggested_command) extra += `<p><button type="button" class="small danger" data-suggested="${esc(result.suggested_command)}">Confirm exact command</button></p>`;
  if (result?.data && (Array.isArray(result.data) || typeof result.data === 'object')) extra += `<details><summary>View returned data</summary><pre>${esc(JSON.stringify(result.data, null, 2))}</pre></details>`;
  const div = document.createElement('div'); div.className = `agent-message ${role}${result?.requires_confirmation ? ' confirmation' : ''}`; div.id=id; div.innerHTML = `<div class="agent-bubble">${formatAgentMarkdown(text)}${extra}</div>`; chat.appendChild(div); chat.scrollTop=chat.scrollHeight;
  div.querySelectorAll('[data-suggested]').forEach((btn)=>btn.addEventListener('click',()=>{$('#agentInput').value=btn.dataset.suggested; sendAgentMessage(btn.dataset.suggested);}));
}

async function renderAgent() {
  const chat=$('#agentChat'); if(!chat)return;
  if(!chat.children.length){appendAgentMessage('agent',{reply:'**Senior Electricity MIS Agent ready.**\n\nI work offline with safe building-management tools and practical checks. Type `help`, or try `list shops`.'});}
  await renderAgentAudit(); applyLanguage();
}

async function renderAgentAudit() {
  if(!isAdmin() || !$('#agentAuditTable'))return; const rows=await api('GET','/api/agent/audit?limit=50'); const tbody=$('#agentAuditTable tbody');
  tbody.innerHTML=rows.length?rows.map((a)=>`<tr><td>${esc(a.created_at)}</td><td>${esc(a.username)}</td><td><code>${esc(a.command)}</code></td><td>${esc((a.response||'').slice(0,240))}</td><td>${a.success?'Yes':'No'}</td></tr>`).join(''):'<tr><td colspan="5" class="empty">No agent actions yet.</td></tr>';applyLanguage();
}

async function sendAgentMessage(message) {
  const clean=String(message||'').trim();if(!clean)return; appendAgentMessage('user',{reply:clean});$('#agentInput').value='';
  try {
    const result=await api('POST','/api/agent',{message:clean});appendAgentMessage('agent',result);
    if(result.client_action==='print4')await printFourPerPage(result.month);if(result.client_action==='printMonth')await printMonth(result.month);if(result.client_action==='printBill')await printBill(result.bill_id);
    if(result.pdf&&$('#view-monthly')&&!$('#view-monthly').hidden)await renderSavedPdfs();
    await renderAgentAudit();applyLanguage();
  } catch(err){appendAgentMessage('agent',{reply:`**Could not execute safely.** ${err.message}`});showError(err);}
}

$('#agentForm').addEventListener('submit',(e)=>{e.preventDefault();sendAgentMessage($('#agentInput').value);});
$('#clearAgentChat').addEventListener('click',()=>{$('#agentChat').innerHTML='';renderAgent();});
$('#refreshAgentAudit').addEventListener('click',()=>renderAgentAudit().catch(showError));
$$('[data-command]').forEach((btn)=>btn.addEventListener('click',()=>{$('#agentInput').value=btn.dataset.command;sendAgentMessage(btn.dataset.command);}));

// ---------------------------------------------------------------------------
// Monthly Separate Records + securely saved PDFs
// ---------------------------------------------------------------------------

function monthTitle(month) {
  const [year, mon] = String(month).split('-').map(Number); if (!year || !mon) return month;
  return new Date(Date.UTC(year, mon - 1, 1)).toLocaleString(currentLanguage === 'fa' ? 'fa-AF' : 'en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function groupBillsByMonth(bills) {
  const groups = new Map();
  for (const bill of bills || []) { const month = bill.billing_month || ''; if (!month) continue; if (!groups.has(month)) groups.set(month, []); groups.get(month).push(bill); }
  return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([month, monthBills]) => ({ month, bills: monthBills.sort((a, b) => String(a.unit_number).localeCompare(String(b.unit_number))) }));
}

async function renderMonthlySeparate() {
  const bills = await api('GET', '/api/bills'); const months = groupBillsByMonth(bills); $('#monthlySeparateEmpty').hidden = months.length > 0;
  $('#monthlySeparateRecords').innerHTML = months.map(({ month, bills: monthBills }) => {
    const totals = monthBills.reduce((a, b) => { a.units += num(b.units_consumed); a.current += num(b.total_amount); a.arrears += num(b.arrears); a.due += num(b.amount_due); a.paid += num(b.paid_amount); a.outstanding += num(b.outstanding); return a; }, { units: 0, current: 0, arrears: 0, due: 0, paid: 0, outstanding: 0 });
    return `<article class="card monthly-separate-record" data-month="${esc(month)}"><header class="monthly-separate-head"><div><h3>${esc(monthTitle(month))}</h3><p class="muted">${esc(month)} · independent monthly record · ${monthBills.length} shop(s)</p></div><span class="pill paid">${moneyHTML(totals.due)} due</span></header>
      <div class="stats monthly-mini-stats"><div class="stat"><span class="stat-label">kWh</span><span class="stat-value">${fmt(totals.units)}</span></div><div class="stat"><span class="stat-label">Current</span><span class="stat-value">${moneyHTML(totals.current)}</span></div><div class="stat"><span class="stat-label">Arrears</span><span class="stat-value">${moneyHTML(totals.arrears)}</span></div><div class="stat"><span class="stat-label">Paid</span><span class="stat-value">${moneyHTML(totals.paid)}</span></div><div class="stat"><span class="stat-label">Outstanding</span><span class="stat-value">${moneyHTML(totals.outstanding)}</span></div></div>
      <div class="table-wrap"><table><thead><tr><th>Shop / unit</th><th>Name</th><th>Tenant</th><th class="num">Units</th><th class="num">Current</th><th class="num">Arrears</th><th class="num">Amount due</th><th class="num">Paid</th><th class="num">Outstanding</th><th>Status</th></tr></thead><tbody>${monthBills.map((b) => `<tr><td><strong>${esc(b.unit_number)}</strong></td><td>${esc(b.unit_name)}</td><td>${esc(b.tenant_name)}</td><td class="num">${fmt(b.units_consumed)}</td><td class="num">${moneyHTML(b.total_amount)}</td><td class="num">${moneyHTML(b.arrears)}</td><td class="num">${moneyHTML(b.amount_due)}</td><td class="num">${moneyHTML(b.paid_amount)}</td><td class="num">${moneyHTML(b.outstanding)}</td><td>${statusPill(b.payment_status)}</td></tr>`).join('')}</tbody><tfoot><tr><td colspan="3">Monthly total</td><td class="num">${fmt(totals.units)}</td><td class="num">${moneyHTML(totals.current)}</td><td class="num">${moneyHTML(totals.arrears)}</td><td class="num">${moneyHTML(totals.due)}</td><td class="num">${moneyHTML(totals.paid)}</td><td class="num">${moneyHTML(totals.outstanding)}</td><td></td></tr></tfoot></table></div>
      <div class="form-actions no-print monthly-actions"><button type="button" data-monthly-print="${esc(month)}">Print month</button><button type="button" data-monthly-print4="${esc(month)}">Print 4 per page</button>${isAdmin() ? `<a class="button" href="/api/pdf/monthly/${encodeURIComponent(month)}" download>Save month PDF</a><a class="button" href="/api/pdf/report/monthly/${encodeURIComponent(month)}" download>Monthly summary PDF</a><a class="button" href="/api/export/bills.csv?month=${encodeURIComponent(month)}" download>CSV</a>` : ''}</div></article>`;
  }).join('');

  $$('[data-monthly-print]').forEach((btn) => btn.addEventListener('click', () => printMonthlyRecords(btn.dataset.monthlyPrint, false)));
  $$('[data-monthly-print4]').forEach((btn) => btn.addEventListener('click', () => printMonthlyRecords(btn.dataset.monthlyPrint4, true)));
  applyLanguage();
}

async function renderSavedPdfs() {
  if (!isAdmin()) return;
  const pdfs = await api('GET', '/api/pdfs'); const tbody = $('#savedPdfsTable tbody');
  tbody.innerHTML = pdfs.length ? pdfs.map((p) => `<tr><td>${esc(p.file_name)}</td><td>${esc(new Date(p.saved_at).toLocaleString(currentLanguage === 'fa' ? 'fa-AF' : 'en-US'))}</td><td class="num">${fmt(p.bytes / 1024)} KB</td><td class="no-print"><a class="button small" href="/api/pdfs/${encodeURIComponent(p.file_name)}" target="_blank" rel="noopener">Open / Download</a></td></tr>`).join('') : '<tr><td colspan="4" class="empty">No saved PDFs yet.</td></tr>';
  applyLanguage();
}

async function printMonthlyRecords(month, fourUp = false) {
  try { if (fourUp) await printFourPerPage(month); else await printMonth(month); } catch (err) { showError(err); }
}

async function printMonth(month) {
  const bills = await api('GET', `/api/bills?month=${encodeURIComponent(month)}`); if (!bills.length) { showMessage('No bills to print.', 'error'); return; }
  const detailed = await Promise.all(bills.map((bill) => api('GET', `/api/bills/${bill.bill_id}`))); const printArea = $('#printArea'); printArea.classList.remove('multi-print'); printArea.innerHTML = detailed.map((bill) => invoiceHTML(bill)).join(''); applyLanguage(); window.print();
}

$('#refreshMonthlySeparate').addEventListener('click', () => renderMonthlySeparate().catch(showError));
$('#refreshSavedPdfs').addEventListener('click', () => renderSavedPdfs().catch(showError));

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

async function renderMonthlyReport() {
  const monthInput = $('#reportMonth'); if (!monthInput.value) monthInput.value = todayMonth(); const month = monthInput.value;
  const r = await api('GET', `/api/report/monthly?month=${encodeURIComponent(month)}`); const t = r.totals;
  $('#reportCsv').href = `/api/export/bills.csv?month=${encodeURIComponent(month)}`;
  const stats = `<div class="stats">
    <div class="stat"><span class="stat-value">${r.total_shops}</span><span class="stat-label">Units</span></div>
    <div class="stat"><span class="stat-value">${r.billed_shops}</span><span class="stat-label">Bills</span></div>
    <div class="stat"><span class="stat-value">${fmt(r.meter_units_consumed)}</span><span class="stat-label">Meter kWh read</span></div>
    <div class="stat"><span class="stat-value">${fmt(r.units_billed_to_tenants)}</span><span class="stat-label">kWh billed</span></div>
    <div class="stat"><span class="stat-value">${moneyHTML(r.total_billed)}</span><span class="stat-label">Current charges</span></div>
    <div class="stat"><span class="stat-value">${moneyHTML(r.total_collected)}</span><span class="stat-label">Collected</span></div>
    <div class="stat"><span class="stat-value">${moneyHTML(r.total_outstanding)}</span><span class="stat-label">Outstanding</span></div>
    <div class="stat"><span class="stat-value">${moneyHTML(t.overdue_amount)}</span><span class="stat-label">Overdue</span></div>
  </div>`;
  let table = '<p class="empty">No bills for this month.</p>';
  if (r.bills.length) table = `<div class="table-wrap"><table><thead><tr><th>Unit</th><th>Tenant</th><th class="num">Units</th><th class="num">Current</th><th class="num">Arrears</th><th class="num">Due</th><th class="num">Paid</th><th class="num">Outstanding</th><th>Status</th></tr></thead><tbody>${r.bills.map((b) => `<tr><td>${esc(b.unit_number)}</td><td>${esc(b.tenant_name)}</td><td class="num">${fmt(b.units_consumed)}</td><td class="num">${moneyHTML(b.total_amount)}</td><td class="num">${moneyHTML(b.arrears)}</td><td class="num">${moneyHTML(b.amount_due)}</td><td class="num">${moneyHTML(b.paid_amount)}</td><td class="num">${moneyHTML(b.outstanding)}</td><td>${statusPill(b.payment_status)}</td></tr>`).join('')}</tbody></table></div>`;
  const unbilled = r.unbilled_shops.length ? `<p class="hint"><strong>Unbilled units:</strong> ${r.unbilled_shops.map((u) => esc(u.unit_number)).join(', ')}</p>` : '';
  const floors = r.by_floor.length ? `<h3>By floor</h3><div class="table-wrap"><table><thead><tr><th>Floor</th><th class="num">Units</th><th class="num">Billed</th><th class="num">Outstanding</th></tr></thead><tbody>${r.by_floor.map((f) => `<tr><td>${f.floor_number}</td><td class="num">${fmt(f.total_units)}</td><td class="num">${moneyHTML(f.total_amount)}</td><td class="num">${moneyHTML(f.outstanding)}</td></tr>`).join('')}</tbody></table></div>` : '';
  $('#monthlyReport').innerHTML = stats + table + unbilled + floors;
  applyLanguage();
}

async function renderShopLedger() {
  const picker = $('#ledgerUnit'); if (!picker || !picker.value) { $('#unitLedger').innerHTML = '<p class="empty">No units yet.</p>'; applyLanguage(); return; }
  const id = picker.value; const ledger = await api('GET', `/api/report/unit/${id}`); const t = ledger.totals; const u = ledger.unit;
  let table = '<p class="empty">No bills for this unit.</p>';
  if (ledger.bills.length) table = `<div class="table-wrap"><table><thead><tr><th>Month</th><th class="num">Units</th><th class="num">Current</th><th class="num">Arrears</th><th class="num">Due</th><th class="num">Paid</th><th class="num">Outstanding</th><th>Status</th></tr></thead><tbody>${ledger.bills.map((b) => `<tr><td>${esc(b.billing_month)}</td><td class="num">${fmt(b.units_consumed)}</td><td class="num">${moneyHTML(b.total_amount)}</td><td class="num">${moneyHTML(b.arrears)}</td><td class="num">${moneyHTML(b.amount_due)}</td><td class="num">${moneyHTML(b.paid_amount)}</td><td class="num">${moneyHTML(b.outstanding)}</td><td>${statusPill(b.payment_status)}</td></tr>`).join('')}</tbody><tfoot><tr><td>Total</td><td class="num">${fmt(t.total_units)}</td><td class="num">${moneyHTML(t.total_amount)}</td><td class="num">${moneyHTML(t.total_arrears)}</td><td class="num">${moneyHTML(t.total_amount + t.total_arrears)}</td><td class="num">${moneyHTML(t.total_paid)}</td><td class="num">${moneyHTML(t.total_outstanding)}</td><td></td></tr></tfoot></table></div>`;
  const tenantHistory = ledger.tenant_history.length ? `<p class="hint"><strong>Tenant history:</strong> ${ledger.tenant_history.map((x) => `${esc(x.full_name)} (${esc(x.move_in_date || '?')}→${esc(x.move_out_date || 'current')})`).join('; ')}</p>` : '';
  $('#unitLedger').innerHTML = `<p class="hint"><strong>${esc(u.unit_number)}</strong> ${esc(u.unit_name)} · Floor ${u.floor_number} · ${esc(u.unit_type)} · Rate ${moneyHTML(u.rate_per_unit)} + ${moneyHTML(u.fixed_service_fee)}</p>${tenantHistory}${table}`;
  applyLanguage();
}

$('#refreshReport').addEventListener('click', () => renderMonthlyReport().catch(showError));
$('#reportMonth').addEventListener('change', () => renderMonthlyReport().catch(showError));
$('#refreshLedger').addEventListener('click', () => renderShopLedger().catch(showError));
$('#ledgerUnit').addEventListener('change', () => renderShopLedger().catch(showError));

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

function monthlyTrendFromBills(bills) {
  const byMonth = new Map();
  for (const bill of bills || []) {
    const month = bill.billing_month || ''; if (!month) continue;
    const row = byMonth.get(month) || { month, billed: 0, paid: 0, outstanding: 0, kwh: 0, arrears: 0, amount_due: 0 };
    row.billed = round2(row.billed + num(bill.total_amount));
    row.paid = round2(row.paid + num(bill.paid_amount));
    row.outstanding = round2(row.outstanding + num(bill.outstanding));
    row.kwh = round2(row.kwh + num(bill.units_consumed));
    row.arrears = round2(row.arrears + num(bill.arrears));
    row.amount_due = round2(row.amount_due + num(bill.amount_due));
    byMonth.set(month, row);
  }
  return Array.from(byMonth.values()).sort((a, b) => a.month.localeCompare(b.month));
}

function renderMonthlyTrend(monthly) {
  if (!monthly.length) return '<p class="empty">No monthly data available.</p>';
  const max = Math.max(...monthly.map((m) => num(m.billed)), 1);
  const columns = monthly.map((m) => `
    <div class="monthly-trend-col" title="${esc(m.month)}">
      <span class="monthly-value">${moneyHTML(m.billed)}</span>
      <div class="monthly-bars"><i class="billed" style="height:${Math.max(3, num(m.billed) / max * 100)}%"></i><i class="paid" style="height:${Math.max(3, num(m.paid) / max * 100)}%"></i><i class="outstanding" style="height:${Math.max(3, num(m.outstanding) / max * 100)}%"></i></div>
      <strong>${esc(m.month)}</strong><small>${fmt(m.kwh)} kWh</small>
    </div>`).join('');
  return `<div class="monthly-trend-scroll"><div class="monthly-trend-plot">${columns}</div></div><div class="chart-legend"><span><i class="billed"></i>Billed</span><span><i class="paid"></i>Paid</span><span><i class="outstanding"></i>Outstanding</span></div>`;
}

async function renderDashboard() {
  const monthInput = $('#dashboardMonth'); if (!monthInput.value) monthInput.value = todayMonth(); const month = monthInput.value;
  const [d, allBills] = await Promise.all([
    api('GET', `/api/dashboard?month=${encodeURIComponent(month)}`),
    api('GET', '/api/bills'),
  ]);
  const billed = num(d.total_billed_this_month); const collected = num(d.total_collected_this_month);
  const collectionRate = billed > 0 ? Math.min(100, round2((collected / billed) * 100)) : 0;
  const overdue = d.bills.filter((b) => b.is_overdue).sort((a, b) => num(b.outstanding) - num(a.outstanding));
  const overdueTop = overdue.slice(0, 12); const unbilled = d.unbilled_shops || [];

  const kpi = (label, value, note, icon, tone = '') => `
    <article class="stat kpi ${tone}"><div class="kpi-icon">${icon}</div><div class="kpi-copy"><span class="stat-label">${esc(label)}</span><span class="stat-value">${value}</span><small>${esc(note || '')}</small></div></article>`;

  $('#dashboardStats').innerHTML = [
    kpi('Units', d.total_units, `${d.occupied_units} Occupied · ${d.vacant_units} Vacant`, '🏢'),
    kpi('Active meters', d.active_meters, `${d.floors || 0} Floor`, '⚡', 'accent'),
    kpi('kWh read', fmt(d.meter_units_consumed), `${fmt(d.units_billed_to_tenants)} kWh billed`, '📊'),
    kpi('Billed this month', moneyHTML(d.total_billed_this_month), 'Current charges', '🧾', 'primary'),
    kpi('Collected', moneyHTML(d.total_collected_this_month), `${fmt(collectionRate)}% collection`, '✓', 'success'),
    kpi('Outstanding this month', moneyHTML(d.outstanding_this_month), 'Remaining on monthly bills', '⏳', 'warning'),
    kpi('Total arrears', moneyHTML(d.total_arrears_all_time), 'Carried + current outstanding', '📌', 'danger'),
    kpi('Overdue', moneyHTML(d.overdue_amount_all_time), `${overdue.length} invoice(s)`, '🔔', 'danger'),
    kpi('Unbilled units', unbilled.length, 'No bill generated', '📝'),
  ].join('');

  const floors = (d.by_floor || []).slice().sort((a, b) => num(b.total_amount) - num(a.total_amount));
  const maxFloorAmount = Math.max(...floors.map((f) => num(f.total_amount)), 1);
  const floorChart = floors.length ? `<div class="bar-chart">${floors.map((f) => `
    <div class="bar-row"><span>Floor ${esc(f.floor_number)}</span><div class="bar-track"><i style="width:${Math.max(3, num(f.total_amount) / maxFloorAmount * 100)}%"></i></div><strong>${moneyHTML(f.total_amount)}</strong></div>`).join('')}</div>` : '<p class="empty">No data available.</p>';

  const attentionItems = [
    ...overdueTop.map((b) => `<li><span class="attention-dot danger"></span><div><strong>${esc(b.unit_number)}</strong><small>${esc(b.billing_month)} · Due ${esc(b.due_date || '—')}</small></div><b>${moneyHTML(b.outstanding)}</b></li>`),
    ...unbilled.slice(0, 8).map((u) => `<li><span class="attention-dot warning"></span><div><strong>${esc(u.unit_number)}</strong><small>Unbilled units</small></div><b>—</b></li>`),
  ].join('');

  const monthlyTrendData = monthlyTrendFromBills(allBills);
  const monthlyTrend = renderMonthlyTrend(monthlyTrendData);
  const monthlyChart = `<article class="card mini-card monthly-trend-card"><div class="card-header"><div><h3>Chart for every month</h3><p class="hint">All recorded months · billed, paid, outstanding, and kWh</p></div><span class="pill paid">${monthlyTrendData.length} ${t('month(s)')}</span></div>${monthlyTrend}</article>`;

  $('#dashboardDetails').innerHTML = `
    ${monthlyChart}
    <div class="dashboard-grid">
      <article class="card mini-card"><div class="card-header"><h3>Collection progress</h3><span class="pill paid">${fmt(collectionRate)}%</span></div><div class="progress-track large"><i style="width:${collectionRate}%"></i></div><div class="progress-meta"><span>${moneyHTML(collected)} Collected</span><span>${moneyHTML(billed)} Billed</span></div><p class="hint">Payments recorded on this month’s bills.</p></article>
      <article class="card mini-card"><div class="card-header"><h3>Revenue by floor</h3></div>${floorChart}</article>
      <article class="card mini-card attention"><div class="card-header"><h3>Needs attention</h3><span class="pill overdue">${overdue.length + unbilled.length}</span></div>${attentionItems ? `<ul class="attention-list">${attentionItems}</ul>` : '<p class="empty">No overdue invoices. No unbilled units.</p>'}</article>
    </div>
    ${overdue.length ? `<article class="card mini-card"><div class="card-header"><h3>Overdue invoices</h3><a class="button small" href="#bills" id="dashboardOverdueLink">View bills</a></div><div class="table-wrap"><table><thead><tr><th>Unit</th><th>Month</th><th>Due</th><th class="num">Outstanding</th></tr></thead><tbody>${overdueTop.map((b) => `<tr><td>${esc(b.unit_number)}</td><td>${esc(b.billing_month)}</td><td>${esc(b.due_date)}</td><td class="num">${moneyHTML(b.outstanding)}</td></tr>`).join('')}</tbody></table></div></article>` : ''}`;
  $('#dashboardOverdueLink')?.addEventListener('click', (e) => { e.preventDefault(); $('#billsMonth').value = ''; showView('bills'); });
  applyLanguage();
}

$('#refreshDashboard').addEventListener('click', () => renderDashboard().catch(showError));
$('#dashboardMonth').addEventListener('change', () => renderDashboard().catch(showError));

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function bootApp() {
  $('#loginScreen').hidden = true; $('#appShell').hidden = false; applyRole();
  await loadSettings(); $('#buildingTitle').textContent = settings.building_name || 'Electricity Billing';
  await loadUnits();
  $('#readingsMonth').value = todayMonth(); $('#reportMonth').value = todayMonth(); $('#dashboardMonth').value = todayMonth(); $('#billsMonth').value = todayMonth();
  showView(isAdmin() ? 'dashboard' : 'readings');
}

(async function boot() {
  applyLanguage();
  try {
    const result = await api('GET', '/api/me'); currentUser = result.user;
    if (currentUser) await bootApp(); else { $('#appShell').hidden = true; $('#loginScreen').hidden = false; applyLanguage(); }
  } catch { $('#appShell').hidden = true; $('#loginScreen').hidden = false; applyLanguage(); }
})();
