// سرویس‌ورکرِ برنامه: کتابخانه‌ها، فونت‌ها، آیکون‌ها و استایل‌ها (/assets/...) یک‌بار دانلود و روی دستگاه نگه داشته می‌شوند.
// سرور به آدرسِ این فایل‌ها شمارهٔ نسخه (?v=…) می‌چسباند؛ با هر آپدیت آدرس عوض می‌شود → نسخهٔ تازه یک‌بار گرفته
// و نسخهٔ قدیمیِ همان فایل پاک می‌شود. صفحه‌ها و API همیشه از سرور گرفته می‌شوند (داده هیچ‌وقت کهنه نمی‌ماند).
const CACHE = 'mw-assets-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

// صفحه فهرستِ فایل‌هایی را که قبل از فعال شدنِ سرویس‌ورکر گرفته می‌فرستد تا ذخیره شوند
self.addEventListener('message', (e) => {
  if (!e.data || e.data.type !== 'cache' || !Array.isArray(e.data.urls)) return;
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    for (const u of e.data.urls.slice(0, 200)) {
      try {
        const url = new URL(u);
        if (url.origin !== self.location.origin || !url.pathname.startsWith('/assets/')) continue;
        if (await cache.match(u)) continue;
        await store(cache, url, await fetch(u));
      } catch { /* بعداً با اولین درخواست ذخیره می‌شود */ }
    }
  })());
});

async function store(cache, url, res) {
  if (!res.ok || res.type !== 'basic') return;
  await cache.put(url.href, res.clone());
  // نسخه‌های قدیمیِ همین فایل حذف شوند: همان مسیر با ?v=… متفاوت (آدرسِ بدونِ نسخه دست نمی‌خورد)
  const v = url.searchParams.get('v');
  if (!v) return;
  for (const k of await cache.keys()) {
    const ku = new URL(k.url), kv = ku.searchParams.get('v');
    if (ku.pathname === url.pathname && kv && kv !== v) await cache.delete(k);
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith('/assets/')) return;   // فقط فایل‌های ثابت
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req);
    if (hit) return hit;
    const res = await fetch(req);
    await store(cache, url, res);
    return res;
  })());
});
