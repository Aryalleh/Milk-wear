// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
// رلهٔ پیام‌رسانِ Mava (https://github.com/Aryalleh/mesh-msg) در پس‌زمینه، به‌صورتِ یک پروسهٔ جدا کنارِ برنامه.
//  - پیش‌فرض خاموش است و فقط مدیر از «تنظیمات ← عمومی» روشنش می‌کند.
//  - فایلِ اجرایی از ریلیزهای گیت‌هاب گرفته می‌شود و فقط با امضای معتبرِ پروژه و SHA-256 درست نصب می‌شود.
//  - پروسهٔ رله هیچ متغیرِ محیطیِ برنامه (رمزِ دیتابیس، توکن بله و…) را نمی‌گیرد.
import { execFile, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import { getSettings, setSetting } from './print.js';
import { AppError } from './util.js';

const run = promisify(execFile);
export const RELAY_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mava-relay');
const BIN = path.join(RELAY_DIR, 'meshmsg-relay');
const CONF = path.join(RELAY_DIR, 'relay.json');
const PID = path.join(RELAY_DIR, 'relay.pid');
const RELEASES = 'https://api.github.com/repos/Aryalleh/mesh-msg/releases?per_page=20';
// کلیدِ عمومیِ امضای ریلیزهای Mava (core/update/update.go)
const RELEASE_KEY = '4a89de4b477138723c6f8a2084c4f52dd843471b3869d465e9a9e402d7395626';
const CHILD_ENV = { PATH: process.env.PATH, HOME: RELAY_DIR, LANG: 'C.UTF-8' };
// رلهٔ اصلیِ شبکه؛ همگام‌سازی بدونِ توکن، با proof-of-work
const ORIGIN_PEER = { name: 'eu-1', url: 'https://eu-1.mfadem.ir', token: '', every_secs: 60 };

let child = null, timer = null, wanted = false, fails = 0, busy = Promise.resolve();
const state = { status: 'off', version: null, error: null, since: null };

// ---------- تنظیمات ----------
export async function relayConfig() {
  const c = (await getSettings()).mava_relay || {};
  return { enabled: c.enabled === true, name: c.name || '', region: c.region || 'global', port: c.port || 8090, url: c.url || '', admin_id: c.admin_id || '',
    origin_sync: c.origin_sync !== false, peers: Array.isArray(c.peers) ? c.peers : [] };
}

// نامِ همتا در نامِ فایلِ cursor-<name>.json به‌کار می‌رود → فقط حروفِ امن، و یکتا برای هر آدرس
export const peerName = (url) => { const u = new URL(url); return 'p-' + (u.protocol === 'https:' ? 's-' : '') + u.host.toLowerCase().replace(/[^a-z0-9]+/g, '-'); };

// رله‌های دیگری که با این رله همگام می‌شوند (کافی است یکی از دو طرف دیگری را اضافه کند)
function cleanPeers(list, ownUrl) {
  if (!Array.isArray(list)) return [];
  if (list.length > 20) throw new AppError(400, 'حداکثر ۲۰ رله می‌توان اضافه کرد');
  const seen = new Set([peerName(ORIGIN_PEER.url)]), own = ownUrl ? peerName(ownUrl) : null;
  return list.map((p) => {
    const url = String(p?.url || '').trim().replace(/\/+$/, ''), token = String(p?.token || '').trim();
    if (!/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(url) || !URL.canParse(url)) throw new AppError(400, `آدرسِ رله نامعتبر است: ${url || '(خالی)'} — مثل http://1.2.3.4:8090`);
    if (token && !/^[\x21-\x7e]{1,200}$/.test(token)) throw new AppError(400, 'توکنِ همگام‌سازی نامعتبر است');
    const name = peerName(url);
    if (name === own) throw new AppError(400, 'آدرسِ خودِ این رله را نمی‌توان اضافه کرد');
    if (seen.has(name)) throw new AppError(400, `این رله قبلاً هست: ${url}`);
    seen.add(name);
    return { url, token, enabled: p.enabled !== false };
  });
}

export function cleanRelayConfig(b = {}) {
  const name = String(b.name || '').trim().toLowerCase();
  const region = String(b.region || 'global').trim().toLowerCase();
  const port = Number(b.port || 8090);
  const url = String(b.url || '').trim().replace(/\/+$/, '');
  const admin_id = String(b.admin_id || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(name)) throw new AppError(400, 'نام رله: ۲ تا ۳۱ حرفِ انگلیسی، عدد یا خط تیره');
  if (!/^([a-z]{2}|global)$/.test(region)) throw new AppError(400, 'منطقه باید کدِ دوحرفیِ کشور (مثل ir) یا global باشد');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new AppError(400, 'پورت باید بین ۱۰۲۴ تا ۶۵۵۳۵ باشد');
  if (port === Number(process.env.PORT || 3000)) throw new AppError(400, 'این پورت را خودِ برنامه استفاده می‌کند');
  if (url && !/^https?:\/\/[^\s/"\\]+$/i.test(url)) throw new AppError(400, 'آدرس باید مثل http://1.2.3.4:8090 باشد');
  if (admin_id && !/^[0-9a-f]{32}$/.test(admin_id)) throw new AppError(400, 'شناسهٔ حساب Mava باید ۳۲ نویسهٔ 0-9 و a-f باشد');
  return { enabled: b.enabled === true, name, region, port, url, admin_id, origin_sync: b.origin_sync !== false, peers: cleanPeers(b.peers, url) };
}

function writeConf(c) {
  let token;
  try { token = JSON.parse(fs.readFileSync(CONF, 'utf8')).sync_tokens?.[0]; } catch { /* بار اول */ }
  fs.writeFileSync(CONF, JSON.stringify({
    name: c.name, region: c.region, listen: `0.0.0.0:${c.port}`, data_dir: path.join(RELAY_DIR, 'data'),
    pow_bits: 16, ttl_hours: 168, sync_tokens: [token || crypto.randomBytes(24).toString('hex')],
    peers: [
      ...(c.origin_sync ? [ORIGIN_PEER] : []),
      ...c.peers.filter((p) => p.enabled).map((p) => ({ name: peerName(p.url), url: p.url, token: p.token, every_secs: 30 })),
    ],
    relays: c.url ? [{ name: c.name, region: c.region, urls: [c.url] }] : [],
    media_max_mb: 0,   // فقط متن، تا دیسکِ سرور پر نشود (از پنلِ رله قابل تغییر است)
    log: false,
  }, null, 2), { mode: 0o600 });
}

// ---------- دانلودِ امن ----------
export function verifyManifest(raw, keyHex = RELEASE_KEY) {
  const e = JSON.parse(raw), body = Buffer.from(String(e.manifest), 'base64');
  const key = crypto.createPublicKey({ format: 'der', type: 'spki',
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(keyHex, 'hex')]) });
  if (!crypto.verify(null, Buffer.concat([Buffer.from('meshmsg-release-manifest-v1\n'), body]), key, Buffer.from(String(e.sig), 'base64')))
    throw new Error('امضای ریلیز معتبر نیست');
  return JSON.parse(body);
}

async function get(url, ms) {
  const r = await fetch(url, { headers: { 'User-Agent': 'meshmsg-update' }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${new URL(url).host}: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

export async function installRelay(keyHex = RELEASE_KEY) {
  const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
  if (process.platform !== 'linux' || !arch) throw new Error('رله فقط روی لینوکس (amd64/arm64) اجرا می‌شود');
  let m = null, last = null;
  for (const rel of JSON.parse(await get(RELEASES, 30000))) {
    const a = !rel.draft && rel.assets?.find((x) => x.name === 'release.json');
    if (!a) continue;
    try { m = verifyManifest(await get(a.browser_download_url, 30000), keyHex); break; } catch (e) { last = e; }
  }
  if (!m) throw last || new Error('ریلیزِ امضاشده‌ای پیدا نشد');
  const f = m.files.find((x) => x.name === `meshmsg-relay-${m.version}-linux-${arch}.tar.gz`);
  if (!f) throw new Error(`ریلیز ${m.version} برای این سرور فایلِ رله ندارد`);
  const tgz = await get(f.url, 600000);
  if (crypto.createHash('sha256').update(tgz).digest('hex') !== String(f.sha256).toLowerCase())
    throw new Error('فایلِ رله با SHA-256 امضاشده نمی‌خواند');
  const tmp = fs.mkdtempSync(path.join(RELAY_DIR, '.install-'));
  try {
    fs.writeFileSync(path.join(tmp, 'r.tgz'), tgz);
    await run('tar', ['-xzf', 'r.tgz', '--no-same-owner'], { cwd: tmp });
    const found = fs.readdirSync(tmp, { recursive: true }).map(String).find((p) => path.basename(p) === 'meshmsg-relay');
    if (!found || !fs.lstatSync(path.join(tmp, found)).isFile()) throw new Error('فایلِ رله در بسته نیست');
    fs.chmodSync(path.join(tmp, found), 0o755);
    await run(path.join(tmp, found), ['-version'], { env: CHILD_ENV, timeout: 20000 });
    fs.renameSync(path.join(tmp, found), BIN);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

const version = async () => (await run(BIN, ['-version'], { env: CHILD_ENV, timeout: 20000 })).stdout.trim();

// ---------- اجرا ----------
// رله‌ای که از اجرای قبلیِ برنامه جا مانده (مثلاً بعد از kill -9) بسته می‌شود تا پورت آزاد شود
function killLeftover() {
  try {
    const pid = Number(fs.readFileSync(PID, 'utf8'));
    if (pid > 1 && fs.readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, '') === fs.realpathSync(RELAY_DIR) + '/meshmsg-relay') process.kill(pid, 'SIGKILL');
  } catch { /* چیزی نمانده */ }
  fs.rmSync(PID, { force: true });
}

function launch() {
  clearTimeout(timer);
  if (!wanted || child) return;
  killLeftover();
  const p = spawn(BIN, ['-config', CONF], { cwd: RELAY_DIR, env: CHILD_ENV, stdio: ['ignore', 'ignore', 'pipe'] });
  child = p; let tail = '';
  const started = Date.now();
  state.status = 'running'; state.since = started;
  if (p.pid) fs.writeFileSync(PID, String(p.pid));
  p.stderr.on('data', (d) => { tail = (tail + d).slice(-400); });
  p.on('error', (e) => { tail = e.message; });
  p.on('close', (code) => {
    if (child !== p) return;
    child = null; fs.rmSync(PID, { force: true });
    if (!wanted) return;
    // «Restart» در پنلِ رله = خروجِ سالم → فوری؛ خرابیِ پشت‌سرهم → فاصلهٔ بیشتر (تا ۵ دقیقه)
    if (code === 0 || Date.now() - started > 60000) fails = 0;
    if (code !== 0) { fails++; state.status = 'error'; state.error = tail.trim().split('\n').pop() || `exit ${code}`; console.error('mava relay:', state.error); }
    timer = setTimeout(launch, code === 0 ? 1000 : Math.min(5000 * 2 ** (fails - 1), 300000));
  });
  setTimeout(() => { if (child === p) state.error = null; }, 3000).unref();
}

async function halt() {
  wanted = false; clearTimeout(timer);
  const p = child;
  if (!p) return;
  await new Promise((ok) => { const t = setTimeout(() => p.kill('SIGKILL'), 8000); p.once('close', () => { clearTimeout(t); ok(); }); p.kill('SIGTERM'); });
}

async function apply() {
  const c = await relayConfig();
  await halt();
  if (!c.enabled) { Object.assign(state, { status: 'off', error: null, since: null }); return; }
  try {
    fs.mkdirSync(RELAY_DIR, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(BIN)) { Object.assign(state, { status: 'installing', error: null }); await installRelay(); }
    state.version = await version();
    writeConf(c);
    if (c.admin_id) await run(BIN, ['-config', CONF, 'admin', 'add', c.admin_id], { env: CHILD_ENV, cwd: RELAY_DIR, timeout: 20000 });
    fails = 0; state.error = null; wanted = true; launch();
  } catch (e) {
    Object.assign(state, { status: 'error', error: e.cause?.message || e.message });
    console.error('mava relay:', state.error);
    timer = setTimeout(() => applyRelay(), 30 * 60000); timer.unref();   // مثلاً گیت‌هاب در دسترس نبود
  }
}
// تغییرها پشتِ سرِ هم اجرا می‌شوند
export function applyRelay() { busy = busy.then(apply, apply); return busy; }

export async function saveRelay(body) {
  const c = cleanRelayConfig(body);
  await setSetting('mava_relay', c);
  applyRelay();   // دانلود ممکن است طول بکشد؛ صفحه وضعیت را جدا می‌پرسد
}

// رله بعد از هر همگام‌سازیِ موفق فایلِ cursor همان همتا را می‌نویسد → زمانِ آخرین همگام‌سازی
const lastSync = (name) => { try { return Math.round(fs.statSync(path.join(RELAY_DIR, 'data', `cursor-${name}.json`)).mtimeMs); } catch { return null; } };

export async function relayStatus() {
  const c = await relayConfig();
  return { config: c, ...state, panel: c.url ? c.url + '/admin' : null,
    sync: { origin: lastSync(ORIGIN_PEER.name), peers: c.peers.map((p) => lastSync(peerName(p.url))) } };
}

// روزی یک‌بار: خودِ رله ریلیزِ امضاشدهٔ تازه را نصب می‌کند
export function updateRelay() {
  const job = async () => {
    if (!wanted) return;
    try {
      await run(BIN, ['-self-update', '-service', ''], { env: CHILD_ENV, cwd: RELAY_DIR, timeout: 660000 });
      if (await version() !== state.version) await apply();
    } catch (e) { console.error('mava relay update:', String(e.stderr || e.message).trim()); }
  };
  busy = busy.then(job, job); return busy;
}

export function startRelay() {
  // با بسته شدنِ برنامه، رله هم بسته شود
  const bye = () => { wanted = false; child?.kill('SIGTERM'); };
  process.once('exit', bye);
  for (const s of ['SIGTERM', 'SIGINT']) process.once(s, () => { bye(); process.exit(0); });
  return applyRelay();
}
