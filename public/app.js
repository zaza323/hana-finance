'use strict';
(() => {
  const CFG = window.APP_CONFIG;

  // ---------- أدوات ----------
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nf = new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const money = (n) => `<span class="num">${nf.format(Number(n) || 0)}</span>${CFG.CURRENCY ? ' ' + esc(CFG.CURRENCY) : ''}`;
  const signed = (n) => `<span class="${Number(n) < 0 ? 'neg' : ''}">${money(n)}</span>`;
  const dFmt = new Intl.DateTimeFormat('ar-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' });
  const dtFmt = new Intl.DateTimeFormat('ar-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const mFmt = new Intl.DateTimeFormat('ar-u-nu-latn', { year: 'numeric', month: 'long' });
  const parseDate = (s) => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
  const fDate = (s) => (s ? dFmt.format(parseDate(s)) : '—');
  const fMonth = (s) => (s ? mFmt.format(parseDate(s)) : '—');
  const fDateTime = (s) => (s ? dtFmt.format(new Date(s)) : '—');
  const pad = (n) => String(n).padStart(2, '0');
  const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const curMonth = () => todayStr().slice(0, 8) + '01';
  const pct = (r) => `${nf.format(Number(r) * 100)}%`;
  const kindLabel = (k) => (k === 'income' ? 'إيراد' : 'مصروف');
  const kindPill = (k) => `<span class="pill ${k === 'income' ? 'in' : 'out'}">${kindLabel(k)}</span>`;

  let toastT;
  function toast(msg, err = false) {
    const t = $('#toast');
    t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
    clearTimeout(toastT); toastT = setTimeout(() => (t.className = ''), 2800);
  }
  function errMsg(e) {
    if (e instanceof TypeError) return 'تعذّر الاتصال بالخادم، تحقق من الإنترنت';
    return e?.message || String(e);
  }
  // كل الطلبات تذهب لخادم الموقع نفسه (Cloudflare Worker)؛ الجلسة في كوكي آمن HttpOnly
  async function api(path, body) {
    const r = await fetch('/api/' + path, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const err = new Error(j.error || 'حدث خطأ (' + r.status + ')');
      err.status = r.status;
      throw err;
    }
    return j;
  }
  const rpc = async (fn, args) => (await api('rpc/' + fn.replace(/^fin_/, ''), args)).data;

  // ---------- الحالة ----------
  const state = { me: null, summary: [], monthly: [], timeline: [], mine: [], payments: [], editing: null, kind: 'income', tlFilter: 'all', draft: {}, payDraft: '' };
  // مسودة النموذج تُحفظ أثناء الكتابة حتى لا تضيع عند التحديث التلقائي أو إعادة فتح الصفحة
  const DRAFT_KEY = () => 'fin_draft_' + (state.me?.user_id || '');
  function saveDraft() {
    try { localStorage.setItem(DRAFT_KEY(), JSON.stringify({ draft: state.draft, kind: state.kind, payDraft: state.payDraft, editing: state.editing })); } catch (_) {}
  }
  function loadDraft() {
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT_KEY()) || 'null');
      if (d) { state.draft = d.draft || {}; state.kind = d.kind || 'income'; state.payDraft = d.payDraft || ''; state.editing = d.editing || null; }
    } catch (_) {}
  }
  function clearDraft() { state.draft = {}; state.editing = null; saveDraft(); }
  let chart = null;

  // ---------- الدخول ----------
  const sel = $('#login-user');
  try { const last = localStorage.getItem('fin_last_user'); if (last) sel.value = last; } catch (_) {}

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.submitter || $('#login-form button');
    btn.disabled = true; $('#login-error').textContent = '';
    try {
      if (!sel.value.trim()) throw new Error('اكتب اسمك');
      await api('login', { username: sel.value.trim(), password: $('#login-pass').value });
      try { localStorage.setItem('fin_last_user', sel.value); } catch (_) {}
      $('#login-pass').value = '';
      await boot();
    } catch (err) {
      $('#login-error').textContent = errMsg(err);
    } finally { btn.disabled = false; }
  });

  $('#btn-logout').onclick = async () => {
    try { await api('logout'); } catch (_) {}
    try { localStorage.removeItem(DRAFT_KEY()); } catch (_) {}
    state.me = null; state.draft = {}; state.editing = null; state.payDraft = ''; showLogin();
  };
  $('#btn-refresh').onclick = () => loadAll().then(() => toast('تم التحديث'));
  $('#btn-pass').onclick = changePassword;

  function showLogin() {
    $('#app-view').hidden = true; $('#login-view').hidden = false;
    setTimeout(() => (sel.value ? $('#login-pass') : sel).focus(), 50);
  }

  async function boot() {
    try {
      state.me = await rpc('fin_me');
    } catch (e) {
      state.me = null; showLogin();
      if (e.status !== 401) $('#login-error').textContent = errMsg(e);
      return;
    }
    loadDraft();
    $('#login-view').hidden = true; $('#app-view').hidden = false;
    $('#who-name').textContent = state.me.display_name;
    $('#who-role').textContent = state.me.role === 'investor' ? 'اطلاع فقط' : 'شريك';
    $('#main').innerHTML = '<div class="loading">جارٍ التحميل…</div>';
    await loadAll();
  }

  async function loadAll() {
    if (!state.me) return;
    try {
      const isPartner = state.me.role === 'partner';
      const [summary, monthly, timeline, mine, payments] = await Promise.all([
        rpc('fin_summary'), rpc('fin_monthly'), isPartner ? rpc('fin_timeline') : Promise.resolve([]),
        isPartner ? rpc('fin_my_transactions') : Promise.resolve([]), rpc('fin_payments'),
      ]);
      Object.assign(state, { summary: summary || [], monthly: monthly || [], timeline: timeline || [], mine: mine || [], payments: payments || [] });
      // لا نعيد رسم الصفحة والمستخدم يكتب داخل حقل — نؤجل التحديث حتى يخرج منه
      if (isTyping()) { pendingRender = true; return; }
      render();
    } catch (e) {
      toast(errMsg(e), true);
      if (e.status === 401) { state.me = null; showLogin(); }
    }
  }

  // تحديث تلقائي عند العودة للصفحة وكل دقيقة
  let pendingRender = false;
  const isTyping = () => {
    const a = document.activeElement;
    return !!a && a.closest && a.closest('#main') && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName);
  };
  document.addEventListener('focusout', () => setTimeout(() => {
    if (pendingRender && !isTyping() && !document.querySelector('dialog[open]')) { pendingRender = false; render(); }
  }, 150));
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !isTyping()) loadAll(); });
  setInterval(() => { if (!document.hidden && !document.querySelector('dialog[open]') && !isTyping()) loadAll(); }, 60000);

  // ---------- العرض ----------
  function render() {
    const main = $('#main');
    main.innerHTML = state.me.role === 'investor' ? hanaView() : partnerView();
    bind();
    drawChart();
  }

  const rate = () => Number(state.me.share_rate);
  const shareLbl = () => `حصة هناء (${pct(rate())})`;

  function kpi(k, v, s = '', cls = '', dot = '') {
    return `<div class="kpi ${cls}"><div class="k">${dot ? `<span class="dot ${dot}"></span>` : ''}${k}</div><div class="v">${v}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
  }

  // الرصيد: موجب = متبقٍ لهناء، سالب = دفعات زائدة (مقدّمة)، صفر = مسدَّد
  function payStatusPill(p) {
    const o = Number(p.outstanding) || 0;
    if (o > 0) return `<span class="pill warn">متبقٍ ${money(o)}</span>`;
    if (o < 0) return `<span class="pill good">دفعات زائدة ${money(-o)}</span>`;
    return `<span class="pill good">✓ مسدَّد بالكامل</span>`;
  }
  function balanceRow(o, hana) {
    o = Number(o) || 0;
    if (o < 0) return `<div class="row"><span class="l">${hana ? 'دفعات زائدة (مقدّمة لي)' : 'دفعات زائدة (رصيد لك)'}</span><span class="r pos">${money(-o)}</span></div>`;
    return `<div class="row"><span class="l">${hana ? 'المتبقي المستحق لي' : 'المتبقي المستحق لهناء'}</span><span class="r ${o > 0 ? 'neg' : 'pos'}">${money(o)}</span></div>`;
  }
  function paymentsList(canDelete) {
    if (!state.payments.length) return '<p class="muted" style="margin:0">لا توجد دفعات بعد</p>';
    return `<div class="rows">${state.payments.map((p) => `
      <div class="row"><span class="l">${fDateTime(p.paid_at)}</span>
        <span class="r">${money(p.amount)}${canDelete ? ` <button class="btn sm danger" type="button" data-delpay="${esc(p.id)}" style="margin-inline-start:8px">حذف</button>` : ''}</span></div>`).join('')}</div>`;
  }

  // ===== لوحة هناء: حصتها والدفعات فقط (لا إيرادات ولا مصروفات ولا أسماء) =====
  function hanaView() {
    const t = state.summary[0] || {};
    const o = Number(t.outstanding) || 0;
    const body = state.monthly.map((m) => `
      <tr>
        <td data-h="الشهر">${fMonth(m.period)}</td>
        <td data-h="الحصة">${money(m.share)}</td>
        <td data-h="الدفعات" class="full">${m.paid_amount != null ? `<span class="pill good">${money(m.paid_amount)}</span>` : '<span class="muted">—</span>'}</td>
      </tr>`).join('');
    return `
      <div class="section-title"><h1>لوحة التحكم</h1><p class="muted">مستحقاتي والدفعات — تُحدَّث تلقائياً</p></div>
      <div class="kpis">
        ${kpi(`إجمالي حصتي (${pct(rate())})`, money(t.hana_share), '', 'accent')}
        ${kpi('إجمالي ما وصلني', money(t.total_paid))}
        ${o < 0 ? kpi('دفعات زائدة (مقدّمة لي)', `<span class="pos">${money(-o)}</span>`)
                : kpi('المتبقي المستحق لي', `<span class="${o > 0 ? 'neg' : 'pos'}">${money(o)}</span>`)}
        ${kpi('آخر دفعة', t.last_payment_amount != null ? money(t.last_payment_amount) : '—', t.last_payment_at ? fDateTime(t.last_payment_at) : 'لا توجد دفعات بعد')}
      </div>
      <div class="grid-2">
        <div class="card">
          <div class="card-head"><h2>سجل الدفعات</h2>${payStatusPill(t)}</div>
          ${paymentsList(false)}
        </div>
        <div class="card">
          <div class="card-head"><h2>حصتي الشهرية</h2></div>
          <div class="table-wrap">
            <table class="stack">
              <thead><tr><th>الشهر</th><th>حصتي (${pct(rate())})</th><th>الدفعات خلال الشهر</th></tr></thead>
              <tbody>${body || '<tr><td colspan="3" class="empty">لا توجد بيانات بعد</td></tr>'}</tbody>
            </table>
          </div>
          <p class="note" style="margin-top:10px">الحصة الشهرية للاسترشاد؛ المستحق النهائي يُحسب من إجمالي الأرباح.</p>
        </div>
      </div>
    `;
  }

  // ===== واجهة الشريك =====
  function partnerView() {
    const me = state.summary.find((s) => s.user_id === state.me.user_id) || {};
    const others = state.summary.filter((s) => s.user_id !== state.me.user_id);
    return `
      <div class="section-title"><h1>مرحباً ${esc(state.me.display_name)}</h1><p class="muted">ملخصك المالي</p></div>
      <div class="kpis">
        ${kpi('إجمالي الإيرادات', money(me.total_income), '', '', 'in')}
        ${kpi('إجمالي المصروفات', money(me.total_expense), '', '', 'out')}
        ${kpi('صافي الربح', signed(me.net_profit))}
        ${kpi(shareLbl(), money(me.hana_share), '', 'accent')}
        ${kpi('صافي المتبقي لك', signed(me.remaining), 'بعد خصم حصة هناء')}
      </div>
      <div class="grid-2">
        ${formCard()}
        ${payCard(me)}
      </div>
      ${myTableCard()}
      ${chartCard('إيراداتي ومصروفاتي الشهرية')}
      ${monthlyCard(false)}
      ${others.map(othersCard).join('')}
      ${timelineCard(false)}
    `;
  }

  function formCard() {
    const e = state.editing;
    const k = e ? e.kind : state.kind;
    const d = state.draft;
    return `
      <form class="card" id="tx-form" novalidate>
        <div class="card-head">
          <h2>${e ? 'تعديل عملية' : 'إضافة عملية جديدة'}</h2>
          <div class="seg" role="tablist">
            <button type="button" data-kind="income" class="${k === 'income' ? 'on' : ''}">إيراد</button>
            <button type="button" data-kind="expense" class="${k === 'expense' ? 'on' : ''}">مصروف</button>
          </div>
        </div>
        <div class="form-grid">
          <label>القيمة<input name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required value="${esc(e ? e.amount : d.amount ?? '')}"></label>
          <label>التاريخ<input name="tx_date" type="date" required value="${esc(e ? e.tx_date : d.tx_date || todayStr())}"></label>
          <label class="wide"><span id="party-lbl">${k === 'income' ? 'اسم العميل' : 'اسم المصروف / الجهة المستفيدة'}</span><input name="party" maxlength="200" value="${esc(e ? e.party_name : d.party ?? '')}"></label>
          <label class="wide">الوصف<input name="description" maxlength="500" value="${esc(e ? e.description : d.description ?? '')}"></label>
          <label class="wide">ملاحظات<textarea name="notes" maxlength="2000">${esc(e ? e.notes : d.notes ?? '')}</textarea></label>
        </div>
        <p class="note">🔒 الاسم والوصف والملاحظات تظهر لك فقط. الآخرون يرون القيمة والتاريخ فقط${k === 'income' ? ' مع اسم مجهول مثل «العميل 1»' : ''}.</p>
        <div class="form-actions">
          <button class="btn primary" type="submit">${e ? 'حفظ التعديل' : 'إضافة'}</button>
          ${e ? '<button class="btn" type="button" id="cancel-edit">إلغاء</button>' : ''}
        </div>
      </form>`;
  }

  function payCard(me) {
    const o = Number(me.outstanding) || 0;
    return `
      <div class="card pay-box">
        <div class="card-head" style="margin:0"><h2>الدفع لهناء المنجد</h2>${payStatusPill(me)}</div>
        <div class="rows">
          <div class="row"><span class="l">${shareLbl()} الإجمالية</span><span class="r">${money(me.hana_share)}</span></div>
          <div class="row"><span class="l">إجمالي ما دفعته</span><span class="r">${money(me.total_paid)}</span></div>
          ${balanceRow(o, false)}
          <div class="row"><span class="l">آخر دفعة</span><span class="r">${me.last_payment_amount != null ? `${money(me.last_payment_amount)} <span class="muted" style="font-weight:400;font-size:12px">· ${fDate(me.last_payment_at)}</span>` : '<span class="muted">لا يوجد</span>'}</span></div>
        </div>
        <form class="pay-form" id="pay-form" novalidate>
          <label>مبلغ الدفعة (أي مبلغ)<input name="amount" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="${o > 0 ? 'المتبقي: ' + nf.format(o) : 'اكتب المبلغ'}" value="${esc(state.payDraft)}" required></label>
          <button class="btn primary" type="submit">✓ تسجيل الدفعة</button>
        </form>
        <details><summary class="muted" style="cursor:pointer;font-size:14px">سجل دفعاتي (${state.payments.length})</summary>
          <div style="margin-top:8px">${paymentsList(true)}</div></details>
      </div>`;
  }

  function myTableCard() {
    const rows = state.mine.map((t) => `
      <tr>
        <td data-h="التاريخ">${fDate(t.tx_date)}</td>
        <td class="amt" data-h="">${kindPill(t.kind)} <span class="${t.kind === 'expense' ? 'neg' : ''}">${money(t.amount)}</span></td>
        <td class="full">${esc(t.party_name) || '<span class="muted">—</span>'}
          ${t.description ? `<span class="sub">${esc(t.description)}</span>` : ''}
          ${t.notes ? `<span class="sub">📝 ${esc(t.notes)}</span>` : ''}</td>
        <td class="full muted" data-h="يظهر للآخرين">${esc(t.public_label)}</td>
        <td class="actions full">
          <button class="btn sm" data-edit="${esc(t.id)}">تعديل</button>
          <button class="btn sm danger" data-del="${esc(t.id)}">حذف</button>
        </td>
      </tr>`).join('');
    return `
      <div class="card">
        <div class="card-head"><h2>عملياتي</h2><span class="muted">${state.mine.length} عملية</span></div>
        <div class="table-wrap">
          <table class="stack">
            <thead><tr><th>التاريخ</th><th>القيمة</th><th>العميل / المصروف والتفاصيل</th><th>يظهر للآخرين</th><th></th></tr></thead>
            <tbody>${rows || '<tr><td colspan="5" class="empty">لا توجد عمليات بعد — أضف أول عملية من النموذج أعلاه</td></tr>'}</tbody>
          </table>
        </div>
      </div>`;
  }

  function othersCard(p) {
    return `
      <div class="card">
        <div class="card-head"><h2>أرقام ${esc(p.display_name)}</h2><span class="muted">أرقام فقط — دون تفاصيل</span></div>
        <div class="kpis">
          ${kpi('الإيرادات', money(p.total_income), '', '', 'in')}
          ${kpi('المصروفات', money(p.total_expense), '', '', 'out')}
          ${kpi('صافي الربح', signed(p.net_profit))}
          ${kpi(shareLbl(), money(p.hana_share))}
          ${kpi('آخر تحويل لهناء', p.last_payment_amount != null ? money(p.last_payment_amount) : '—', p.last_payment_at ? fDate(p.last_payment_at) : '')}
        </div>
      </div>`;
  }

  function monthlyCard(all) {
    const rows = state.monthly.filter((m) => all || m.user_id === state.me.user_id);
    all = false; // لا عمود للأسماء في أي عرض
    const body = rows.map((m) => `
      <tr>
        <td data-h="الشهر">${fMonth(m.period)}</td>
        ${all ? `<td data-h="الطرف">${esc(m.display_name)}</td>` : ''}
        <td data-h="الإيرادات">${money(m.income)}</td>
        <td data-h="المصروفات">${money(m.expense)}</td>
        <td data-h="الصافي">${signed(m.net)}</td>
        <td data-h="الحصة">${money(m.share)}</td>
        <td data-h="الدفعات" class="full">${m.paid_amount != null
          ? `<span class="pill good">${money(m.paid_amount)}</span>`
          : '<span class="muted">—</span>'}</td>
      </tr>`).join('');
    return `
      <div class="card">
        <div class="card-head"><h2>الملخص الشهري</h2><span class="muted">الحصة الشهرية للاسترشاد؛ المستحق النهائي يُحسب من إجمالي الأرباح</span></div>
        <div class="table-wrap">
          <table class="stack">
            <thead><tr><th>الشهر</th>${all ? '<th>الطرف</th>' : ''}<th>الإيرادات</th><th>المصروفات</th><th>الصافي</th><th>${shareLbl()}</th><th>الدفعات لهناء خلال الشهر</th></tr></thead>
            <tbody>${body || `<tr><td colspan="${all ? 7 : 6}" class="empty">لا توجد بيانات بعد</td></tr>`}</tbody>
          </table>
        </div>
      </div>`;
  }

  function timelineCard(isHana) {
    let rows = state.timeline;
    if (!isHana) rows = rows.filter((t) => !t.is_mine);
    if (state.tlFilter !== 'all') rows = rows.filter((t) => t.kind === state.tlFilter);
    const body = rows.map((t) => `
      <tr>
        <td data-h="التاريخ">${fDate(t.tx_date)}</td>
        ${isHana ? '' : `<td data-h="الطرف">${esc(t.owner_name)}</td>`}
        <td data-h="">${kindPill(t.kind)}</td>
        <td data-h="البيان">${esc(t.label)}</td>
        <td class="amt" data-h="القيمة">${money(t.amount)}</td>
      </tr>`).join('');
    const opts = [['all', 'الكل'], ['income', 'الإيرادات فقط'], ['expense', 'المصروفات فقط']];
    return `
      <div class="card">
        <div class="card-head">
          <div class="section-title"><h2>${isHana ? 'الجدول الزمني للعمليات' : 'عمليات الطرف الآخر'}</h2><p class="muted">التواريخ والقيم فقط — أسماء العملاء والتفاصيل مخفية</p></div>
          <div class="filters"><select id="tl-filter" aria-label="تصفية">${opts.map(([v, l]) => `<option value="${esc(v)}" ${state.tlFilter === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
        </div>
        <div class="table-wrap">
          <table class="stack">
            <thead><tr><th>التاريخ</th>${isHana ? '' : '<th>الطرف</th>'}<th>النوع</th><th>البيان</th><th>القيمة</th></tr></thead>
            <tbody>${body || `<tr><td colspan="${isHana ? 4 : 5}" class="empty">لا توجد عمليات</td></tr>`}</tbody>
          </table>
        </div>
      </div>`;
  }

  function chartCard(title) {
    return `<div class="card"><div class="card-head"><h2>${title}</h2></div><div class="chart-box"><canvas id="chart" role="img" aria-label="${esc(title)}"></canvas></div></div>`;
  }

  function drawChart() {
    const cv = $('#chart');
    if (!cv || !window.Chart) return;
    if (chart) { chart.destroy(); chart = null; }
    const css = getComputedStyle(document.documentElement);
    const c = (v) => css.getPropertyValue(v).trim();
    const isHana = state.me.role === 'investor';
    const rows = state.monthly.filter((m) => isHana || m.user_id === state.me.user_id);
    const periods = [...new Set(rows.map((m) => m.period))].sort().slice(-12);
    const labels = periods.map(fMonth);
    let datasets;
    const base = { borderRadius: 4, borderSkipped: 'start', maxBarThickness: 28, borderWidth: 0 };
    {
      datasets = [
        { ...base, label: 'الإيرادات', backgroundColor: c('--income'), data: periods.map((p) => Number(rows.find((r) => r.period === p)?.income || 0)) },
        { ...base, label: 'المصروفات', backgroundColor: c('--expense'), data: periods.map((p) => Number(rows.find((r) => r.period === p)?.expense || 0)) },
      ];
    }
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    chart = new Chart(cv, {
      type: 'bar',
      data: { labels, datasets },
      options: {
        responsive: true, maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'top', align: 'start', rtl: true, labels: { color: c('--text-2'), usePointStyle: true, pointStyle: 'circle', boxWidth: 8 } },
          tooltip: { rtl: true, textDirection: 'rtl', callbacks: { label: (ctx) => ` ${ctx.dataset.label}: ${nf.format(ctx.parsed.y)}` } },
        },
        scales: {
          x: { reverse: true, grid: { display: false }, ticks: { color: c('--muted') }, border: { color: c('--border') } },
          y: { position: 'right', grid: { color: c('--border') }, border: { display: false }, ticks: { color: c('--muted'), callback: (v) => nf.format(v) } },
        },
      },
    });
  }

  // ---------- الأحداث ----------
  function bind() {
    const form = $('#tx-form');
    if (form) {
      form.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
        const k = b.dataset.kind;
        if (state.editing) state.editing.kind = k; else state.kind = k;
        saveDraft();
        form.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x === b));
        $('#party-lbl').textContent = k === 'income' ? 'اسم العميل' : 'اسم المصروف / الجهة المستفيدة';
      }));
      form.addEventListener('submit', saveTx);
      form.addEventListener('input', () => {
        const v = { amount: form.amount.value, tx_date: form.tx_date.value, party: form.party.value, description: form.description.value, notes: form.notes.value };
        if (state.editing) Object.assign(state.editing, { amount: v.amount, tx_date: v.tx_date, party_name: v.party, description: v.description, notes: v.notes });
        else state.draft = v;
        saveDraft();
      });
      $('#cancel-edit')?.addEventListener('click', () => { state.editing = null; saveDraft(); render(); });
    }
    document.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => {
      const t = state.mine.find((x) => x.id === b.dataset.edit);
      if (!t) return;
      state.editing = { ...t };
      saveDraft();
      render();
      $('#tx-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));
    document.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => delTx(b.dataset.del)));
    $('#pay-form')?.addEventListener('submit', addPayment);
    $('#pay-form')?.addEventListener('input', (e) => { state.payDraft = e.target.value; saveDraft(); });
    document.querySelectorAll('[data-delpay]').forEach((b) => b.addEventListener('click', () => deletePayment(b.dataset.delpay)));
    $('#tl-filter')?.addEventListener('change', (e) => { state.tlFilter = e.target.value; render(); });
  }

  async function saveTx(e) {
    e.preventDefault();
    const f = e.target;
    const btn = f.querySelector('[type=submit]');
    const amount = Number(f.amount.value);
    if (!(amount > 0)) return toast('أدخل قيمة صحيحة أكبر من صفر', true);
    if (!f.tx_date.value) return toast('التاريخ مطلوب', true);
    const kind = state.editing ? state.editing.kind : state.kind;
    const args = {
      p_kind: kind, p_amount: amount, p_date: f.tx_date.value,
      p_party: f.party.value, p_description: f.description.value, p_notes: f.notes.value,
    };
    btn.disabled = true;
    try {
      if (state.editing) {
        await rpc('fin_update_transaction', { p_id: state.editing.id, ...args });
        clearDraft(); toast('تم حفظ التعديل');
      } else {
        await rpc('fin_add_transaction', args);
        clearDraft(); toast(kind === 'income' ? 'تمت إضافة الإيراد' : 'تمت إضافة المصروف');
      }
      document.activeElement?.blur?.();
      await loadAll();
    } catch (err) { toast(errMsg(err), true); btn.disabled = false; }
  }

  async function delTx(id) {
    const t = state.mine.find((x) => x.id === id);
    const ok = await confirmDlg('حذف العملية', `هل تريد حذف ${t ? kindLabel(t.kind) : 'العملية'} بقيمة ${t ? nf.format(t.amount) : ''}${t?.party_name ? ' («' + esc(t.party_name) + '»)' : ''}؟ لا يمكن التراجع.`, 'حذف');
    if (!ok) return;
    try {
      await rpc('fin_delete_transaction', { p_id: id });
      if (state.editing?.id === id) { state.editing = null; saveDraft(); }
      toast('تم الحذف'); await loadAll();
    } catch (err) { toast(errMsg(err), true); }
  }

  async function addPayment(e) {
    e.preventDefault();
    const amt = Number(e.target.amount.value);
    if (!(amt > 0)) return toast('أدخل مبلغاً أكبر من صفر', true);
    const ok = await confirmDlg('تأكيد الدفعة', `تسجيل دفعة بقيمة <strong>${money(amt)}</strong> لهناء المنجد؟ ستُخصم من رصيدها المستحق وتظهر في لوحتها مباشرة.`, 'تأكيد');
    if (!ok) return;
    try {
      await rpc('fin_add_payment', { p_amount: amt });
      state.payDraft = ''; saveDraft();
      toast('تم تسجيل الدفعة'); await loadAll();
    } catch (err) { toast(errMsg(err), true); }
  }

  async function deletePayment(id) {
    const p = state.payments.find((x) => x.id === id);
    const ok = await confirmDlg('حذف الدفعة', `حذف دفعة بقيمة <strong>${p ? money(p.amount) : ''}</strong> بتاريخ ${p ? fDateTime(p.paid_at) : ''}؟ ستُضاف قيمتها من جديد إلى الرصيد المستحق.`, 'حذف');
    if (!ok) return;
    try { await rpc('fin_delete_payment', { p_id: id }); toast('تم حذف الدفعة'); await loadAll(); }
    catch (err) { toast(errMsg(err), true); }
  }

  function confirmDlg(title, html, okText) {
    return new Promise((resolve) => {
      const d = $('#dlg');
      $('#dlg-body').innerHTML = `<h2>${esc(title)}</h2><p style="margin:0">${html}</p>
        <div class="form-actions"><button class="btn primary" value="ok">${esc(okText)}</button><button class="btn" value="cancel">رجوع</button></div>`;
      d.onclose = () => resolve(d.returnValue === 'ok');
      d.returnValue = ''; d.showModal();
    });
  }

  function changePassword() {
    const d = $('#dlg');
    $('#dlg-body').innerHTML = `<h2>تغيير كلمة المرور</h2>
      <label>كلمة المرور الحالية<input id="np0" type="password" autocomplete="current-password"></label>
      <label>كلمة المرور الجديدة<input id="np1" type="password" minlength="8" autocomplete="new-password"></label>
      <label>تأكيد كلمة المرور<input id="np2" type="password" minlength="8" autocomplete="new-password"></label>
      <p class="error" id="np-err"></p>
      <div class="form-actions"><button class="btn primary" id="np-save" type="button">حفظ</button><button class="btn" value="cancel">إلغاء</button></div>`;
    d.onclose = null; d.showModal();
    $('#np-save').onclick = async () => {
      const a = $('#np1').value, b = $('#np2').value;
      if (a.length < 8) return ($('#np-err').textContent = 'يجب أن تكون 8 أحرف على الأقل');
      if (a !== b) return ($('#np-err').textContent = 'كلمتا المرور غير متطابقتين');
      try { await api('password', { current: $('#np0').value, next: a }); }
      catch (err) { return ($('#np-err').textContent = errMsg(err)); }
      d.close(); toast('تم تغيير كلمة المرور');
    };
  }

  boot();
})();
