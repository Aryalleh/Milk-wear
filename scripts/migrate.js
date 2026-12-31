// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
// افزودنِ ستون‌ها/تغییراتِ نبوده به دیتابیسِ موجود — امن و idempotent.
// چرا لازم است: schema.sql با CREATE TABLE IF NOT EXISTS ستونِ جدید را به جدولِ
// از-قبل-موجود اضافه نمی‌کند؛ این اسکریپت با بررسیِ information_schema فقط چیزهای
// نبوده را می‌سازد. هر بار قابل اجراست و اگر همه‌چیز باشد، کاری نمی‌کند.
//   اجرا:  node scripts/migrate.js   (یا: npm run db:migrate)
import 'dotenv/config';
import mysql from 'mysql2/promise';

// ستون‌هایی که مهاجرت‌های 013..019 اضافه می‌کنند (جدول، ستون، تعریفِ ALTER)
const COLUMNS = [
  ['orders', 'fulfillment_type', "ADD COLUMN fulfillment_type ENUM('pickup','delivery') NOT NULL DEFAULT 'delivery' AFTER channel"],
  ['orders', 'paid_amount', 'ADD COLUMN paid_amount DECIMAL(18,0) NOT NULL DEFAULT 0 AFTER total_amount'],
  ['orders', 'no_packaging', 'ADD COLUMN no_packaging TINYINT(1) NOT NULL DEFAULT 0 AFTER fulfillment_type'],
  ['products', 'packaging_id', 'ADD COLUMN packaging_id BIGINT NULL AFTER unit_id'],
  ['products', 'packaging_per_unit', 'ADD COLUMN packaging_per_unit DECIMAL(10,3) NOT NULL DEFAULT 1 AFTER packaging_id'],
  ['products', 'packaging_capacity', 'ADD COLUMN packaging_capacity DECIMAL(10,3) NOT NULL DEFAULT 1 AFTER packaging_per_unit'],
  ['order_items', 'packaging_qty', 'ADD COLUMN packaging_qty DECIMAL(14,3) NOT NULL DEFAULT 0'],
  ['order_items', 'packaging_cost', 'ADD COLUMN packaging_cost DECIMAL(18,0) NOT NULL DEFAULT 0'],
  ['packagings', 'margin_pct', 'ADD COLUMN margin_pct DECIMAL(5,2) NOT NULL DEFAULT 0 AFTER default_price'],
  // 020 — ابطال فاکتور + بستنِ روز
  ['receipts', 'payment_id', 'ADD COLUMN payment_id BIGINT NULL AFTER order_id'],
  ['receipts', 'voided_at', 'ADD COLUMN voided_at TIMESTAMP NULL DEFAULT NULL AFTER notified_at'],
  ['receipts', 'voided_by', 'ADD COLUMN voided_by BIGINT NULL AFTER voided_at'],
  // 023 — تخفیفِ فاکتور (مبلغ، و درصد اگر درصدی وارد شده)
  ['orders', 'discount_amount', 'ADD COLUMN discount_amount DECIMAL(18,0) NOT NULL DEFAULT 0 AFTER total_amount'],
  ['orders', 'discount_pct', 'ADD COLUMN discount_pct DECIMAL(5,2) NULL AFTER discount_amount'],
  // 022 — تصویرِ چاپیِ ساخته‌شده روی دستگاهِ کاربر (به‌جای رندرِ کرومِ سرور)
  ['print_jobs', 'client_png', 'ADD COLUMN client_png MEDIUMBLOB NULL'],
  // 021 — حذف کاربر (نرم)
  ['users', 'deleted_at', 'ADD COLUMN deleted_at TIMESTAMP NULL DEFAULT NULL AFTER created_at'],
];

// جدول‌های نبوده (CREATE TABLE IF NOT EXISTS — idempotent)
const TABLES = [
  ['day_closings', `CREATE TABLE IF NOT EXISTS \`day_closings\` (
    \`id\` bigint NOT NULL AUTO_INCREMENT,
    \`branch_id\` bigint DEFAULT NULL,
    \`day\` date NOT NULL,
    \`status\` enum('open','closed') NOT NULL DEFAULT 'closed',
    \`closed_by\` bigint DEFAULT NULL,
    \`closed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
    \`reopened_by\` bigint DEFAULT NULL,
    \`reopened_at\` timestamp NULL DEFAULT NULL,
    PRIMARY KEY (\`id\`),
    UNIQUE KEY \`uq_day\` (\`branch_id\`,\`day\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`],
  // 023 — تیکت‌های پشتیبانی (ارسال به سامانهٔ فاکتور)
  ['support_tickets', `CREATE TABLE IF NOT EXISTS \`support_tickets\` (
  \`id\` bigint NOT NULL AUTO_INCREMENT,
  \`kind\` enum('bug','feature','question') NOT NULL DEFAULT 'bug',
  \`priority\` enum('low','normal','high','urgent') NOT NULL DEFAULT 'normal',
  \`title\` varchar(160) NOT NULL,
  \`description\` text NOT NULL,
  \`created_by\` bigint DEFAULT NULL,
  \`created_by_name\` varchar(120) DEFAULT NULL,
  \`created_by_role\` varchar(40) DEFAULT NULL,
  \`app_version\` varchar(40) DEFAULT NULL,
  \`remote_number\` varchar(32) DEFAULT NULL,
  \`status\` varchar(20) NOT NULL DEFAULT 'NEW',
  \`coverage\` varchar(20) NOT NULL DEFAULT 'PENDING',
  \`price_minor\` bigint DEFAULT NULL,
  \`currency\` varchar(8) DEFAULT NULL,
  \`invoice_number\` varchar(64) DEFAULT NULL,
  \`invoice_status\` varchar(32) DEFAULT NULL,
  \`reply\` text,
  \`sent_at\` timestamp NULL DEFAULT NULL,
  \`synced_at\` timestamp NULL DEFAULT NULL,
  \`remote_updated_at\` varchar(32) DEFAULT NULL,
  \`last_error\` varchar(255) DEFAULT NULL,
  \`created_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  \`updated_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  KEY \`idx_sent\` (\`sent_at\`),
  KEY \`idx_status\` (\`status\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`],
];

