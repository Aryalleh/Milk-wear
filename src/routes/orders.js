// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
import { Router } from 'express';
import crypto from 'crypto';
import { pool, withTx } from '../db.js';
import { postTransaction, nextOrderNo, recomputeBalance, voidTransactionsBySource } from '../ledger.js';
import { assertDayOpen, recordDay } from '../dayclose.js';
import { enqueueReceipt, loadManifest, manifestRange } from '../print.js';
import { canCreateDelivery } from '../access.js';
import { consumePackaging, restorePackagingForOrder } from '../packaging.js';
import { getSettings, docPrefs } from '../print.js';
import { orderAccount } from '../account.js';

// درصد سودِ سراسریِ ظرف‌ها (همه یکسان، قابل تنظیم)
async function packagingMargin() {
  const s = await getSettings();
  return Number(s.packaging_margin_pct) || 0;
}
import { AppError, wrap, currentJalaliMonth, toJalaliDate } from '../util.js';

const router = Router();

// فهرست سفارش‌ها (کارمند) — با فیلتر وضعیت/کانال/تاریخ + ماندهٔ حساب طرف
router.get('/', wrap(async (req, res) => {
  if (req.user.kind !== 'staff') throw new AppError(403, 'دسترسی مجاز نیست');
  const { status, channel, fulfillment, include_pending, all_days, person_id } = req.query;
  const { from, to } = manifestRange(req.query);
  const where = ['o.deleted_at IS NULL'], params = [];
  if (person_id) { where.push('o.person_id = ?'); params.push(Number(person_id)); }
  if (status) { where.push('o.status = ?'); params.push(status); }
  if (channel) { where.push('o.channel = ?'); params.push(channel); }
  if (fulfillment) { where.push('o.fulfillment_type = ?'); params.push(fulfillment); }
  // بازهٔ تاریخ روی ordered_at: فقط سفارش‌های همان روزها.
  // include_pending=1 (وقتی بازه امروز را دارد): سفارش‌های تحویل‌نشدهٔ «روزهای قبل از بازه» هم برمی‌گردند
  // تا صفِ بار گم نشود؛ صفحه آن‌ها را جدا نشان می‌دهد.
  if (from) {
    if (include_pending === '1') {
      where.push("(DATE(o.ordered_at) BETWEEN ? AND ? OR (DATE(o.ordered_at) < ? AND o.status IN ('draft','queued','confirmed')))");
      params.push(from, to, from);
    } else {
      where.push('DATE(o.ordered_at) BETWEEN ? AND ?');
      params.push(from, to);
    }
  } else if (all_days === '1' || status || person_id) {
    // بدون قید تاریخ
  } else {
    // پیش‌فرض (بدون فیلتر وضعیت/تاریخ): فقط سفارش‌های امروز + تحویل‌نشده‌ها.
    // سفارش‌های تکمیل‌شدهٔ روزهای قبل در منو نمایش داده نمی‌شوند (از گزارش قابل دیدن‌اند).
    where.push("(DATE(o.ordered_at) = CURDATE() OR o.status IN ('draft','queued','confirmed'))");
  }
  const [rows] = await pool.query(
    `SELECT o.id, o.order_no, o.waybill_no, o.channel, o.fulfillment_type, o.status,
            o.total_amount, o.paid_amount, o.ordered_at, o.destination, o.person_id,
            DATE_FORMAT(o.ordered_at,'%Y-%m-%d') AS ymd, DATE_FORMAT(o.ordered_at,'%H:%i') AS hm,
            p.fullname, p.mobile,
            COALESCE(ab.current_balance,0) AS balance,
            (SELECT rc.id FROM receipts rc WHERE rc.order_id = o.id LIMIT 1) AS receipt_id,
            EXISTS(SELECT 1 FROM day_closings dc WHERE dc.day = DATE(o.ordered_at) AND dc.status='closed'
                     AND (dc.branch_id = o.branch_id OR dc.branch_id IS NULL)) AS locked
       FROM orders o JOIN persons p ON p.id = o.person_id
       LEFT JOIN account_balances ab ON ab.person_id = o.person_id
      WHERE ${where.join(' AND ')} ORDER BY o.ordered_at DESC, o.id DESC LIMIT ${from ? 2000 : 300}`, params);
  res.json(rows);
}));

