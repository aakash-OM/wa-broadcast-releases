/* WA Broadcast — single-page app (no build step). */
'use strict';

const LANG_INFO = { en: ['English', 'English'], hi: ['हिन्दी', 'Hindi'], gu: ['ગુજરાતી', 'Gujarati'], mr: ['मराठी', 'Marathi'] };
const S = { state: null, lang: 'en', dict: {}, en: {}, contacts: [], groups: [], templates: [], campaigns: [], detail: null, wiz: null, filter: { group: 'all', q: '' }, itemTab: 'all' };
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// ---------------- helpers ----------------
function esc(v) { return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function t(key, vars) {
  let s = S.dict[key] ?? S.en[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split('{' + k + '}').join(v);
  return s;
}
const nf = (n) => Number(n || 0).toLocaleString(S.lang === 'en' ? 'en-IN' : S.lang + '-IN');
function fmtPhone(p) { p = String(p || ''); return p.length === 12 && p.startsWith('91') ? `+91 ${p.slice(2, 7)} ${p.slice(7)}` : '+' + p; }
function fmtDate(iso) { if (!iso) return ''; const d = new Date(iso); return d.toLocaleString(S.lang + '-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); }
function fmtDur(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  if (m < 60) return t('time.min', { n: m });
  const h = Math.floor(m / 60), r = m % 60;
  return r ? t('time.hmin', { h, m: r }) : t('time.h', { h });
}
function initials(n) { return (String(n || '?').trim()[0] || '?').toUpperCase(); }
function groupLabel(g) { return g === 'all' ? t('contacts.all') : g; }

async function api(method, url, body) {
  const opts = { method, headers: {} };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(url, opts);
  let data = null;
  try { data = await res.json(); } catch (_) {}
  if (!res.ok) { const e = new Error((data && data.error) || 'SERVER_ERROR'); e.code = e.message; throw e; }
  return data;
}
function errMsg(e) { const k = 'err.' + (e.code || e.message); return (S.dict[k] || S.en[k]) ? t(k) : t('err.generic'); }

let toastTimer;
function toast(msg, bad) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = ''), 3200);
}
function openModal(html, bind) {
  const m = $('#modal');
  m.innerHTML = `<div class="dlg" role="dialog" aria-modal="true">${html}</div>`;
  m.hidden = false;
  m.onclick = (e) => { if (e.target === m) closeModal(); };
  if (bind) bind(m);
}
function closeModal() { const m = $('#modal'); m.hidden = true; m.innerHTML = ''; }
function confirmBox(text, okLabel, danger) {
  return new Promise((resolve) => {
    openModal(`<h2>${esc(text)}</h2><div class="wnav"><button class="btn ghost" data-no>${t('common.cancel')}</button><button class="btn ${danger ? 'danger' : ''}" data-yes>${esc(okLabel || t('common.ok'))}</button></div>`, (m) => {
      $('[data-no]', m).onclick = () => { closeModal(); resolve(false); };
      $('[data-yes]', m).onclick = () => { closeModal(); resolve(true); };
    });
  });
}

// Same rules as src/template.js, for the live preview.
function renderMsg(body, c, firstOption = true) {
  let out = String(body || '').replace(/\{\s*(name|fullname|company|phone)\s*\}/gi, (_, v) => {
    v = v.toLowerCase();
    if (v === 'name') return String(c.name || '').trim().split(/\s+/)[0] || '';
    if (v === 'fullname') return c.name || '';
    return c[v] || '';
  });
  out = out.replace(/\{([^{}]*\|[^{}]*)\}/g, (_, o) => { const p = o.split('|'); return (firstOption ? p[0] : p[Math.floor(Math.random() * p.length)]).trim(); });
  return out.split(/(```[\s\S]*?```)/).map((p, i) => (i % 2 ? p : p.replace(/[ \t]{2,}/g, ' ').replace(/ +([,.!?])/g, '$1'))).join('').trim();
}

// ---------------- i18n ----------------
async function loadLang(lang) {
  if (!S.en.__loaded) { S.en = await (await fetch('i18n/en.json')).json(); S.en.__loaded = true; }
  S.dict = lang === 'en' ? S.en : await (await fetch(`i18n/${lang}.json`)).json();
  S.lang = lang;
  document.documentElement.lang = lang;
  document.title = t('app.name');
}

// ---------------- data ----------------
async function refreshState() { S.state = await api('GET', '/api/state'); }
async function loadContacts() {
  const q = new URLSearchParams({ group: S.filter.group, q: S.filter.q });
  [S.contacts, S.groups] = await Promise.all([api('GET', '/api/contacts?' + q), api('GET', '/api/groups')]);
}
async function loadGroups() { S.groups = await api('GET', '/api/groups'); }
async function loadTemplates() { S.templates = await api('GET', '/api/templates'); }
async function loadCampaigns() { S.campaigns = await api('GET', '/api/campaigns'); }

// ---------------- live updates (Server-Sent Events) ----------------
let liveTimer;
function scheduleLive() {
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => {
    const r = route().name;
    if (['home', 'connect', 'reports', 'campaign', 'onboard-connect'].includes(r)) render();
    else updateChrome();
  }, 120);
}
function startEvents() {
  const es = new EventSource('/api/events');
  es.addEventListener('wa', (e) => {
    const prev = S.state.wa.status;
    S.state.wa = JSON.parse(e.data);
    if (prev !== 'ready' && S.state.wa.status === 'ready' && S.state.settings.onboarded) toast(t('connect.connectedToast'));
    scheduleLive();
  });
  es.addEventListener('campaign', (e) => {
    const c = JSON.parse(e.data);
    const i = S.campaigns.findIndex((x) => x.id === c.id);
    if (i >= 0) S.campaigns[i] = c; else S.campaigns.unshift(c);
    if (S.detail && S.detail.id === c.id) Object.assign(S.detail, c);
    scheduleLive();
  });
  es.addEventListener('campaign_item', (e) => {
    const { id, item } = JSON.parse(e.data);
    if (S.detail && S.detail.id === id) {
      const it = S.detail.items.find((x) => x.contactId === item.contactId);
      if (it) Object.assign(it, item);
    }
    scheduleLive();
  });
  es.addEventListener('optout', () => toast(t('optout.toast')));
}

// ---------------- routing ----------------
function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const [name, param] = h.split('/');
  if (!S.state.settings.language) return { name: 'welcome' };
  if (!S.state.settings.onboarded) return { name: 'onboard-connect' };
  return { name: name || 'home', param };
}
function go(path) { if (location.hash === '#/' + path) render(); else location.hash = '#/' + path; }
window.addEventListener('hashchange', () => render());

const NAV = [
  ['home', '🏠', 'nav.home'],
  ['send', '🚀', 'nav.send'],
  ['contacts', '👥', 'nav.contacts'],
  ['templates', '💬', 'nav.templates'],
  ['reports', '📊', 'nav.reports'],
  ['settings', '⚙️', 'nav.settings'],
];
const BOTTOM = ['home', 'contacts', 'send', 'reports', 'settings'];

function connBadge() {
  const st = S.state.wa.status;
  const ok = st === 'ready';
  return `<span class="dot">${ok ? '🟢' : '🟠'} ${t(ok ? 'conn.connected' : 'conn.notConnected')}</span>`;
}

