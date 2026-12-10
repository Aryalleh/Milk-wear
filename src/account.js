// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
// وضعیتِ حسابِ شخص روی فاکتور و بارنامه — یک محاسبهٔ واحد برای همهٔ جاها (صفحه، چاپ، ایجنت)
import { pool } from './db.js';

// وضعیت حسابِ شخص روی فاکتور — زنده از دفتر حساب (بعد از ویرایش/لغو/تبدیل هم درست می‌ماند)
//  previous: ماندهٔ قبل از این فاکتور | effect: اثرِ خودِ فاکتور | paid: پرداختِ هنگامِ خرید | after: ماندهٔ بعد
//  علامت: منفی = شخص بدهکار، مثبت = بستانکار. current: ماندهٔ فعلیِ کلِ حساب.
export async function receiptAccount(rc) {
  const conds = [], params = [];
  if (rc.order_id) { conds.push("(source_type='order' AND source_id=?)"); params.push(rc.order_id); }
  if (rc.milk_delivery_id) { conds.push("(source_type='milk_delivery' AND source_id=?)"); params.push(rc.milk_delivery_id); }
  if (rc.payment_id) { conds.push("(source_type='payment' AND source_id=?)"); params.push(rc.payment_id); }
  const signed = "COALESCE(SUM(CASE WHEN direction='credit' THEN amount ELSE -amount END),0)";
  const [[cur]] = await pool.query('SELECT current_balance FROM account_balances WHERE person_id=?', [rc.person_id]);
  const current = Number(cur?.current_balance || 0);
  if (!conds.length) return { previous: null, effect: 0, paid: 0, after: null, current };
  // جایگاهِ فاکتور در دفتر بر اساسِ «تاریخِ روز» (سپس ترتیبِ ثبت): اولین تراکنشِ منابعش، حتی اگر بعداً ویرایش/باطل شده باشد.
  // سفارشی که امروز برای دیروز ثبت شود، بعد از دیروز و قبل از امروز حساب می‌شود.
  const [[anc]] = await pool.query(
    `SELECT id, tx_date FROM transactions WHERE person_id=? AND (${conds.join(' OR ')}) ORDER BY id LIMIT 1`, [rc.person_id, ...params]);
  if (!anc?.id) return { previous: null, effect: 0, paid: 0, after: null, current };
  const before = '(tx_date < ? OR (tx_date = ? AND id < ?))';
  const after = '(tx_date > ? OR (tx_date = ? AND id > ?))';
  const at = [anc.tx_date, anc.tx_date, anc.id];
  const [[bf]] = await pool.query(`SELECT ${signed} b FROM transactions WHERE person_id=? AND status='active' AND ${before}`, [rc.person_id, ...at]);
  const [[ef]] = await pool.query(`SELECT ${signed} e FROM transactions WHERE person_id=? AND status='active' AND (${conds.join(' OR ')})`, [rc.person_id, ...params]);
  let paid = 0;
  if (rc.order_id && !rc.payment_id) {
    const [[o]] = await pool.query("SELECT paid_amount, status FROM orders WHERE id=?", [rc.order_id]);
    if (o && o.status !== 'canceled') paid = Number(o.paid_amount || 0);
  }
  let effect = Number(ef.e);
  if (rc.payment_id) {   // پرداختِ همراهِ فاکتور (دامدار/فروشگاه) جدا نمایش داده می‌شود
    const [[pp]] = await pool.query(`SELECT ${signed} p FROM transactions WHERE status='active' AND source_type='payment' AND source_id=?`, [rc.payment_id]);
    paid = Number(pp.p); effect -= paid;
  }
  let previous = Number(bf.b);

  // پرداخت/اعتباری که «بعد از ثبتِ این فاکتور» در حساب ثبت شده (مثلاً تسویهٔ بدهیِ قبلی بعد از صدورِ فاکتور)
  // باید روی همین فاکتور دیده شود؛ وگرنه بارنامه/فاکتوری که بعداً چاپ می‌شود بدهیِ قدیمی را نشان می‌دهد.
  //  - فقط تا قبل از فاکتورِ بعدیِ همین شخص (پرداختِ فاکتورهای بعدی به این فاکتور نسبت داده نمی‌شود)
  //  - پرداخت‌های هنگامِ فروش/تحویل حساب نمی‌شوند (جزوِ پرداختیِ خودِ فاکتورها هستند)
  //  - اول بدهیِ قبلی را صاف می‌کند، باقی‌مانده «پرداختی» همین فاکتور حساب می‌شود
  const own = `(${conds.join(' OR ')})`;
  const [[nx]] = await pool.query(
    `SELECT id, tx_date FROM transactions
      WHERE person_id=? AND ${after} AND tx_type IN ('PRODUCT_SALE','FEED_SALE','MILK_DELIVERY') AND NOT ${own}
      ORDER BY tx_date, id LIMIT 1`,
    [rc.person_id, ...at, ...params]);
  const [[lc]] = await pool.query(
    `SELECT COALESCE(SUM(t.amount),0) c
       FROM transactions t LEFT JOIN payments p ON t.source_type='payment' AND p.id=t.source_id
      WHERE t.person_id=? AND t.status='active' AND t.direction='credit'
        AND (t.tx_date > ? OR (t.tx_date = ? AND t.id > ?))
        AND (? IS NULL OR t.tx_date < ? OR (t.tx_date = ? AND t.id < ?))
        AND t.source_type IN ('payment','manual') AND t.tx_type <> 'VOID'
        AND NOT (t.source_type='payment' AND (COALESCE(p.note,'') LIKE 'دریافت هنگام%' OR COALESCE(p.note,'')='فروش فروشگاهی'
                 OR p.id IN (SELECT payment_id FROM receipts WHERE payment_id IS NOT NULL)))
        AND NOT ${own.replace(/source_/g, 't.source_')}`,
    [rc.person_id, ...at, nx?.id ?? null, nx?.tx_date ?? null, nx?.tx_date ?? null, nx?.id ?? null, ...params]);
  const later = Number(lc.c || 0);
  if (later > 0) {
    const oldDebt = Math.max(-previous, 0);
    const toOld = Math.min(oldDebt, later);
    previous += toOld;              // بدهیِ قبلی کم می‌شود
    paid += later - toOld;          // باقی‌مانده = پرداختِ همین فاکتور
  }
  return { previous, effect, paid, after: previous + effect + paid, current, later_payments: later };
}

// همان محاسبه برای یک سفارش (بارنامه): از روی فاکتورِ همان سفارش
export async function orderAccount(orderId) {
  const [[rc]] = await pool.query('SELECT * FROM receipts WHERE order_id = ? ORDER BY id DESC LIMIT 1', [orderId]);
  return rc ? receiptAccount(rc) : null;
}