// شمارِ سفارش‌های هر روز در یک بازه (برای نوارِ روزها در صفحهٔ سفارش‌ها)
router.get('/days', wrap(async (req, res) => {
  if (req.user.kind !== 'staff') throw new AppError(403, 'دسترسی مجاز نیست');
  const { from, to } = manifestRange(req.query);
  if (!from) throw new AppError(400, 'بازهٔ تاریخ لازم است (YYYY-MM-DD)');
  const [rows] = await pool.query(
    `SELECT DATE_FORMAT(o.ordered_at,'%Y-%m-%d') AS day, COUNT(*) AS n, SUM(o.total_amount) AS total,
            SUM(o.status IN ('draft','queued','confirmed')) AS pending
       FROM orders o
      WHERE o.deleted_at IS NULL AND o.status <> 'canceled' AND o.channel <> 'farmer'
        AND DATE(o.ordered_at) BETWEEN ? AND ?
      GROUP BY DATE_FORMAT(o.ordered_at,'%Y-%m-%d') ORDER BY day`, [from, to]);
  res.json(rows.map((r) => ({ day: r.day, count: Number(r.n), total: Number(r.total || 0), pending: Number(r.pending || 0) })));
}));

// مانیفست بارگیری: تجمیع اقلامِ سفارش‌های ارسالی (چه چیزی و چقدر باید بار زد)
// ?from&to → سفارش‌های همان روز/بازه با تفکیک روز؛ بدون تاریخ → همهٔ تحویل‌نشده‌ها
router.get('/manifest', wrap(async (req, res) => {
  if (req.user.kind !== 'staff') throw new AppError(403, 'دسترسی مجاز نیست');
  res.json(await loadManifest(req.query));
}));

// تغییر وضعیت سادهٔ سفارش
router.patch('/:id/status', wrap(async (req, res) => {
  if (req.user.kind !== 'staff') throw new AppError(403, 'دسترسی مجاز نیست');
  const { status } = req.body;
  if (!['queued', 'confirmed', 'delivered', 'settled', 'canceled'].includes(status)) throw new AppError(400, 'وضعیت نامعتبر');
  const [r] = await pool.query('UPDATE orders SET status = ? WHERE id = ? AND deleted_at IS NULL', [status, req.params.id]);
  if (!r.affectedRows) throw new AppError(404, 'سفارش یافت نشد');
  res.json({ ok: true });
}));

// تحویل سفارش + ثبت مبلغِ پرداخت‌شده (کارت/نقد) — ممکن است کمتر/بیشتر/صفر باشد
router.post('/:id/deliver', wrap(async (req, res) => {
  if (req.user.kind !== 'staff') throw new AppError(403, 'دسترسی مجاز نیست');
  const paid = Math.max(0, Math.round(Number(req.body?.paid_amount || 0)));
  const method = req.body?.payment_method || 'card';
  const result = await withTx(async (conn) => {
    const [[o]] = await conn.query('SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE', [req.params.id]);
    if (!o) throw new AppError(404, 'سفارش یافت نشد');
    if (paid > 0) {
      const [pay] = await conn.query(
        `INSERT INTO payments (branch_id, person_id, direction, method, amount, note, created_by)
         VALUES (?,?, 'in', ?, ?, 'دریافت هنگام تحویل', ?)`,
        [o.branch_id, o.person_id, method, paid, req.user?.uid || null]);
      await postTransaction(conn, {
        personId: o.person_id, txType: 'PAYMENT_IN', amount: paid,
        sourceType: 'payment', sourceId: pay.insertId, description: `دریافت هنگام تحویل سفارش ${o.order_no}`,
        branchId: o.branch_id, userId: req.user?.uid, month: currentJalaliMonth(),
      });
    }
    await conn.query('UPDATE orders SET status=\'delivered\', paid_amount = paid_amount + ? WHERE id = ?', [paid, o.id]);
    const balance = await recomputeBalance(conn, o.person_id);
    return { ok: true, paid, balance };
  });
  res.json(result);
}));

