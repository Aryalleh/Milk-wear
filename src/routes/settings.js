// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
// تنظیمات عمومی (کلید/مقدار) — خواندن برای کارمند، نوشتن برای مدیر
import { Router } from 'express';
import { pool } from '../db.js';
import { requireRole } from '../auth.js';
import { AppError, wrap } from '../util.js';
import { clearCurrencyCache } from '../currency.js';

const router = Router();
// کلیدهایی که فقط از مسیرِ اختصاصی‌شان (با آزمایش و اعتبارسنجی) تنظیم می‌شوند و در فهرستِ عمومی برنمی‌گردند
const HIDDEN = ['support_api_key'];
const RESERVED = ['support_api_url', 'support_api_key'];

router.get('/', wrap(async (req, res) => {
  const [rows] = await pool.query("SELECT `key`, value_json FROM settings WHERE scope='global'");
  const map = {};
  for (const r of rows) {
    if (HIDDEN.includes(r.key)) continue;   // اسرار به مرورگرِ کارمندان نمی‌رود
    try { map[r.key] = JSON.parse(r.value_json); } catch { map[r.key] = r.value_json; }
  }
  res.json(map);
}));

router.put('/:key', requireRole('admin'), wrap(async (req, res) => {
  let { value } = req.body;
  if (value === undefined) throw new AppError(400, 'مقدار لازم است');
  if (RESERVED.includes(req.params.key)) throw new AppError(400, 'این تنظیم از صفحهٔ «پشتیبانی» انجام می‌شود');
  if (req.params.key === 'public_base_url') {
    value = String(value || '').trim().replace(/\/+$/, '');
    if (value && !/^https?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(value))
      throw new AppError(400, 'آدرس باید با http:// یا https:// شروع شود، مثل https://milk.example.com');
  }
  await pool.query(
    `INSERT INTO settings (scope, scope_id, \`key\`, value_json) VALUES ('global', NULL, ?, ?)
     ON DUPLICATE KEY UPDATE value_json = VALUES(value_json)`,
    [req.params.key, JSON.stringify(value)]);
  if (req.params.key === 'currency') clearCurrencyCache();
  res.json({ ok: true });
}));

export default router;
