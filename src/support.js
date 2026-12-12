// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
// اتصال به سامانهٔ فاکتور (رشنونگ) برای تیکت‌های پشتیبانی.
// تیکت اول در دیتابیسِ همین برنامه ذخیره می‌شود (اگر اینترنت قطع باشد چیزی گم نمی‌شود)،
// بعد به رشنونگ فرستاده می‌شود؛ وضعیت، رایگان/با فاکتور بودن، پاسخ و شمارهٔ فاکتور هر چند دقیقه برمی‌گردد.
//   تنظیم: مدیر در صفحهٔ «پشتیبانی» آدرس و کلید را وارد می‌کند؛ یا در .env با SUPPORT_API_URL و SUPPORT_API_KEY (اولویت دارد).
//   کلید از «تیکت‌ها ← نصب‌ها و کلیدها» در رشنونگ گرفته می‌شود.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const APP_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version || null; } catch { return null; }
})();

const KIND = { bug: 'BUG', feature: 'FEATURE', question: 'QUESTION' };
const PRIORITY = { low: 'LOW', normal: 'NORMAL', high: 'HIGH', urgent: 'URGENT' };

const URL_RE = /^https?:\/\/[^\s/]+(\/[^\s]*)?$/i;
const KEY_RE = /^xrt_[A-Za-z0-9_-]{20,}$/;
const norm = (url, key) => ({ url: String(url || '').trim().replace(/\/+$/, ''), key: String(key || '').trim() });
const validConfig = ({ url, key }) => URL_RE.test(url) && KEY_RE.test(key);

// تنظیمِ ذخیره‌شده از صفحهٔ «پشتیبانی» (کش می‌شود تا کرون هر بار دیتابیس را نخواند)
let dbCache = null;
async function dbConfig() {
  if (dbCache) return dbCache;
  const [rows] = await pool.query(
    "SELECT `key`, value_json FROM settings WHERE scope='global' AND `key` IN ('support_api_url','support_api_key')");
  const m = {};
  for (const r of rows) {
    // mysql2 ستونِ JSON را گاهی پارس‌شده (رشتهٔ خام) و گاهی متن برمی‌گرداند؛ هر دو حالت درست خوانده شود
    try { m[r.key] = typeof r.value_json === 'string' ? JSON.parse(r.value_json) : r.value_json; } catch { m[r.key] = r.value_json; }
  }
  dbCache = norm(m.support_api_url, m.support_api_key);
  return dbCache;
}

/** اول .env (اگر پر باشد)، بعد تنظیمی که مدیر در صفحهٔ پشتیبانی وارد کرده. */
export async function supportConfig() {
  const env = norm(process.env.SUPPORT_API_URL, process.env.SUPPORT_API_KEY);
  if (env.url || env.key) return { ...env, source: 'env', configured: validConfig(env) };
  const db = await dbConfig();
  return { ...db, source: db.url || db.key ? 'db' : null, configured: validConfig(db) };
}

/** ذخیرهٔ آدرس و کلید (فقط از مسیرِ مدیر و بعد از آزمایشِ اتصال). مقدارِ خالی = حذف. */
export async function saveSupportConfig(url, key) {
  for (const [k, v] of [['support_api_url', url], ['support_api_key', key]]) {
    if (v) {
      await pool.query(
        `INSERT INTO settings (scope, scope_id, \`key\`, value_json) VALUES ('global', NULL, ?, ?)
         ON DUPLICATE KEY UPDATE value_json = VALUES(value_json)`, [k, JSON.stringify(v)]);
    } else {
      await pool.query("DELETE FROM settings WHERE scope='global' AND `key` = ?", [k]);
    }
  }
  dbCache = null;
}

/** آزمایشِ اتصال با آدرس و کلیدِ داده‌شده، قبل از ذخیره. خطا = پیامِ قابل‌فهم. */
export async function testConnection(url, key) {
  const cfg = norm(url, key);
  if (!URL_RE.test(cfg.url)) throw new Error('آدرس باید با http:// یا https:// شروع شود، مثل https://invoice.example.com');
  if (!KEY_RE.test(cfg.key)) throw new Error('کلید باید با xrt_ شروع شود (از «تیکت‌ها ← نصب‌ها و کلیدها» در سامانهٔ فاکتور)');
  await remote('GET', '?since=2999-01-01T00:00:00.000Z', null, { ...cfg, configured: true });
  return cfg;
}

