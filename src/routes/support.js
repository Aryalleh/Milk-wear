// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
// پشتیبانی: ثبتِ گزارش خطا / درخواست امکان جدید و دیدنِ وضعیتش (رایگان یا با فاکتور)
import { Router } from 'express';
import { pool } from '../db.js';
import { requireRole } from '../auth.js';
import { AppError, wrap } from '../util.js';
import { APP_VERSION, pushTicket, saveSupportConfig, supportConfig, syncSupport, testConnection } from '../support.js';

const router = Router();
const KINDS = ['bug', 'feature', 'question'];
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];

const COLS = `id, kind, priority, title, description, created_by_name, app_version, remote_number, status, coverage,
  price_minor, currency, invoice_number, invoice_status, reply, sent_at, synced_at, last_error, created_at`;

// وضعیتِ اتصال برای نمایش — کلید هیچ‌وقت کامل به مرورگر نمی‌رود، فقط ۴ حرفِ آخرش
async function connectionInfo() {
  const c = await supportConfig();
  return { configured: c.configured, source: c.source, url: c.url || null, key_hint: c.key ? c.key.slice(-4) : null };
}

// همهٔ تیکت‌های این مجموعه (همهٔ کارمندان می‌بینند تا یک مشکل دوبار گزارش نشود)
router.get('/', wrap(async (req, res) => {
  const [rows] = await pool.query(`SELECT ${COLS} FROM support_tickets ORDER BY id DESC LIMIT 300`);
  const conn = await connectionInfo();
  res.json({ configured: conn.configured, connection: conn, can_configure: req.user.role === 'admin', app_version: APP_VERSION, tickets: rows });
}));

router.post('/', wrap(async (req, res) => {
  const b = req.body || {};
  const kind = KINDS.includes(b.kind) ? b.kind : null;
  const priority = PRIORITIES.includes(b.priority) ? b.priority : 'normal';
  const title = String(b.title || '').trim();
  const description = String(b.description || '').trim();
  if (!kind) throw new AppError(400, 'نوع تیکت را انتخاب کنید');
  if (title.length < 3 || title.length > 160) throw new AppError(400, 'عنوان باید ۳ تا ۱۶۰ حرف باشد');
  if (description.length < 5 || description.length > 8000) throw new AppError(400, 'توضیح را کامل‌تر بنویسید (حداقل ۵ حرف)');

  const u = req.user;
  const [ins] = await pool.query(
    `INSERT INTO support_tickets (kind, priority, title, description, created_by, created_by_name, created_by_role, app_version)
     VALUES (?,?,?,?,?,?,?,?)`,
    [kind, priority, title, description, u.uid || null, u.name || null, u.role || null, APP_VERSION]);
  const [[row]] = await pool.query('SELECT * FROM support_tickets WHERE id = ?', [ins.insertId]);

  // همان لحظه ارسال؛ اگر نشد، کرون دوباره می‌فرستد
  const sent = (await supportConfig()).configured ? await pushTicket(row) : false;
  const [[out]] = await pool.query(`SELECT ${COLS} FROM support_tickets WHERE id = ?`, [ins.insertId]);
  res.status(201).json({ ticket: out, sent });
}));

// دکمهٔ «به‌روزرسانی»: ارسالِ معوق‌ها + دریافتِ کاملِ وضعیت‌ها
router.post('/sync', wrap(async (req, res) => {
  if (!(await supportConfig()).configured) throw new AppError(400, 'اتصال به پشتیبانی تنظیم نشده است');
  try {
    res.json(await syncSupport({ full: true }));
  } catch (e) {
    throw new AppError(502, 'ارتباط با پشتیبانی برقرار نشد: ' + e.message);
  }
}));

// تنظیمِ اتصال (فقط مدیر): اول آزمایش، بعد ذخیره، بعد ارسالِ تیکت‌هایی که منتظر مانده‌اند
router.put('/config', requireRole('admin'), wrap(async (req, res) => {
  if ((await supportConfig()).source === 'env')
    throw new AppError(409, 'اتصال در فایل .env سرور تنظیم شده و از اینجا قابل تغییر نیست');
  const url = String(req.body?.url || '');
  let key = String(req.body?.key || '').trim();
  // کلید خالی هنگام ویرایش = همان کلیدِ قبلی (فقط آدرس عوض می‌شود)
  if (!key) key = (await supportConfig()).key;
  let cfg;
  try { cfg = await testConnection(url, key); }
  catch (e) { throw new AppError(400, e.message); }
  await saveSupportConfig(cfg.url, cfg.key);
  const sync = await syncSupport({ full: true }).catch((e) => ({ error: e.message }));
  res.json({ connection: await connectionInfo(), sync });
}));

router.delete('/config', requireRole('admin'), wrap(async (req, res) => {
  if ((await supportConfig()).source === 'env')
    throw new AppError(409, 'اتصال در فایل .env سرور تنظیم شده و از اینجا قابل تغییر نیست');
  await saveSupportConfig(null, null);
  res.json({ connection: await connectionInfo() });
}));

export default router;