// دریافت یک سفارش (برای بارنامه/فاکتور) + ماندهٔ حساب طرف
router.get('/:id', wrap(async (req, res) => {
  const [[order]] = await pool.query('SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL', [req.params.id]);
  if (!order) throw new AppError(404, 'سفارش یافت نشد');
  if (req.user.kind !== 'staff' && order.person_id !== req.user.person_id)
    throw new AppError(403, 'دسترسی مجاز نیست');

  const [[person]] = await pool.query(
    'SELECT id, person_code, fullname, mobile, address FROM persons WHERE id = ?', [order.person_id]);
  const [[branch]] = await pool.query(
    'SELECT id, name, phone, address FROM branches WHERE id = ?', [order.branch_id]);
  const [items] = await pool.query(
    `SELECT oi.*, p.name AS product_name, u.symbol AS unit
       FROM order_items oi JOIN products p ON p.id = oi.product_id
       LEFT JOIN units u ON u.id = p.unit_id WHERE oi.order_id = ?`, [order.id]);
  const [[receipt]] = await pool.query(
    'SELECT id, receipt_no, public_token FROM receipts WHERE order_id = ? ORDER BY id DESC LIMIT 1', [order.id]);
  const [[bal]] = await pool.query('SELECT current_balance FROM account_balances WHERE person_id = ?', [order.person_id]);

  order.ordered_at_jalali = toJalaliDate(order.ordered_at || order.created_at);
  // وضعیت حسابِ زنده (بدهی قبلی / این بارنامه / پرداختی / نهایی) — مثلِ فاکتور
  let account = null;
  try { account = await orderAccount(order.id); } catch { /* بدون کادر حساب */ }
  res.json({
    order, person, branch, items, receipt: receipt || null, account, prefs: await docPrefs('waybill'),
    balance: Number(bal?.current_balance || 0),
    // برای سازگاری: همان اعدادِ کادرِ حساب (روشِ جدید)
    balance_before: account ? account.previous : Number(bal?.current_balance || 0),
    balance_after: account ? account.after : Number(bal?.current_balance || 0),
  });
}));

// ثبت سفارش/فروش توسط کارمند (فروشگاه و سفارش یکی شده‌اند)
//  fulfillment_type: pickup (درجا می‌گیرد → تحویل‌شده) | delivery (راننده می‌برد → در صف)
//  paid_amount: مبلغ پرداخت‌شده هنگام ثبت (نقد/کارت) — می‌تواند کمتر/بیشتر/صفر باشد

// پیش‌محاسبهٔ دقیقِ جمع فاکتور (شبیه‌سازی FIFO ظرف، بدون ثبت) — برای نمایش زندهٔ «جمع فاکتور»
// تخفیفِ فاکتور: درصدی (discount_pct، ۰ تا ۱۰۰) یا مبلغی (discount_amount، ریال). هرگز بیشتر از جمعِ فاکتور نمی‌شود.
//  fallback: تخفیفِ فعلیِ سفارش (هنگامِ ویرایش وقتی تخفیف فرستاده نشده) — درصد روی جمعِ جدید اعمال می‌شود.
function resolveDiscount(subtotal, body = {}, fallback = null) {
  let pct = body.discount_pct, amt = body.discount_amount;
  if (pct == null && amt == null && fallback) { pct = fallback.discount_pct; amt = fallback.discount_amount; }
  pct = pct === '' || pct == null ? null : Number(pct);
  if (pct != null && (!(pct >= 0) || pct > 100)) throw new AppError(400, 'درصدِ تخفیف باید بین ۰ تا ۱۰۰ باشد');
  let discount = pct != null ? Math.round(subtotal * pct / 100) : Math.round(Number(amt || 0));
  if (!(discount >= 0)) throw new AppError(400, 'مبلغِ تخفیف نامعتبر است');
  discount = Math.min(discount, Math.max(0, subtotal));
  return { discount, pct: pct != null && discount > 0 ? pct : null };
}

router.post('/quote', wrap(async (req, res) => {
  if (req.user.kind !== 'staff') throw new AppError(403, 'دسترسی مجاز نیست');
  const { items = [], no_packaging } = req.body;
  const marginPct = await packagingMargin();
  let goods = 0, packaging = 0;
  const cache = {};
  for (const it of items) {
    const [[prod]] = await pool.query('SELECT * FROM products WHERE id=?', [it.product_id]);
    if (!prod) continue;
    const price = it.unit_price != null ? Number(it.unit_price) : Number(prod.base_price);
    const qty = Number(it.quantity) || 0;
    goods += Math.round(price * qty);
    if (!no_packaging && prod.packaging_id && qty > 0) {
      const cap = Number(prod.packaging_capacity) > 0 ? Number(prod.packaging_capacity) : 1;
      let need = Math.ceil(qty / cap);
      if (!cache[prod.packaging_id]) {
        const [ls] = await pool.query('SELECT remaining_qty rem, unit_price up FROM packaging_layers WHERE packaging_id=? AND remaining_qty>0 ORDER BY purchased_at,id', [prod.packaging_id]);
        const [[pk]] = await pool.query('SELECT default_price FROM packagings WHERE id=?', [prod.packaging_id]);
        cache[prod.packaging_id] = { layers: ls.map((l) => ({ rem: Number(l.rem), up: Number(l.up) })), def: Number(pk?.default_price || 0) };
      }
      const lc = cache[prod.packaging_id]; let cost = 0, last = lc.def;
      for (const L of lc.layers) { if (need <= 0) break; last = L.up; const take = Math.min(L.rem, need); cost += Math.round(take * L.up); L.rem -= take; need -= take; }
      if (need > 0) cost += Math.round(need * last);
      packaging += Math.round(cost * (1 + marginPct / 100));
    }
  }
  const { discount, pct } = resolveDiscount(goods + packaging, req.body);
  res.json({ goods_total: goods, packaging_cost: packaging, subtotal: goods + packaging, discount, discount_pct: pct,
             grand_total: goods + packaging - discount, margin_pct: marginPct });
}));