function shell(active, body) {
  const nav = NAV.map(([k, i, l]) => `<a href="#/${k}" class="${k === active ? 'on' : ''}"><span class="ico">${i}</span>${t(l)}</a>`).join('');
  const bottom = NAV.filter((n) => BOTTOM.includes(n[0])).map(([k, i, l]) => `<a href="#/${k}" class="${k === active ? 'on' : ''}"><span class="ico">${i}</span>${t(l)}</a>`).join('');
  const st = S.state.wa;
  return `${S.state.mock ? `<div class="demo">${t('app.demo')}</div>` : ''}
  <div class="shell">
    <aside class="side"><div class="brand"><img src="icon.svg" alt="">${t('app.name')}</div><nav class="nav">${nav}</nav><div class="spacer"></div>
      <a class="conn" href="#/connect" style="color:#fff;text-decoration:none" id="sideConn">${st.status === 'ready' ? '🟢 ' + t('conn.connected') + (st.me && st.me.number ? `<br><span style="opacity:.7">${fmtPhone(st.me.number)}</span>` : '') : '🟠 ' + t('conn.notConnected')}</a></aside>
    <header class="topbar"><img src="icon.svg" alt=""><b>${t('app.name')}</b><a href="#/connect" style="color:#fff;text-decoration:none" id="topConn">${connBadge()}</a></header>
    <main class="main" id="view">${body}</main>
    <nav class="bottom">${bottom}</nav>
  </div>`;
}
function updateChrome() {
  const st = S.state.wa;
  const side = $('#sideConn'), top = $('#topConn');
  if (side) side.innerHTML = st.status === 'ready' ? '🟢 ' + t('conn.connected') : '🟠 ' + t('conn.notConnected');
  if (top) top.innerHTML = connBadge();
}

async function render() {
  const r = route();
  const app = $('#app');
  try {
    if (r.name === 'welcome') { app.innerHTML = viewWelcome(); return bindWelcome(); }
    if (r.name === 'onboard-connect') { app.innerHTML = viewOnboardConnect(); return bindConnect(); }
    const views = { home: Home, send: Wizard, contacts: Contacts, templates: Templates, reports: Reports, campaign: Campaign, settings: Settings, connect: Connect };
    const V = views[r.name] || Home;
    if (V.load) await V.load(r.param);
    const y = window.scrollY;
    app.innerHTML = shell(V.nav || r.name, V.view(r.param));
    if (V.keepScroll) window.scrollTo(0, y); else if (S.lastRoute !== location.hash) window.scrollTo(0, 0);
    S.lastRoute = location.hash;
    if (V.bind) V.bind(r.param);
  } catch (e) {
    console.error(e);
    app.innerHTML = `<div class="empty"><div class="big">⚠️</div>${esc(errMsg(e))}<br><br><a class="btn" href="#/home">${t('nav.home')}</a></div>`;
  }
}

// ---------------- onboarding ----------------
function viewWelcome() {
  const pick = S.pickLang || S.lang;
  const langs = Object.entries(LANG_INFO).map(([k, [n, en]]) => `<button class="lang ${k === pick ? 'on' : ''}" data-lang="${k}"><b>${n}</b><span>${en}</span></button>`).join('');
  return `<div class="onb"><div class="box">
    <img class="logo" src="icon.svg" alt="">
    <h1>${t('welcome.title')}</h1><p class="sub">${t('welcome.sub')}</p>
    <div class="langs">${langs}</div>
    <p class="soon">${t('welcome.more')}</p>
    <button class="btn big block" id="langGo">${t('welcome.continue')}</button>
  </div></div>`;
}
function bindWelcome() {
  $$('[data-lang]').forEach((b) => (b.onclick = async () => { S.pickLang = b.dataset.lang; await loadLang(S.pickLang); render(); }));
  $('#langGo').onclick = async () => {
    const lang = S.pickLang || S.lang;
    S.state.settings = { ...S.state.settings, ...(await api('PUT', '/api/settings', { language: lang })) };
    render();
  };
}

function connectPanel(onboarding) {
  const st = S.state.wa;
  const local = S.state.isLocal;
  if (st.status === 'ready') {
    return `<div style="text-align:center"><div class="okbig">✓</div><h2>${t('connect.done')}</h2>
      <p class="muted">${st.me ? esc(st.me.name || '') + ' · ' + fmtPhone(st.me.number) : ''}</p>
      ${onboarding ? `<button class="btn big block" id="finishOnb">${t('connect.start')}</button>` : `<a class="btn big" href="#/send">🚀 ${t('home.newCampaign')}</a>`}</div>`;
  }
  let qr;
  if (st.status === 'qr' && st.qr) qr = `<img src="${st.qr}" alt="QR">`;
  else if (st.status === 'authenticating') qr = `<div class="over">⏳ ${t('connect.linking')}</div>`;
  else if (st.status === 'disconnected' || st.status === 'error') qr = `<div class="over">⚠️ ${t('connect.lost')}</div>`;
  else qr = `<div class="over">⏳ ${t('connect.starting')}</div>`;
  return `<h2 style="text-align:center">${t('connect.title')}</h2>
    <p class="muted" style="text-align:center;margin-top:-6px">${t('connect.sub')}</p>
    <div class="qrbox" id="qrbox">${qr}</div>
    ${local ? `<div style="text-align:center"><button class="btn ghost" id="refreshQr">⟳ ${t('connect.refresh')}</button></div>` : `<p class="note">${t('connect.pcOnly')}</p>`}
    <h3 style="margin-top:20px">${t('connect.howTitle')}</h3>
    <ol class="steps"><li>${t('connect.step1')}</li><li>${t('connect.step2')}</li><li>${t('connect.step3')}</li><li>${t('connect.step4')}</li></ol>
    <p class="note" style="margin-top:12px">💡 ${t('connect.tip')}</p>`;
}
function viewOnboardConnect() {
  return `<div class="onb"><div class="box"><img class="logo" src="icon.svg" alt="" style="width:60px;height:60px">
    <div class="panel">${connectPanel(true)}</div>
    <p style="text-align:center;margin-top:14px"><a href="#" id="skipOnb" style="color:#BFE9D3">${t('connect.skip')}</a></p></div></div>`;
}
function bindConnect() {
  const r = $('#refreshQr');
  if (r) r.onclick = async () => { r.disabled = true; $('#qrbox').innerHTML = `<div class="over">⏳ ${t('connect.newQr')}</div>`; try { await api('POST', '/api/wa/refresh'); } catch (e) { toast(errMsg(e), true); } };
  const finish = async () => { S.state.settings = { ...S.state.settings, ...(await api('PUT', '/api/settings', { onboarded: true })) }; go('home'); };
  const f = $('#finishOnb'); if (f) f.onclick = finish;
  const s = $('#skipOnb'); if (s) s.onclick = (e) => { e.preventDefault(); finish(); };
}

const Connect = { view: () => `<div class="card" style="max-width:560px;margin:0 auto">${connectPanel(false)}</div>`, bind: bindConnect };

