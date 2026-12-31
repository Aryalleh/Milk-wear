// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
// صف چاپ سمت سرور + عکس‌برداری از اسناد برای پرینت‌ایجنت (ESC/POS 80mm)
import { orderAccount } from './account.js';
import crypto from 'crypto';
import { pool } from './db.js';
import { toJalaliDate, toJalaliDateTime } from './util.js';

// ---------- تنظیمات عمومی (کلید/مقدار) ----------
export async function getSettings() {
  const [rows] = await pool.query("SELECT `key`, value_json FROM settings WHERE scope='global'");
  const map = {};
  for (const r of rows) {
    try { map[r.key] = typeof r.value_json === 'string' ? JSON.parse(r.value_json) : r.value_json; }
    catch { map[r.key] = r.value_json; }
  }
  return map;
}

// گزینه‌های نمایشِ فاکتور/بارنامه («تنظیمات ← چاپ»): کدِ مشتری کنارِ نام، و QR پایینِ سند
export async function docPrefs(kind) {
  const s = await getSettings();
  return kind === 'waybill'
    ? { show_code: s.waybill_show_code !== false, show_qr: s.waybill_show_qr !== false }
    : { show_code: s.receipt_show_code === true, show_qr: s.receipt_show_qr !== false };
}

// upsert امن (به یکتاییِ scope_id=NULL تکیه نمی‌کند)
export async function setSetting(key, value) {
  const [r] = await pool.query(
    "UPDATE settings SET value_json = ? WHERE scope='global' AND `key` = ?",
    [JSON.stringify(value), key]);
  if (!r.affectedRows) {
    await pool.query(
      "INSERT INTO settings (scope, scope_id, `key`, value_json) VALUES ('global', NULL, ?, ?)",
      [key, JSON.stringify(value)]);
  }
}

// توکن ایجنت (در صورت نبود، یک‌بار ساخته و ذخیره می‌شود)
export async function getAgentToken() {
  const s = await getSettings();
  if (s.agent_token) return s.agent_token;
  const t = crypto.randomBytes(24).toString('hex');
  await setSetting('agent_token', t);
  return t;
}

// آدرس پایهٔ عمومی برای QR و لینک فاکتور: اول از «تنظیمات → چاپ»، بعد از APP_PUBLIC_URL در .env
export async function publicBaseUrl() {
  let s = {};
  try { s = await getSettings(); } catch { /* ignore */ }
  const v = String(s.public_base_url || process.env.APP_PUBLIC_URL || '').trim();
  return v.replace(/\/+$/, '');
}

async function qrUrl(token) {
  if (!token) return null;
  const base = await publicBaseUrl();
  return base ? `${base}/r/${token}` : `/r/${token}`;
}

// ---------- عکس‌برداری اسناد ----------
// ردیفِ «تخفیف» در اقلامِ چاپ (برای رسمِ سبکِ ایجنتِ فعلی، بدون تغییرِ ایجنت) — مبلغِ منفی
function discountRow(o) {
  const d = Number(o?.discount_amount || 0);
  if (!d) return [];
  const pct = o.discount_pct != null ? Number(o.discount_pct) : null;
  return [{ name: 'تخفیف' + (pct ? ` (${pct.toLocaleString('fa-IR')}٪)` : ''), qty: 1, unit: '', price: -d, amount: -d }];
}