async function remote(method, p, body, cfgArg) {
  const cfg = cfgArg || await supportConfig();
  if (!cfg.configured) throw new Error('اتصال به پشتیبانی تنظیم نشده است');
  let res;
  try {
    res = await fetch(cfg.url + '/api/public/tickets' + p, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + cfg.key,
        'X-Requested-With': 'XMLHttpRequest',   // سامانهٔ فاکتور درخواستِ تغییردهنده را بدون این سربرگ رد می‌کند
        ...(APP_VERSION ? { 'X-App-Version': APP_VERSION } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    throw new Error('سامانهٔ فاکتور در دسترس نیست (' + (e.cause?.code || e.name || 'network') + ')');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    if (res.status === 401) throw new Error('کلید پشتیبانی نامعتبر است');
    if (!data?.error) throw new Error('در این آدرس سامانهٔ فاکتور پیدا نشد (HTTP ' + res.status + ')');
    throw new Error(data.error.message || `HTTP ${res.status}`);
  }
  return data.data;
}

// پاسخِ سامانهٔ فاکتور → ستون‌های جدولِ محلی
async function applyRemote(id, t) {
  await pool.query(
    `UPDATE support_tickets SET remote_number = ?, status = ?, coverage = ?, price_minor = ?, currency = ?,
        invoice_number = ?, invoice_status = ?, reply = ?, remote_updated_at = ?, synced_at = NOW(), last_error = NULL,
        sent_at = COALESCE(sent_at, NOW())
      WHERE id = ?`,
    [t.ticket_number, t.status, t.coverage, t.price_minor ?? null, t.currency ?? null,
      t.invoice_number ?? null, t.invoice_status ?? null, t.reply ?? null, t.updated_at ?? null, id]);
}

/** ارسالِ یک تیکت. تکرارِ ارسال امن است (شناسهٔ محلی کلیدِ یکتاست). */
export async function pushTicket(row) {
  try {
    const t = await remote('POST', '', {
      external_ref: String(row.id),
      kind: KIND[row.kind] || 'BUG',
      priority: PRIORITY[row.priority] || 'NORMAL',
      title: row.title,
      description: row.description,
      reporter_name: row.created_by_name || undefined,
      reporter_role: row.created_by_role || undefined,
      app_version: row.app_version || APP_VERSION || undefined,
    });
    await applyRemote(row.id, t);
    return true;
  } catch (e) {
    await pool.query('UPDATE support_tickets SET last_error = ? WHERE id = ?', [String(e.message).slice(0, 255), row.id]);
    return false;
  }
}

/** تیکت‌هایی که هنوز نرسیده‌اند (مثلاً به‌خاطر قطعی اینترنت یا نبودِ تنظیمات) دوباره فرستاده می‌شوند. */
export async function pushPending() {
  const [rows] = await pool.query('SELECT * FROM support_tickets WHERE sent_at IS NULL ORDER BY id LIMIT 20');
  let sent = 0;
  for (const r of rows) if (await pushTicket(r)) sent++;
  return { pending: rows.length, sent };
}

/** وضعیتِ تازه از سامانهٔ فاکتور. فقط تغییراتِ بعد از آخرین دریافت خواسته می‌شود. */
export async function pullUpdates({ full = false } = {}) {
  const [[c]] = await pool.query('SELECT MAX(remote_updated_at) AS since FROM support_tickets WHERE sent_at IS NOT NULL');
  const since = !full && c.since ? '?since=' + encodeURIComponent(c.since) : '';
  const list = await remote('GET', since);
  let updated = 0;
  for (const t of list) {
    const id = Number(t.external_ref);
    if (!Number.isInteger(id)) continue;
    const [r] = await pool.query('SELECT id FROM support_tickets WHERE id = ?', [id]);
    if (!r.length) continue;
    await applyRemote(id, t);
    updated++;
  }
  return { updated };
}

/** ارسالِ معوق‌ها + دریافتِ وضعیت‌ها. از کرون، دکمهٔ «به‌روزرسانی» و بعد از ذخیرهٔ تنظیمات صدا زده می‌شود. */
export async function syncSupport(opts) {
  if (!(await supportConfig()).configured) return { configured: false };
  const push = await pushPending();
  const pull = await pullUpdates(opts);
  return { configured: true, ...push, ...pull };
}
