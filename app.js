'use strict';
(() => {
  const CFG = window.APP_CONFIG;
  const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true },
  });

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
    const m = e?.message || String(e);
    if (/Invalid login/i.test(m)) return 'كلمة المرور غير صحيحة';
    if (/JWT|token/i.test(m)) return 'انتهت الجلسة، يرجى تسجيل الدخول مجدداً';
    return m;
  }
  async function rpc(fn, args) {
    const { data, error } = await sb.rpc(fn, args);
    if (error) throw error;
    return data;
  }

  // ---------- الحالة ----------
  const state = { me: null, summary: [], monthly: [], timeline: [], mine: [], editing: null, kind: 'income', tlFilter: 'all' };
  let chart = null;

  // ---------- الدخول ----------
  const sel = $('#login-user');
  sel.innerHTML = CFG.USERS.map((u) => `<option value="${esc(u.username)}">${esc(u.name)}</option>`).join('');
  try { const last = localStorage.getItem('fin_last_user'); if (last) sel.value = last; } catch (_) {}

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.submitter || $('#login-form button');
    btn.disabled = true; $('#login-error').textContent = '';
    try {
      const { error } = await sb.auth.signInWithPassword({
        email: `${sel.value}@${CFG.EMAIL_DOMAIN}`, password: $('#login-pass').value,
      });
      if (error) throw error;
      try { localStorage.setItem('fin_last_user', sel.value); } catch (_) {}
      $('#login-pass').value = '';
      await boot();
    } catch (err) {
      $('#login-error').textContent = errMsg(err);
    } finally { btn.disabled = false; }
  });

  $('#btn-logout').onclick = async () => { await sb.auth.signOut(); state.me = null; showLogin(); };
  $('#btn-refresh').onclick = () => loadAll().then(() => toast('تم التحديث'));
  $('#btn-pass').onclick = changePassword;

  function showLogin() {
    $('#app-view').hidden = true; $('#login-view').hidden = false;
    setTimeout(() => $('#login-pass').focus(), 50);
  }

  async function boot() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return showLogin();
    try {
      state.me = await rpc('fin_me');
    } catch (e) { await sb.auth.signOut(); return showLogin(); }
    if (!state.me) {
      await sb.auth.signOut();
      showLogin(); $('#login-error').textContent = 'هذا الحساب غير مرتبط بالنظام';
      return;
    }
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
      const [summary, monthly, timeline, mine] = await Promise.all([
        rpc('fin_summary'), rpc('fin_monthly'), rpc('fin_timeline'),
        isPartner ? rpc('fin_my_transactions') : Promise.resolve([]),
      ]);
      Object.assign(state, { summary: summary || [], monthly: monthly || [], timeline: timeline || [], mine: mine || [] });
      render();
    } catch (e) {
      toast(errMsg(e), true);
      if (/JWT|token|غير مصرح/i.test(e?.message || '')) { await sb.auth.signOut(); showLogin(); }
    }
  }

  // تحديث تلقائي عند العودة للصفحة وكل دقيقة
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadAll(); });
  setInterval(() => { if (!document.hidden && !document.querySelector('dialog[open]') && !state.editing) loadAll(); }, 60000);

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

  function payStatusPill(p) {
    const cur = state.monthly.find((m) => m.user_id === p.user_id && m.period === curMonth());
    if (cur && cur.paid_amount != null) return `<span class="pill good">✓ دُفع لشهر ${fMonth(curMonth())}</span>`;
    if (Number(p.outstanding) <= 0) return `<span class="pill good">لا مستحقات</span>`;
    return `<span class="pill warn">لم يُدفع بعد لهذا الشهر</span>`;
  }

  // ===== لوحة هناء =====
  function hanaView() {
    const S = state.summary;
    const tot = (f) => S.reduce((a, r) => a + Number(r[f] || 0), 0);
    const partnerCards = S.map((p) => `
      <div class="card partner-card">
        <div class="card-head">
          <h2>${esc(p.display_name)}</h2>
          ${payStatusPill(p)}
        </div>
        <div class="rows">
          <div class="row"><span class="l"><span class="dot in"></span>إجمالي الإيرادات</span><span class="r">${money(p.total_income)}</span></div>
          <div class="row"><span class="l"><span class="dot out"></span>إجمالي المصروفات</span><span class="r">${money(p.total_expense)}</span></div>
          <div class="row"><span class="l">صافي الأرباح</span><span class="r">${signed(p.net_profit)}</span></div>
          <div class="row hl"><span class="l">${shareLbl()}</span><span class="r">${money(p.hana_share)}</span></div>
          <div class="row"><span class="l">إجمالي ما تم تحويله</span><span class="r">${money(p.total_paid)}</span></div>
          <div class="row"><span class="l">المتبقي المستحق</span><span class="r ${Number(p.outstanding) > 0 ? 'neg' : 'pos'}">${money(p.outstanding)}</span></div>
          <div class="row"><span class="l">آخر تحويل</span><span class="r">${p.last_payment_amount != null
            ? `${money(p.last_payment_amount)}<span class="muted" style="font-weight:400;font-size:12px;display:block;text-align:end">${fDateTime(p.last_payment_at)} · عن شهر ${fMonth(p.last_payment_period)}</span>`
            : '<span class="muted">لا يوجد</span>'}</span></div>
        </div>
      </div>`).join('');

    return `
      <div class="section-title"><h1>لوحة التحكم الموحدة</h1><p class="muted">النتائج المالية لمحمد ووداد — تُحدَّث تلقائياً</p></div>
      <div class="kpis">
        ${kpi('إجمالي مستحقاتي من الطرفين', money(tot('hana_share')), `${pct(rate())} من صافي أرباح كل طرف`, 'accent')}
        ${kpi('إجمالي ما تم تحويله لي', money(tot('total_paid')))}
        ${kpi('المتبقي المستحق لي', money(tot('outstanding')))}
        ${kpi('إجمالي الأرباح للطرفين', signed(tot('net_profit')))}
        ${kpi('إجمالي الإيرادات', money(tot('total_income')), '', '', 'in')}
        ${kpi('إجمالي المصروفات', money(tot('total_expense')), '', '', 'out')}
      </div>
      <div class="grid-2">${partnerCards}</div>
      ${chartCard('صافي الأرباح الشهرية لكل طرف')}
      ${monthlyCard(true)}
      ${timelineCard(true)}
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
          <label>القيمة<input name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required value="${e ? esc(e.amount) : ''}"></label>
          <label>التاريخ<input name="tx_date" type="date" required value="${esc(e ? e.tx_date : todayStr())}"></label>
          <label class="wide"><span id="party-lbl">${k === 'income' ? 'اسم العميل' : 'اسم المصروف / الجهة المستفيدة'}</span><input name="party" maxlength="200" value="${e ? esc(e.party_name) : ''}"></label>
          <label class="wide">الوصف<input name="description" maxlength="500" value="${e ? esc(e.description) : ''}"></label>
          <label class="wide">ملاحظات<textarea name="notes" maxlength="2000">${e ? esc(e.notes) : ''}</textarea></label>
        </div>
        <p class="note">🔒 الاسم والوصف والملاحظات تظهر لك فقط. الآخرون يرون القيمة والتاريخ فقط${k === 'income' ? ' مع اسم مجهول مثل «العميل 1»' : ''}.</p>
        <div class="form-actions">
          <button class="btn primary" type="submit">${e ? 'حفظ التعديل' : 'إضافة'}</button>
          ${e ? '<button class="btn" type="button" id="cancel-edit">إلغاء</button>' : ''}
        </div>
      </form>`;
  }

  function payCard(me) {
    const cm = curMonth();
    const cur = state.monthly.find((m) => m.user_id === state.me.user_id && m.period === cm);
    const paid = cur && cur.paid_amount != null;
    const suggested = Math.max(Number(me.outstanding || 0), 0);
    return `
      <div class="card pay-box">
        <div class="card-head" style="margin:0"><h2>التحويل لهناء المنجد</h2>${payStatusPill(me)}</div>
        <div class="rows">
          <div class="row"><span class="l">${shareLbl()} الإجمالية</span><span class="r">${money(me.hana_share)}</span></div>
          <div class="row"><span class="l">إجمالي ما حوّلته</span><span class="r">${money(me.total_paid)}</span></div>
          <div class="row"><span class="l">المتبقي المستحق</span><span class="r ${Number(me.outstanding) > 0 ? 'neg' : 'pos'}">${money(me.outstanding)}</span></div>
          <div class="row"><span class="l">آخر تحويل</span><span class="r">${me.last_payment_amount != null ? `${money(me.last_payment_amount)} <span class="muted" style="font-weight:400;font-size:12px">· ${fDate(me.last_payment_at)}</span>` : '<span class="muted">لا يوجد</span>'}</span></div>
        </div>
        ${paid ? `
          <div class="pay-status">
            <span>تم تسجيل تحويل <strong>${money(cur.paid_amount)}</strong> عن شهر ${fMonth(cm)} بتاريخ ${fDateTime(cur.paid_at)}.</span>
            <button class="btn sm danger" id="unpay" type="button">إلغاء التسجيل</button>
          </div>` : `
          <form class="pay-form" id="pay-form">
            <label>المبلغ المحوَّل عن شهر ${fMonth(cm)}<input name="amount" type="number" min="0" step="0.01" inputmode="decimal" value="${suggested.toFixed(2)}" required></label>
            <button class="btn primary" type="submit">✓ تم الدفع لهذا الشهر</button>
          </form>`}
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
    const body = rows.map((m) => `
      <tr>
        <td data-h="الشهر">${fMonth(m.period)}</td>
        ${all ? `<td data-h="الطرف">${esc(m.display_name)}</td>` : ''}
        <td data-h="الإيرادات">${money(m.income)}</td>
        <td data-h="المصروفات">${money(m.expense)}</td>
        <td data-h="الصافي">${signed(m.net)}</td>
        <td data-h="الحصة">${money(m.share)}</td>
        <td data-h="التحويل" class="full">${m.paid_amount != null
          ? `<span class="pill good">✓ ${money(m.paid_amount)}</span> <span class="muted" style="font-size:12px">${fDate(m.paid_at)}</span>`
          : '<span class="muted">لم يُسجَّل</span>'}</td>
      </tr>`).join('');
    return `
      <div class="card">
        <div class="card-head"><h2>الملخص الشهري</h2><span class="muted">الحصة الشهرية للاسترشاد؛ المستحق النهائي يُحسب من إجمالي الأرباح</span></div>
        <div class="table-wrap">
          <table class="stack">
            <thead><tr><th>الشهر</th>${all ? '<th>الطرف</th>' : ''}<th>الإيرادات</th><th>المصروفات</th><th>الصافي</th><th>${shareLbl()}</th><th>التحويل لهناء</th></tr></thead>
            <tbody>${body || `<tr><td colspan="${all ? 7 : 6}" class="empty">لا توجد بيانات بعد</td></tr>`}</tbody>
          </table>
        </div>
      </div>`;
  }

  function timelineCard(isHana) {
    const people = [...new Map(state.timeline.map((t) => [t.owner_id, t.owner_name])).entries()];
    let rows = state.timeline;
    if (!isHana) rows = rows.filter((t) => !t.is_mine);
    if (state.tlFilter !== 'all') rows = rows.filter((t) => t.owner_id === state.tlFilter || t.kind === state.tlFilter);
    const body = rows.map((t) => `
      <tr>
        <td data-h="التاريخ">${fDate(t.tx_date)}</td>
        <td data-h="الطرف">${esc(t.owner_name)}</td>
        <td data-h="">${kindPill(t.kind)}</td>
        <td data-h="البيان">${esc(t.label)}</td>
        <td class="amt" data-h="القيمة">${money(t.amount)}</td>
      </tr>`).join('');
    const opts = [['all', 'الكل'], ...(isHana ? people : []), ['income', 'الإيرادات فقط'], ['expense', 'المصروفات فقط']];
    return `
      <div class="card">
        <div class="card-head">
          <div class="section-title"><h2>${isHana ? 'الجدول الزمني للعمليات' : 'عمليات الطرف الآخر'}</h2><p class="muted">التواريخ والقيم فقط — أسماء العملاء والتفاصيل مخفية</p></div>
          <div class="filters"><select id="tl-filter" aria-label="تصفية">${opts.map(([v, l]) => `<option value="${esc(v)}" ${state.tlFilter === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
        </div>
        <div class="table-wrap">
          <table class="stack">
            <thead><tr><th>التاريخ</th><th>الطرف</th><th>النوع</th><th>البيان</th><th>القيمة</th></tr></thead>
            <tbody>${body || '<tr><td colspan="5" class="empty">لا توجد عمليات</td></tr>'}</tbody>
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
    if (isHana) {
      const people = [...new Map(state.summary.map((s) => [s.user_id, s.display_name])).entries()];
      const colors = [c('--income'), c('--expense')];
      datasets = people.map(([id, name], i) => ({
        ...base, label: name, backgroundColor: colors[i % 2],
        data: periods.map((p) => Number(rows.find((r) => r.user_id === id && r.period === p)?.net || 0)),
      }));
    } else {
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
        form.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x === b));
        $('#party-lbl').textContent = k === 'income' ? 'اسم العميل' : 'اسم المصروف / الجهة المستفيدة';
      }));
      form.addEventListener('submit', saveTx);
      $('#cancel-edit')?.addEventListener('click', () => { state.editing = null; render(); });
    }
    document.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => {
      const t = state.mine.find((x) => x.id === b.dataset.edit);
      if (!t) return;
      state.editing = { ...t };
      render();
      $('#tx-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));
    document.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => delTx(b.dataset.del)));
    $('#pay-form')?.addEventListener('submit', markPaid);
    $('#unpay')?.addEventListener('click', unmarkPaid);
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
        state.editing = null; toast('تم حفظ التعديل');
      } else {
        await rpc('fin_add_transaction', args);
        toast(kind === 'income' ? 'تمت إضافة الإيراد' : 'تمت إضافة المصروف');
      }
      await loadAll();
    } catch (err) { toast(errMsg(err), true); btn.disabled = false; }
  }

  async function delTx(id) {
    const t = state.mine.find((x) => x.id === id);
    const ok = await confirmDlg('حذف العملية', `هل تريد حذف ${t ? kindLabel(t.kind) : 'العملية'} بقيمة ${t ? nf.format(t.amount) : ''}${t?.party_name ? ' («' + esc(t.party_name) + '»)' : ''}؟ لا يمكن التراجع.`, 'حذف');
    if (!ok) return;
    try {
      await rpc('fin_delete_transaction', { p_id: id });
      if (state.editing?.id === id) state.editing = null;
      toast('تم الحذف'); await loadAll();
    } catch (err) { toast(errMsg(err), true); }
  }

  async function markPaid(e) {
    e.preventDefault();
    const amt = Number(e.target.amount.value);
    if (!(amt >= 0)) return toast('أدخل مبلغاً صحيحاً', true);
    const ok = await confirmDlg('تأكيد التحويل', `تأكيد تحويل <strong>${money(amt)}</strong> لهناء المنجد عن شهر ${fMonth(curMonth())}؟ ستظهر هذه المعلومة في لوحتها مباشرة.`, 'تأكيد');
    if (!ok) return;
    try {
      await rpc('fin_mark_paid', { p_period: curMonth(), p_amount: amt });
      toast('تم تسجيل التحويل'); await loadAll();
    } catch (err) { toast(errMsg(err), true); }
  }

  async function unmarkPaid() {
    const ok = await confirmDlg('إلغاء التسجيل', `إلغاء تسجيل التحويل لشهر ${fMonth(curMonth())}؟`, 'إلغاء التسجيل');
    if (!ok) return;
    try { await rpc('fin_unmark_paid', { p_period: curMonth() }); toast('تم الإلغاء'); await loadAll(); }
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
      <label>كلمة المرور الجديدة<input id="np1" type="password" minlength="8" autocomplete="new-password"></label>
      <label>تأكيد كلمة المرور<input id="np2" type="password" minlength="8" autocomplete="new-password"></label>
      <p class="error" id="np-err"></p>
      <div class="form-actions"><button class="btn primary" id="np-save" type="button">حفظ</button><button class="btn" value="cancel">إلغاء</button></div>`;
    d.onclose = null; d.showModal();
    $('#np-save').onclick = async () => {
      const a = $('#np1').value, b = $('#np2').value;
      if (a.length < 8) return ($('#np-err').textContent = 'يجب أن تكون 8 أحرف على الأقل');
      if (a !== b) return ($('#np-err').textContent = 'كلمتا المرور غير متطابقتين');
      const { error } = await sb.auth.updateUser({ password: a });
      if (error) return ($('#np-err').textContent = errMsg(error));
      d.close(); toast('تم تغيير كلمة المرور');
    };
  }

  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') { state.me = null; showLogin(); } });
  boot();
})();
