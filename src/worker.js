// خادم نظام التمويل — Cloudflare Worker + D1
// كل الصلاحيات وإخفاء التفاصيل تُطبَّق هنا على الخادم؛ المتصفح لا يصل لقاعدة البيانات مباشرة.

import STATIC from './static-files.js';

const SESSION_DAYS = 30;
const PBKDF2_ITER = 100000;
const MAX_FAILS = 8;
const LOCK_MINUTES = 15;

// ---------- أدوات ----------
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const randHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const nowIso = () => new Date().toISOString();

async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(saltHex), iterations: PBKDF2_ITER }, key, 256);
  return hex(bits);
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const deny = (m = 'غير مصرح') => new HttpError(403, m);
const bad = (m) => new HttpError(400, m);

const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
};
function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...SEC_HEADERS, ...extra } });
}
function cookie(name, value, maxAge) {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}
const getCookie = (req, name) => {
  const m = (req.headers.get('Cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? m[1] : null;
};

const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const toCents = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return NaN;
  return Math.round(n * 100);
};
const fromCents = (c) => (c == null ? null : c / 100);
const clean = (s, max) => {
  if (s == null) return null;
  const t = String(s).trim().slice(0, max);
  return t === '' ? null : t;
};
const monthOf = (d) => d.slice(0, 8) + '01';

// ---------- الجلسة ----------
async function currentUser(req, env) {
  const tok = getCookie(req, 'sid');
  if (!tok || !/^[0-9a-f]{64}$/.test(tok)) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.display_name, u.role, u.sort_order, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`
  ).bind(await sha256(tok)).first();
  if (!row || row.expires_at < Date.now()) return null;
  return row;
}
const requirePartner = (me) => { if (me.role !== 'partner') throw deny('هذا الحساب للاطلاع فقط'); };

// ---------- الحسابات ----------
async function loadSettings(env) {
  return env.DB.prepare('SELECT share_rate, zero_share_on_loss FROM settings WHERE id = 1').first();
}
function shareCents(netCents, s) {
  const base = s.zero_share_on_loss && netCents < 0 ? 0 : netCents;
  return Math.round(base * s.share_rate);
}
// «العميل 1»، «العميل 2»... لكل شريك حسب أول ظهور للعميل
function buildLabels(txs) {
  const first = new Map();
  for (const t of txs) {
    if (t.kind !== 'income' || !t.party_name) continue;
    const k = t.owner_id + '\u0000' + t.party_name.trim().toLowerCase();
    const prev = first.get(k);
    const key = t.tx_date + t.created_at;
    if (!prev || key < prev.key) first.set(k, { owner: t.owner_id, key, name: k });
  }
  const num = new Map();
  const byOwner = {};
  for (const v of first.values()) (byOwner[v.owner] ||= []).push(v);
  for (const list of Object.values(byOwner)) {
    list.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.name < b.name ? -1 : 1));
    list.forEach((v, i) => num.set(v.name, i + 1));
  }
  const labels = new Map();
  for (const t of txs) {
    if (t.kind === 'expense') labels.set(t.id, 'مصروف');
    else if (!t.party_name) labels.set(t.id, 'عميل غير محدد');
    else labels.set(t.id, 'العميل ' + num.get(t.owner_id + '\u0000' + t.party_name.trim().toLowerCase()));
  }
  return labels;
}
// آخر تحويل مجمّع: مجموع ما حُوّل عن آخر شهر دُفع، وتاريخ آخر تحويل
function lastPaymentAggregate(pays) {
  if (!pays.length) return { amount: null, at: null, period: null };
  const latest = pays.reduce((a, p) => (p.paid_at > a.paid_at ? p : a));
  const same = pays.filter((p) => p.period === latest.period);
  return {
    amount: fromCents(same.reduce((a, p) => a + p.amount_cents, 0)),
    at: same.reduce((a, p) => (p.paid_at > a ? p.paid_at : a), ''),
    period: latest.period,
  };
}
async function loadAll(env) {
  const [users, txs, pays, s] = await Promise.all([
    env.DB.prepare('SELECT id, display_name, role, sort_order FROM users ORDER BY sort_order').all(),
    env.DB.prepare('SELECT * FROM transactions').all(),
    env.DB.prepare('SELECT * FROM payments').all(),
    loadSettings(env),
  ]);
  return { users: users.results, txs: txs.results, pays: pays.results, s };
}
const sortTx = (a, b) => (a.tx_date === b.tx_date ? (a.created_at < b.created_at ? 1 : -1) : a.tx_date < b.tx_date ? 1 : -1);

// ---------- الدوال (API) ----------
const API = {
  async me(env, me) {
    const s = await loadSettings(env);
    return { user_id: me.id, username: me.username, display_name: me.display_name, role: me.role, share_rate: s.share_rate };
  },

  async summary(env, me) {
    const { users, txs, pays, s } = await loadAll(env);
    const rows = users.filter((u) => u.role === 'partner').map((u) => {
      const t = txs.filter((x) => x.owner_id === u.id);
      const inc = t.filter((x) => x.kind === 'income').reduce((a, x) => a + x.amount_cents, 0);
      const exp = t.filter((x) => x.kind === 'expense').reduce((a, x) => a + x.amount_cents, 0);
      const net = inc - exp;
      const sh = shareCents(net, s);
      const ps = pays.filter((p) => p.owner_id === u.id).sort((a, b) => (a.paid_at < b.paid_at ? 1 : -1));
      const paid = ps.reduce((a, p) => a + p.amount_cents, 0);
      return {
        user_id: u.id, display_name: u.display_name,
        total_income: fromCents(inc), total_expense: fromCents(exp), net_profit: fromCents(net),
        hana_share: fromCents(sh), remaining: fromCents(net - sh),
        total_paid: fromCents(paid), outstanding: fromCents(sh - paid),
        last_payment_amount: ps[0] ? fromCents(ps[0].amount_cents) : null,
        last_payment_at: ps[0]?.paid_at ?? null, last_payment_period: ps[0]?.period ?? null,
        tx_count: t.length,
      };
    });
    if (me.role !== 'investor') return rows;
    // هناء: حصتها والتحويلات فقط — بدون إيرادات أو مصروفات أو أرباح أو أسماء
    const sum = (f) => Math.round(rows.reduce((a, r) => a + r[f] * 100, 0)) / 100;
    const last = lastPaymentAggregate(pays);
    return [{
      hana_share: sum('hana_share'), total_paid: sum('total_paid'), outstanding: sum('outstanding'),
      last_payment_amount: last.amount, last_payment_at: last.at, last_payment_period: last.period,
    }];
  },

  async monthly(env, me) {
    const { users, txs, pays, s } = await loadAll(env);
    const map = new Map();
    const get = (o, p) => {
      const k = o + p;
      if (!map.has(k)) map.set(k, { user_id: o, period: p, inc: 0, exp: 0 });
      return map.get(k);
    };
    for (const t of txs) { const r = get(t.owner_id, monthOf(t.tx_date)); if (t.kind === 'income') r.inc += t.amount_cents; else r.exp += t.amount_cents; }
    for (const p of pays) get(p.owner_id, p.period);
    const order = Object.fromEntries(users.map((u) => [u.id, u]));
    if (me.role === 'investor') {
      // تجميع حسب الشهر فقط؛ الحصة = مجموع حصة كل شريك محسوبة على حدة
      const per = new Map();
      for (const r of map.values()) {
        if (!order[r.user_id]) continue;
        const a = per.get(r.period) || { period: r.period, inc: 0, exp: 0, share: 0, paid: null, at: null };
        a.inc += r.inc; a.exp += r.exp; a.share += shareCents(r.inc - r.exp, s);
        const p = pays.find((x) => x.owner_id === r.user_id && x.period === r.period);
        if (p) { a.paid = (a.paid || 0) + p.amount_cents; if (!a.at || p.paid_at > a.at) a.at = p.paid_at; }
        per.set(r.period, a);
      }
      return [...per.values()].sort((a, b) => (a.period < b.period ? 1 : -1)).map((a) => ({
        period: a.period, share: fromCents(a.share),
        paid_amount: a.paid == null ? null : fromCents(a.paid), paid_at: a.at,
      }));
    }
    return [...map.values()]
      .filter((r) => order[r.user_id])
      .sort((a, b) => (a.period === b.period ? order[a.user_id].sort_order - order[b.user_id].sort_order : a.period < b.period ? 1 : -1))
      .map((r) => {
        const p = pays.find((x) => x.owner_id === r.user_id && x.period === r.period);
        const net = r.inc - r.exp;
        return {
          user_id: r.user_id, display_name: order[r.user_id].display_name, period: r.period,
          income: fromCents(r.inc), expense: fromCents(r.exp), net: fromCents(net), share: fromCents(shareCents(net, s)),
          paid_amount: p ? fromCents(p.amount_cents) : null, paid_at: p?.paid_at ?? null,
        };
      });
  },

  // التواريخ والقيم فقط للجميع؛ الاسم الحقيقي يظهر لصاحب العملية وحده
  async timeline(env, me) {
    const { users, txs } = await loadAll(env);
    // هناء لا ترى العمليات (إيرادات/مصروفات) إطلاقاً
    if (me.role === 'investor') throw deny('غير متاح لهذا الحساب');
    const labels = buildLabels(txs);
    const names = Object.fromEntries(users.map((u) => [u.id, u.display_name]));
    return [...txs].sort(sortTx).map((t) => ({
      id: t.id, owner_id: t.owner_id, owner_name: names[t.owner_id], kind: t.kind,
      amount: fromCents(t.amount_cents), tx_date: t.tx_date,
      label: t.owner_id === me.id && t.party_name ? t.party_name : labels.get(t.id),
      is_mine: t.owner_id === me.id,
    }));
  },

  async my_transactions(env, me) {
    requirePartner(me);
    const { txs } = await loadAll(env);
    const labels = buildLabels(txs);
    return txs.filter((t) => t.owner_id === me.id).sort(sortTx).map((t) => ({
      id: t.id, kind: t.kind, amount: fromCents(t.amount_cents), tx_date: t.tx_date,
      party_name: t.party_name, description: t.description, notes: t.notes,
      public_label: labels.get(t.id), created_at: t.created_at, updated_at: t.updated_at,
    }));
  },

  async add_transaction(env, me, a) {
    requirePartner(me);
    const v = validateTx(a);
    const id = crypto.randomUUID();
    const now = nowIso();
    await env.DB.prepare(
      `INSERT INTO transactions (id, owner_id, kind, amount_cents, tx_date, party_name, description, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, me.id, v.kind, v.cents, v.date, v.party, v.description, v.notes, now, now).run();
    return id;
  },

  async update_transaction(env, me, a) {
    requirePartner(me);
    const v = validateTx(a);
    const r = await env.DB.prepare(
      `UPDATE transactions SET kind = ?, amount_cents = ?, tx_date = ?, party_name = ?, description = ?, notes = ?, updated_at = ?
        WHERE id = ? AND owner_id = ?`
    ).bind(v.kind, v.cents, v.date, v.party, v.description, v.notes, nowIso(), String(a.p_id), me.id).run();
    if (!r.meta.changes) throw deny('العملية غير موجودة');
    return null;
  },

  async delete_transaction(env, me, a) {
    requirePartner(me);
    const r = await env.DB.prepare('DELETE FROM transactions WHERE id = ? AND owner_id = ?').bind(String(a.p_id), me.id).run();
    if (!r.meta.changes) throw deny('العملية غير موجودة');
    return null;
  },

  // تسجيل التحويل لهناء عن شهر (الافتراضي: كامل المتبقي المستحق)
  async mark_paid(env, me, a) {
    requirePartner(me);
    const period = monthOf(DATE_RE.test(a.p_period || '') ? a.p_period : new Date().toISOString().slice(0, 10));
    let cents;
    if (a.p_amount == null || a.p_amount === '') {
      const { txs, pays, s } = await loadAll(env);
      const net = txs.filter((t) => t.owner_id === me.id).reduce((x, t) => x + (t.kind === 'income' ? t.amount_cents : -t.amount_cents), 0);
      const paid = pays.filter((p) => p.owner_id === me.id && p.period !== period).reduce((x, p) => x + p.amount_cents, 0);
      cents = Math.max(shareCents(net, s) - paid, 0);
    } else {
      cents = toCents(a.p_amount);
      if (!(cents >= 0) || cents > 1e13) throw bad('المبلغ غير صحيح');
    }
    await env.DB.prepare(
      `INSERT INTO payments (owner_id, period, amount_cents, paid_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (owner_id, period) DO UPDATE SET amount_cents = excluded.amount_cents, paid_at = excluded.paid_at`
    ).bind(me.id, period, cents, nowIso()).run();
    return null;
  },

  async unmark_paid(env, me, a) {
    requirePartner(me);
    if (!DATE_RE.test(a.p_period || '')) throw bad('الشهر غير صحيح');
    await env.DB.prepare('DELETE FROM payments WHERE owner_id = ? AND period = ?').bind(me.id, monthOf(a.p_period)).run();
    return null;
  },
};