export async function buildWaybillPayload(orderId) {
  const [[order]] = await pool.query('SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL', [orderId]);
  if (!order) return null;
  const [[person]] = await pool.query(
    'SELECT person_code, fullname, mobile, address FROM persons WHERE id = ?', [order.person_id]);
  const [[branch]] = await pool.query(
    'SELECT id, name, phone, address FROM branches WHERE id = ?', [order.branch_id]);
  const [items] = await pool.query(
    `SELECT oi.quantity, oi.unit_price, oi.amount, p.name AS product_name, u.symbol AS unit
       FROM order_items oi JOIN products p ON p.id = oi.product_id
       LEFT JOIN units u ON u.id = p.unit_id WHERE oi.order_id = ?`, [orderId]);
  const [[receipt]] = await pool.query(
    'SELECT public_token FROM receipts WHERE order_id = ? ORDER BY id DESC LIMIT 1', [orderId]);

  // بدهیِ قبل/بعدِ همین بارنامه — همان محاسبهٔ فاکتور (بر اساسِ تاریخِ روز، با پرداخت‌های همراه و بعدی)
  const acc = await orderAccount(orderId).catch(() => null);
  const [[ab]] = await pool.query('SELECT current_balance FROM account_balances WHERE person_id=?', [order.person_id]);
  const cur = Number(ab?.current_balance || 0);
  const balanceBefore = acc ? acc.previous : cur;
  const balanceAfter = acc ? acc.after : cur;

  const prefs = await docPrefs('waybill');
  return {
    branch_id: order.branch_id,
    payload: {
      doc: 'waybill', title: 'بارنامه',
      branch: { name: 'لبنیات سنتی کلاچی', phone: branch?.phone || '', address: branch?.address || '' },
      order_no: order.order_no,
      waybill_no: order.waybill_no || order.order_no,
      date_jalali: toJalaliDate(order.ordered_at || order.created_at),
      receiver: person?.fullname || '', person_code: (prefs.show_code && person?.person_code) || '',
      mobile: person?.mobile || '',
      destination: order.destination || person?.address || '',
      items: items.map((i) => ({
        name: i.product_name, qty: Number(i.quantity), unit: i.unit || '',
        price: Number(i.unit_price), amount: Number(i.amount),
      })).concat(discountRow(order)),
      discount: Number(order.discount_amount || 0),
      total: Number(order.total_amount),
      balance_before: balanceBefore,
      balance_after: balanceAfter,
      paid: acc ? acc.paid : 0,
      // QR بارنامه به فاکتورِ همین سفارش اشاره می‌کند
      qr_token: receipt?.public_token || null,
      qr_url: prefs.show_qr ? await qrUrl(receipt?.public_token) : null,
    },
  };
}

export async function buildReceiptPayload(receiptId) {
  const [[rc]] = await pool.query('SELECT * FROM receipts WHERE id = ?', [receiptId]);
  if (!rc) return null;
  const [[person]] = await pool.query(
    'SELECT person_code, fullname, mobile FROM persons WHERE id = ?', [rc.person_id]);
  const [[branch]] = await pool.query(
    'SELECT id, name, phone, address FROM branches WHERE id = ?', [rc.branch_id]);
  let milk = null;
  if (rc.milk_delivery_id) {
    const [[m]] = await pool.query('SELECT shift, weight_kg, fat_pct, price_per_kg, amount FROM milk_deliveries WHERE id = ?', [rc.milk_delivery_id]);
    if (m) milk = { shift: m.shift, weight_kg: Number(m.weight_kg), fat_pct: m.fat_pct == null ? null : Number(m.fat_pct), price_per_kg: Number(m.price_per_kg), amount: Number(m.amount) };
  }
  let items = [];
  if (rc.order_id) {
    const [rows] = await pool.query(
      `SELECT oi.quantity, oi.unit_price, oi.amount, p.name AS product_name, u.symbol AS unit
         FROM order_items oi JOIN products p ON p.id = oi.product_id
         LEFT JOIN units u ON u.id = p.unit_id WHERE oi.order_id = ?`, [rc.order_id]);
    items = rows.map((i) => ({ name: i.product_name, qty: Number(i.quantity), unit: i.unit || '', price: Number(i.unit_price), amount: Number(i.amount) }));
    const [[od]] = await pool.query('SELECT discount_amount, discount_pct FROM orders WHERE id = ?', [rc.order_id]).catch(() => [[null]]);
    if (od) items = items.concat(discountRow(od));
  }
  const prefs = await docPrefs('receipt');
  return {
    branch_id: rc.branch_id,
    payload: {
      doc: 'receipt', title: 'فاکتور',
      branch: { name: 'لبنیات سنتی کلاچی', phone: branch?.phone || '', address: branch?.address || '' },
      receipt_no: rc.receipt_no,
      date_jalali: toJalaliDateTime(rc.issued_at),
      person: person?.fullname || '', person_code: (prefs.show_code && person?.person_code) || '', mobile: person?.mobile || '',
      milk, items,
      milk_amount: Number(rc.milk_amount), purchase_amount: Number(rc.purchase_amount),
      net_amount: Number(rc.net_amount), balance_after: Number(rc.balance_after),
      qr_token: rc.public_token || null,
      qr_url: prefs.show_qr ? await qrUrl(rc.public_token) : null,
    },
  };
}