// تغییرِ نوعِ ENUM — اجرای دوبارهٔ MODIFY امن است (idempotent)
const MODIFIES = [
  ["print_jobs", "MODIFY kind ENUM('waybill','receipt','statement','manifest','test') NOT NULL"],
  ["print_jobs", "MODIFY status ENUM('queued','printing','done','error','canceled') NOT NULL DEFAULT 'queued'"],
  ["transactions", "MODIFY tx_type ENUM('MILK_DELIVERY','PRODUCT_SALE','FEED_SALE','CASH_WITHDRAWAL','PAYMENT_OUT','PAYMENT_IN','ADJUSTMENT','REFUND','OPENING_BALANCE','VOID','PURCHASE','GOODS_IN') NOT NULL"],
];

async function main() {
  if (!process.env.DB_NAME) { console.error('❌ DB_NAME در .env تنظیم نشده'); process.exit(1); }
  const db = process.env.DB_NAME;
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: db,
  });
  console.log(`→ دیتابیس: ${db}`);

  const tableExists = async (t) => {
    const [[r]] = await conn.query(
      'SELECT COUNT(*) c FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME=?', [db, t]);
    return r.c > 0;
  };
  const columnExists = async (t, c) => {
    const [[r]] = await conn.query(
      'SELECT COUNT(*) c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? AND COLUMN_NAME=?', [db, t, c]);
    return r.c > 0;
  };

  for (const [name, ddl] of TABLES) {
    await conn.query(ddl);
    console.log(`  ✔ جدول ${name} بررسی/ساخته شد`);
  }

  let added = 0;
  for (const [table, col, ddl] of COLUMNS) {
    if (!(await tableExists(table))) { console.log(`  ⏭  جدول ${table} نیست (اول npm run db:init) — رد شد`); continue; }
    if (await columnExists(table, col)) { console.log(`  ✔ ${table}.${col} از قبل هست`); continue; }
    await conn.query(`ALTER TABLE \`${table}\` ${ddl}`);
    console.log(`  ➕ افزوده شد: ${table}.${col}`);
    added++;
  }

  for (const [table, ddl] of MODIFIES) {
    if (!(await tableExists(table))) continue;
    try { await conn.query(`ALTER TABLE \`${table}\` ${ddl}`); console.log(`  ✔ نوعِ ${table} به‌روز شد`); }
    catch (e) { console.log(`  ⚠ ${table}: ${e.message}`); }
  }

  // اصلاحِ دادهٔ «ابطالِ دوبل»: قبلاً هنگام لغو/ابطال، اصلِ تراکنش voided می‌شد و یک معکوسِ فعال هم ثبت می‌شد
  // → مبلغ دو بار برمی‌گشت. معکوس‌هایی که اصلشان voided است، از مانده خارج می‌شوند. (idempotent)
  if (await tableExists('transactions')) {
    const [aff] = await conn.query(
      `SELECT DISTINCT v.person_id FROM transactions v JOIN transactions o ON o.id = v.reverses_tx_id
        WHERE v.tx_type='VOID' AND v.status='active' AND o.status='voided'`);
    if (aff.length) {
      const [r] = await conn.query(
        `UPDATE transactions v JOIN transactions o ON o.id = v.reverses_tx_id
            SET v.status='voided'
          WHERE v.tx_type='VOID' AND v.status='active' AND o.status='voided'`);
      const { recomputeBalance } = await import('../src/ledger.js');
      for (const { person_id } of aff) await recomputeBalance(conn, person_id);
      await conn.query(
        `INSERT INTO audit_logs (entity_type, entity_id, action, new_json, reason)
         VALUES ('transactions', NULL, 'fix_dbl_void', ?, 'اصلاح ابطال دوبل')`,
        [JSON.stringify({ rows: r.affectedRows, persons: aff.map((a) => a.person_id) })]);
      console.log(`  🛠  ابطالِ دوبل اصلاح شد: ${r.affectedRows} ردیف، مانده‌ی ${aff.length} شخص بازمحاسبه شد`);
    } else console.log('  ✔ ابطالِ دوبل: موردی نبود');
  }

  console.log(added ? `\n✅ ${added} ستون افزوده شد.` : '\n✅ همه‌چیز از قبل به‌روز بود.');
  await conn.end();
}

main().catch((e) => { console.error('❌', e.message); process.exit(1); });
