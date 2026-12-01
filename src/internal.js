// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
// توکن رندرِ داخلی: به سرور اجازه می‌دهد صفحات واقعیِ HTML را با کروم بی‌سر
// و با دسترسی مدیر رندر کند (برای چاپِ عیناً همان فایل‌های HTML توسط ایجنت).
import crypto from 'crypto';

export const RENDER_TOKEN = process.env.RENDER_TOKEN || crypto.randomBytes(24).toString('hex');