// ---------- تصویرِ چاپیِ ساخته‌شده در مرورگرِ کاربر ----------
// پیش‌نمایش و تبدیل به تصویر روی گوشی/لپ‌تاپ انجام می‌شود؛ سرور فقط PNG را کنارِ کارِ چاپ نگه می‌دارد
// و ایجنت همان را دانلود و چاپ می‌کند (بدون کرومِ سرور، بدون تغییرِ ایجنت).
export async function attachClientImage(jobId, dataUrl) {
  if (!jobId || typeof dataUrl !== 'string') return false;
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) return false;
  const buf = Buffer.from(m[1], 'base64');
  // امضای PNG + حدِ اندازه (۵ مگابایت)
  if (buf.length < 100 || buf.length > 5 * 1024 * 1024 || buf.readUInt32BE(0) !== 0x89504e47) return false;
  await pool.query('UPDATE print_jobs SET client_png=? WHERE id=?', [buf, jobId]);
  return true;
}

// ---------- صف چاپ ----------
export async function enqueuePrint({ kind, refType = 'none', refId = null, branchId = null, copies = 1, payload }) {
  const [r] = await pool.query(
    `INSERT INTO print_jobs (branch_id, kind, ref_type, ref_id, copies, payload, status)
     VALUES (?,?,?,?,?,?, 'queued')`,
    [branchId, kind, refType, refId, copies, JSON.stringify(payload)]);
  return r.insertId;
}

// کاری که تا این مدت بعد از ثبت چاپ نشده باشد لغو می‌شود (تا با وصل شدنِ دوبارهٔ پرینتر، چاپ‌های کهنه بیرون نیاید)
export const PRINT_EXPIRE_HOURS = 3;
export async function cancelStalePrints() {
  const [r] = await pool.query(
    `UPDATE print_jobs SET status='canceled', client_png=NULL,
            error=LEFT(CONCAT('لغو خودکار: بیش از ${PRINT_EXPIRE_HOURS} ساعت چاپ نشد', IF(error IS NULL, '', CONCAT(' — ', error))), 250)
      WHERE status IN ('queued','printing','error') AND created_at <= NOW() - INTERVAL ${PRINT_EXPIRE_HOURS} HOUR`);
  if (r.affectedRows) console.log(`🖨 ${r.affectedRows} کارِ چاپِ قدیمی لغو شد`);
  return r.affectedRows;
}

export async function enqueueWaybill(orderId, copies = 1) {
  const b = await buildWaybillPayload(orderId);
  if (!b) return null;
  return enqueuePrint({ kind: 'waybill', refType: 'order', refId: orderId, branchId: b.branch_id, copies, payload: b.payload });
}

export async function enqueueReceipt(receiptId, copies = 1) {
  const b = await buildReceiptPayload(receiptId);
  if (!b) return null;
  return enqueuePrint({ kind: 'receipt', refType: 'receipt', refId: receiptId, branchId: b.branch_id, copies, payload: b.payload });
}