function validateTx(a) {
  const kind = a.p_kind;
  if (kind !== 'income' && kind !== 'expense') throw bad('نوع العملية غير صحيح');
  const cents = toCents(a.p_amount);
  if (!(cents > 0) || cents > 1e13) throw bad('القيمة يجب أن تكون أكبر من صفر');
  if (!DATE_RE.test(a.p_date || '')) throw bad('التاريخ مطلوب');
  return {
    kind, cents, date: a.p_date,
    party: clean(a.p_party, 200), description: clean(a.p_description, 500), notes: clean(a.p_notes, 2000),
  };
}

// ---------- الدخول والخروج ----------
// توحيد الكتابة العربية: أ/إ/آ→ا، ة→ه، ى→ي، حذف الهمزة المنفردة والتشكيل والتطويل والمسافات الزائدة
function normalizeName(s) {
  return String(s || '').normalize('NFKC').toLowerCase()
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/ء/g, '')
    .replace(/\s+/g, ' ').trim();
}
// يقبل الاسم المكتوب بالعربية (الاسم الأول أو الكامل) أو اسم المستخدم الإنجليزي
async function findUserByName(env, input) {
  const n = normalizeName(input);
  if (!n) return null;
  const { results } = await env.DB.prepare('SELECT * FROM users').all();
  const matches = results.filter((u) => {
    const full = normalizeName(u.display_name);
    return n === normalizeName(u.username) || n === full || n === full.split(' ')[0];
  });
  return matches.length === 1 ? matches[0] : null;
}

