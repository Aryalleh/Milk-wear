// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { pool, withTx } from '../db.js';
import { VOIDABLE_TYPES } from './payments.js';
import { dayCloseEnabled } from '../dayclose.js';
import { recomputeBalance } from '../ledger.js';
import { AppError, wrap, toJalaliDate } from '../util.js';
import { getCurrency, fmtMoney, curLabel } from '../currency.js';

const router = Router();

// لیست/جستجوی اشخاص همراه با مانده زنده
router.get('/', wrap(async (req, res) => {
  const { q, type } = req.query;
  const params = [];
  let sql = `
    SELECT p.id, p.person_code, p.fullname, p.mobile, p.is_active, p.trusted,
           COALESCE(b.current_balance,0) AS balance,
           COALESCE(b.status,'settled') AS status
      FROM persons p
      LEFT JOIN account_balances b ON b.person_id = p.id`;
  const where = ['p.deleted_at IS NULL'];
  if (q) { where.push('(p.fullname LIKE ? OR p.mobile LIKE ? OR p.person_code LIKE ?)');
           params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (type) {
    sql += ` JOIN person_roles pr ON pr.person_id = p.id
             JOIN person_types pt ON pt.id = pr.person_type_id AND pt.\`key\` = ?`;
    params.push(type);
  }
  sql += ` WHERE ${where.join(' AND ')} ORDER BY p.fullname LIMIT 200`;
  const [rows] = await pool.query(sql, params);
  res.json(rows);
}));

// تغییر وضعیت «معتمد» شخص — فقط مدیر
router.put('/:id/trusted', wrap(async (req, res) => {
  if (req.user.role !== 'admin') throw new AppError(403, 'فقط مدیر');
  const trusted = req.body.trusted ? 1 : 0;
  const [r] = await pool.query('UPDATE persons SET trusted = ? WHERE id = ?', [trusted, req.params.id]);
  if (!r.affectedRows) throw new AppError(404, 'شخص یافت نشد');
  res.json({ ok: true, trusted });
}));

// ایجاد شخص (با نقش‌ها)
router.post('/', wrap(async (req, res) => {
  const { person_code, fullname, national_code, mobile, address, credit_limit, roles = [], username, password } = req.body;
  if (!fullname) throw new AppError(400, 'نام لازم است');
  const code = person_code || `P${Date.now().toString().slice(-8)}`;
  const passHash = password ? await bcrypt.hash(password, 10) : null;
  if (username) {
    const [[dup]] = await pool.query('SELECT id FROM persons WHERE username = ?', [username]);
    if (dup) throw new AppError(409, 'این نام کاربری قبلاً ثبت شده');
  }

  const id = await withTx(async (conn) => {
    const [r] = await conn.query(
      `INSERT INTO persons (person_code, username, password_hash, fullname, national_code, mobile, address, credit_limit)
       VALUES (?,?,?,?,?,?,?,?)`,
      [code, username || null, passHash, fullname, national_code || null, mobile || null, address || null, credit_limit || null]
    );
    const pid = r.insertId;
    for (const key of roles) {
      await conn.query(
        `INSERT IGNORE INTO person_roles (person_id, person_type_id)
         SELECT ?, id FROM person_types WHERE \`key\` = ?`, [pid, key]
      );
    }
    await recomputeBalance(conn, pid);
    return pid;
  });
  res.status(201).json({ id, person_code: code });
}));

// داشبورد خلاصهٔ شخص (کارت بالای صفحه)
router.get('/:id/dashboard', wrap(async (req, res) => {
  const { id } = req.params;
  const [[person]] = await pool.query(
    `SELECT p.*, GROUP_CONCAT(pt.\`key\`) AS role_keys
       FROM persons p
       LEFT JOIN person_roles pr ON pr.person_id = p.id
       LEFT JOIN person_types pt ON pt.id = pr.person_type_id
      WHERE p.id = ? GROUP BY p.id`, [id]);
  if (!person) throw new AppError(404, 'شخص یافت نشد');

  const [[bal]] = await pool.query('SELECT * FROM account_balances WHERE person_id = ?', [id]);
  const b = bal || { current_balance: 0, status: 'settled' };

  const daysSince = b.last_settlement_at
    ? Math.floor((Date.now() - new Date(b.last_settlement_at)) / 86400000)
    : null;

  res.json({
    person: {
      id: person.id, code: person.person_code, fullname: person.fullname,
      mobile: person.mobile, credit_limit: person.credit_limit,
      roles: person.role_keys ? person.role_keys.split(',') : [],
    },
    balance: {
      current_balance: Number(b.current_balance),
      payable_now: Number(b.current_balance) > 0 ? Number(b.current_balance) : 0,
      receivable_now: Number(b.current_balance) < 0 ? -Number(b.current_balance) : 0,
      milk_kg_month: Number(b.milk_kg_month || 0),
      milk_value_month: Number(b.milk_value_month || 0),
      purchases_total: Number(b.purchases_total || 0),
      cash_withdrawal_total: Number(b.cash_withdrawal_total || 0),
      payments_total: Number(b.payments_total || 0),
      last_payment_at: b.last_payment_at,
      last_order_at: b.last_order_at,
      days_since_settlement: daysSince,
      status: b.status,
    },
  });
}));

// گردش حساب (دفتر) با مانده رونده — قلب سیستم
router.get('/:id/ledger', wrap(async (req, res) => {
  const { id } = req.params;
  const [rows] = await pool.query(
    `SELECT t.id, t.tx_date, t.tx_type, t.description, t.direction, t.amount, t.status, t.source_type,
            (t.is_locked = 1 OR (? AND EXISTS(SELECT 1 FROM day_closings dc
               WHERE dc.day = DATE(t.tx_date) AND dc.status='closed'
                 AND (dc.branch_id = t.branch_id OR dc.branch_id IS NULL)))) AS locked,
            rev.tx_type AS reverses_type,
            SUM(CASE WHEN t.direction='credit' THEN t.amount ELSE -t.amount END)
              OVER (ORDER BY t.tx_date, t.id) AS running_balance
       FROM transactions t
       LEFT JOIN transactions rev ON rev.id = t.reverses_tx_id
      WHERE t.person_id = ? AND t.status='active'
      ORDER BY t.tx_date, t.id`, [await dayCloseEnabled(pool) ? 1 : 0, id]);
  // تحویل شیر (و ابطالِ تحویل شیر) در بخشِ «تحویل‌های شیر» نشان داده می‌شود، نه در گردش حساب.
  // مانده رونده روی همهٔ تراکنش‌ها حساب شده تا با ماندهٔ واقعیِ حساب بخواند.
  res.json(rows
    .filter((r) => r.tx_type !== 'MILK_DELIVERY' && r.reverses_type !== 'MILK_DELIVERY')
    .map((r) => ({
      id: r.id,
      date: r.tx_date,
      date_jalali: toJalaliDate(r.tx_date),
      type: r.tx_type,
      description: r.description,
      debit: r.direction === 'debit' ? Number(r.amount) : 0,
      credit: r.direction === 'credit' ? Number(r.amount) : 0,
      balance: Number(r.running_balance),
      // «ابطال» فقط برای مدیر و فقط روی دریافت/پرداخت؛ روزِ بسته → دکمهٔ غیرفعال
      voidable: req.user?.role === 'admin' && r.source_type === 'payment' && VOIDABLE_TYPES.includes(r.tx_type),
      locked: !!Number(r.locked),
    })));
}));

// ---------- حذف / بازگردانیِ دامدار یا مشتری (فقط مدیر) ----------
// حذفِ نرم: سوابق (فاکتور، شیر، پرداخت) در گزارش‌ها می‌مانند؛ شخص از همهٔ لیست‌ها، ورودِ پنل و بله خارج می‌شود.
// شرط: حسابِ او تسویه باشد و سفارشِ بازی نداشته باشد.
router.delete('/:id', wrap(async (req, res) => {
  if (req.user.role !== 'admin') throw new AppError(403, 'فقط مدیر می‌تواند شخص را حذف کند');
  const id = Number(req.params.id);
  const out = await withTx(async (conn) => {
    const [[p]] = await conn.query('SELECT * FROM persons WHERE id=? AND deleted_at IS NULL FOR UPDATE', [id]);
    if (!p) throw new AppError(404, 'شخص یافت نشد');
    const bal = await recomputeBalance(conn, id);
    if (Math.round(bal) !== 0) {
      const cur = await getCurrency().catch(() => 'rial');
      throw new AppError(409, `حسابِ «${p.fullname}» تسویه نیست (${fmtMoney(Math.abs(bal), cur)} ${curLabel(cur)} ${bal < 0 ? 'بدهکار' : 'بستانکار'}). اول حساب را تسویه کنید.`);
    }
    const [[o]] = await conn.query(
      "SELECT COUNT(*) c FROM orders WHERE person_id=? AND deleted_at IS NULL AND status IN ('draft','queued','confirmed')", [id]);
    if (o.c > 0) throw new AppError(409, `«${p.fullname}» ${Number(o.c).toLocaleString('fa-IR')} سفارشِ تحویل‌نشده دارد؛ اول آن‌ها را تحویل یا لغو کنید.`);
    // نام‌کاربری و شناسهٔ بله آزاد شوند (یکتا هستند) — مقدارِ قبلی در لاگ می‌ماند
    await conn.query(
      `UPDATE persons SET deleted_at=NOW(), is_active=0, bale_user_id=NULL,
              username = IF(username IS NULL, NULL, CONCAT('del', id, '_', LEFT(username, 40)))
        WHERE id=?`, [id]);
    await conn.query(
      `INSERT INTO audit_logs (entity_type, entity_id, action, old_json, user_id, reason) VALUES ('persons', ?, 'delete', ?, ?, ?)`,
      [id, JSON.stringify({ fullname: p.fullname, person_code: p.person_code, username: p.username, bale_user_id: p.bale_user_id }),
       req.user.uid || null, req.body?.reason || 'حذف دستی']);
    return { ok: true, fullname: p.fullname };
  });
  res.json(out);
}));

// فهرستِ اشخاصِ حذف‌شده (برای بازگردانی)
router.get('/deleted/list', wrap(async (req, res) => {
  if (req.user.role !== 'admin') throw new AppError(403, 'فقط مدیر');
  const [rows] = await pool.query(
    `SELECT p.id, p.person_code, p.fullname, p.mobile, p.deleted_at,
            (SELECT GROUP_CONCAT(pt.title) FROM person_roles pr JOIN person_types pt ON pt.id=pr.person_type_id WHERE pr.person_id=p.id) AS roles
       FROM persons p WHERE p.deleted_at IS NOT NULL ORDER BY p.deleted_at DESC LIMIT 200`);
  res.json(rows.map((r) => ({ ...r, deleted_jalali: toJalaliDate(r.deleted_at) })));
}));

router.post('/:id/restore', wrap(async (req, res) => {
  if (req.user.role !== 'admin') throw new AppError(403, 'فقط مدیر');
  const id = Number(req.params.id);
  const [[p]] = await pool.query('SELECT * FROM persons WHERE id=? AND deleted_at IS NOT NULL', [id]);
  if (!p) throw new AppError(404, 'شخصِ حذف‌شده یافت نشد');
  // نام‌کاربریِ قبلی اگر هنوز آزاد است برگردد
  let username = p.username;
  const prefix = `del${id}_`;
  if (username && username.startsWith(prefix)) {
    const orig = username.slice(prefix.length);
    const [[taken]] = await pool.query('SELECT id FROM persons WHERE username=? AND id<>?', [orig, id]);
    if (!taken) username = orig;
  }
  await pool.query('UPDATE persons SET deleted_at=NULL, is_active=1, username=? WHERE id=?', [username, id]);
  await pool.query(
    `INSERT INTO audit_logs (entity_type, entity_id, action, user_id, reason) VALUES ('persons', ?, 'restore', ?, 'بازگردانی')`,
    [id, req.user.uid || null]);
  res.json({ ok: true, username });
}));

export default router;