// دادهٔ کاملِ صورتحساب (برای رندرِ سبکِ آفلاینِ ایجنت هم قابل‌استفاده است)
export async function buildStatementPayload(query) {
  const p = new URLSearchParams(query);
  const personId = Number(p.get('person_id'));
  const [[person]] = await pool.query('SELECT id, person_code, fullname, mobile FROM persons WHERE id=?', [personId]);
  const [[ab]] = await pool.query('SELECT current_balance, last_settlement_at FROM account_balances WHERE person_id=?', [personId]);
  const to = p.get('to') || new Date().toISOString().slice(0, 10);
  let from = p.get('from') || null;
  if (p.get('since') === 'settlement' && ab?.last_settlement_at) from = new Date(ab.last_settlement_at).toISOString().slice(0, 10);
  if (!from) from = '1300-01-01';
  const [[op]] = await pool.query("SELECT COALESCE(SUM(CASE WHEN direction='credit' THEN amount ELSE -amount END),0) opening FROM transactions WHERE person_id=? AND status='active' AND DATE(tx_date)<?", [personId, from]);
  let running = Number(op.opening); const opening = running;
  const [rows] = await pool.query("SELECT tx_date, tx_type, direction, amount, description FROM transactions WHERE person_id=? AND status='active' AND DATE(tx_date) BETWEEN ? AND ? ORDER BY tx_date, id", [personId, from, to]);
  const ledger = rows.map((r) => { const credit = r.direction === 'credit' ? Number(r.amount) : 0; const debit = r.direction === 'debit' ? Number(r.amount) : 0; running += credit - debit; return { date: toJalaliDate(r.tx_date), tx_type: r.tx_type, description: r.description, debit, credit, balance: running }; });
  const [[branch]] = await pool.query('SELECT name, phone, address FROM branches ORDER BY id LIMIT 1');
  return {
    doc: 'statement', title: 'صورتحساب', query, branch: branch || {}, person,
    from_jalali: toJalaliDate(from), to_jalali: toJalaliDate(to),
    opening, closing: running, total_debit: ledger.reduce((s, r) => s + r.debit, 0),
    total_credit: ledger.reduce((s, r) => s + r.credit, 0), current_balance: Number(ab?.current_balance || 0), ledger,
  };
}

// صورتحساب: کوئریِ صفحهٔ statement.html در payload ذخیره می‌شود؛ ایجنت همان صفحه را چاپ می‌کند
export async function enqueueStatement(query, copies = 1) {
  const payload = await buildStatementPayload(query);
  return enqueuePrint({ kind: 'statement', refType: 'none', refId: null, branchId: null, copies, payload });
}

// بازهٔ تاریخِ مانیفست از ورودی (YYYY-MM-DD). اگر فقط یکی داده شود، همان یک روز است.
export function manifestRange(src = {}) {
  const ok = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
  let from = ok(src.from) ? src.from : null;
  let to = ok(src.to) ? src.to : null;
  if (from && !to) to = from;
  if (to && !from) from = to;
  if (from && to && from > to) [from, to] = [to, from];
  return { from, to };
}

// عنوانِ کوتاهِ بازه برای چاپ: «۱۴۰۵/۰۹/۰۶» یا «۱۴۰۵/۰۹/۰۱ تا ۱۴۰۵/۰۹/۱۰»
function rangeLabel({ from, to }) {
  if (!from) return '';
  const a = toJalaliDate(from), b = toJalaliDate(to);
  return a === b ? a : `${a} تا ${b}`;
}

// دادهٔ مانیفست:
// - با بازهٔ تاریخ: همهٔ سفارش‌های ارسالیِ ثبت‌شده در آن روزها (به‌جز لغو/پیش‌نویس)، با تفکیکِ روز
// - بدون بازه: همهٔ سفارش‌های ارسالیِ تحویل‌نشده (رفتار قبلی)
export async function loadManifest(range = {}) {
  const { from, to } = manifestRange(range);
  // خریدِ دامدار (channel=farmer) بار ارسالی نیست و در فهرست سفارش‌ها هم نمی‌آید
  const where = ["o.deleted_at IS NULL", "o.fulfillment_type='delivery'", "o.channel <> 'farmer'"], params = [];
  if (from) {
    where.push("o.status NOT IN ('canceled','draft')", 'DATE(o.ordered_at) BETWEEN ? AND ?');
    params.push(from, to);
  } else {
    where.push("o.status IN ('queued','confirmed')");
  }
  const [orders] = await pool.query(
    `SELECT o.id, DATE_FORMAT(o.ordered_at,'%Y-%m-%d') AS day, o.total_amount
       FROM orders o WHERE ${where.join(' AND ')} ORDER BY o.ordered_at, o.id`, params);
  const ids = orders.map((o) => o.id);
  let items = [];
  if (ids.length) {
    const [rows] = await pool.query(
      `SELECT p.id product_id, p.name product_name, u.symbol unit, SUM(oi.quantity) qty, SUM(oi.amount) amount
         FROM order_items oi JOIN products p ON p.id=oi.product_id
         LEFT JOIN units u ON u.id=p.unit_id WHERE oi.order_id IN (${ids.map(() => '?').join(',')})
        GROUP BY p.id, p.name, u.symbol ORDER BY qty DESC`, ids);
    items = rows.map((r) => ({
      product_id: r.product_id, product_name: r.product_name, name: r.product_name,
      unit: r.unit || '', qty: Number(r.qty), amount: Number(r.amount),
    }));
  }
  const byDay = new Map();
  for (const o of orders) {
    const d = byDay.get(o.day) || { day: o.day, jalali: toJalaliDate(o.day), order_count: 0, total: 0 };
    d.order_count++; d.total += Number(o.total_amount);
    byDay.set(o.day, d);
  }
  return {
    from, to, label: rangeLabel({ from, to }),
    order_count: ids.length, order_ids: ids, items,
    total: items.reduce((s, i) => s + i.amount, 0),
    days: [...byDay.values()],
  };
}

