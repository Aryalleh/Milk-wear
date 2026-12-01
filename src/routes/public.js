// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
// نمایش عمومی فاکتور با توکن هش‌شده (بدون نیاز به ورود) — برای اسکن QR
import { Router } from 'express';
import { pool } from '../db.js';
import { AppError, wrap } from '../util.js';
import { buildReceiptView } from './receipts.js';
import { getSettings, publicBaseUrl } from '../print.js';

const router = Router();

// لوگوی برند (data URI) برای سربرگ فاکتور/بارنامه/صورتحساب — بدون احراز، برای نمایش عمومیِ فاکتور هم لازم است
router.get('/logo', wrap(async (req, res) => {
  const s = await getSettings();
  res.setHeader('Cache-Control', 'no-store');
  res.json({ logo: s.brand_logo || null });
}));

// آدرس پایهٔ عمومی برای ساخت QR در صفحهٔ فاکتور/بارنامه (خالی = همان آدرسِ مرورگر)
router.get('/base-url', wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ base_url: (await publicBaseUrl()) || null });
}));

router.get('/receipt/:token', wrap(async (req, res) => {
  const t = String(req.params.token || '');
  if (!/^[0-9a-f]{32}$/.test(t)) throw new AppError(400, 'توکن نامعتبر');
  const [[rc]] = await pool.query('SELECT * FROM receipts WHERE public_token = ?', [t]);
  if (!rc) throw new AppError(404, 'فاکتور یافت نشد');
  res.json(await buildReceiptView(rc));
}));

export default router;
