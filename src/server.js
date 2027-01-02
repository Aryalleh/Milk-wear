// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
import express from 'express';
import 'dotenv/config';
import session from 'express-session';
import expressMySQLSession from 'express-mysql-session';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';
import { execFileSync } from 'child_process';
import { authRequired, staffRequired } from './auth.js';
import authRoutes from './routes/auth.js';
import personRoutes from './routes/persons.js';
import milkRoutes from './routes/milk.js';
import productRoutes from './routes/products.js';
import orderRoutes from './routes/orders.js';
import paymentRoutes from './routes/payments.js';
import branchRoutes from './routes/branches.js';
import userRoutes from './routes/users.js';
import receiptRoutes from './routes/receipts.js';
import meRoutes from './routes/me.js';
import inventoryRoutes from './routes/inventory.js';
import dashboardRoutes from './routes/dashboard.js';
import productionRoutes from './routes/production.js';
import wasteRoutes from './routes/waste.js';
import auditRoutes from './routes/audit.js';
import publicRoutes from './routes/public.js';
import settingsRoutes from './routes/settings.js';
import reportsRoutes from './routes/reports.js';
import expensesRoutes from './routes/expenses.js';
import packagingsRoutes from './routes/packagings.js';
import submissionsRoutes from './routes/submissions.js';
import agentRoutes from './routes/agent.js';
import printRoutes from './routes/print.js';
import relayRoutes from './routes/relay.js';
import systemRoutes from './routes/system.js';
import supportRoutes from './routes/support.js';
import supportHookRoutes from './routes/support-hook.js';
import { auditLogger } from './audit.js';
import { getCurrency } from './currency.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.set('trust proxy', 1);   // پشت nginx/reverse-proxy IP و https درست تشخیص داده شود
app.use(express.json({ limit: '8mb' }));   // عکس فاکتور (base64)

// اجازهٔ باز شدن مینی‌اپ داخل iframe نسخهٔ وب بله (بدون X-Frame-Options)
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy',
    'frame-ancestors https://*.bale.ai; frame-src https://*.bale.ai');
  next();
});