// تاریخِ سفارش: امروز (پیش‌فرض) یا یکی از روزهای قبل که «بسته» نشده. آینده مجاز نیست.
//  خروجی: day='YYYY-MM-DD' (یا null برای امروز)، at='YYYY-MM-DD HH:MM:SS' (ساعتِ فعلی در همان روز)، month=ماهِ شمسی
async function resolveOrderDay(input, branchId) {
  const [[t]] = await pool.query("SELECT DATE_FORMAT(CURDATE(),'%Y-%m-%d') d, DATE_FORMAT(NOW(),'%H:%i:%s') tm");
  const today = t.d;
  if (!input || input === today) return { day: null, at: null, month: currentJalaliMonth() };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input))) throw new AppError(400, 'تاریخِ سفارش نامعتبر است');
  if (input > today) throw new AppError(400, 'ثبتِ سفارش برای روزهای آینده ممکن نیست');
  try { await assertDayOpen(pool, input, branchId || null); }   // روزِ بسته‌شده: ثبت ممکن نیست
  catch (e) { if (e.status === 409) throw new AppError(409, `روز ${toJalaliDate(new Date(input + 'T12:00:00'))} بسته شده است؛ ثبتِ سفارش برای آن روز ممکن نیست.`); throw e; }
  return { day: input, at: `${input} ${t.tm}`, month: currentJalaliMonth(new Date(input + 'T12:00:00')) };
}

