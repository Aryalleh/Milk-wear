// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
import { Router } from 'express';
import { pool, withTx } from '../db.js';
import { postTransaction, recomputeBalance, voidTransaction } from '../ledger.js';
import { assertDayOpen, recordDay } from '../dayclose.js';
import { requireRole } from '../auth.js';
import { AppError, wrap, currentJalaliMonth } from '../util.js';

const router = Router();
// ردیف‌هایی که دکمهٔ «ابطال» دارند: دریافت/پرداخت، و اعتبار/هدیه یا بدهیِ دستی
export const isVoidable = (tx) => (tx.source_type === 'payment' && ['PAYMENT_IN', 'PAYMENT_OUT', 'CASH_WITHDRAWAL'].includes(tx.tx_type))
  || (tx.source_type === 'manual' && tx.tx_type === 'ADJUSTMENT');

// ثبت پرداخت
//  direction=out  → پرداخت پول به دامدار (تسویه/علی‌الحساب)
//  direction=in   → دریافت پول از مشتری
//  kind=withdrawal → برداشت نقدی دامدار (نوع CASH_WITHDRAWAL)
router.post('/', wrap(async (req, res) => {
  const { person_id, direction, amount, method = 'cash', ref_no, note, kind, branch_id } = req.body;
  if (!person_id || !direction || !amount) throw new AppError(400, 'شخص، جهت و مبلغ لازم است');
  if (!['in', 'out'].includes(direction)) throw new AppError(400, 'جهت نامعتبر');

  const result = await withTx(async (conn) => {
    const [p] = await conn.query(
      `INSERT INTO payments (branch_id, person_id, direction, method, amount, ref_no, note, created_by)
       VALUES (?,?,?,?,?,?,?,?)`,
      [branch_id || null, person_id, direction, method, amount, ref_no || null, note || null, req.user?.uid || null]
    );
    let txType, desc;
    if (kind === 'withdrawal') { txType = 'CASH_WITHDRAWAL'; desc = 'برداشت نقدی'; }
    else if (direction === 'out') { txType = 'PAYMENT_OUT'; desc = note || 'پرداخت به دامدار'; }
    else { txType = 'PAYMENT_IN'; desc = note || 'دریافت از مشتری'; }

    await postTransaction(conn, {
      personId: person_id, txType, amount,
      sourceType: 'payment', sourceId: p.insertId, description: desc,
      branchId: branch_id || null, userId: req.user?.uid, month: currentJalaliMonth(),
    });
    return { id: p.insertId };
  });
  res.status(201).json(result);
}));

// دریافت کالا از شخص بابت پرداخت بدهی (مثلاً دامداری که قرض گرفته و با کالا پس می‌دهد)
//  → بستانکارِ شخص (بدهی او به شرکت کم می‌شود)
router.post('/goods-in', wrap(async (req, res) => {
  const { person_id, amount, description, branch_id } = req.body;
  if (!person_id || !amount || Number(amount) <= 0) throw new AppError(400, 'شخص و مبلغ لازم است');
  const result = await withTx(async (conn) => {
    const txId = await postTransaction(conn, {
      personId: person_id, txType: 'GOODS_IN', amount: Math.round(Number(amount)),
      sourceType: 'manual', sourceId: null,
      description: description || 'دریافت کالا بابت پرداخت بدهی',
      branchId: branch_id || null, userId: req.user?.uid, month: currentJalaliMonth(),
    });
    const [[bal]] = await conn.query('SELECT current_balance FROM account_balances WHERE person_id = ?', [person_id]);
    return { id: txId, balance: Number(bal?.current_balance || 0) };
  });
  res.status(201).json(result);
}));

// افزودن اعتبار/کارت هدیه (یا بدهیِ دستی) به حساب شخص — تراکنش ADJUSTMENT
//  direction=credit → بستانکاری (اعتبار/هدیه؛ مثلاً جبرانِ کسریِ بار)
//  direction=debit  → بدهکاری (بدهیِ دفعهٔ بعد)
router.post('/adjust', wrap(async (req, res) => {
  const { person_id, direction = 'credit', amount, note, branch_id } = req.body;
  if (!person_id || !amount || Number(amount) <= 0) throw new AppError(400, 'شخص و مبلغ لازم است');
  if (!['credit', 'debit'].includes(direction)) throw new AppError(400, 'جهت نامعتبر');

  const result = await withTx(async (conn) => {
    const txId = await postTransaction(conn, {
      personId: person_id, txType: 'ADJUSTMENT', amount: Math.round(Number(amount)), direction,
      sourceType: 'manual', sourceId: null,
      description: note || (direction === 'credit' ? 'اعتبار/کارت هدیه' : 'بدهیِ دستی'),
      branchId: branch_id || null, userId: req.user?.uid, month: currentJalaliMonth(),
    });
    await conn.query(
      `INSERT INTO audit_logs (entity_type, entity_id, action, new_json, user_id, reason)
       VALUES ('transactions', ?, 'adjust', ?, ?, ?)`,
      [txId, JSON.stringify({ direction, amount: Math.round(Number(amount)) }), req.user?.uid || null, note || null]);
    const [[bal]] = await conn.query('SELECT current_balance FROM account_balances WHERE person_id = ?', [person_id]);
    return { id: txId, balance: Number(bal?.current_balance || 0) };
  });
  res.status(201).json(result);
}));