async function login(req, env) {
  const { username, password } = await req.json().catch(() => ({}));
  if (typeof username !== 'string' || typeof password !== 'string') throw bad('بيانات ناقصة');
  const u = await findUserByName(env, username);
  const fail = () => new HttpError(401, 'الاسم أو كلمة المرور غير صحيحة');
  if (!u) { await hashPassword(password, '00'.repeat(16)); throw fail(); }
  if (u.locked_until > Date.now()) throw new HttpError(429, 'تم إيقاف الدخول مؤقتاً بسبب محاولات خاطئة متكررة، حاول بعد ربع ساعة');
  const h = await hashPassword(password, u.pw_salt);
  if (!safeEqual(h, u.pw_hash)) {
    const fails = u.failed_logins + 1;
    const lock = fails >= MAX_FAILS ? Date.now() + LOCK_MINUTES * 60000 : 0;
    await env.DB.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?').bind(lock ? 0 : fails, lock, u.id).run();
    throw fail();
  }
  const tok = randHex(32);
  const exp = Date.now() + SESSION_DAYS * 86400000;
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET failed_logins = 0, locked_until = 0 WHERE id = ?').bind(u.id),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()),
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(await sha256(tok), u.id, exp),
  ]);
  return json({ ok: true }, 200, { 'Set-Cookie': cookie('sid', tok, SESSION_DAYS * 86400) });
}