router.post('/', wrap(async (req, res) => {
  if (req.user.kind !== 'staff') throw new AppError(403, 'فقط کارمندان می‌توانند فروش ثبت کنند');
  const { person_id, items, warehouse_id, note, branch_id,
          fulfillment_type = 'delivery', destination = null,
          paid_amount = 0, payment_method = 'cash', print = false } = req.body;
  if (!person_id || !Array.isArray(items) || items.length === 0)
    throw new AppError(400, 'شخص و حداقل یک قلم کالا لازم است');
  const fulfill = fulfillment_type === 'pickup' ? 'pickup' : 'delivery';
  if (fulfill === 'delivery' && !canCreateDelivery(req.user.role))
    throw new AppError(403, 'این نقش اجازهٔ ثبت سفارشِ ارسالی ندارد؛ فقط فروش حضوری.');
  const paid = Math.max(0, Math.round(Number(paid_amount || 0)));
  const allowNegative = req.body.allow_negative === true;   // بای‌پس خطای کسری موجودی
  const noPackaging = req.body.no_packaging === true;       // مشتری ظرف خودش را آورده
  const paidFull = req.body.paid_full === true;             // «پرداخت فاکتور» = دقیقاً برابر جمع نهایی (با ظرف)
  const settleAll = req.body.pay_mode === 'settle';          // «تسویهٔ کامل» = جمع فاکتور + بدهیِ قبلی (مانده صفر می‌شود)
  const marginPct = await packagingMargin();

  // تاریخِ سفارش (اختیاری): ثبت برای روزهای قبل — به شرطِ باز بودنِ آن روز. پیش‌فرض: امروز
  const { day: orderDay, at: orderAt, month: orderMonth } = await resolveOrderDay(req.body.order_date, branch_id);

  const result = await withTx(async (conn) => {
    let total = 0;
    const lines = [];
    const shortages = [];
    for (const it of items) {
      const [[prod]] = await conn.query('SELECT * FROM products WHERE id = ?', [it.product_id]);
      if (!prod) throw new AppError(400, `کالا یافت نشد: ${it.product_id}`);
      const price = it.unit_price != null ? Number(it.unit_price) : Number(prod.base_price);
      const qty = Number(it.quantity);
      const amount = Math.round(price * qty);
      total += amount;
      lines.push({ prod, quantity: qty, price, amount });
      // بررسی موجودی برای کالاهای انبارداری‌شده
      if (prod.track_stock && warehouse_id) {
        const [[bal]] = await conn.query(
          'SELECT COALESCE(quantity,0) q FROM stock_balances WHERE warehouse_id=? AND product_id=?',
          [warehouse_id, prod.id]);
        const onHand = Number(bal?.q || 0);
        if (onHand < qty) shortages.push({ product: prod.name, on_hand: onHand, need: qty });
      }
    }
    // اگر کسری موجودی هست و بای‌پس نشده → خطای قابل‌فهم برمی‌گردانیم
    if (shortages.length && !allowNegative) {
      const msg = 'کسری موجودی: ' + shortages.map((s) => `${s.product} (موجود ${s.on_hand}، نیاز ${s.need})`).join('، ');
      const err = new AppError(409, msg);
      err.shortages = shortages;
      throw err;
    }

    const orderNo = await nextOrderNo(conn, orderDay);
    // حضوری = همان‌جا تحویل شد؛ ارسالی = در صفِ راننده
    const status = fulfill === 'pickup' ? 'delivered' : 'queued';
    const [o] = await conn.query(
      `INSERT INTO orders (branch_id, order_no, waybill_no, person_id, channel, fulfillment_type, no_packaging, status,
                           warehouse_id, total_amount, paid_amount, note, destination, created_by, ordered_at)
       VALUES (?,?,?,?, 'distribution', ?, ?, ?, ?,?,?,?,?,?, COALESCE(?, CURRENT_TIMESTAMP))`,
      [branch_id || null, orderNo, orderNo, person_id, fulfill, noPackaging ? 1 : 0, status,
       warehouse_id || null, total, paid, note || null, destination || null, req.user?.uid || null, orderAt]);
    const orderId = o.insertId;

    let packagingTotal = 0;
    for (const ln of lines) {
      const [oi] = await conn.query(
        `INSERT INTO order_items (order_id, product_id, quantity, unit_price, amount) VALUES (?,?,?,?,?)`,
        [orderId, ln.prod.id, ln.quantity, ln.price, ln.amount]);
      // هزینهٔ ظرف (FIFO + درصد سود) اگر کالا بسته‌بندی دارد و مشتری ظرف نیاورده
      if (ln.prod.packaging_id && !noPackaging) {
        const cap = Number(ln.prod.packaging_capacity) > 0 ? Number(ln.prod.packaging_capacity) : 1;
        const need = Math.ceil(ln.quantity / cap);   // تعداد ظرفِ لازم = مقدار ÷ ظرفیت (روبه‌بالا)
        const [[pkg]] = await conn.query('SELECT default_price FROM packagings WHERE id=?', [ln.prod.packaging_id]);
        const { cost } = await consumePackaging(conn, ln.prod.packaging_id, need, orderId, oi.insertId, pkg?.default_price || 0);
        const charged = Math.round(cost * (1 + marginPct / 100));   // هزینهٔ خرید + سودِ سراسری
        if (charged > 0) {
          await conn.query('UPDATE order_items SET packaging_qty=?, packaging_cost=? WHERE id=?', [need, charged, oi.insertId]);
          packagingTotal += charged;
        }
      }
      if (ln.prod.track_stock && warehouse_id) {
        await conn.query(
          `INSERT INTO stock_movements
             (branch_id, warehouse_id, product_id, direction, quantity, source_type, source_id, created_by, occurred_at)
           VALUES (?,?,?, 'out', ?, 'sale', ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`,
          [branch_id || null, warehouse_id, ln.prod.id, ln.quantity, orderId, req.user?.uid || null, orderAt]);
        await conn.query(
          `INSERT INTO stock_balances (warehouse_id, product_id, quantity, last_movement_at)
           VALUES (?,?,?, NOW())
           ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity), last_movement_at = NOW()`,
          [warehouse_id, ln.prod.id, -ln.quantity]);
      }
    }
    // جمع کل = کالا + هزینهٔ ظرف − تخفیف
    const { discount, pct: discountPct } = resolveDiscount(total + packagingTotal, req.body);
    const grandTotal = total + packagingTotal - discount;
    // «پرداخت فاکتور» دقیقاً برابرِ جمعِ نهایی (با ظرف) → مشتری بدهکارِ ظرف نمی‌شود
    // «تسویهٔ کامل» = جمع فاکتور + بدهیِ قبلی (اگر طلب داشته باشد، از آن کم می‌شود)
    // مبلغِ دلخواه می‌تواند از جمعِ فاکتور بیشتر باشد؛ اضافه از بدهیِ قبلی کم می‌شود
    let finalPaid = paid;
    if (paidFull) finalPaid = grandTotal;
    else if (settleAll) {
      const [[ab]] = await conn.query('SELECT current_balance FROM account_balances WHERE person_id=?', [person_id]);
      finalPaid = Math.max(0, grandTotal - Number(ab?.current_balance || 0));   // مانده منفی = بدهی
    }
    if (packagingTotal > 0 || finalPaid !== paid || discount > 0)
      await conn.query('UPDATE orders SET total_amount=?, paid_amount=?, discount_amount=?, discount_pct=? WHERE id=?',
        [grandTotal, finalPaid, discount, discountPct, orderId]);

    const hasFeed = lines.some((l) => l.prod.category_id === 2);
    await postTransaction(conn, {
      personId: person_id, txType: hasFeed ? 'FEED_SALE' : 'PRODUCT_SALE', amount: grandTotal,
      sourceType: 'order', sourceId: orderId,
      description: lines.map((l) => `${l.prod.name}×${l.quantity}`).join('، ') + (packagingTotal ? ` + ظرف` : '') + (discount ? ' − تخفیف' : ''),
      branchId: branch_id || null, userId: req.user?.uid, month: orderMonth, txDate: orderAt,
    });

    // پرداخت هنگام ثبت (نقد/کارت) — دریافت از مشتری
    if (finalPaid > 0) {
      const [pay] = await conn.query(
        `INSERT INTO payments (branch_id, person_id, direction, method, amount, note, created_by, paid_at)
         VALUES (?,?, 'in', ?, ?, 'دریافت هنگام فروش', ?, COALESCE(?, CURRENT_TIMESTAMP))`,
        [branch_id || null, person_id, payment_method, finalPaid, req.user?.uid || null, orderAt]);
      await postTransaction(conn, {
        personId: person_id, txType: 'PAYMENT_IN', amount: finalPaid,
        sourceType: 'payment', sourceId: pay.insertId,
        description: finalPaid > grandTotal ? 'دریافت هنگام فروش (+ پرداخت بدهی قبلی)' : 'دریافت هنگام فروش',
        branchId: branch_id || null, userId: req.user?.uid, month: orderMonth, txDate: orderAt,
      });
    }

    const balanceAfter = await recomputeBalance(conn, person_id);
    const receiptNo = `RC${Date.now().toString().slice(-10)}`;
    const token = crypto.randomBytes(16).toString('hex');
    const [rc] = await conn.query(
      `INSERT INTO receipts (branch_id, receipt_no, public_token, person_id, year_month_jalali, order_id, issued_at,
                             milk_amount, purchase_amount, net_amount, balance_after, note, created_by)
       VALUES (?,?,?,?,?,?, COALESCE(?, CURRENT_TIMESTAMP), 0, ?, ?, ?, ?, ?)`,
      [branch_id || null, receiptNo, token, person_id, orderMonth, orderId, orderAt,
       grandTotal, -grandTotal, balanceAfter, note || null, req.user?.uid || null]);

    return { id: orderId, order_no: orderNo, total_amount: grandTotal, paid_amount: finalPaid, discount_amount: discount,
             fulfillment_type: fulfill, status, receipt_id: rc.insertId, packaging_cost: packagingTotal };
  });

  // چاپ رسید دلبخواهی (فروش حضوری معمولاً چاپ می‌خواهد)
  if (print) enqueueReceipt(result.receipt_id).catch((e) => console.error('enqueueReceipt:', e.message));
  res.status(201).json(result);
}));

