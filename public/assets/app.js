// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
/* ---------- پیکربندی Tailwind (باید قبل از اسکن Tailwind اجرا شود) ---------- */
if (window.tailwind) tailwind.config = { theme: { extend: {
  colors: { dairy: { leaf:'#2d6a4f', dark:'#1b4332', moss:'#1b4332', bg:'#f3f4f6', ink:'#1e293b',
    gold:'#f1c40f', coral:'#f87171', muted:'#64748b', line:'#e8e6de', cream:'#faf9f5' } },
  fontFamily: { sans:['Vazirmatn','sans-serif'] },
  boxShadow: { lifted:'0 18px 40px -24px rgba(27,67,50,.55)', soft:'0 1px 2px rgba(27,67,50,.04), 0 8px 24px -14px rgba(27,67,50,.18)' } } } };

/* ---------- کمک‌ابزار ---------- */
const fmt = (n) => Number(n||0).toLocaleString('fa-IR');
/* واحد پول: مبالغ در سرور «ریال»اند؛ نمایش و ورودی طبق تنظیمات (ریال/تومان). سرور MW_CUR را در صفحه می‌گذارد. */
const MW_CUR = (window.MW_CUR === 'toman') ? 'toman' : 'rial';
const CUR_FA = MW_CUR === 'toman' ? 'تومان' : 'ریال';
const money = (rial) => fmt(MW_CUR === 'toman' ? Math.round(Number(rial||0) / 10) : Number(rial||0));   // ریال → متنِ نمایشی
const toRial = (v) => { if (v === '' || v == null) return v; const n = Number(v); return MW_CUR === 'toman' ? Math.round(n * 10) : Math.round(n); };   // ورودی کاربر → ریال
const fromRial = (rial) => (rial === '' || rial == null) ? '' : (MW_CUR === 'toman' ? Math.round(Number(rial) / 10) : Number(rial));   // ریال → مقدارِ پیش‌فرضِ فیلد
/* هر متنِ «ریال» در صفحه (برچسب‌ها، placeholderها) به واحدِ انتخابی تبدیل می‌شود — شاملِ محتوای بعداً اضافه‌شده */
function mwCurText(root){
  if (MW_CUR === 'rial' || !root) return;
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n;
  while ((n = w.nextNode())) if (n.nodeValue.indexOf('ریال') >= 0 && !(n.parentElement && n.parentElement.closest('[data-nocur]'))) n.nodeValue = n.nodeValue.replace(/ریال/g, 'تومان');
  if (root.querySelectorAll) root.querySelectorAll('[placeholder*="ریال"],[title*="ریال"]').forEach(e => {
    ['placeholder','title'].forEach(k => { const v = e.getAttribute(k); if (v && v.indexOf('ریال') >= 0) e.setAttribute(k, v.replace(/ریال/g, 'تومان')); }); });
}
if (MW_CUR === 'toman') {
  const _start = () => { mwCurText(document.body);
    new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(x => mwCurText(x.nodeType === 3 ? x.parentNode : x)))).observe(document.body, { childList:true, subtree:true, characterData:false }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _start); else _start();
  /* prompt()هایی که «ریال» دارند هم تومان نشان داده شوند */
  const _p = window.prompt; window.prompt = (msg, def) => _p.call(window, String(msg||'').replace(/ریال/g, 'تومان'), def);
}
const ROLE_FA = { admin:'مدیر اصلی', accountant:'حسابداری', station:'متصدی سایت', store:'فروشگاه',
  distribution:'مدیر پخش', driver:'راننده', farmer:'دامدار', customer:'مشتری' };

