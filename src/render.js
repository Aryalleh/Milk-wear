// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
// رندر HTML به PNG با کروم بی‌سر (یک نمونهٔ مرورگر که بازاستفاده می‌شود)
import { RENDER_TOKEN } from './internal.js';

const PORT = process.env.PORT || 3000;
let _browser = null;
let _launching = null;

async function getBrowser() {
  if (_browser && _browser.connected) return _browser;
  if (_launching) return _launching;
  _launching = (async () => {
    const pp = (await import('puppeteer')).default;
    // اگر Chromeِ سیستمی نصب است، از آن استفاده کن (PUPPETEER_EXECUTABLE_PATH)، وگرنه Chromeِ خودِ puppeteer
    const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH || undefined;
    _browser = await pp.launch({
      headless: 'new',
      executablePath,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });
    _browser.on('disconnected', () => { _browser = null; });
    _launching = null;
    return _browser;
  })();
  return _launching;
}

// آیا کرومِ سرور در زمانِ مشخص بالا می‌آید؟ (نتیجهٔ منفی چند دقیقه کش می‌شود)
let _badUntil = 0;
export function markBrowserBad(ms = 5 * 60 * 1000) { _badUntil = Date.now() + ms; }
export async function browserReady(timeoutMs = 12000) {
  if (Date.now() < _badUntil) return false;
  if (_browser && _browser.connected) return true;
  try {
    let t;
    const ok = await Promise.race([
      getBrowser().then(() => true),
      new Promise((r) => { t = setTimeout(() => r(false), timeoutMs); }),
    ]);
    clearTimeout(t);
    if (!ok) markBrowserBad();
    return ok;
  } catch (e) {
    console.error('browserReady:', e.message);
    markBrowserBad();
    return false;
  }
}

// HTML خودبسنده → بافر PNG (عرض ثابت، ارتفاع بر اساس محتوا)
export async function renderHtmlToPng(html, width = 576) {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.setViewport({ width, height: 100, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: 'networkidle0', timeout: 15000 });
    // فرصت کوتاه برای اعمال فونت
    await new Promise((r) => setTimeout(r, 80));
    return await page.screenshot({ type: 'png', fullPage: true });
  } finally {
    await page.close();
  }
}

// رندرِ عیناً یک صفحهٔ واقعیِ برنامه (با دسترسی داخلی) → PNG از یک المان
// pathAndQuery مثل: /statement.html?person_id=1  |  selector مثل: #receipt
export async function renderElementToPng(pathAndQuery, selector, { scale = 2, width = 576 } = {}) {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.setExtraHTTPHeaders({ 'x-internal-render': RENDER_TOKEN });
    // عرضِ viewport = عرضِ کاغذ ۸۰م‌م تا نسبت‌ها درست بمانند (print media = width:100%)
    await page.setViewport({ width, height: 100, deviceScaleFactor: scale });
    await page.emulateMediaType('print');   // نسخهٔ چاپِ همان صفحه (سیاه‌سفید)
    await page.goto(`http://127.0.0.1:${PORT}${pathAndQuery}`, { waitUntil: 'networkidle0', timeout: 20000 });
    await new Promise((r) => setTimeout(r, 200));
    const el = selector ? await page.$(selector) : null;
    if (el) return await el.screenshot({ type: 'png' });
    return await page.screenshot({ type: 'png', fullPage: true });
  } finally {
    await page.close();
  }
}

export async function closeBrowser() {
  if (_browser) { try { await _browser.close(); } catch {} _browser = null; }
}
