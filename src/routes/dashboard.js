// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
// داشبورد مدیریت — خلاصهٔ زندهٔ همهٔ بخش‌ها
import { Router } from 'express';
import { pool } from '../db.js';
import { staffRequired } from '../auth.js';
import { wrap, toJalaliDate, currentJalaliMonth } from '../util.js';

const router = Router();
router.use(staffRequired);

router.get('/', wrap(async (req, res) => {
  const month = currentJalaliMonth();

  // ایستگاه شیر — دریافت امروز
  const [[station]] = await pool.query(
    `SELECT COALESCE(SUM(weight_kg),0) AS kg, COALESCE(SUM(amount),0) AS value,
            COUNT(DISTINCT person_id) AS farmers
       FROM milk_deliveries WHERE DATE(delivered_at)=CURDATE() AND deleted_at IS NULL`);

  // سالن تولید — امروز
  const [[prodToday]] = await pool.query(
    `SELECT COALESCE(SUM(pi.quantity),0) AS milk_in, COUNT(DISTINCT pb.id) AS batches
       FROM production_batches pb LEFT JOIN production_inputs pi ON pi.batch_id=pb.id
      WHERE DATE(pb.started_at)=CURDATE()`);
  const [prodOutToday] = await pool.query(
    `SELECT pr.name, COALESCE(SUM(po.quantity),0) AS qty, u.symbol AS unit
       FROM production_outputs po JOIN production_batches pb ON pb.id=po.batch_id
       JOIN products pr ON pr.id=po.product_id LEFT JOIN units u ON u.id=pr.unit_id
      WHERE DATE(pb.started_at)=CURDATE() GROUP BY pr.id ORDER BY qty DESC`);

  // فروشگاه — فروش امروز (کانال store)
  const [[store]] = await pool.query(
    `SELECT COUNT(*) AS count, COALESCE(SUM(total_amount),0) AS value
       FROM orders WHERE channel='store' AND DATE(ordered_at)=CURDATE() AND deleted_at IS NULL`);

  // پخش — سفارش‌های امروز
  const [[dist]] = await pool.query(
    `SELECT COUNT(*) AS orders,
            SUM(status='delivered') AS delivered,
            SUM(status IN ('confirmed','draft')) AS remaining,
            COALESCE(SUM(total_amount),0) AS value
       FROM orders WHERE channel='distribution' AND DATE(ordered_at)=CURDATE() AND deleted_at IS NULL`);

  // حساب‌ها — تفکیک دامدار/مشتری، بدهی و طلب جدا (جمع نمی‌شوند)
  const [[acc]] = await pool.query(
    `SELECT
        COALESCE(SUM(CASE WHEN t.is_farmer=1 AND ab.current_balance>0 THEN ab.current_balance ELSE 0 END),0) AS farmer_payable,
        COALESCE(SUM(CASE WHEN t.is_farmer=1 AND ab.current_balance<0 THEN -ab.current_balance ELSE 0 END),0) AS farmer_receivable,
        COALESCE(SUM(CASE WHEN t.is_farmer=0 AND ab.current_balance>0 THEN ab.current_balance ELSE 0 END),0) AS customer_payable,
        COALESCE(SUM(CASE WHEN t.is_farmer=0 AND ab.current_balance<0 THEN -ab.current_balance ELSE 0 END),0) AS customer_receivable
       FROM account_balances ab
       JOIN (
         SELECT p.id, MAX(CASE WHEN pt.\`key\`='farmer' THEN 1 ELSE 0 END) AS is_farmer
           FROM persons p
           LEFT JOIN person_roles pr ON pr.person_id=p.id
           LEFT JOIN person_types pt ON pt.id=pr.person_type_id
          GROUP BY p.id
       ) t ON t.id = ab.person_id`);

  // علی‌الحساب و دریافتی امروز
  const [[cash]] = await pool.query(
    `SELECT COALESCE(SUM(CASE WHEN tx_type IN ('PAYMENT_OUT','CASH_WITHDRAWAL') THEN amount END),0) AS onaccount,
            COALESCE(SUM(CASE WHEN tx_type='PAYMENT_IN' THEN amount END),0) AS received,
            COALESCE(SUM(CASE WHEN tx_type IN ('PRODUCT_SALE','FEED_SALE') THEN amount END),0) AS goods
       FROM transactions WHERE DATE(tx_date)=CURDATE() AND status='active'`);

  // روند فراوری این ماه: شیر ورودی → محصولات خروجی
  const [[procIn]] = await pool.query(
    `SELECT COALESCE(SUM(pi.quantity),0) AS milk_in
       FROM production_inputs pi JOIN production_batches pb ON pb.id=pi.batch_id
      WHERE pb.started_at >= DATE_FORMAT(NOW(),'%Y-%m-01')`);
  const [procOut] = await pool.query(
    `SELECT pr.name, COALESCE(SUM(po.quantity),0) AS qty, u.symbol AS unit
       FROM production_outputs po JOIN production_batches pb ON pb.id=po.batch_id
       JOIN products pr ON pr.id=po.product_id LEFT JOIN units u ON u.id=pr.unit_id
      WHERE pb.started_at >= DATE_FORMAT(NOW(),'%Y-%m-01') GROUP BY pr.id ORDER BY qty DESC`);

  // سطح مخزن شیر خام = کل شیر دریافتی − کل شیر مصرف‌شده در تولید
  const [[silo]] = await pool.query(
    `SELECT
       (SELECT COALESCE(SUM(weight_kg),0) FROM milk_deliveries WHERE deleted_at IS NULL) -
       (SELECT COALESCE(SUM(pi.quantity),0) FROM production_inputs pi) AS on_hand`);
  const [[cap]] = await pool.query("SELECT value_json FROM settings WHERE `key`='silo_capacity_kg'");
  const capacity = Number(cap?.value_json || 20000) || 20000;
  const siloOnHand = Math.max(0, Number(silo.on_hand));
  const siloPct = Math.min(100, Math.round(siloOnHand / capacity * 100));

  // ضایعات امروز و میانگین چربی امروز
  const [[wasteToday]] = await pool.query(
    `SELECT COALESCE(SUM(quantity),0) AS q FROM waste_log WHERE DATE(occurred_at)=CURDATE() AND kind='milk'`);
  const [[fatToday]] = await pool.query(
    `SELECT ROUND(AVG(fat_pct),2) AS avg_fat FROM milk_deliveries WHERE DATE(delivered_at)=CURDATE() AND fat_pct IS NOT NULL AND deleted_at IS NULL`);

  // سری ۷ روز اخیر: شیر دریافتی و ضایعات
  const [milkSeries] = await pool.query(
    `SELECT DATE(delivered_at) d, COALESCE(SUM(weight_kg),0) kg FROM milk_deliveries
      WHERE delivered_at >= CURDATE()-INTERVAL 6 DAY AND deleted_at IS NULL GROUP BY DATE(delivered_at)`);
  const [wasteSeries] = await pool.query(
    `SELECT DATE(occurred_at) d, COALESCE(SUM(quantity),0) q FROM waste_log
      WHERE occurred_at >= CURDATE()-INTERVAL 6 DAY AND kind='milk' GROUP BY DATE(occurred_at)`);
  const last7 = [...Array(7)].map((_, i) => { const dt = new Date(); dt.setDate(dt.getDate() - (6 - i)); return dt.toISOString().slice(0, 10); });
  const milkMap = Object.fromEntries(milkSeries.map(r => [r.d instanceof Date ? r.d.toISOString().slice(0,10) : String(r.d).slice(0,10), Number(r.kg)]));
  const wasteMap = Object.fromEntries(wasteSeries.map(r => [r.d instanceof Date ? r.d.toISOString().slice(0,10) : String(r.d).slice(0,10), Number(r.q)]));

  // شیر امروز به تفکیک دامدار
  const [byFarmer] = await pool.query(
    `SELECT p.fullname, SUM(md.weight_kg) AS kg, SUM(md.amount) AS value
       FROM milk_deliveries md JOIN persons p ON p.id=md.person_id
      WHERE DATE(md.delivered_at)=CURDATE() AND md.deleted_at IS NULL
      GROUP BY p.id ORDER BY kg DESC LIMIT 30`);

  res.json({
    date_jalali: toJalaliDate(new Date()),
    month,
    station: { kg: Number(station.kg), value: Number(station.value), farmers: station.farmers },
    production: {
      milk_in: Number(prodToday.milk_in), batches: prodToday.batches,
      outputs: prodOutToday.map((o) => ({ name: o.name, qty: Number(o.qty), unit: o.unit })),
    },
    store: { count: store.count, value: Number(store.value) },
    distribution: {
      orders: dist.orders, delivered: Number(dist.delivered || 0),
      remaining: Number(dist.remaining || 0), value: Number(dist.value),
    },
    accounts: {
      farmer_payable: Number(acc.farmer_payable),
      farmer_receivable: Number(acc.farmer_receivable),
      customer_payable: Number(acc.customer_payable),
      customer_receivable: Number(acc.customer_receivable),
      // سازگاری با نمای قدیمی
      payable: Number(acc.farmer_payable) + Number(acc.customer_payable),
      receivable: Number(acc.farmer_receivable) + Number(acc.customer_receivable),
    },
    cash: { onaccount: Number(cash.onaccount), received: Number(cash.received), goods: Number(cash.goods) },
    processing: {
      milk_in: Number(procIn.milk_in),
      outputs: procOut.map((o) => ({ name: o.name, qty: Number(o.qty), unit: o.unit })),
    },
    by_farmer: byFarmer.map((f) => ({ fullname: f.fullname, kg: Number(f.kg), value: Number(f.value) })),
    silo: { on_hand: siloOnHand, capacity, pct: siloPct },
    waste_today: Number(wasteToday.q),
    avg_fat_today: fatToday.avg_fat != null ? Number(fatToday.avg_fat) : null,
    week: {
      labels: last7,
      milk: last7.map(d => milkMap[d] || 0),
      waste: last7.map(d => wasteMap[d] || 0),
    },
  });
}));

export default router;