// ویرایش سفارشِ تحویل‌نشده: برگردانِ موجودی/ظرف/تراکنشِ قبلی + اعمالِ اقلام جدید
router.put('/:id/edit', wrap(async (req, res) => {
  if (req.user.kind !== 'staff') throw new AppError(403, 'دسترسی مجاز نیست');
  const { items, destination, note } = req.body;
  if (!Array.isArray(items) || items.length === 0) throw new AppError(400, 'حداقل یک قلم کالا لازم است');
  const allowNegative = req.body.allow_negative === true;
  const marginPct = await packagingMargin();

  const out = await withTx(async (conn) => {
    const [[order]] = await conn.query('SELECT * FROM orders WHERE id=? AND deleted_at IS NULL', [req.params.id]);
    if (!order) throw new AppError(404, 'سفارش یافت نشد');
    if (order.status === 'canceled') throw new AppError(400, 'سفارشِ لغوشده قابل ویرایش نیست');
    // ویرایش تا پایان روز مجاز است (حتی تحویل‌شده/پرداخت‌شده)؛ تفاوتِ مبلغ خودکار به‌صورت
    // اعتبار/بدهیِ دفعهٔ بعد در حساب شخص می‌نشیند. پس از «بستن روز» قفل است.
    const editDay = await recordDay(conn, 'orders', 'ordered_at', order.id);
    await assertDayOpen(conn, editDay, order.branch_id);
    const warehouseId = order.warehouse_id, branchId = order.branch_id;
    const noPack = req.body.no_packaging !== undefined ? req.body.no_packaging === true : !!order.no_packaging;
    if (req.body.no_packaging !== undefined) await conn.query('UPDATE orders SET no_packaging=? WHERE id=?', [noPack ? 1 : 0, order.id]);

    // ۱) برگردانِ موجودیِ اقلام قبلی
    const [oldItems] = await conn.query(
      'SELECT oi.quantity, oi.product_id, p.track_stock FROM order_items oi JOIN products p ON p.id=oi.product_id WHERE oi.order_id=?', [order.id]);
    for (const it of oldItems) {
      if (it.track_stock && warehouseId)
        await conn.query('UPDATE stock_balances SET quantity=quantity+? WHERE warehouse_id=? AND product_id=?', [it.quantity, warehouseId, it.product_id]);
    }
    // ۲) برگردانِ ظرف‌های مصرف‌شده به لایه‌ها
    await restorePackagingForOrder(conn, order.id);
    // ۳) باطل‌کردن تراکنشِ فروشِ قبلی
    await conn.query("UPDATE transactions SET status='voided' WHERE source_type='order' AND source_id=? AND tx_type IN ('PRODUCT_SALE','FEED_SALE') AND status='active'", [order.id]);
    // ۴) حذف اقلام و حرکت‌های انبارِ قبلی
    await conn.query("DELETE FROM stock_movements WHERE source_type='sale' AND source_id=?", [order.id]);
    await conn.query('DELETE FROM order_items WHERE order_id=?', [order.id]);

    // ۵) اقلام جدید + بررسی موجودی
    let total = 0; const lines = []; const shortages = [];
    for (const it of items) {
      const [[prod]] = await conn.query('SELECT * FROM products WHERE id=?', [it.product_id]);
      if (!prod) throw new AppError(400, `کالا یافت نشد: ${it.product_id}`);
      const price = it.unit_price != null ? Number(it.unit_price) : Number(prod.base_price);
      const qty = Number(it.quantity); const amount = Math.round(price * qty);
      total += amount; lines.push({ prod, qty, price, amount });
      if (prod.track_stock && warehouseId) {
        const [[bal]] = await conn.query('SELECT quantity q FROM stock_balances WHERE warehouse_id=? AND product_id=?', [warehouseId, prod.id]);
        if (Number(bal?.q || 0) < qty) shortages.push({ product: prod.name, on_hand: Number(bal?.q || 0), need: qty });
      }
    }
    if (shortages.length && !allowNegative)
      throw new AppError(409, 'کسری موجودی: ' + shortages.map((s) => `${s.product} (موجود ${s.on_hand}، نیاز ${s.need})`).join('، '));

    // ۶) اعمال اقلام + ظرف
    let packagingTotal = 0;
    for (const ln of lines) {
      const [oi] = await conn.query('INSERT INTO order_items (order_id,product_id,quantity,unit_price,amount) VALUES (?,?,?,?,?)',
        [order.id, ln.prod.id, ln.qty, ln.price, ln.amount]);
      if (ln.prod.packaging_id && !noPack) {
        const cap = Number(ln.prod.packaging_capacity) > 0 ? Number(ln.prod.packaging_capacity) : 1;
        const need = Math.ceil(ln.qty / cap);
        const [[pkg]] = await conn.query('SELECT default_price FROM packagings WHERE id=?', [ln.prod.packaging_id]);
        const { cost } = await consumePackaging(conn, ln.prod.packaging_id, need, order.id, oi.insertId, pkg?.default_price || 0);
        const charged = Math.round(cost * (1 + marginPct / 100));
        if (charged > 0) { await conn.query('UPDATE order_items SET packaging_qty=?, packaging_cost=? WHERE id=?', [need, charged, oi.insertId]); packagingTotal += charged; }
      }
      if (ln.prod.track_stock && warehouseId) {
        await conn.query("INSERT INTO stock_movements (branch_id,warehouse_id,product_id,direction,quantity,source_type,source_id,created_by) VALUES (?,?,?, 'out', ?, 'sale', ?, ?)",
          [branchId, warehouseId, ln.prod.id, ln.qty, order.id, req.user?.uid || null]);
        await conn.query('UPDATE stock_balances SET quantity=quantity-? WHERE warehouse_id=? AND product_id=?', [ln.qty, warehouseId, ln.prod.id]);
      }
    }
    // تخفیف: اگر فرستاده نشده، تخفیفِ فعلیِ سفارش حفظ می‌شود (درصد روی جمعِ جدید)
    const { discount, pct: discountPct } = resolveDiscount(total + packagingTotal, req.body, order);
    const grandTotal = total + packagingTotal - discount;
    await conn.query('UPDATE orders SET total_amount=?, discount_amount=?, discount_pct=?, destination=COALESCE(?,destination), note=COALESCE(?,note) WHERE id=?',
      [grandTotal, discount, discountPct, destination ?? null, note ?? null, order.id]);

    const hasFeed = lines.some((l) => l.prod.category_id === 2);
    await postTransaction(conn, {
      personId: order.person_id, txType: hasFeed ? 'FEED_SALE' : 'PRODUCT_SALE', amount: grandTotal,
      sourceType: 'order', sourceId: order.id,
      description: 'ویرایش: ' + lines.map((l) => `${l.prod.name}×${l.qty}`).join('، ') + (packagingTotal ? ' + ظرف' : '') + (discount ? ' − تخفیف' : ''),
      // فروشِ ویرایش‌شده در همان روزِ سفارش می‌ماند (برای سفارش‌های ثبت‌شده برای روزهای قبل هم درست است)
      branchId, userId: req.user?.uid, month: currentJalaliMonth(new Date(order.ordered_at)), txDate: order.ordered_at,
    });
    const balanceAfter = await recomputeBalance(conn, order.person_id);
    await conn.query('UPDATE receipts SET purchase_amount=?, net_amount=?, balance_after=? WHERE order_id=?',
      [grandTotal, -grandTotal, balanceAfter, order.id]);
    return { ok: true, total_amount: grandTotal, packaging_cost: packagingTotal, discount_amount: discount, balance: balanceAfter };
  });
  res.json(out);
}));

