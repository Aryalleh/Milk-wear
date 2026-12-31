// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
import { currentJalaliMonth, toJalaliDate } from './util.js';

// شمارهٔ سفارش روزانه و ساده برای راننده: مثل 14050603-3 (تاریخ شمسی + شمارهٔ روز)
// day (اختیاری، 'YYYY-MM-DD'): برای سفارشِ ثبت‌شده برای روزهای قبل — شماره با تاریخِ همان روز
export async function nextOrderNo(conn, day = null) {
  const [[r]] = day
    ? await conn.query('SELECT COUNT(*) AS c FROM orders WHERE DATE(ordered_at)=?', [day])
    : await conn.query('SELECT COUNT(*) AS c FROM orders WHERE DATE(ordered_at)=CURDATE()');
  const seq = Number(r.c) + 1;
  const jd = toJalaliDate(day ? new Date(day + 'T12:00:00') : new Date()).replace(/\//g, '');
  return `${jd}-${seq}`;
}

// جهت پیش‌فرض هر نوع تراکنش نسبت به شخص
// credit = شرکت به شخص بدهکار می‌شود (بستانکاریِ شخص) | debit = شخص به شرکت بدهکار
const DEFAULT_DIRECTION = {
  MILK_DELIVERY: 'credit',
  PRODUCT_SALE: 'debit',
  FEED_SALE: 'debit',
  CASH_WITHDRAWAL: 'debit',
  PAYMENT_OUT: 'debit',     // پرداخت پول به دامدار → بدهی شرکت کم می‌شود
  PAYMENT_IN: 'credit',     // دریافت پول از مشتری → بدهی مشتری کم می‌شود
  OPENING_BALANCE: 'credit',
  ADJUSTMENT: 'credit',
  REFUND: 'credit',
  VOID: 'credit',
  PURCHASE: 'credit',   // خرید از شخص → شرکت به او بدهکار می‌شود
  GOODS_IN: 'credit',   // دریافت کالا از شخص بابت بدهی → بدهی او به شرکت کم می‌شود
};

/**
 * ثبت یک تراکنش در دفتر کل + به‌روزرسانی کَش مانده. باید داخل withTx فراخوانی شود.
 * @param {import('mysql2/promise').PoolConnection} conn
 */
export async function postTransaction(conn, {
  personId, txType, amount, sourceType, sourceId,
  description, direction, branchId = null, userId = null, month = null, txDate = null,
}) {
  const dir = direction || DEFAULT_DIRECTION[txType];
  if (!dir) throw new Error(`جهت نامشخص برای نوع تراکنش: ${txType}`);
  const ym = month || currentJalaliMonth();

  // جلوگیری از ثبت در ماه بسته‌شده
  const [[closed]] = await conn.query(
    `SELECT id FROM month_closings
      WHERE year_month_jalali = ? AND status='closed'
        AND (branch_id = ? OR branch_id IS NULL) LIMIT 1`,
    [ym, branchId]
  );
  if (closed) throw new Error(`ماه ${ym} بسته شده است؛ ثبت تراکنش ممکن نیست.`);

  const [r] = await conn.query(
    `INSERT INTO transactions
       (branch_id, person_id, tx_type, direction, amount, year_month_jalali,
        source_type, source_id, description, created_by, tx_date)
     VALUES (?,?,?,?,?,?,?,?,?,?, COALESCE(?, CURRENT_TIMESTAMP))`,
    [branchId, personId, txType, dir, amount, ym, sourceType, sourceId || null, description || null, userId, txDate]
  );

  await recomputeBalance(conn, personId);
  return r.insertId;
}

/**
 * بازمحاسبهٔ کامل کَش مانده از روی جدول‌های پایه (منبع حقیقت).
 * ساده و قابل‌اعتماد: هر بار از صفر محاسبه می‌شود.
 */
export async function recomputeBalance(conn, personId) {
  const ym = currentJalaliMonth();

  const [[bal]] = await conn.query(
    `SELECT
        COALESCE(SUM(CASE WHEN direction='credit' THEN amount ELSE -amount END),0) AS current_balance,
        COALESCE(SUM(CASE WHEN tx_type IN ('PRODUCT_SALE','FEED_SALE') THEN amount ELSE 0 END),0) AS purchases_total,
        COALESCE(SUM(CASE WHEN tx_type='CASH_WITHDRAWAL' THEN amount ELSE 0 END),0) AS cash_withdrawal_total,
        COALESCE(SUM(CASE WHEN tx_type IN ('PAYMENT_OUT','PAYMENT_IN') THEN amount ELSE 0 END),0) AS payments_total,
        COALESCE(SUM(CASE WHEN tx_type='MILK_DELIVERY' THEN amount ELSE 0 END),0) AS milk_value_total,
        MAX(CASE WHEN tx_type IN ('PAYMENT_OUT','PAYMENT_IN') THEN tx_date END) AS last_payment_at
     FROM transactions
     WHERE person_id = ? AND status='active'`,
    [personId]
  );

  const [[milk]] = await conn.query(
    `SELECT COALESCE(SUM(weight_kg),0) AS kg, COALESCE(SUM(amount),0) AS val
       FROM milk_deliveries
      WHERE person_id = ? AND year_month_jalali = ? AND deleted_at IS NULL`,
    [personId, ym]
  );

  const [[lastOrder]] = await conn.query(
    `SELECT MAX(ordered_at) AS t FROM orders WHERE person_id = ? AND deleted_at IS NULL`,
    [personId]
  );

  const cb = Number(bal.current_balance);
  const status = cb > 0 ? 'creditor' : cb < 0 ? 'debtor' : 'settled';

  await conn.query(
    `INSERT INTO account_balances
       (person_id, current_balance, milk_kg_month, milk_value_month, milk_value_total,
        purchases_total, cash_withdrawal_total, payments_total, last_payment_at, last_order_at, status)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE
        current_balance=VALUES(current_balance),
        milk_kg_month=VALUES(milk_kg_month),
        milk_value_month=VALUES(milk_value_month),
        milk_value_total=VALUES(milk_value_total),
        purchases_total=VALUES(purchases_total),
        cash_withdrawal_total=VALUES(cash_withdrawal_total),
        payments_total=VALUES(payments_total),
        last_payment_at=VALUES(last_payment_at),
        last_order_at=VALUES(last_order_at),
        status=VALUES(status)`,
    [personId, cb, milk.kg, milk.val, bal.milk_value_total,
     bal.purchases_total, bal.cash_withdrawal_total, bal.payments_total,
     bal.last_payment_at, lastOrder.t, status]
  );

  return cb;
}

/** ابطالِ یک تراکنشِ فعال، بدونِ بازمحاسبهٔ مانده (فراخواننده باید recomputeBalance را صدا بزند). */
export async function voidTransaction(conn, tx, { userId = null, reason = null } = {}) {
  if (tx.is_locked) throw new Error('تراکنش در ماه بسته‌شده قابل ابطال نیست');
  const revDir = tx.direction === 'credit' ? 'debit' : 'credit';
  await conn.query(
    `INSERT INTO transactions
       (branch_id, person_id, tx_type, direction, amount, year_month_jalali,
        source_type, source_id, description, reverses_tx_id, created_by, status)
     VALUES (?,?, 'VOID', ?, ?, ?, 'manual', ?, ?, ?, ?, 'voided')`,
    [tx.branch_id, tx.person_id, revDir, tx.amount, tx.year_month_jalali,
     tx.id, `ابطال #${tx.id}: ${reason || ''}`, tx.id, userId]
  );
  await conn.query("UPDATE transactions SET status = 'voided' WHERE id = ?", [tx.id]);
  await conn.query(
    `INSERT INTO audit_logs (entity_type, entity_id, action, old_json, user_id, reason)
     VALUES ('transactions', ?, 'void', ?, ?, ?)`,
    [tx.id, JSON.stringify(tx), userId, reason]
  );
}

/**
 * ابطالِ همهٔ تراکنش‌های فعالِ مرتبط با یک منبع (شیر/سفارش/پرداخت) — به‌جای حذف.
 * برای هر تراکنش: اصل را voided می‌کند (از مانده خارج می‌شود) و یک ردیفِ VOID فقط برای سابقه می‌سازد.
 * ردیفِ VOID خودش هم status='voided' دارد؛ وگرنه مبلغ دو بار برگردانده می‌شد (اصل حذف + معکوس).
 * سپس ماندهٔ همهٔ اشخاصِ درگیر را بازمحاسبه می‌کند. باید داخل withTx اجرا شود.
 */
export async function voidTransactionsBySource(conn, { sourceType, sourceId, userId = null, reason = null }) {
  const [txs] = await conn.query(
    "SELECT * FROM transactions WHERE source_type = ? AND source_id = ? AND status = 'active'",
    [sourceType, sourceId]
  );
  const persons = new Set();
  for (const tx of txs) {
    await voidTransaction(conn, tx, { userId, reason });
    persons.add(tx.person_id);
  }
  for (const pid of persons) await recomputeBalance(conn, pid);
  return txs.length;
}

/**
 * قیمت شیر برای یک شخص در یک ماه: ابتدا قیمت اختصاصی، سپس قیمت عمومی ماه.
 */
export async function resolveMilkPrice(conn, personId, month) {
  const [rows] = await conn.query(
    `SELECT price_per_kg FROM milk_price_history
      WHERE year_month_jalali <= ? AND (person_id = ? OR person_id IS NULL)
      ORDER BY person_id IS NULL ASC, year_month_jalali DESC, id DESC LIMIT 1`,
    [month, personId]
  );
  return rows.length ? Number(rows[0].price_per_kg) : null;
}