// تسویهٔ کامل: پرداخت کل ماندهٔ قابل‌پرداخت به دامدار
router.post('/settle', wrap(async (req, res) => {
  const { person_id, method = 'cash', branch_id } = req.body;
  const result = await withTx(async (conn) => {
    const [[bal]] = await conn.query('SELECT current_balance FROM account_balances WHERE person_id = ?', [person_id]);
    const cb = Number(bal?.current_balance || 0);
    if (cb <= 0) throw new AppError(400, 'ماندهٔ قابل پرداختی وجود ندارد');

    const [p] = await conn.query(
      `INSERT INTO payments (branch_id, person_id, direction, method, amount, note, created_by)
       VALUES (?,?, 'out', ?, ?, 'تسویهٔ کامل', ?)`,
      [branch_id || null, person_id, method, cb, req.user?.uid || null]
    );
    await postTransaction(conn, {
      personId: person_id, txType: 'PAYMENT_OUT', amount: cb,
      sourceType: 'payment', sourceId: p.insertId, description: 'تسویهٔ کامل',
      branchId: branch_id || null, userId: req.user?.uid, month: currentJalaliMonth(),
    });
    await conn.query('UPDATE account_balances SET last_settlement_at = NOW() WHERE person_id = ?', [person_id]);
    return { paid: cb };
  });
  res.json(result);
}));

// سفارشی که این دریافت هنگامِ فروش/تحویلِ آن ثبت شده (null = دریافتِ مستقل).
async function orderOfPayment(conn, tx, pay) {
  const note = pay.note || '';
  let order = null;
  if (note === 'دریافت هنگام تحویل') {
    const no = /سفارش (\S+)$/.exec(tx.description || '')?.[1];
    if (no) [[order]] = await conn.query('SELECT id, paid_amount FROM orders WHERE order_no=? AND person_id=? FOR UPDATE', [no, tx.person_id]);
  } else if (note === 'دریافت هنگام فروش') {
    // تراکنشِ فروش درست قبل از دریافت و با همان تاریخ ثبت می‌شود (اگر بعداً ویرایش/لغو شده باشد، ردیفِ اصلی‌اش هست)
    const [[sale]] = await conn.query(
      `SELECT source_id, ABS(TIMESTAMPDIFF(SECOND, tx_date, ?)) AS gap FROM transactions
        WHERE person_id=? AND source_type='order' AND id < ? ORDER BY id DESC LIMIT 1`, [tx.tx_date, tx.person_id, tx.id]);
    if (sale && sale.gap <= 60)
      [[order]] = await conn.query('SELECT id, paid_amount FROM orders WHERE id=? FOR UPDATE', [sale.source_id]);
  } else return null;
  if (!order || Number(order.paid_amount) < Number(tx.amount))
    throw new AppError(409, 'سفارشِ مربوط به این دریافت پیدا نشد؛ ابطال انجام نشد');
  return order;
}

// ابطالِ دریافت/پرداخت یا اعتبار/هدیهٔ اشتباه (فقط مدیر، تا قبل از «بستن روز») — ردیف از مانده و گزارش‌ها خارج می‌شود و سابقه می‌ماند
router.post('/void/:txId', requireRole('admin'), wrap(async (req, res) => {
  const reason = String(req.body?.reason || '').trim().slice(0, 150) || 'ابطال دستی';
  const balance = await withTx(async (conn) => {
    const [[tx]] = await conn.query("SELECT * FROM transactions WHERE id = ? AND status='active' FOR UPDATE", [req.params.txId]);
    if (!tx) throw new AppError(404, 'تراکنش فعال یافت نشد');
    if (!isVoidable(tx)) throw new AppError(400, 'فقط دریافت، پرداخت و اعتبار/هدیه از اینجا باطل می‌شود');
    if (tx.is_locked) throw new AppError(409, 'تراکنش در ماه بسته‌شده قابل ابطال نیست');
    await assertDayOpen(conn, await recordDay(conn, 'transactions', 'tx_date', tx.id), tx.branch_id);

    const [[pay]] = tx.source_type === 'payment' ? await conn.query('SELECT * FROM payments WHERE id=?', [tx.source_id]) : [[]];
    const order = pay ? await orderOfPayment(conn, tx, pay) : null;
    if (order) await conn.query('UPDATE orders SET paid_amount = paid_amount - ? WHERE id=?', [tx.amount, order.id]);

    await voidTransaction(conn, tx, { userId: req.user?.uid || null, reason });
    const newBalance = await recomputeBalance(conn, tx.person_id);
    // تسویهٔ باطل‌شده دیگر «آخرین تسویه» نیست (مبنای صورتحسابِ «از آخرین تسویه»)
    if (pay?.note === 'تسویهٔ کامل') await conn.query(
      `UPDATE account_balances SET last_settlement_at =
         (SELECT MAX(t.tx_date) FROM transactions t JOIN payments p ON p.id=t.source_id
           WHERE t.person_id=? AND t.source_type='payment' AND t.status='active' AND p.note='تسویهٔ کامل')
        WHERE person_id=?`, [tx.person_id, tx.person_id]);
    return newBalance;
  });
  res.json({ ok: true, balance });
}));

export default router;