// لغو/کنسلِ سفارش — تراکنشِ فروش باطل، انبار و ظرف برگردانده، و وضعیت «لغو» می‌شود.
// فقط تا قبل از «بستن روز».
router.post('/:id/cancel', wrap(async (req, res) => {
  if (req.user.kind !== 'staff') throw new AppError(403, 'دسترسی مجاز نیست');
  const reason = req.body?.reason || 'لغو سفارش';
  await withTx(async (conn) => {
    const [[order]] = await conn.query('SELECT * FROM orders WHERE id=? AND deleted_at IS NULL FOR UPDATE', [req.params.id]);
    if (!order) throw new AppError(404, 'سفارش یافت نشد');
    if (order.status === 'canceled') throw new AppError(400, 'سفارش قبلاً لغو شده است');
    const day = await recordDay(conn, 'orders', 'ordered_at', order.id);
    await assertDayOpen(conn, day, order.branch_id);

    // برگردانِ موجودیِ انبار (حرکتِ معکوسِ «return» + افزایشِ مانده)
    const [items] = await conn.query(
      'SELECT oi.quantity, oi.product_id, p.track_stock FROM order_items oi JOIN products p ON p.id=oi.product_id WHERE oi.order_id=?',
      [order.id]);
    for (const it of items) {
      if (it.track_stock && order.warehouse_id) {
        await conn.query(
          `INSERT INTO stock_movements (branch_id, warehouse_id, product_id, direction, quantity, source_type, source_id, created_by)
           VALUES (?,?,?, 'in', ?, 'return', ?, ?)`,
          [order.branch_id, order.warehouse_id, it.product_id, it.quantity, order.id, req.user?.uid || null]);
        await conn.query('UPDATE stock_balances SET quantity=quantity+? WHERE warehouse_id=? AND product_id=?',
          [it.quantity, order.warehouse_id, it.product_id]);
      }
    }
    // برگردانِ ظرف‌ها
    await restorePackagingForOrder(conn, order.id);
    // ابطالِ تراکنشِ فروش
    await voidTransactionsBySource(conn, { sourceType: 'order', sourceId: order.id, userId: req.user?.uid, reason });
    // علامتِ لغو
    await conn.query("UPDATE orders SET status='canceled' WHERE id=?", [order.id]);
    // اگر فاکتوری به این سفارش بود، باطل شود
    await conn.query('UPDATE receipts SET voided_at=NOW(), voided_by=? WHERE order_id=? AND voided_at IS NULL',
      [req.user?.uid || null, order.id]);
    await conn.query(
      `INSERT INTO audit_logs (entity_type, entity_id, action, old_json, user_id, reason)
       VALUES ('orders', ?, 'cancel', ?, ?, ?)`,
      [order.id, JSON.stringify({ id: order.id, order_no: order.order_no, total_amount: order.total_amount }),
       req.user?.uid || null, reason]);
    await recomputeBalance(conn, order.person_id);
  });
  res.json({ ok: true });
}));

export default router;