// دادهٔ کاملِ مانیفست برای چاپ
export async function buildManifestPayload(range = {}) {
  const m = await loadManifest(range);
  const [[branch]] = await pool.query('SELECT name, phone, address FROM branches ORDER BY id LIMIT 1');
  const q = new URLSearchParams();
  if (m.from) { q.set('from', m.from); q.set('to', m.to); }
  return {
    doc: 'manifest', title: m.label ? `مانیفست ${m.label}` : 'مانیفست', branch: branch || {},
    query: q.toString(), from: m.from, to: m.to,
    order_count: m.order_count, items: m.items, days: m.days, total: m.total,
  };
}

// مانیفست بارگیری (اسنپ‌شات لحظه‌ای) — برای یک روز/بازه یا همهٔ تحویل‌نشده‌ها
export async function enqueueManifest(copies = 1, range = {}) {
  const payload = await buildManifestPayload(range);
  return enqueuePrint({ kind: 'manifest', refType: 'none', refId: null, branchId: null, copies, payload });
}

// آیا موتور چاپ سبک (بدون کروم) است؟ (وقتی پیش‌نمایش خاموش است)
export async function isLightPrint() {
  const s = await getSettings();
  return s.print_preview === false;
}

// تیکِ زمان‌بندی: بارنامهٔ سفارش‌های صف‌شده را در ساعت مقرر/بازه‌ای به صف چاپ می‌فرستد
export async function printTick(now = new Date()) {
  const s = await getSettings();
  const mode = s.print_mode || 'on_close';
  const interval = Math.max(1, Number(s.print_interval_min || 10));
  const close = String(s.order_window_close || '14:00');
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  let due = false;
  if ((mode === 'on_close' || mode === 'both') && hhmm === close) due = true;
  if ((mode === 'every_n' || mode === 'both') && now.getMinutes() % interval === 0) due = true;
  if (!due) return { due: false, printed: 0 };

  const [orders] = await pool.query(
    "SELECT id FROM orders WHERE status='queued' AND waybill_queued_at IS NULL AND deleted_at IS NULL ORDER BY id");
  let printed = 0;
  for (const o of orders) {
    const jid = await enqueueWaybill(o.id);
    if (jid) {
      await pool.query("UPDATE orders SET status='confirmed', waybill_queued_at = NOW() WHERE id = ?", [o.id]);
      printed++;
    }
  }
  return { due: true, printed };
}

// اجرای دستیِ دسته (برای دکمهٔ «چاپ همهٔ بارنامه‌های صف» — بی‌توجه به ساعت)
export async function runBatchNow() {
  const [orders] = await pool.query(
    "SELECT id FROM orders WHERE status='queued' AND waybill_queued_at IS NULL AND deleted_at IS NULL ORDER BY id");
  let printed = 0;
  for (const o of orders) {
    const jid = await enqueueWaybill(o.id);
    if (jid) { await pool.query("UPDATE orders SET status='confirmed', waybill_queued_at = NOW() WHERE id = ?", [o.id]); printed++; }
  }
  return printed;
}

// آیا اکنون در بازهٔ سفارش‌گیری هستیم؟
export function withinOrderWindow(settings, now = new Date()) {
  const open = String(settings.order_window_open || '00:00');
  const close = String(settings.order_window_close || '23:59');
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return hhmm >= open && hhmm <= close;
}