// ---- نسخه‌گذاریِ فایل‌های مشترک (cache-busting) ----
// گوشی‌ها (به‌خصوص داخلِ مینی‌اپِ بله) app.js/ui.css قدیمی را نگه می‌دارند. به آدرسِ فایل‌های /assets/
// شمارهٔ نسخه (کامیتِ git یا زمانِ اجرا) اضافه می‌شود؛ با هر آپدیت آدرس عوض می‌شود و گوشی مجبور است نسخهٔ جدید را بگیرد.
const PUBLIC_DIR = path.join(__dirname, '../public');
let BUILD = String(Date.now());
try { BUILD = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: path.join(__dirname, '..') }).toString().trim() || BUILD; } catch { /* بدون git */ }
function sendHtml(res, file) {
  fs.readFile(file, 'utf8', async (err, html) => {
    if (err) return res.status(404).end();
    // واحد پولِ نمایش (ریال/تومان) از تنظیمات — قبل از هر اسکریپتی در دسترسِ صفحه است
    const cur = await getCurrency().catch(() => 'rial');
    const out = html
      .replace(/((?:src|href)="\/assets\/[^"?]+)"/g, `$1?v=${BUILD}"`)
      .replace(/<head>/i, `<head><script>window.MW_CUR=${JSON.stringify(cur)};window.MW_BUILD=${JSON.stringify(BUILD)};</script>`
        // برنامهٔ نصب‌شدنی (PWA): آیکون، رنگ و فایلِ معرفیِ برنامه
        + '<link rel="manifest" href="/app.webmanifest"><meta name="theme-color" content="#1b4332">'
        + '<link rel="apple-touch-icon" href="/assets/icons/apple-touch-icon.png"><meta name="mobile-web-app-capable" content="yes">'
        + '<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="لبنیات کلاچی">');
    res.setHeader('Cache-Control', 'no-store');
    res.type('html').send(out);
  });
}
app.use((req, res, next) => {
  if (!['GET', 'HEAD'].includes(req.method) || !/^\/[\w.-]+\.html$/.test(req.path)) return next();
  const file = path.join(PUBLIC_DIR, req.path);
  if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file)) return next();
  sendHtml(res, file);
});

app.use(express.static(path.join(__dirname, '../public'), {
  index: false,   // '/' توسط روت اختصاصی مدیریت شود، نه index.html
  setHeaders: (res, filePath) => {
    // HTML/JS/CSS همیشه تازه بارگذاری شوند تا نسخهٔ قدیمیِ کش‌شده (مثل نوار ناوبری) نمانَد
    if (/\.(html|js|css)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  },
}));

// ---- session سمت سرور، ذخیره‌شده در MySQL (پایدار در برابر ری‌استارت) ----
const MySQLStore = expressMySQLSession(session);
const sessionStore = new MySQLStore({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'milk_wear',
  createDatabaseTable: true,          // جدول sessions را خودکار می‌سازد
  clearExpired: true,
  charset: 'utf8mb4_unicode_ci',
});
const secureCookie = process.env.COOKIE_SECURE === 'true';
app.use(session({
  name: 'mw.sid',
  secret: process.env.SESSION_SECRET || 'milk-wear-dev-secret',
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  rolling: true,                      // با هر درخواست، عمر کوکی تمدید می‌شود
  // داخل مینی‌اپِ بله صفحه در iframeِ bale.ai است؛ کوکیِ بین‌سایتی فقط با none+secure ارسال می‌شود.
  // روی HTTPS (COOKIE_SECURE=true) از none استفاده کن؛ در حالتِ http محلی lax می‌ماند.
  cookie: { httpOnly: true, sameSite: secureCookie ? 'none' : 'lax', secure: secureCookie, maxAge: 12 * 60 * 60 * 1000 },
}));

// ثبت خودکار همهٔ عملیات تغییردهنده در لاگ (بعد از session تا کاربر مشخص باشد)
app.use(auditLogger);

app.get('/api/health', (req, res) => res.json({ ok: true, ts: Date.now() }));

// ---- روت‌های چندصفحه‌ای (هر روت یک فایل) ----
const pub = (f) => (req, res) => sendHtml(res, path.join(PUBLIC_DIR, f));
app.get('/', (req, res) => res.redirect('/dashboard'));
app.get('/login', pub('login.html'));
app.get('/dashboard', pub('dashboard.html'));
app.get('/r/:token', pub('receipt.html'));   // نمایش فاکتور با QR/توکن (عمومی)
app.get('/operations', pub('operations.html'));
app.get('/customers', pub('customers.html'));
app.get('/production', pub('production.html'));
app.get('/inventory', pub('inventory.html'));
app.get('/settings', pub('settings.html'));
app.get('/reports', pub('reports.html'));
app.get('/dayclose', pub('dayclose.html'));
app.get('/orders', pub('orders.html'));
app.get('/store', (req, res) => res.redirect('/orders'));   // فروشگاه در سفارش‌ها ادغام شد
app.get('/panel', pub('panel.html'));
app.get('/support', pub('support.html'));

app.use('/api/public', publicRoutes);   // بدون احراز هویت (نمایش فاکتور با توکن برای QR)
app.use('/api/agent', agentRoutes);      // پرینت‌ایجنت (احراز با توکن ایجنت، نه سشن)
app.use('/api/auth', authRoutes);

// پنل شخصی دامدار/مشتری (فقط دادهٔ خودش)
app.use('/api/me', authRequired, meRoutes);

// کالاها برای همهٔ کاربران واردشده (شخص برای سفارش لازم دارد)
app.use('/api/products', authRequired, productRoutes);
// سفارش و فاکتور خودگارد هستند (کارمند یا صاحب سند)
app.use('/api/orders', authRequired, orderRoutes);
app.use('/api/receipts', authRequired, receiptRoutes);

// بخش‌های کارمندی
app.use('/api/persons', staffRequired, personRoutes);
app.use('/api/milk', staffRequired, milkRoutes);
app.use('/api/payments', staffRequired, paymentRoutes);
app.use('/api/branches', staffRequired, branchRoutes);
app.use('/api/users', staffRequired, userRoutes);
app.use('/api/inventory', staffRequired, inventoryRoutes);
app.use('/api/dashboard', staffRequired, dashboardRoutes);
app.use('/api/production', staffRequired, productionRoutes);
app.use('/api/waste', staffRequired, wasteRoutes);
app.use('/api/audit', staffRequired, auditRoutes);
app.use('/api/settings', staffRequired, settingsRoutes);
app.use('/api/reports', staffRequired, reportsRoutes);
app.use('/api/system', staffRequired, systemRoutes);
app.use('/api/relay', staffRequired, relayRoutes);
app.use('/api/expenses', staffRequired, expensesRoutes);
app.use('/api/packagings', staffRequired, packagingsRoutes);
app.use('/api/submissions', staffRequired, submissionsRoutes);
app.use('/api/print', staffRequired, printRoutes);
app.use('/api/support-hook', supportHookRoutes);   // خبرِ فوریِ تغییرِ تیکت (امضاشده)
app.use('/api/support', staffRequired, supportRoutes);   // تیکت پشتیبانی → سامانهٔ فاکتور

// هندلر خطای مرکزی
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: err.message || 'خطای سرور' });
});

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';   // روی همهٔ آیپی‌ها/دامنه‌ها
app.listen(PORT, HOST, () => {
  console.log(`🥛 Milk-wear روی http://${HOST}:${PORT} (همهٔ رابط‌ها) اجرا شد`);
  import('./cron.js').then((m) => m.startCron()).catch((e) => console.error('cron:', e.message));
  import('./relay.js').then((m) => m.startRelay()).catch((e) => console.error('mava relay:', e.message));
  import('./balebot.js').then((m) => m.startBaleBot()).catch((e) => console.error('balebot:', e.message));
});