async function api(path, opts={}) {
  // تصویرِ چاپیِ ساخته‌شده روی همین دستگاه (پیش‌نمایش) همراهِ درخواستِ چاپ فرستاده می‌شود
  if (window.__mwPrintImage && (opts.method||'').toUpperCase()==='POST' && /^\/print\//.test(path)) {
    opts = { ...opts, body: { ...(opts.body||{}), image: window.__mwPrintImage } }; window.__mwPrintImage = null; }
  const r = await fetch('/api'+path, { ...opts, credentials:'same-origin',
    headers:{ 'Content-Type':'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (r.status===401 && !['/auth/login','/auth/me','/auth/bale'].includes(path)) { location.href='/login'; throw new Error('unauthorized'); }
  const d = await r.json().catch(()=>({}));
  if (!r.ok) throw new Error(d.error || 'خطا');
  return d;
}
async function currentUser(){ try { return (await api('/auth/me')).user; } catch { return null; } }
async function logout(){ try { await api('/auth/logout',{method:'POST'}); } catch {} location.href='/login'; }

/* پیام شناور (توست) */
function toast(msg, kind='ok'){
  let host=document.getElementById('mwToasts');
  if(!host){ host=document.createElement('div'); host.id='mwToasts'; host.style.cssText='position:fixed;z-index:9999;bottom:88px;left:50%;transform:translateX(-50%);display:flex;flex-direction:column;gap:8px;align-items:center;pointer-events:none'; document.body.appendChild(host); }
  const bg=kind==='err'?'#dc2626':(kind==='warn'?'#d97706':'#16a34a');
  const el=document.createElement('div');
  el.style.cssText=`background:${bg};color:#fff;padding:10px 18px;border-radius:14px;font-weight:800;font-size:14px;box-shadow:0 10px 25px -8px rgba(0,0,0,.4);opacity:0;transition:opacity .2s,transform .2s;transform:translateY(8px)`;
  el.textContent=msg; host.appendChild(el);
  requestAnimationFrame(()=>{ el.style.opacity='1'; el.style.transform='translateY(0)'; });
  setTimeout(()=>{ el.style.opacity='0'; el.style.transform='translateY(8px)'; setTimeout(()=>el.remove(),250); }, 2600);
}

/* گارد دسترسی: کاربر را می‌گیرد؛ اگر مجاز نبود ری‌دایرکت می‌کند */
async function guard(kinds){
  const u = await currentUser();
  if (!u) { location.href='/login'; return null; }
  if (kinds && !kinds.includes(u.kind)) { location.href = u.kind==='person' ? '/panel' : '/dashboard'; return null; }
  window.__user = u;
  return u;
}

/* ---------- ابطالِ دریافت/پرداخت یا اعتبار/هدیهٔ اشتباه (دکمهٔ کنارِ ردیف در «گردش حساب») ---------- */
function voidPayBtn(r){
  if(!r.voidable) return '';
  if(r.locked) return `<button disabled title="روز/ماه بسته شده است" class="px-2.5 py-2 rounded-lg bg-gray-100 text-gray-400 text-xs font-bold whitespace-nowrap"><i class="fa-solid fa-lock ml-1"></i>ابطال</button>`;
  return `<button onclick="voidPayment(${r.id},${r.credit||r.debit},'${r.date_jalali}',this)" class="px-2.5 py-2 rounded-lg bg-red-50 text-red-600 text-xs font-bold whitespace-nowrap"><i class="fa-solid fa-ban ml-1"></i>ابطال</button>`; }
async function voidPayment(id, amount, date, btn){
  const reason=prompt(`این ردیف باطل شود؟\nمبلغ: ${money(amount)} ${CUR_FA} — تاریخ: ${date}\n\nعلت ابطال:`, 'ثبت اشتباه');
  if(reason===null) return;
  btn.disabled=true;
  try{ const d=await api('/payments/void/'+id,{method:'POST',body:{reason}}); const b=Number(d.balance);
    toast('باطل شد · مانده: '+(b?`${money(Math.abs(b))} ${CUR_FA} ${b<0?'بدهکار':'بستانکار'}`:'تسویه')); refresh(); }
  catch(e){ btn.disabled=false; toast(e.message,'err'); } }

/* ---------- خبرِ به‌روزرسانی برای مدیر: بعد از هر ورود (و هر بار باز شدنِ برنامه) یک‌بار بررسی می‌شود ---------- */
const MW_UPD='mwUpdate';   // sessionStorage: نبود = بررسی نشده، '0' = به‌روز یا «بعداً»، n = تعدادِ به‌روزرسانی
async function mwUpdateNotice(after){
  try{
    let n=sessionStorage.getItem(MW_UPD);
    if(n===null){ n=String(Number((await api('/system/version')).behind)||0); sessionStorage.setItem(MW_UPD,n); }
    if(!Number(n)) return;
    const el=document.createElement('div'); el.id='mwUpdate';
    el.className='bg-amber-100 border-b border-amber-300 text-amber-900 px-4 py-3 text-sm font-bold';
    el.innerHTML=`<div class="max-w-[1200px] mx-auto flex items-center justify-between gap-3"><span><i class="fa-solid fa-circle-up ml-1"></i> برنامه نیاز به به‌روزرسانی دارد (${fmt(n)} مورد جدید)</span>
      <span class="flex gap-2 shrink-0"><a href="/settings#general" class="bg-amber-600 text-white px-3 py-2 rounded-lg">به‌روزرسانی</a><button class="px-2 py-2 text-amber-800">بعداً</button></span></div>`;
    el.querySelector('button').onclick=()=>{ sessionStorage.setItem(MW_UPD,'0'); el.remove(); };
    after.after(el);
  }catch{ /* بدونِ اینترنت/گیت: در صفحهٔ بعد دوباره بررسی می‌شود */ } }

/* ---------- هدر و ناوبری مشترک کارمندان ---------- */
const NAV_SHORT = { dashboard:'خانه', operations:'شیر', customers:'مشتری', orders:'سفارش', inventory:'انبار', reports:'گزارش', settings:'تنظیم' };
const NAV = [
  { key:'dashboard', label:'داشبورد', icon:'fa-house', href:'/dashboard' },
  { key:'operations', label:'تحویل شیر', icon:'fa-truck-droplet', href:'/operations' },
  { key:'customers', label:'مشتری‌ها', icon:'fa-users', href:'/customers' },
  { key:'orders', label:'سفارش‌ها و فروش', icon:'fa-receipt', href:'/orders' },
  { key:'production', label:'تولید', icon:'fa-industry', href:'/production' },
  { key:'inventory', label:'انبار', icon:'fa-warehouse', href:'/inventory' },
  { key:'reports', label:'گزارش‌ها', icon:'fa-chart-pie', href:'/reports' },
  { key:'dayclose', label:'بستن روز', icon:'fa-calendar-check', href:'/dayclose', admin:true },
  { key:'settings', label:'تنظیمات', icon:'fa-gear', href:'/settings', admin:true },
  { key:'support', label:'پشتیبانی', icon:'fa-life-ring', href:'/support' },
];
// صفحاتی که همهٔ کارمندان (فارغ از دسترسیِ نقش) می‌بینند
const ALWAYS_PAGES = ['support'];
function allowedPages(u){
  if (u && u.role === 'admin') return NAV.map(n=>n.key);
  if (u && Array.isArray(u.pages)) return [...u.pages.filter(p=>!ALWAYS_PAGES.includes(p)), ...ALWAYS_PAGES];
  // پیش‌فرضِ سازگاری: همه جز تنظیمات
  return NAV.map(n=>n.key).filter(k=>k!=='settings');
}
function mountChrome(active, title){
  const u = window.__user || {};
  const isAdmin = u.role === 'admin';
  const pages = allowedPages(u);
  // اگر نقش به این صفحه دسترسی ندارد، به اولین صفحهٔ مجاز هدایت شود
  if (active && !pages.includes(active)) { location.href = '/'+(pages[0]||'dashboard'); return; }
  const items = NAV.filter(n => pages.includes(n.key));
  const chip = `${u.name||''} — ${ROLE_FA[u.role]||u.role||''}${u.branch_name?(' @ '+u.branch_name):''}`;

  // هدر دسکتاپ (سبز)
  const top = document.createElement('header');
  top.className = 'skeu-header sticky top-0 z-40 text-white p-3 hidden md:block';
  top.innerHTML = `<div class="max-w-[1200px] mx-auto flex justify-between items-center gap-3">
    <div class="flex items-center gap-3 shrink-0"><i class="fa-solid fa-cow text-2xl"></i><h1 class="text-lg font-bold">لبنیات سنتی کلاچی</h1></div>
    <nav class="flex gap-1 flex-wrap justify-center">${items.map(n=>`<a href="${n.href}" class="nav-pill ${n.key===active?'active':'hover:bg-white/10'} px-3 py-2 rounded-full text-sm whitespace-nowrap">${n.label}</a>`).join('')}</nav>
    <div class="flex items-center gap-3 bg-white/10 px-3 py-1.5 rounded-lg text-xs shrink-0"><span>${chip}</span><a href="#" onclick="logout();return false" class="hover:text-red-300"><i class="fa-solid fa-right-from-bracket"></i> خروج</a></div>
  </div>`;

  // هدر موبایل (سفید، مطابق طرح موبایل)
  const mtop = document.createElement('header');
  mtop.className = 'md:hidden sticky top-0 z-40 bg-white/85 backdrop-blur-md border-b border-slate-100 p-4 flex items-center justify-between';
  mtop.innerHTML = `<div class="flex items-center gap-2"><div class="w-9 h-9 rounded-xl bg-dairy-dark text-white flex items-center justify-center"><i class="fa-solid fa-cow"></i></div><h1 class="text-base font-black text-slate-800">${title||'MilkWear'}</h1></div>
    <div class="flex items-center gap-2"><a href="/support" title="پشتیبانی" class="w-10 h-10 rounded-xl ${active==='support'?'bg-dairy-dark text-white':'bg-slate-100 text-slate-500'} flex items-center justify-center"><i class="fa-solid fa-life-ring"></i></a>
    <button onclick="logout()" class="w-10 h-10 rounded-xl bg-slate-100 flex items-center justify-center text-slate-500"><i class="fa-solid fa-right-from-bracket"></i></button></div>`;

  // ناوبری پایین موبایل
  const bottom = document.createElement('nav');
  bottom.className = 'mw-bottomnav md:hidden fixed bottom-0 inset-x-0 z-40 px-3 pb-3 pt-1';
  const mItems = items.filter(n => ['dashboard','operations','customers','orders','inventory','reports','settings'].includes(n.key));
  bottom.innerHTML = `<div class="max-w-md mx-auto bg-white rounded-2xl shadow-lg border border-gray-200 flex items-center justify-around px-1 py-1">
    ${mItems.map(n=>`<a href="${n.href}" class="bnav ${n.key===active?'active':''} flex flex-col items-center gap-0.5 px-0.5 py-1.5 rounded-xl min-w-0 flex-1" title="${n.label}"><i class="fa-solid ${n.icon} text-lg"></i><span class="text-[10px] font-bold whitespace-nowrap leading-tight">${NAV_SHORT[n.key]||n.label}</span></a>`).join('')}
  </div>`;

  document.body.prepend(mtop); document.body.prepend(top); document.body.appendChild(bottom);
  if (isAdmin) mwUpdateNotice(mtop);
}

// فهرست صفحاتِ قابل‌دسترسِ کاربر (برای منوی لانچر داشبوردِ نقش‌های محدود)
function accessiblePages(){ const u=window.__user||{}; const pages=allowedPages(u); return NAV.filter(n=>pages.includes(n.key)); }
// آیا این کاربر داشبوردِ تحلیلی می‌بیند یا فقط منوی صفحات؟
function seesDashboard(){ const u=window.__user||{}; return u.role==='admin' || allowedPages(u).includes('dashboard'); }
// رندر منوی لانچر داخل یک المان
function renderLauncher(el){ const items=accessiblePages().filter(n=>n.key!=='dashboard');
  el.innerHTML = `<div class="grid grid-cols-2 md:grid-cols-3 gap-4">${items.map(n=>`
    <a href="${n.href}" class="skeu-card p-6 flex flex-col items-center justify-center gap-3 text-center hover:ring-2 hover:ring-green-300 transition">
      <div class="w-14 h-14 rounded-2xl bg-green-50 text-green-700 flex items-center justify-center text-2xl"><i class="fa-solid ${n.icon}"></i></div>
      <span class="font-bold text-gray-800">${n.label}</span>
    </a>`).join('')}</div>`;
}

/* پیش‌نمایش چاپ حرارتی — روی دستگاهِ کاربر (نه سرور):
   صفحهٔ واقعیِ فاکتور/بارنامه/صورتحساب در یک iframeِ پنهان با عرضِ کاغذ (۵۷۶px) و قوانینِ @media print باز می‌شود،
   همین‌جا به PNG تبدیل می‌شود، همان تصویر پیش‌نمایش داده و هنگامِ «چاپ» همراهِ درخواست فرستاده می‌شود.
   سرور برای این کار کروم اجرا نمی‌کند. اگر رندرِ دستگاه شکست بخورد، پیش‌نمایشِ قدیمیِ سرور جایگزین می‌شود.
   اگر تنظیمِ «پیش‌نمایش» خاموش باشد، مستقیم چاپ می‌کند (مثل قبل). */
const MW_PRINT_W = 576;
function mwPageFor(previewUrl){
  const q=new URLSearchParams((previewUrl.split('?')[1])||''), kind=q.get('kind');
  if(kind==='receipt') return { url:'/receipt.html?id='+encodeURIComponent(q.get('id')), sel:'#card', warm:'receipt', id:q.get('id') };
  if(kind==='waybill') return { url:'/waybill.html?id='+encodeURIComponent(q.get('id')), sel:'#card', warm:'waybill', id:q.get('id') };
  if(kind==='manifest'){ const p=new URLSearchParams(); if(q.get('from')){ p.set('from',q.get('from')); p.set('to',q.get('to')||q.get('from')); } return { url:'/manifest.html'+(p.toString()?'?'+p:''), sel:'#card' }; }
  if(kind==='statement'){ const p=new URLSearchParams(); p.set('person_id',q.get('person_id')); if(q.get('since')) p.set('since','settlement'); else if(q.get('from')) p.set('from',q.get('from')); if(q.get('to')) p.set('to',q.get('to')); return { url:'/statement.html?'+p, sel:'#receipt' }; }
  return null;
}
// فونت‌ها و کتابخانهٔ تبدیل به تصویر یک‌بار آماده و در حافظه نگه داشته می‌شوند (نه در هر پیش‌نمایش).
// فقط فونتِ فارسی و آیکون‌های solid جاسازی می‌شوند؛ بقیهٔ فونت‌های آیکون لازم نیستند.
let _mwAssets=null;
const MW_V = window.MW_BUILD ? ('?v='+encodeURIComponent(window.MW_BUILD)) : '';   // نسخه → با آپدیت تازه می‌شود
function mwPrintAssets(){
  if(_mwAssets) return _mwAssets;
  const toData=(u)=>fetch(u).then(r=>{ if(!r.ok) throw new Error(u); return r.blob(); })
    .then(b=>new Promise((ok,bad)=>{ const fr=new FileReader(); fr.onload=()=>ok(fr.result); fr.onerror=bad; fr.readAsDataURL(b); }));
  _mwAssets=Promise.all([
    fetch('/assets/vendor/html-to-image.js'+MW_V).then(r=>{ if(!r.ok) throw new Error('lib'); return r.text(); }),
    toData('/assets/fonts/Vazirmatn.ttf'+MW_V),
    toData('/assets/vendor/fontawesome/webfonts/fa-solid-900.woff2'+MW_V),
  ]).then(([lib,vaz,fa])=>({ lib, fontCSS:
    `@font-face{font-family:'Vazirmatn';src:url(${vaz}) format('truetype');font-weight:100 900;}\n`+
    `@font-face{font-family:'Font Awesome 7 Free';font-style:normal;font-weight:900;src:url(${fa}) format('woff2');}` }))
   .catch(e=>{ _mwAssets=null; throw e; });
  return _mwAssets;
}
// آماده‌سازی در پس‌زمینه، کمی بعد از باز شدنِ صفحه — اولین پیش‌نمایش هم سریع باشد
if(typeof window!=='undefined') window.addEventListener('load',()=>{ const go=()=>mwPrintAssets().catch(()=>{});
  (window.requestIdleCallback||((f)=>setTimeout(f,1500)))(go); });
// نسخهٔ چاپ: قوانینِ @media print روی سند اعمال شوند (مثلِ emulateMediaType('print') در سرور) — یک‌بار برای هر سند
function mwApplyPrintCss(d){
  if(d.__mwPrintCss) return; d.__mwPrintCss=true;
  let css='';
  for(const sh of [...d.styleSheets]){ let rules; try{ rules=sh.cssRules; }catch{ continue; }
    for(const r of [...rules]) if(r.media && /print/.test(r.media.mediaText||'')) for(const ir of [...r.cssRules]) css+=ir.cssText+'\n'; }
  const st=d.createElement('style'); st.textContent=css; d.head.appendChild(st);
}
function mwFrame(url){ const fr=document.createElement('iframe');
  fr.style.cssText=`position:fixed;left:-10000px;top:0;width:${MW_PRINT_W}px;height:2000px;border:0;pointer-events:none`;
  fr.setAttribute('aria-hidden','true'); fr.tabIndex=-1;
  const loaded=new Promise((ok,bad)=>{ fr.onload=ok; setTimeout(()=>bad(new Error('timeout')),20000); });
  fr.src=url; document.body.appendChild(fr); return { fr, loaded }; }
// سندِ آماده (المان) → PNG با عرضِ کاغذ
async function mwCapture(w, d, el){
  try{ await d.fonts.ready; }catch{}
  await Promise.all([...d.images].map(im=>im.complete?0:new Promise(r=>{ im.onload=im.onerror=r; })));
  const A=await mwPrintAssets();
  if(!w.htmlToImage){ const sc=d.createElement('script'); sc.textContent=A.lib; d.head.appendChild(sc); }   // بدون درخواستِ شبکه
  await new Promise(r=>w.requestAnimationFrame(()=>w.requestAnimationFrame(r)));
  // فقط به‌اندازهٔ عرضِ کاغذ (۵۷۶px) رسم می‌شود — ایجنت هم همین عرض را چاپ می‌کند
  const ratio=Math.max(1, MW_PRINT_W/Math.max(1,el.offsetWidth));
  return await w.htmlToImage.toPng(el,{ pixelRatio:ratio, backgroundColor:'#ffffff', fontEmbedCSS:A.fontCSS,
    width:el.offsetWidth, height:el.offsetHeight, style:{ margin:'0', transform:'none' } });
}
const mwBadDoc=(el)=> !el || (/خطا|یافت نشد|عدم دسترسی/.test(el.textContent) && el.textContent.length<80);
// صفحه‌های گرمِ فاکتور و بارنامه: یک‌بار در پس‌زمینه بارگذاری می‌شوند؛ هر پیش‌نمایش فقط دادهٔ تازه را در همان صفحه نشان می‌دهد
const _mwWarm={};
function mwWarmPage(kind){
  const w0=_mwWarm[kind]; if(w0 && w0.fr.isConnected) return w0.ready;
  const { fr, loaded }=mwFrame(`/${kind}.html?warm=1`);
  const ready=loaded.then(()=>{ const w=fr.contentWindow, d=fr.contentDocument;
    if(typeof w.mwShow!=='function') throw new Error('no mwShow'); mwApplyPrintCss(d); return { w, d }; });
  ready.catch(()=>{ fr.remove(); delete _mwWarm[kind]; });
  _mwWarm[kind]={ fr, ready, queue:Promise.resolve() }; return ready;
}
async function mwRenderWarm(kind, id, sel){
  const { w, d }=await mwWarmPage(kind); const slot=_mwWarm[kind];
  const job=slot.queue.then(async()=>{ await w.mwShow(id); const el=d.querySelector(sel);
    if(mwBadDoc(el)) throw new Error(el?el.textContent.trim():'سند آماده نشد');
    return mwCapture(w, d, el); });
  slot.queue=job.catch(()=>{}); return job;
}
// صفحه را در iframeِ پنهانِ یک‌بارمصرف باز می‌کند (صورتحساب/مانیفست)، نسخهٔ چاپی را اعمال و به PNG تبدیل می‌کند
async function mwRenderOnDevice(page){
  if(page.warm) { try{ return await mwRenderWarm(page.warm, page.id, page.sel); }catch(e){ console.warn('صفحهٔ گرم:', e&&e.message); } }
  const { fr, loaded }=mwFrame(page.url);
  try{
    await loaded; const w=fr.contentWindow, d=fr.contentDocument;
    const t0=Date.now(); let el;   // صبر تا محتوای سند (دادهٔ API، QR، لوگو) رسم شود
    for(;;){ el=d.querySelector(page.sel); const txt=el?el.textContent:'';
      if(el && txt.length>20 && !/در حال (بارگذاری|آماده)/.test(txt)) break;
      if(Date.now()-t0>15000) throw new Error('سند آماده نشد'); await new Promise(r=>setTimeout(r,80)); }
    if(mwBadDoc(el)) throw new Error(el.textContent.trim());
    mwApplyPrintCss(d);
    return await mwCapture(w, d, el);
  } finally { fr.remove(); }
}
// آماده‌سازیِ صفحه‌های گرم در پس‌زمینه روی صفحه‌هایی که چاپ دارند
if(typeof window!=='undefined') window.addEventListener('load',()=>{
  if(!/^\/(orders|customers|reports|operations)/.test(location.pathname)) return;
  (window.requestIdleCallback||((f)=>setTimeout(f,2000)))(()=>{ mwWarmPage('receipt').catch(()=>{}); mwWarmPage('waybill').catch(()=>{}); });
});
async function previewThermal(imgUrl, onConfirm){
  // رندر هم‌زمان با بررسیِ تنظیمات شروع می‌شود
  const _pg=mwPageFor(imgUrl); let rendering=null;
  if(window.__printPreview!==false && _pg){ rendering=mwRenderOnDevice(_pg); rendering.catch(()=>{}); }
  if (window.__printPreview===undefined){ try{ const s=await api('/settings'); window.__printPreview = s.print_preview!==false; }catch{ window.__printPreview=true; } }
  if (window.__printPreview===false){ try{ await onConfirm(); }catch(e){ toast(e.message,'err'); } return; }
  let ov=document.getElementById('mwPrev');
  if(!ov){ ov=document.createElement('div'); ov.id='mwPrev'; ov.style.cssText='position:fixed;inset:0;top:0;left:0;right:0;bottom:0;z-index:10000;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px'; document.body.appendChild(ov); }
  ov.innerHTML=`<div style="background:#fff;border-radius:18px;max-width:360px;width:100%;max-height:92vh;display:flex;flex-direction:column;overflow:hidden">
    <div style="padding:12px 16px;font-weight:800;display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #eee">پیش‌نمایش چاپ<span id="mwPrevX" style="cursor:pointer;color:#888;font-size:22px">&times;</span></div>
    <div style="flex:1;overflow:auto;background:#f1f5f9;padding:12px;text-align:center"><div id="mwPrevBody" style="color:#94a3b8;padding:40px">در حال آماده‌سازی پیش‌نمایش…</div></div>
    <div style="padding:12px;display:flex;gap:8px;border-top:1px solid #eee">
      <button id="mwPrevCancel" style="flex:1;background:#f1f5f9;border-radius:12px;padding:12px;font-weight:800">بستن</button>
      <button id="mwPrevPrint" disabled style="flex:2;background:#0f172a;color:#fff;border-radius:12px;padding:12px;font-weight:800;opacity:.5"><i class="fa-solid fa-print"></i> چاپ حرارتی</button>
    </div></div>`;
  ov.style.display='flex';
  let alive=true; const close=()=>{ alive=false; ov.style.display='none'; };
  document.getElementById('mwPrevX').onclick=close; document.getElementById('mwPrevCancel').onclick=close;
  const btn=document.getElementById('mwPrevPrint'), body=document.getElementById('mwPrevBody');
  const show=(src)=>{ const img=new Image(); img.style.cssText='max-width:100%;background:#fff;box-shadow:0 4px 12px rgba(0,0,0,.15)';
    img.onload=()=>{ if(!alive) return; body.innerHTML=''; body.appendChild(img); btn.disabled=false; btn.style.opacity=1; };
    img.onerror=()=>{ body.innerHTML='<span style="color:#ef4444">خطا در بارگذاری پیش‌نمایش</span>'; btn.disabled=false; btn.style.opacity=1; };
    img.src=src; };
  let png=null; const page=mwPageFor(imgUrl);
  try{ if(!page) throw new Error('unknown'); png=await (rendering||mwRenderOnDevice(page)); if(alive) show(png); }
  catch(e){ console.warn('رندر روی دستگاه نشد؛ پیش‌نمایشِ سرور:', e&&e.message); png=null; if(alive) show(imgUrl); }
  btn.onclick=async()=>{ btn.disabled=true;
    window.__mwPrintImage=png;   // api() آن را به درخواستِ /print/... می‌چسباند
    try{ await onConfirm(); close(); }catch(e){ toast(e.message,'err'); btn.disabled=false; }
    finally{ window.__mwPrintImage=null; } };
}

/* ---------- آپدیت لایو ---------- */
function live(fn, ms=15000){ fn(); const id=setInterval(()=>{ if(!document.hidden) fn(); }, ms); return id; }

/* ---------- مودال‌ها: همیشه رویِ همه‌چیز ----------
   هر پاپ‌آپ (div ثابتِ تمام‌صفحه با پس‌زمینهٔ تیره) به انتهای body منتقل می‌شود و z-index بالا می‌گیرد.
   وقتی یک پاپ‌آپ باز است، پنلِ پایینِ شخص (bottom-sheet) و منوی پایین موقتاً پنهان می‌شوند
   تا پاپ‌آپ و دکمه‌های ثبت/انصراف‌اش پشتِ آن‌ها نروند (مشکلِ گوشی‌ها). */
function mwModals(){ return [...document.querySelectorAll('.mw-modal, div.fixed.inset-0[class*="bg-black"]')].filter(el=>el.id!=='mwPrev'); }
function mwSyncModalState(){ const open=mwModals().some(el=>!el.classList.contains('hidden') && el.style.display!=='none');
  document.body.classList.toggle('mw-modal-open', open); }
function mwSetupModals(){
  const list=mwModals(); if(!list.length) return;
  const obs=new MutationObserver(mwSyncModalState);
  list.forEach(el=>{ el.classList.add('mw-modal'); el.style.zIndex='1000'; document.body.appendChild(el);
    obs.observe(el,{attributes:true,attributeFilter:['class','style']}); });
  mwSyncModalState();
}
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', mwSetupModals); else mwSetupModals();

/* ---------- برنامهٔ نصب‌شدنی (PWA) ----------
   سرویس‌ورکر کتابخانه‌ها و فونت‌ها را روی دستگاه نگه می‌دارد (هر بار دانلود نمی‌شوند).
   روی گوشی، تا وقتی برنامه نصب نشده، نوارِ «نصب برنامه» نشان داده می‌شود (داخلِ مینی‌اپِ بله نه). */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).then((reg) => {
      // فایل‌هایی که همین صفحه قبل از فعال شدنِ سرویس‌ورکر گرفته، همین حالا ذخیره شوند (بازدیدِ بعدی بدون دانلود)
      const urls = performance.getEntriesByType('resource').map((r) => r.name)
        .filter((u) => { try { const x = new URL(u); return x.origin === location.origin && x.pathname.startsWith('/assets/'); } catch { return false; } });
      if (reg.active && urls.length) reg.active.postMessage({ type: 'cache', urls });
    }).catch(() => {});
  });
}
let _mwInstallEvt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); _mwInstallEvt = e; mwInstallBanner(); });
window.addEventListener('appinstalled', () => { _mwInstallEvt = null; const b = document.getElementById('mwInstall'); if (b) b.remove(); });
function mwIsInstalled(){ return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true; }
function mwInBale(){ try { if (localStorage.getItem('mw_in_bale') === '1') return true; } catch {} return window.top !== window || /bale/i.test(navigator.userAgent); }
function mwInstallBanner(){
  if (mwIsInstalled() || mwInBale() || document.getElementById('mwInstall')) return;
  if (!/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) return;          // فقط گوشی/تبلت
  if (/^\/(r\/|receipt|waybill|statement|manifest)/.test(location.pathname)) return;    // نه روی صفحهٔ سند
  try { if (sessionStorage.getItem('mw_install_later') === '1') return; } catch {}
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const bar = document.createElement('div'); bar.id = 'mwInstall';
  bar.style.cssText = 'position:fixed;left:12px;right:12px;top:80px;z-index:45;background:#1b4332;color:#fff;border-radius:16px;padding:12px 14px;display:flex;align-items:center;gap:10px;box-shadow:0 12px 30px -10px rgba(0,0,0,.5);direction:rtl';
  bar.innerHTML = `<img src="/assets/icons/icon-192.png" style="width:40px;height:40px;border-radius:10px">
    <div style="flex:1;min-width:0"><div style="font-weight:800;font-size:14px">برنامه را نصب کنید</div>
    <div style="font-size:11px;opacity:.8">سریع‌تر باز می‌شود و پیش‌نمایش فاکتور سریع‌تر است</div></div>
    <button id="mwInstallGo" style="background:#fff;color:#1b4332;font-weight:800;border-radius:10px;padding:8px 14px;font-size:13px">نصب</button>
    <button id="mwInstallLater" style="color:#fff;opacity:.7;font-size:20px;padding:0 4px" aria-label="بعداً">&times;</button>`;
  document.body.appendChild(bar);
  document.getElementById('mwInstallLater').onclick = () => { try { sessionStorage.setItem('mw_install_later', '1'); } catch {} bar.remove(); };
  document.getElementById('mwInstallGo').onclick = async () => {
    if (_mwInstallEvt) { _mwInstallEvt.prompt(); try { await _mwInstallEvt.userChoice; } catch {} _mwInstallEvt = null; return; }
    alert(ios ? 'برای نصب: در Safari دکمهٔ «اشتراک‌گذاری» (مربع با فلش رو به بالا) را بزنید و «Add to Home Screen / افزودن به صفحهٔ اصلی» را انتخاب کنید.'
              : 'برای نصب: منوی مرورگر (⋮ بالای صفحه) را باز کنید و «نصب برنامه» یا «افزودن به صفحهٔ اصلی» را بزنید.');
  };
}
window.addEventListener('load', () => setTimeout(mwInstallBanner, 1200));