// ---------------- home ----------------
const Home = {
  async load() { await Promise.all([loadCampaigns(), loadGroups(), loadTemplates()]); },
  view() {
    const st = S.state.wa;
    const active = S.campaigns.find((c) => c.status === 'running') || S.campaigns.find((c) => c.status === 'paused');
    const today = new Date().toDateString();
    const sentToday = S.campaigns.filter((c) => c.startedAt && new Date(c.startedAt).toDateString() === today).reduce((a, c) => a + c.counts.sent, 0);
    const total = (S.groups[0] || {}).count || 0;
    return `<h1>${t('home.hello')}</h1><p class="muted" style="margin:0 0 18px">${t('home.sub')}</p>
      ${st.status !== 'ready' ? `<div class="card row between" style="background:var(--warn-soft)"><div><b>🟠 ${t('home.notConnected')}</b><div class="small muted">${t('home.notConnectedSub')}</div></div><a class="btn" href="#/connect">${t('home.connectNow')}</a></div>` : ''}
      <a class="btn big block" href="#/send" style="margin-bottom:16px">🚀 ${t('home.newCampaign')}</a>
      ${active ? campaignCard(active, true) : ''}
      <div class="grid3" style="margin-bottom:16px">
        <a class="stat" href="#/contacts" style="text-decoration:none;color:inherit"><div class="n">${nf(total)}</div><div class="l">${t('home.contacts')}</div></a>
        <div class="stat"><div class="n" style="color:var(--brand)">${nf(sentToday)}</div><div class="l">${t('home.sentToday')}</div></div>
        <a class="stat" href="#/templates" style="text-decoration:none;color:inherit"><div class="n">${nf(S.templates.length)}</div><div class="l">${t('home.templates')}</div></a>
      </div>
      ${!total ? `<div class="card"><div class="empty"><div class="big">👥</div><b>${t('home.noContacts')}</b><p>${t('home.noContactsSub')}</p><a class="btn" href="#/contacts">${t('home.addContacts')}</a></div></div>` : ''}
      ${S.campaigns.length ? `<div class="card"><div class="row between"><h2 style="margin:0">${t('home.recent')}</h2><a href="#/reports">${t('home.seeAll')}</a></div><div class="list">${S.campaigns.slice(0, 4).map(campaignLi).join('')}</div></div>` : ''}`;
  },
  bind() { bindCampaignActions(); },
};

function statusChip(c) {
  const cls = { running: '', completed: '', paused: 'warn', stopped: 'grey', draft: 'grey' }[c.status] || 'grey';
  return `<span class="chip ${cls}">${c.status === 'running' ? '● ' : ''}${t('status.' + c.status)}</span>`;
}
function progressPct(c) { return c.counts.total ? Math.round(((c.counts.total - c.counts.pending) / c.counts.total) * 100) : 0; }
function campaignLi(c) {
  return `<a class="li" href="#/campaign/${c.id}" style="text-decoration:none;color:inherit"><div class="grow"><div class="t">${esc(c.name)}</div>
    <div class="s">${fmtDate(c.createdAt)} · ✓ ${nf(c.counts.sent)} · ✗ ${nf(c.counts.skipped + c.counts.failed)}</div></div>${statusChip(c)}</a>`;
}
function campaignCard(c, link) {
  const left = c.counts.pending;
  const eta = left && c.speed ? fmtDur((left / c.speed.perHour) * 3600000) : '';
  const reason = c.status === 'paused' && c.pauseReason ? `<div class="note" style="margin-top:10px">${t('pause.' + c.pauseReason)}</div>` : '';
  return `<div class="card"><div class="row between"><div><h2 style="margin:0">${esc(c.name)}</h2><div class="small muted">${t('campaign.ofTotal', { done: nf(c.counts.total - left), total: nf(c.counts.total) })}</div></div>${statusChip(c)}</div>
    <div class="bar" style="margin:14px 0"><div style="width:${progressPct(c)}%"></div></div>
    <div class="grid3" style="grid-template-columns:repeat(4,1fr)">
      <div class="stat"><div class="n" style="color:var(--brand)">${nf(c.counts.sent)}</div><div class="l">${t('campaign.sent')}</div></div>
      <div class="stat"><div class="n" style="color:var(--warn)">${nf(c.counts.skipped)}</div><div class="l">${t('campaign.skipped')}</div></div>
      <div class="stat"><div class="n" style="color:var(--bad)">${nf(c.counts.failed)}</div><div class="l">${t('campaign.failed')}</div></div>
      <div class="stat"><div class="n">${nf(left)}</div><div class="l">${t('campaign.left')}</div></div>
    </div>
    ${c.status === 'running' && c.nextAt ? `<p class="small muted" style="margin:12px 0 0">⏱ ${t('campaign.next')} <b data-countdown="${c.nextAt}"></b> · ${t('campaign.eta', { t: eta })}</p>` : ''}
    ${c.status === 'running' ? `<p class="small muted" style="margin:6px 0 0">💻 ${t('campaign.keepOpen')}</p>` : ''}
    ${reason}
    <div class="row" style="margin-top:14px">
      ${c.status === 'running' ? `<button class="btn warn" data-act="pause" data-id="${c.id}">⏸ ${t('campaign.pause')}</button>` : ''}
      ${['paused', 'draft'].includes(c.status) ? `<button class="btn" data-act="${c.status === 'draft' ? 'start' : 'resume'}" data-id="${c.id}">▶ ${t(c.status === 'draft' ? 'campaign.start' : 'campaign.resume')}</button>` : ''}
      ${['running', 'paused', 'draft'].includes(c.status) ? `<button class="btn danger" data-act="stop" data-id="${c.id}">■ ${t('campaign.stop')}</button>` : ''}
      ${link ? `<a class="btn soft" href="#/campaign/${c.id}">${t('campaign.details')}</a>` : ''}
    </div></div>`;
}
function bindCampaignActions() {
  $$('[data-act]').forEach((b) => (b.onclick = async () => {
    const { act, id } = b.dataset;
    if (act === 'stop' && !(await confirmBox(t('campaign.stopConfirm'), t('campaign.stop'), true))) return;
    b.disabled = true;
    try { await api('POST', `/api/campaigns/${id}/${act}`); } catch (e) { toast(errMsg(e), true); b.disabled = false; }
  }));
}
setInterval(() => {
  $$('[data-countdown]').forEach((el) => {
    const ms = new Date(el.dataset.countdown) - Date.now();
    const s = Math.max(0, Math.round(ms / 1000));
    el.textContent = s > 0 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : t('campaign.now');
  });
}, 1000);

