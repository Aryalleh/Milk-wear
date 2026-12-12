-- SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
-- Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
-- Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
-- تیکت‌های پشتیبانی: گزارش خطا / درخواست امکان جدید که به سامانهٔ فاکتور (رشنونگ) ارسال می‌شود
-- و وضعیتش (رایگان/با فاکتور، پاسخ، شمارهٔ فاکتور) از همان‌جا برمی‌گردد.
CREATE TABLE IF NOT EXISTS `support_tickets` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `kind` enum('bug','feature','question') NOT NULL DEFAULT 'bug',
  `priority` enum('low','normal','high','urgent') NOT NULL DEFAULT 'normal',
  `title` varchar(160) NOT NULL,
  `description` text NOT NULL,
  `created_by` bigint DEFAULT NULL,
  `created_by_name` varchar(120) DEFAULT NULL,
  `created_by_role` varchar(40) DEFAULT NULL,
  `app_version` varchar(40) DEFAULT NULL,
  `remote_number` varchar(32) DEFAULT NULL,
  `status` varchar(20) NOT NULL DEFAULT 'NEW',
  `coverage` varchar(20) NOT NULL DEFAULT 'PENDING',
  `price_minor` bigint DEFAULT NULL,
  `currency` varchar(8) DEFAULT NULL,
  `invoice_number` varchar(64) DEFAULT NULL,
  `invoice_status` varchar(32) DEFAULT NULL,
  `reply` text,
  `sent_at` timestamp NULL DEFAULT NULL,
  `synced_at` timestamp NULL DEFAULT NULL,
  `remote_updated_at` varchar(32) DEFAULT NULL,
  `last_error` varchar(255) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_sent` (`sent_at`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
