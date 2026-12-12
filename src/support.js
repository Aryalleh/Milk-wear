// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
// اتصال به سامانهٔ فاکتور (رشنونگ) برای تیکت‌های پشتیبانی.
// تیکت اول در دیتابیسِ همین برنامه ذخیره می‌شود (اگر اینترنت قطع باشد چیزی گم نمی‌شود)،
// بعد به رشنونگ فرستاده می‌شود؛ وضعیت، رایگان/با فاکتور بودن، پاسخ و شمارهٔ فاکتور هر چند دقیقه برمی‌گردد.
//   .env:  SUPPORT_API_URL=https://invoice.example.com   SUPPORT_API_KEY=xrt_…  (از «تیکت‌ها ← نصب‌ها و کلیدها» در رشنونگ)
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

export function supportConfig() {
  const url = (process.env.SUPPORT_API_URL || '').trim().replace(/\/+$/, '');
  const key = (process.env.SUPPORT_API_KEY || '').trim();
  return { url, key, configured: /^https?:\/\//.test(url) && key.startsWith('xrt_') };
}

async function remote(method, p, body) {
  const { url, key, configured } = supportConfig();
  if (!configured) throw new Error('اتصال به پشتیبانی تنظیم نشده (SUPPORT_API_URL / SUPPORT_API_KEY)');
  const res = await fetch(url + '/api/public/tickets' + p, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + key,
      'X-Requested-With': 'XMLHttpRequest',   // سامانهٔ فاکتور درخواستِ تغییردهنده را بدون این سربرگ رد می‌کند
      ...(APP_VERSION ? { 'X-App-Version': APP_VERSION } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    throw new Error(res.status === 401 ? 'کلید پشتیبانی نامعتبر است' : msg);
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

/** تیکت‌هایی که هنوز نرسیده‌اند (مثلاً به‌خاطر قطعی اینترنت) دوباره فرستاده می‌شوند. */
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

/** ارسالِ معوق‌ها + دریافتِ وضعیت‌ها. از کرون و دکمهٔ «به‌روزرسانی» صدا زده می‌شود. */
export async function syncSupport(opts) {
  if (!supportConfig().configured) return { configured: false };
  const push = await pushPending();
  const pull = await pullUpdates(opts);
  return { configured: true, ...push, ...pull };
}