async function logout(req, env) {
  const tok = getCookie(req, 'sid');
  if (tok) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(tok)).run();
  return json({ ok: true }, 200, { 'Set-Cookie': cookie('sid', '', 0) });
}

async function changePassword(req, env, me) {
  const { current, next } = await req.json().catch(() => ({}));
  if (typeof next !== 'string' || next.length < 8 || next.length > 200) throw bad('كلمة المرور يجب أن تكون 8 أحرف على الأقل');
  const u = await env.DB.prepare('SELECT pw_salt, pw_hash FROM users WHERE id = ?').bind(me.id).first();
  if (!safeEqual(await hashPassword(String(current || ''), u.pw_salt), u.pw_hash)) throw bad('كلمة المرور الحالية غير صحيحة');
  const salt = randHex(16);
  const tok = getCookie(req, 'sid');
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pw_salt = ?, pw_hash = ? WHERE id = ?').bind(salt, await hashPassword(next, salt), me.id),
    // إنهاء الجلسات الأخرى
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').bind(me.id, await sha256(tok)),
  ]);
  return json({ ok: true });
}

// ---------- ملفات الواجهة ----------
function serveStatic(req, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
  const f = STATIC[url.pathname === '/' ? '/index.html' : url.pathname] || STATIC['/index.html'];
  const headers = {
    'Content-Type': f.type, ETag: f.etag, 'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  };
  if (req.headers.get('If-None-Match') === f.etag) return new Response(null, { status: 304, headers });
  return new Response(req.method === 'HEAD' ? null : f.body, { headers });
}

// ---------- الموجّه ----------
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return serveStatic(req, url);
    try {
      if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
      // حماية CSRF: طلبات JSON فقط ومن نفس الموقع
      if (!(req.headers.get('Content-Type') || '').includes('application/json')) throw bad('صيغة الطلب غير صحيحة');
      const origin = req.headers.get('Origin');
      if (origin && origin !== url.origin) throw deny();

      if (url.pathname === '/api/login') return await login(req, env);
      if (url.pathname === '/api/logout') return await logout(req, env);

      const me = await currentUser(req, env);
      if (!me) throw new HttpError(401, 'انتهت الجلسة، يرجى تسجيل الدخول');
      if (url.pathname === '/api/password') return await changePassword(req, env, me);

      const m = url.pathname.match(/^\/api\/rpc\/([a-z_]+)$/);
      const fn = m && Object.hasOwn(API, m[1]) ? API[m[1]] : null;
      if (!fn) throw new HttpError(404, 'غير موجود');
      const args = await req.json().catch(() => ({}));
      return json({ data: await fn(env, me, args || {}) });
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'حدث خطأ في الخادم' }, 500);
    }
  },
};