// ---------------- contacts ----------------
const Contacts = {
  load: loadContacts,
  view() {
    const groups = S.groups.map((g) => `<button class="chip ${g.name === S.filter.group ? 'on' : 'grey'}" data-group="${esc(g.name)}">${esc(groupLabel(g.name))} · ${nf(g.count)}</button>`).join('');
    const rows = S.contacts.slice(0, 500).map((c) => `<div class="li"><div class="avatar">${esc(initials(c.name))}</div><div class="grow"><div class="t">${esc(c.name || fmtPhone(c.phone))}</div>
      <div class="s">${fmtPhone(c.phone)}${c.company ? ' · ' + esc(c.company) : ''}</div></div>
      ${c.optedOut ? `<span class="chip bad">${t('contacts.optedOut')}</span>` : ''}<span class="chip grey hide-m">${esc(c.group)}</span>
      <button class="iconbtn" data-del="${c.id}" title="${t('common.delete')}" aria-label="${t('common.delete')}">🗑</button></div>`).join('');
    return `<div class="row between"><div><h1>${t('contacts.title')}</h1><p class="muted" style="margin:0">${t('contacts.sub')}</p></div></div>
      <div class="card" style="margin-top:16px">
        <div class="row"><button class="btn" id="upBtn">⬆ ${t('contacts.upload')}</button><a class="btn ghost" href="/api/contacts/sample.xlsx" download>⬇ ${t('contacts.sample')}</a><button class="btn soft" id="addBtn">+ ${t('contacts.addOne')}</button></div>
        <p class="small muted" style="margin:12px 0 0">${t('contacts.sampleHint')}</p>
      </div>
      ${S.groups[0] && S.groups[0].count ? `<div class="row" style="margin-bottom:12px">${groups}</div>
      <input class="in" id="q" placeholder="🔎 ${t('contacts.search')}" value="${esc(S.filter.q)}" style="margin-bottom:12px">
      <div class="card"><div class="list" id="clist">${rows || `<div class="empty">${t('contacts.noMatch')}</div>`}</div>
      ${S.contacts.length > 500 ? `<p class="small muted">${t('contacts.showing', { n: 500, total: nf(S.contacts.length) })}</p>` : ''}</div>
      ${S.filter.group !== 'all' ? `<button class="btn danger" id="delGroup">🗑 ${t('contacts.deleteGroup', { g: esc(S.filter.group) })}</button>` : ''}`
      : `<div class="card"><div class="empty"><div class="big">📄</div><b>${t('contacts.empty')}</b><p>${t('contacts.emptySub')}</p></div></div>`}`;
  },
  bind() {
    $$('[data-group]').forEach((b) => (b.onclick = () => { S.filter.group = b.dataset.group; render(); }));
    let qt;
    const q = $('#q');
    if (q) q.oninput = () => { clearTimeout(qt); qt = setTimeout(async () => { S.filter.q = q.value; await loadContacts(); render().then(() => { const n = $('#q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }); }, 300); };
    $$('[data-del]').forEach((b) => (b.onclick = async () => { await api('DELETE', '/api/contacts/' + b.dataset.del); render(); }));
    const dg = $('#delGroup');
    if (dg) dg.onclick = async () => {
      if (!(await confirmBox(t('contacts.deleteGroupConfirm', { g: S.filter.group }), t('common.delete'), true))) return;
      await api('POST', '/api/contacts/delete', { group: S.filter.group }); S.filter.group = 'all'; render();
    };
    $('#upBtn').onclick = uploadDialog;
    $('#addBtn').onclick = addDialog;
  },
};
function groupOptions(selected) {
  const names = S.groups.filter((g) => g.name !== 'all').map((g) => g.name);
  return `<input class="in" id="grp" list="grplist" value="${esc(selected || names[0] || t('contacts.defaultGroup'))}"><datalist id="grplist">${names.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>`;
}
function uploadDialog() {
  openModal(`<h2>⬆ ${t('contacts.upload')}</h2>
    <label class="f">${t('contacts.chooseFile')}</label><input class="in" type="file" id="file" accept=".xlsx,.csv">
    <label class="f">${t('contacts.groupName')}</label>${groupOptions(S.filter.group !== 'all' ? S.filter.group : '')}
    <p class="small muted">${t('contacts.groupHint')}</p>
    <div class="wnav"><button class="btn ghost" id="cancel">${t('common.cancel')}</button><button class="btn" id="go">${t('contacts.uploadGo')}</button></div>`, () => {
    $('#cancel').onclick = closeModal;
    $('#go').onclick = async () => {
      const f = $('#file').files[0];
      if (!f) return toast(t('contacts.pickFile'), true);
      const fd = new FormData(); fd.append('file', f); fd.append('group', $('#grp').value);
      $('#go').disabled = true; $('#go').textContent = t('common.working');
      try {
        const r = await api('POST', '/api/contacts/import', fd);
        S.filter = { group: 'all', q: '' };
        openModal(`<div style="text-align:center"><div class="okbig">✓</div><h2>${t('contacts.imported')}</h2>
          <div class="row" style="justify-content:center"><span class="chip">+ ${t('contacts.added', { n: nf(r.added) })}</span>${r.updated ? `<span class="chip grey">${t('contacts.updated', { n: nf(r.updated) })}</span>` : ''}${r.invalid ? `<span class="chip warn">${t('contacts.invalid', { n: nf(r.invalid) })}</span>` : ''}</div>
          ${r.invalid ? `<p class="small muted">${t('contacts.invalidRows', { rows: r.invalidRows.map((x) => x.row).join(', ') })}</p>` : ''}
          <button class="btn block" style="margin-top:16px" id="ok">${t('common.ok')}</button></div>`, () => ($('#ok').onclick = () => { closeModal(); render(); }));
      } catch (e) { toast(errMsg(e), true); $('#go').disabled = false; $('#go').textContent = t('contacts.uploadGo'); }
    };
  });
}
function addDialog() {
  openModal(`<h2>+ ${t('contacts.addOne')}</h2>
    <label class="f">${t('contacts.name')}</label><input class="in" id="cn" autocomplete="off">
    <label class="f">${t('contacts.phone')}</label><input class="in" id="cp" inputmode="tel" placeholder="98765 43210">
    <label class="f">${t('contacts.company')}</label><input class="in" id="cc">
    <label class="f">${t('contacts.groupName')}</label>${groupOptions(S.filter.group !== 'all' ? S.filter.group : '')}
    <div class="wnav"><button class="btn ghost" id="cancel">${t('common.cancel')}</button><button class="btn" id="go">${t('common.save')}</button></div>`, () => {
    $('#cancel').onclick = closeModal;
    $('#go').onclick = async () => {
      try { await api('POST', '/api/contacts', { name: $('#cn').value, phone: $('#cp').value, company: $('#cc').value, group: $('#grp').value }); closeModal(); toast(t('contacts.saved')); render(); }
      catch (e) { toast(errMsg(e), true); }
    };
  });
}

// ---------------- message editor (used by templates + wizard) ----------------
const MEDIA_LIMITS = { files: 30, fileBytes: 200 * 1024 * 1024 };
const INLINE_MAX = 16 * 1024 * 1024;
// What the app can show: other images / videos (and every other file) appear as a file row.
const kindOf = (type) => (/^image\/(jpeg|png|webp|gif)$/.test(type) ? 'image' : /^video\/(mp4|quicktime|webm|3gpp)$/.test(type) ? 'video' : 'document');
const mediaIcon = (m) => ({ image: '🖼', video: '🎬', document: '📄' })[kindOf(m.mimetype)];
const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(n >= 10485760 ? 0 : 1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
// Upload with progress, so a 100 MB video does not look stuck.
function uploadMedia(file, onProgress) {
  return new Promise((resolve, reject) => {
    const fail = (code) => { const e = new Error(code); e.code = code; reject(e); };
    const x = new XMLHttpRequest();
    x.open('POST', '/api/media');
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onerror = () => fail('SERVER_ERROR');
    x.onload = () => {
      let data = null;
      try { data = JSON.parse(x.responseText); } catch (_) {}
      if (x.status >= 200 && x.status < 300 && data) resolve(data); else fail((data && data.error) || 'SERVER_ERROR');
    };
    const fd = new FormData(); fd.append('file', file);
    x.send(fd);
  });
}
function mediaPreview(list) {
  if (!list || !list.length) return '';
  const one = (m) => {
    if (m.mimetype.startsWith('image/')) return `<img src="/api/media/${m.id}" alt="">`;
    if (m.mimetype.startsWith('video/')) return `<video src="/api/media/${m.id}" muted playsinline controls></video>`;
    return `<div class="doc">📄 ${esc(m.filename)}</div>`;
  };
  const visual = list.filter((m) => kindOf(m.mimetype) !== 'document');
  const docs = list.filter((m) => kindOf(m.mimetype) === 'document');
  return (visual.length ? `<div class="mgrid ${visual.length === 1 ? 'one' : ''}">${visual.map(one).join('')}</div>` : '') + docs.map(one).join('');
}
// ---- tables pasted from Excel ----
// WhatsApp has no real tables, so a pasted sheet becomes aligned monospace text, or a photo.
function parseTable(raw) {
  if (!raw || !raw.includes('\t')) return null;
  const rows = raw.replace(/\r/g, '').split('\n').filter((l) => l.trim()).slice(0, 60).map((l) => l.split('\t').slice(0, 10).map((c) => c.trim()));
  if (rows.length < 2) return null;
  const cols = Math.max(...rows.map((r) => r.length));
  return rows.map((r) => Array.from({ length: cols }, (_, i) => r[i] || ''));
}
const isNum = (s) => /^[₹$€]?\s*-?[\d,]+(\.\d+)?\s*%?$/.test(s);
const cellLen = (s) => [...s].length;
// A column of numbers (prices) lines up on the right, heading included.
const numCols = (rows) => rows[0].map((_, i) => rows.slice(1).some((r) => r[i]) && rows.slice(1).every((r) => !r[i] || isNum(r[i])));
function tableText(rows) {
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => cellLen(r[i]))));
  const num = numCols(rows);
  const line = (r) => r.map((c, i) => { const pad = ' '.repeat(w[i] - cellLen(c)); return num[i] ? pad + c : c + pad; }).join('  ').replace(/\s+$/, '');
  return '```\n' + [line(rows[0]), w.map((n) => '-'.repeat(n)).join('  '), ...rows.slice(1).map(line)].join('\n') + '\n```';
}
function tableImage(rows) {
  const font = 'system-ui, "Noto Sans Devanagari", "Noto Sans Gujarati", "Nirmala UI", sans-serif';
  const num = numCols(rows), size = 30, padX = 22, rowH = 58, c = document.createElement('canvas'), g = c.getContext('2d');
  const fontOf = (head) => `${head ? '700' : '400'} ${size}px ${font}`;
  const w = rows[0].map((_, i) => Math.max(...rows.map((r, ri) => { g.font = fontOf(ri === 0); return g.measureText(r[i]).width; })) + padX * 2);
  c.width = Math.ceil(w.reduce((a, b) => a + b, 0)) + 2; c.height = rows.length * rowH + 2;
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.textBaseline = 'middle';
  rows.forEach((r, ri) => {
    const y = 1 + ri * rowH;
    g.fillStyle = ri === 0 ? '#075E54' : ri % 2 ? '#fff' : '#EEF5F2'; g.fillRect(1, y, c.width - 2, rowH);
    let x = 1;
    r.forEach((cell, i) => {
      g.font = fontOf(ri === 0); g.fillStyle = ri === 0 ? '#fff' : '#111';
      const right = num[i];
      g.textAlign = right ? 'right' : 'left';
      g.fillText(cell, right ? x + w[i] - padX : x + padX, y + rowH / 2 + 1);
      g.strokeStyle = '#C9D6D0'; g.lineWidth = 1; g.strokeRect(x + 0.5, y + 0.5, w[i], rowH);
      x += w[i];
    });
  });
  return new Promise((resolve) => c.toBlob((b) => resolve(new File([b], 'table.png', { type: 'image/png' })), 'image/png'));
}
function editorHtml(model) {
  const list = model.media || [];
  return `<div class="editor-tools">
      <button class="chip" data-ins="{name}">+ ${t('editor.name')}</button>
      <button class="chip" data-ins="{company}">+ ${t('editor.company')}</button>
      <button class="chip" data-ins="{Hi|Hello|Namaste}">🔀 ${t('editor.variation')}</button>
      <label class="chip" style="cursor:pointer">📎 ${t('editor.attach')}<input type="file" id="mediaIn" multiple hidden></label>
    </div>
    <textarea class="in" id="body" placeholder="${t('editor.placeholder')}">${esc(model.body || '')}</textarea>
    ${model.table && (model.body || '').includes(model.table.text) ? `<div class="attach">📊 <span class="grow" style="flex:1">${t('editor.tableText')}</span><button class="chip" id="tablePhoto">🖼 ${t('editor.tablePhoto')}</button></div>` : ''}
    <div id="attachRow">${list.map((m, i) => `<div class="attach">${mediaIcon(m)} <span class="grow" style="flex:1;overflow-wrap:anywhere">${esc(m.filename)}</span><span class="small muted">${fmtSize(m.size || 0)}</span><button class="iconbtn" data-rmmedia="${i}">✕</button></div>`).join('')}</div>
    <p class="small muted">${t('editor.attachLimit')} · ${t('editor.hint')}</p>
    <h3 style="margin-top:14px">👀 ${t('editor.preview', { name: esc((model.sample || {}).name ? String(model.sample.name).split(' ')[0] : 'Rahul') })}</h3>
    <div class="preview"><div class="bubble">${mediaPreview(list)}<div class="txt" id="pv"></div><div class="time">11:42 ✓✓</div></div></div>`;
}
function bindEditor(model, rerender) {
  const body = $('#body');
  const sample = model.sample || { name: 'Rahul Sharma', company: 'Sharma Traders' };
  const upd = () => {
    model.body = body.value;
    // ``` blocks show in a fixed-width font, the way WhatsApp shows them
    $('#pv').innerHTML = (renderMsg(model.body, sample) || '…').split(/```([\s\S]*?)```/).map((p, i) => (i % 2 ? `<code style="display:block;white-space:pre;overflow-x:auto;font:12px ui-monospace,Consolas,monospace">${esc(p.replace(/^\n|\n$/g, ''))}</code>` : esc(p))).join('');
  };
  body.oninput = upd; upd();
  $$('[data-ins]').forEach((b) => (b.onclick = () => {
    const s = body.selectionStart ?? body.value.length, e = body.selectionEnd ?? s;
    body.value = body.value.slice(0, s) + b.dataset.ins + body.value.slice(e);
    body.focus(); body.setSelectionRange(s + b.dataset.ins.length, s + b.dataset.ins.length); upd();
  }));
  body.onpaste = (e) => {
    const rows = parseTable(e.clipboardData && e.clipboardData.getData('text/plain'));
    if (!rows) return;
    e.preventDefault();
    const text = tableText(rows);
    const s = body.selectionStart ?? body.value.length, en = body.selectionEnd ?? s;
    const before = body.value.slice(0, s), after = body.value.slice(en);
    body.value = before + (before && !before.endsWith('\n') ? '\n' : '') + text + (after.startsWith('\n') ? '' : '\n') + after;
    model.table = { rows, text };
    upd(); rerender();
  };
  if ($('#tablePhoto')) $('#tablePhoto').onclick = async () => {
    model.media = model.media || []; model.mediaIds = model.mediaIds || [];
    if (model.media.length >= MEDIA_LIMITS.files) return toast(t('err.TOO_MANY_FILES'), true);
    try {
      toast(t('editor.uploading'));
      const m = await uploadMedia(await tableImage(model.table.rows), () => {});
      model.mediaIds.push(m.id); model.media.push(m);
      body.value = model.body = body.value.replace(model.table.text, '').replace(/\n{3,}/g, '\n\n').trim();
      model.table = null;
      $('#toast').className = '';
    } catch (e) { toast(errMsg(e), true); }
    rerender();
  };
  $('#mediaIn').onchange = async (ev) => {
    const files = [...ev.target.files]; if (!files.length) return;
    model.media = model.media || []; model.mediaIds = model.mediaIds || [];
    ev.target.value = '';
    const ok = [];
    let problem = null;
    for (const f of files) {
      if (f.size > MEDIA_LIMITS.fileBytes) { problem = 'err.FILE_TOO_BIG'; continue; }
      if (model.media.length + ok.length >= MEDIA_LIMITS.files) { problem = 'err.TOO_MANY_FILES'; continue; }
      ok.push(f);
    }
    if (!ok.length) return toast(t(problem), true);
    let bigMedia = false, failed = null;
    for (let i = 0; i < ok.length; i++) {
      const f = ok[i];
      const label = `${t('editor.uploading')} ${i + 1}/${ok.length}`;
      toast(label);
      try {
        const m = await uploadMedia(f, (p) => toast(`${label} · ${Math.round(p * 100)}%`));
        model.mediaIds.push(m.id); model.media.push(m);
        if (/^(image|video)\//.test(m.mimetype) && m.size > INLINE_MAX) bigMedia = true;
      } catch (e) { failed = e; }
    }
    $('#toast').className = '';
    if (failed) toast(errMsg(failed), true); else if (problem) toast(t(problem), true); else if (bigMedia) toast(t('editor.bigVideo'));
    rerender();
  };
  $$('[data-rmmedia]').forEach((b) => (b.onclick = () => {
    const i = Number(b.dataset.rmmedia);
    model.media.splice(i, 1); model.mediaIds.splice(i, 1); rerender();
  }));
}
async function mediaMeta(id) {
  if (!id) return null;
  if (!S.mediaCache) S.mediaCache = {};
  if (!S.mediaCache[id]) {
    try { S.mediaCache[id] = await api('GET', '/api/media/' + id + '/meta'); } catch (_) { S.mediaCache[id] = null; }
  }
  return S.mediaCache[id];
}
// Loads details for a list of ids, dropping any file that no longer exists.
async function mediaMetas(ids) {
  const list = await Promise.all((ids || []).map(mediaMeta));
  return list.filter(Boolean);
}

// ---------------- templates ----------------
const Templates = {
  load: loadTemplates,
  view() {
    return `<div class="row between"><div><h1>${t('templates.title')}</h1><p class="muted" style="margin:0">${t('templates.sub')}</p></div><button class="btn" id="newTpl">+ ${t('templates.new')}</button></div>
      <div style="margin-top:16px">${S.templates.map((x) => `<div class="card"><div class="row between"><h2 style="margin:0">${(x.mediaIds || []).length ? '📎 ' : ''}${esc(x.name)}</h2>
        <div class="row"><a class="btn sm" href="#/send" data-use="${x.id}">🚀 ${t('templates.use')}</a><button class="btn sm soft" data-edit="${x.id}">✏️ ${t('common.edit')}</button><button class="iconbtn" data-rm="${x.id}" aria-label="${t('common.delete')}">🗑</button></div></div>
        <p class="muted" style="white-space:pre-wrap;margin:10px 0 0">${esc(x.body.slice(0, 220))}${x.body.length > 220 ? '…' : ''}</p></div>`).join('') || `<div class="card empty"><div class="big">💬</div>${t('templates.empty')}</div>`}</div>`;
  },
  bind() {
    $('#newTpl').onclick = () => templateDialog(null);
    $$('[data-edit]').forEach((b) => (b.onclick = () => templateDialog(S.templates.find((x) => x.id === b.dataset.edit))));
    $$('[data-rm]').forEach((b) => (b.onclick = async () => { if (await confirmBox(t('templates.deleteConfirm'), t('common.delete'), true)) { await api('DELETE', '/api/templates/' + b.dataset.rm); render(); } }));
    $$('[data-use]').forEach((b) => (b.onclick = (e) => { e.preventDefault(); const x = S.templates.find((y) => y.id === b.dataset.use); S.wiz = null; newWizard(); Object.assign(S.wiz, { templateId: x.id, body: x.body, mediaIds: [...(x.mediaIds || [])], media: null }); go('send'); }));
  },
};
async function templateDialog(tpl) {
  const media = tpl ? await mediaMetas(tpl.mediaIds) : [];
  const model = { name: tpl ? tpl.name : '', body: tpl ? tpl.body : '', mediaIds: media.map((m) => m.id), media };
  const draw = () => {
    if ($('#tname')) model.name = $('#tname').value;
    if ($('#body')) model.body = $('#body').value;
    openModal(`<h2>${tpl ? '✏️ ' + t('common.edit') : '+ ' + t('templates.new')}</h2>
      <label class="f">${t('templates.name')}</label><input class="in" id="tname" value="${esc(model.name)}" placeholder="${t('templates.namePh')}">
      <label class="f">${t('templates.message')}</label>${editorHtml(model)}
      <div class="wnav"><button class="btn ghost" id="cancel">${t('common.cancel')}</button><button class="btn" id="save">${t('common.save')}</button></div>`, () => {
      bindEditor(model, draw);
      $('#cancel').onclick = closeModal;
      $('#save').onclick = async () => {
        model.name = $('#tname').value;
        if (!model.body.trim() && !model.mediaIds.length) return toast(t('err.EMPTY_MESSAGE'), true);
        const payload = { name: model.name, body: model.body, mediaIds: model.mediaIds };
        try { if (tpl) await api('PUT', '/api/templates/' + tpl.id, payload); else await api('POST', '/api/templates', payload); }
        catch (e) { return toast(errMsg(e), true); }
        closeModal(); toast(t('templates.saved')); render();
      };
    });
  };
  draw();
}

// ---------------- new campaign wizard ----------------
function newWizard() {
  const s = S.state.settings;
  S.wiz = { step: 1, group: 'all', templateId: null, body: '', mediaIds: [], media: [], speed: s.speed, customPerHour: s.customPerHour, typing: s.typing, name: '' };
}
const Wizard = {
  nav: 'send',
  async load() {
    if (!S.wiz) newWizard();
    await Promise.all([loadGroups(), loadTemplates()]);
    if (!S.wiz.media) { S.wiz.media = await mediaMetas(S.wiz.mediaIds); S.wiz.mediaIds = S.wiz.media.map((m) => m.id); }
    if (S.wiz.step === 2 || S.wiz.step === 4) {
      const list = await api('GET', '/api/contacts?group=' + encodeURIComponent(S.wiz.group));
      S.wiz.sample = list[0] || null;
    }
  },
  view() {
    const w = S.wiz;
    const bar = [1, 2, 3, 4].map((i) => `<div class="${i <= w.step ? 'on' : ''}"></div>`).join('');
    const titles = { 1: t('wiz.who'), 2: t('wiz.message'), 3: t('wiz.speed'), 4: t('wiz.review') };
    let body = '';
    const total = (S.groups[0] || {}).count || 0;
    if (w.step === 1) {
      body = total ? S.groups.map((g) => `<div class="opt ${w.group === g.name ? 'on' : ''}" data-g="${esc(g.name)}"><div class="e">${g.name === 'all' ? '👥' : '🏷'}</div><div class="grow"><b>${esc(groupLabel(g.name))}</b><div class="small muted">${t('wiz.people', { n: nf(g.count) })}</div></div><div class="radio"></div></div>`).join('')
        : `<div class="empty"><div class="big">👥</div>${t('home.noContacts')}<br><br><a class="btn" href="#/contacts">${t('home.addContacts')}</a></div>`;
    } else if (w.step === 2) {
      body = `${S.templates.length ? `<label class="f" style="margin-top:0">${t('wiz.startFrom')}</label><div class="row" style="margin-bottom:12px">${S.templates.map((x) => `<button class="chip ${w.templateId === x.id ? 'on' : 'grey'}" data-tpl="${x.id}">📄 ${esc(x.name)}</button>`).join('')}</div>` : ''}
        ${editorHtml(w)}
        <button class="btn sm soft" id="saveTpl" style="margin-top:12px">💾 ${t('wiz.saveTemplate')}</button>`;
    } else if (w.step === 3) {
      const opts = [['safe', '🐢', 10], ['normal', '🚶', 20], ['fast', '🏃', 30], ['custom', '⚙️', null]];
      const count = (S.groups.find((g) => g.name === w.group) || {}).count || 0;
      const ph = w.speed === 'custom' ? Math.max(1, Math.min(60, Number(w.customPerHour) || 10)) : { safe: 10, normal: 20, fast: 30 }[w.speed];
      body = opts.map(([k, e, n]) => `<div class="opt ${w.speed === k ? 'on' : ''}" data-sp="${k}"><div class="e">${e}</div><div class="grow"><b>${t('speed.' + k)}</b>${k === 'safe' ? ` <span class="chip" style="font-size:12px">${t('speed.recommended')}</span>` : ''}<div class="small muted">${n ? t('speed.perHour', { n }) : t('speed.customSub')}</div></div><div class="radio"></div></div>`).join('')
        + (w.speed === 'custom' ? `<label class="f">${t('speed.customLabel')}</label><input class="in" type="number" min="1" max="60" id="cph" value="${esc(w.customPerHour)}">` : '')
        + `<div class="row between card" style="margin-top:12px"><div><b>✍️ ${t('speed.typing')}</b><div class="small muted">${t('speed.typingSub')}</div></div><label class="switch"><input type="checkbox" id="typing" ${w.typing ? 'checked' : ''}><span></span></label></div>
        <p class="note">⏱ ${t('speed.eta', { n: nf(count), t: fmtDur((count / ph) * 3600000) })}</p>
        ${w.speed === 'fast' || (w.speed === 'custom' && ph > 30) ? `<p class="note" style="background:var(--warn-soft);color:var(--warn)">⚠️ ${t('speed.fastWarn')}</p>` : ''}`;
    } else {
      const g = S.groups.find((x) => x.name === w.group) || { count: 0 };
      const ready = S.state.wa.status === 'ready';
      body = `<label class="f" style="margin-top:0">${t('wiz.campaignName')}</label><input class="in" id="cname" value="${esc(w.name)}" placeholder="${t('wiz.campaignNamePh')}">
        <div class="list" style="margin-top:14px">
          <div class="li"><span>👥</span><div class="grow"><b>${esc(groupLabel(w.group))}</b><div class="s">${t('wiz.people', { n: nf(g.count) })}</div></div><button class="chip grey" data-step="1">${t('common.edit')}</button></div>
          <div class="li"><span>💬</span><div class="grow"><div class="s" style="white-space:pre-wrap;color:var(--ink)">${esc(renderMsg(w.body, w.sample || { name: 'Rahul' }).slice(0, 160))}</div>${w.media.length ? `<div class="s">📎 ${w.media.map((m) => esc(m.filename)).join(', ')}</div>` : ''}</div><button class="chip grey" data-step="2">${t('common.edit')}</button></div>
          <div class="li"><span>🐢</span><div class="grow"><b>${t('speed.' + w.speed)}</b><div class="s">${w.typing ? t('speed.typing') : ''}</div></div><button class="chip grey" data-step="3">${t('common.edit')}</button></div>
        </div>
        <p class="note" style="margin-top:14px">💻 ${t('wiz.keepOn')}</p>
        ${ready ? '' : `<p class="note" style="background:var(--warn-soft);color:var(--warn)">🟠 ${t('wiz.notConnected')} <a href="#/connect">${t('home.connectNow')}</a></p>`}`;
    }
    const canNext = w.step === 1 ? total > 0 : w.step === 2 ? (w.body.trim() || w.mediaIds.length) : true;
    return `<h1>🚀 ${t('home.newCampaign')}</h1><p class="muted" style="margin:0">${t('wiz.stepOf', { n: w.step })} · ${titles[w.step]}</p>
      <div class="wsteps">${bar}</div>
      <div class="card">${body}</div>
      <div class="wnav">${w.step > 1 ? `<button class="btn ghost" id="back">← ${t('common.back')}</button>` : ''}
        ${w.step < 4 ? `<button class="btn" id="next" ${canNext ? '' : 'disabled'}>${t('common.next')} →</button>` : `<button class="btn big" id="launch" ${S.state.wa.status === 'ready' ? '' : 'disabled'}>▶ ${t('wiz.sendNow')}</button>`}</div>`;
  },
  bind() {
    const w = S.wiz;
    const keep = () => { if ($('#cname')) w.name = $('#cname').value; if ($('#cph')) w.customPerHour = $('#cph').value; if ($('#typing')) w.typing = $('#typing').checked; if ($('#body')) w.body = $('#body').value; };
    $$('[data-g]').forEach((el) => (el.onclick = () => { w.group = el.dataset.g; render(); }));
    $$('[data-sp]').forEach((el) => (el.onclick = () => { keep(); w.speed = el.dataset.sp; render(); }));
    $$('[data-step]').forEach((el) => (el.onclick = () => { keep(); w.step = Number(el.dataset.step); render(); }));
    $$('[data-tpl]').forEach((el) => (el.onclick = () => {
      // Update synchronously so nothing typed afterwards can be overwritten by a late render.
      const x = S.templates.find((y) => y.id === el.dataset.tpl);
      Object.assign(w, { templateId: x.id, body: x.body, mediaIds: [...(x.mediaIds || [])], media: null });
      render(); // Wizard.load fetches media details when media is null
    }));
    if (w.step === 2) {
      bindEditor(w, () => render());
      $('#body').addEventListener('input', () => { const n = $('#next'); if (n) n.disabled = !(w.body.trim() || w.mediaIds.length); });
      $('#saveTpl').onclick = async () => {
        if (!w.body.trim()) return toast(t('err.EMPTY_MESSAGE'), true);
        const x = await api('POST', '/api/templates', { name: (w.body.split('\n')[0] || '').slice(0, 30), body: w.body, mediaIds: w.mediaIds });
        w.templateId = x.id; toast(t('templates.saved')); render();
      };
    }
    const cph = $('#cph'); if (cph) cph.onchange = () => { keep(); render(); };
    const b = $('#back'); if (b) b.onclick = () => { keep(); w.step--; render(); };
    const n = $('#next'); if (n) n.onclick = () => { keep(); w.step++; render(); };
    const l = $('#launch');
    if (l) l.onclick = async () => {
      keep(); l.disabled = true;
      try {
        const c = await api('POST', '/api/campaigns', { name: w.name, group: w.group, body: w.body, mediaIds: w.mediaIds, speed: w.speed, customPerHour: Number(w.customPerHour), typing: w.typing, start: true });
        S.wiz = null; toast(t('wiz.started')); go('campaign/' + c.id);
      } catch (e) { toast(errMsg(e), true); l.disabled = false; }
    };
  },
};

// ---------------- reports & campaign detail ----------------
const Reports = {
  load: loadCampaigns,
  keepScroll: true,
  view() {
    return `<h1>${t('reports.title')}</h1><p class="muted" style="margin:0 0 16px">${t('reports.sub')}</p>
      ${S.campaigns.length ? `<div class="card"><div class="list">${S.campaigns.map((c) => `<a class="li" href="#/campaign/${c.id}" style="text-decoration:none;color:inherit"><div class="grow"><div class="t">${esc(c.name)}</div>
        <div class="s">${fmtDate(c.createdAt)} · ${t('wiz.people', { n: nf(c.counts.total) })}</div><div class="bar" style="height:8px;margin-top:8px"><div style="width:${progressPct(c)}%"></div></div></div>
        <div style="text-align:right"><div class="small"><span class="st-sent">✓ ${nf(c.counts.sent)}</span> · <span class="st-skipped">${nf(c.counts.skipped)}</span> · <span class="st-failed">${nf(c.counts.failed)}</span></div><div style="margin-top:6px">${statusChip(c)}</div></div></a>`).join('')}</div></div>`
      : `<div class="card empty"><div class="big">📊</div>${t('reports.empty')}<br><br><a class="btn" href="#/send">🚀 ${t('home.newCampaign')}</a></div>`}`;
  },
};
const Campaign = {
  nav: 'reports',
  keepScroll: true,
  async load(id) { if (!S.detail || S.detail.id !== id || !S.detailLoaded) { S.detail = await api('GET', '/api/campaigns/' + id); S.detailLoaded = true; S.itemTab = 'all'; } },
  view() {
    const c = S.detail;
    const tabs = ['all', 'sent', 'skipped', 'failed', 'pending'];
    const items = c.items.filter((i) => S.itemTab === 'all' || i.status === S.itemTab);
    return `<a href="#/reports" class="small">← ${t('nav.reports')}</a>
      <div style="margin-top:10px">${campaignCard(c, false)}</div>
      <div class="card"><div class="row between"><h2 style="margin:0">${t('campaign.messages')}</h2><div class="row"><a class="btn sm ghost" href="/api/campaigns/${c.id}/report.xlsx">⬇ ${t('campaign.export')}</a>${c.status !== 'running' ? `<button class="btn sm danger" id="delC">🗑</button>` : ''}</div></div>
        <div class="row" style="margin:14px 0">${tabs.map((k) => `<button class="chip ${S.itemTab === k ? 'on' : 'grey'}" data-tab="${k}">${t('tab.' + k)}${k !== 'all' ? ' · ' + nf(c.counts[k]) : ''}</button>`).join('')}</div>
        <table class="t"><thead><tr><th>${t('contacts.name')}</th><th class="hide-m">${t('contacts.phone')}</th><th>${t('campaign.status')}</th><th class="hide-m">${t('campaign.time')}</th></tr></thead><tbody>
        ${items.slice(0, 400).map((i) => `<tr><td><b>${esc(i.name || '—')}</b></td><td class="hide-m">${fmtPhone(i.phone)}</td>
          <td><span class="st-${i.status}">${i.status === 'sent' ? '✓ ' : i.status === 'pending' ? '' : '✗ '}${t('item.' + i.status)}</span>${i.error ? `<div class="small muted">${esc(t('reason.' + i.error) === 'reason.' + i.error ? i.error : t('reason.' + i.error))}</div>` : ''}</td>
          <td class="hide-m small muted">${i.at ? fmtDate(i.at) : ''}</td></tr>`).join('') || `<tr><td colspan="4" class="empty">—</td></tr>`}
        </tbody></table></div>`;
  },
  bind() {
    bindCampaignActions();
    $$('[data-tab]').forEach((b) => (b.onclick = () => { S.itemTab = b.dataset.tab; render(); }));
    const d = $('#delC');
    if (d) d.onclick = async () => { if (await confirmBox(t('campaign.deleteConfirm'), t('common.delete'), true)) { await api('DELETE', '/api/campaigns/' + S.detail.id); S.detail = null; go('reports'); } };
  },
};
window.addEventListener('hashchange', () => { if (!location.hash.startsWith('#/campaign/')) S.detailLoaded = false; });

// ---------------- settings ----------------
const Settings = {
  async load() {
    await refreshState();
    S.optouts = await api('GET', '/api/optouts');
    S.phone = S.state.isLocal ? await api('GET', '/api/phone-access') : null;
  },
  view() {
    const s = S.state.settings, st = S.state.wa, local = S.state.isLocal;
    const langs = Object.entries(LANG_INFO).map(([k, [n, en]]) => `<option value="${k}" ${k === S.lang ? 'selected' : ''}>${n} — ${en}</option>`).join('');
    const speeds = ['safe', 'normal', 'fast'].map((k) => `<option value="${k}" ${s.speed === k ? 'selected' : ''}>${t('speed.' + k)}</option>`).join('');
    return `<h1>${t('settings.title')}</h1>
      <div class="card" style="margin-top:16px"><h2>🌐 ${t('settings.language')}</h2><select class="in" id="lang">${langs}</select></div>
      <div class="card"><h2>📱 ${t('settings.whatsapp')}</h2>
        <p>${st.status === 'ready' ? `🟢 ${t('conn.connected')} · <b>${fmtPhone(st.me && st.me.number)}</b>` : `🟠 ${t('conn.notConnected')}`}</p>
        <div class="row"><a class="btn soft" href="#/connect">${st.status === 'ready' ? t('settings.viewConnection') : t('home.connectNow')}</a>${local && st.status === 'ready' ? `<button class="btn danger" id="logout">${t('settings.logout')}</button>` : ''}</div></div>
      <div class="card"><h2>🐢 ${t('settings.sending')}</h2>
        <label class="f">${t('settings.defaultSpeed')}</label><select class="in" id="speed">${speeds}</select>
        <div class="row between" style="margin-top:14px"><div><b>${t('speed.typing')}</b><div class="small muted">${t('speed.typingSub')}</div></div><label class="switch"><input type="checkbox" id="typing" ${s.typing ? 'checked' : ''}><span></span></label></div>
        <label class="f">${t('settings.countryCode')}</label><input class="in" id="cc" value="+${esc(s.countryCode)}" inputmode="tel" style="max-width:160px"><p class="small muted">${t('settings.countryCodeHint')}</p></div>
      ${local ? `<div class="card"><h2>📲 ${t('settings.phoneTitle')}</h2><p class="muted">${t('settings.phoneSub')}</p>
        ${S.phone && S.phone.qr ? `<div class="qrbox" style="width:220px;height:220px"><img src="${S.phone.qr}" alt="QR"></div><p class="small muted" style="text-align:center;word-break:break-all">${esc(S.phone.url.replace(/\?k=.*/, ''))}</p>` : `<p class="note">${t('settings.noWifi')}</p>`}
        <p class="small muted">${t('settings.phoneNote')}</p><button class="btn sm ghost" id="resetKey">🔒 ${t('settings.resetKey')}</button></div>` : ''}
      <div class="card"><h2>🚫 ${t('settings.optouts')}</h2><p class="small muted">${t('settings.optoutsSub')}</p>
        <div class="list">${(S.optouts || []).map((o) => `<div class="li"><div class="grow">${fmtPhone(o.phone)}<div class="s">${fmtDate(o.at)}</div></div><button class="btn sm ghost" data-unopt="${o.phone}">${t('settings.allowAgain')}</button></div>`).join('') || `<p class="muted">${t('settings.noOptouts')}</p>`}</div></div>
      ${local ? `<div class="card"><h2>🎬 ${t('settings.video')}</h2><p class="small muted">${t('settings.videoSub')}</p><input class="in" id="chrome" value="${esc(s.chromePath)}" placeholder="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"></div>` : ''}
      <p class="small muted" style="text-align:center">WA Broadcast v${esc(S.state.version)} · ${t('settings.privacy')}</p>`;
  },
  bind() {
    const save = async (patch) => { try { S.state.settings = { ...S.state.settings, ...(await api('PUT', '/api/settings', patch)) }; toast(t('common.saved')); } catch (e) { toast(errMsg(e), true); } };
    $('#lang').onchange = async (e) => { await save({ language: e.target.value }); await loadLang(e.target.value); render(); };
    $('#speed').onchange = (e) => save({ speed: e.target.value });
    $('#typing').onchange = (e) => save({ typing: e.target.checked });
    $('#cc').onchange = (e) => save({ countryCode: e.target.value });
    const ch = $('#chrome'); if (ch) ch.onchange = (e) => save({ chromePath: e.target.value.trim() });
    const lo = $('#logout'); if (lo) lo.onclick = async () => { if (await confirmBox(t('settings.logoutConfirm'), t('settings.logout'), true)) { await api('POST', '/api/wa/logout'); go('connect'); } };
    const rk = $('#resetKey'); if (rk) rk.onclick = async () => { if (await confirmBox(t('settings.resetConfirm'), t('settings.resetKey'))) { await api('POST', '/api/phone-access/reset'); render(); } };
    $$('[data-unopt]').forEach((b) => (b.onclick = async () => { await api('DELETE', '/api/optouts/' + b.dataset.unopt); render(); }));
  },
};

// ---------------- boot ----------------
(async function boot() {
  try {
    await refreshState();
    const guess = (navigator.language || 'en').slice(0, 2);
    await loadLang(S.state.settings.language || (LANG_INFO[guess] ? guess : 'en'));
    startEvents();
    render();
  } catch (e) {
    $('#app').innerHTML = `<div class="boot">⚠️ Could not reach WA Broadcast. Is the app running on your PC?</div>`;
  }
})();
