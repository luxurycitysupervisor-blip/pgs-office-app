(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeUrl = u => /^https?:\/\//i.test(String(u || '')) ? u : '';
  const state = { bids: [], companies: [], subs: [], tasks: [], runs: [],
    taskFilter: { show: 'open', cat: '' }, meta: { bidStatuses: [], companyStatuses: [], subStatuses: [] }, view: 'overview',
    subFilter: { q: '', status: 'pipeline', trade: '', flag: '' },
    bidFilter: { q: '', status: 'active', fit: '', kind: '', hidePast: true }, coFilter: { q: '', region: '', status: '', priority: '' } };

  const todayNY = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
  const daysUntil = d => { if (!d) return null; const a = new Date(todayNY() + 'T00:00:00'), b = new Date(d + 'T00:00:00'); return Math.round((b - a) / 864e5); };
  const fmtDate = d => { if (!d) return ''; const x = new Date(d + 'T00:00:00'); return isNaN(x) ? d : x.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); };
  const money = s => { const m = String(s || '').replace(/,/g, '').match(/\$?\s*([\d.]+)\s*(m|million|k)?/i); if (!m) return 0; let v = parseFloat(m[1]); if (/m/i.test(m[2] || '')) v *= 1e6; else if (/k/i.test(m[2] || '')) v *= 1e3; return v; };
  const fmtMoney = v => '$' + Math.round(v).toLocaleString('en-US');
  const ACTIVE_BID = ['New', 'Reviewing', 'Bidding'];
  const CLOSED_BID = ['Won', 'Lost', 'Pass'];

  async function api(path, opts = {}) {
    const r = await fetch(path, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
    if (r.status === 401 && path !== '/api/login') { showLogin(); throw new Error('Please log in.'); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Something went wrong.');
    return data;
  }
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), 2400); }

  function showLogin() { $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); }
  async function boot() {
    try { await api('/api/me'); } catch { return showLogin(); }
    $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
    await loadAll(); render();
  }
  async function loadAll() {
    const [bids, companies, subs, tasks, runs, meta] = await Promise.all([api('/api/bids'), api('/api/companies'), api('/api/subs'), api('/api/tasks'), api('/api/runs'), api('/api/meta')]);
    Object.assign(state, { bids, companies, subs, tasks, runs, meta });
  }

  $('#loginForm').addEventListener('submit', async e => {
    e.preventDefault(); $('#loginErr').textContent = '';
    const f = new FormData(e.target);
    try { await api('/api/login', { method: 'POST', body: { email: f.get('email'), password: f.get('password') } }); e.target.password.value = ''; boot(); }
    catch (err) { $('#loginErr').textContent = err.message; }
  });
  $('#logout').addEventListener('click', async () => { await api('/api/logout', { method: 'POST' }).catch(() => {}); showLogin(); });
  document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => { state.view = b.dataset.view; render(); }));
  $('#drawerClose').addEventListener('click', closeDrawer);
  $('#drawer').addEventListener('click', e => { if (e.target.id === 'drawer') closeDrawer(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });
  function closeDrawer() { $('#drawer').classList.add('hidden'); }
  function openDrawer(title, html) { $('#drawerTitle').textContent = title; $('#drawerBody').innerHTML = html; $('#drawer').classList.remove('hidden'); }

  function render() {
    document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.view === state.view));
    const tb = document.querySelector('[data-view=todo] .badge'); if (tb) { const n = openTasks().length; tb.textContent = n; tb.hidden = !n; }
    ({ overview: renderOverview, todo: renderTodo, bidsEmail: () => renderBids('Email'), bidsOnline: () => renderBids('Online'), companies: renderCompanies, subs: renderSubs, runs: renderRuns, settings: renderSettings })[state.view]();
  }

  const fitPill = f => f ? `<span class="pill ${esc(String(f).toLowerCase())}">${esc(f)}</span>` : '';
  function duePill(b) {
    const d = daysUntil(b.due_date);
    if (d === null) return '<span class="m">No date</span>';
    if (d < 0) return `<span class="pill past">${esc(fmtDate(b.due_date))}</span>`;
    return d <= 7 ? `<span class="pill soon">${esc(fmtDate(b.due_date))} · ${d === 0 ? 'today' : d + 'd'}</span>` : `<span class="num">${esc(fmtDate(b.due_date))}</span>`;
  }

  // ---------- Overview
  function renderOverview() {
    const open = state.bids.filter(b => ACTIVE_BID.includes(b.status) && !(daysUntil(b.due_date) < 0));
    const dueSoon = open.filter(b => { const d = daysUntil(b.due_date); return d !== null && d >= 0 && d <= 14; }).sort((a, b) => a.due_date.localeCompare(b.due_date));
    const submitted = state.bids.filter(b => b.status === 'Submitted');
    const subVal = submitted.reduce((s, b) => s + money(b.est_value), 0);
    const toContact = state.companies.filter(c => ['New', 'To contact'].includes(c.status));
    const followUps = state.companies.filter(c => c.next_follow_up && daysUntil(c.next_follow_up) <= 0 && !['Approved vendor', 'Not interested'].includes(c.status));
    const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
    const newBids = state.bids.filter(b => b.status === 'New' && b.found_date >= weekAgo && !(daysUntil(b.due_date) < 0));
    const lastRun = state.runs[0];
    const subReview = state.subs.filter(x => ['New application', 'Reviewing', 'Docs requested'].includes(x.status));
    const subAlerts = state.subs.filter(x => subIssues(x).length && !['Not approved', 'Prospect', 'Invited'].includes(x.status));
    $('#main').innerHTML = `
      <h2 class="page">Overview</h2>
      <p class="sub">${lastRun ? `Last update: ${esc(lastRun.kind)}, ${esc(new Date(lastRun.ran_at.replace(' ', 'T') + 'Z').toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' }))}` : 'No searches run yet.'}</p>
      <div class="kpis">
        <div class="kpi"><div class="label">Email invites open</div><div class="value">${open.filter(b => b.origin === 'Email').length}</div><div class="hint">Sent to PGS directly</div></div>
        <div class="kpi"><div class="label">Found online to review</div><div class="value">${open.filter(b => b.origin === 'Online').length}</div><div class="hint">From bid sites</div></div>
        <div class="kpi"><div class="label">Due in next 14 days</div><div class="value">${dueSoon.length}</div><div class="hint">Not yet submitted</div></div>
        <div class="kpi"><div class="label">Submitted, waiting</div><div class="value">${submitted.length}</div><div class="hint">${fmtMoney(subVal)} in proposals</div></div>
        <div class="kpi"><div class="label">Managers to contact</div><div class="value">${toContact.length}</div><div class="hint">${followUps.length} follow-ups due</div></div>
        <div class="kpi"><div class="label">Sub applications</div><div class="value">${subReview.length}</div><div class="hint">To review or waiting on documents</div></div>
      </div>
      <div class="card todo-card"><h3>To-do <a href="#" id="goTodo" class="m" style="float:right;font-weight:400">See all ${openTasks().length}</a></h3>
        <div class="tasks">${openTasks().slice(0, 6).map(t => taskRow(t, true)).join('') || '<div class="empty">All caught up.</div>'}</div></div>
      <div class="grid2">
        <div class="card"><h3>Bids due soon</h3><div class="list">${dueSoon.map(b => `
          <div class="item" data-bid="${b.id}"><div><div class="t">${esc(b.title)}</div><div class="m">${b.origin === 'Email' ? 'Email invite' : 'Found online'} · ${esc(b.agency)} · ${esc(b.status)}</div></div><div>${duePill(b)}</div></div>`).join('') || '<div class="empty">Nothing due in the next 14 days.</div>'}</div></div>
        <div class="card"><h3>New this week</h3><div class="list">${newBids.slice(0, 8).map(b => `
          <div class="item" data-bid="${b.id}"><div><div class="t">${esc(b.title)}</div><div class="m">${esc(b.agency)} · ${esc(b.location)}</div></div><div>${fitPill(b.fit)}</div></div>`).join('') || '<div class="empty">No new bids this week.</div>'}</div></div>
        <div class="card"><h3>Waiting on customers</h3><div class="list">${submitted.map(b => `
          <div class="item" data-bid="${b.id}"><div><div class="t">${esc(b.title)}</div><div class="m">${esc(b.agency)}</div></div><div class="num">${esc(b.est_value)}</div></div>`).join('') || '<div class="empty">No proposals waiting.</div>'}</div></div>
        <div class="card"><h3>Management follow-ups</h3><div class="list">${(followUps.length ? followUps : toContact.filter(c => c.priority === 'High').slice(0, 6)).map(c => `
          <div class="item" data-co="${c.id}"><div><div class="t">${esc(c.name)}</div><div class="m">${esc(c.region)} · ${esc(c.portfolio)}</div></div><div class="m">${c.next_follow_up ? esc(fmtDate(c.next_follow_up)) : esc(c.status)}</div></div>`).join('') || '<div class="empty">No follow-ups due.</div>'}</div>
          ${followUps.length ? '' : '<p class="m" style="margin:8px 0 0">No follow-ups due yet. Showing high-priority firms to contact first.</p>'}</div>
        <div class="card"><h3>Subcontractors needing action</h3><div class="list">${subAlerts.map(x => `
          <div class="item" data-sub="${x.id}"><div><div class="t">${esc(x.company)}</div><div class="m">${esc(x.status)} · ${esc(subIssues(x).join(', '))}</div></div><div><span class="pill soon">${subIssues(x).length} open</span></div></div>`).join('') || '<div class="empty">Every active subcontractor has its paperwork in order.</div>'}</div></div>
      </div>`;
    $('#main').querySelectorAll('[data-bid]').forEach(el => el.addEventListener('click', () => openBid(+el.dataset.bid)));
    $('#main').querySelectorAll('[data-co]').forEach(el => el.addEventListener('click', () => openCompany(+el.dataset.co)));
    $('#main').querySelectorAll('[data-sub]').forEach(el => el.addEventListener('click', () => openSub(+el.dataset.sub)));
    $('#goTodo').addEventListener('click', e => { e.preventDefault(); state.view = 'todo'; render(); });
    wireTasks($('.todo-card'));
  }

  // ---------- Bids
  function filteredBids(origin) {
    const f = state.bidFilter, q = f.q.toLowerCase();
    return state.bids.filter(b => {
      if (origin && b.origin !== origin) return false;
      if (f.status === 'active' && CLOSED_BID.includes(b.status)) return false;
      if (f.status && f.status !== 'active' && f.status !== 'all' && b.status !== f.status) return false;
      if (f.fit && b.fit !== f.fit) return false;
      if (f.kind && b.kind !== f.kind) return false;
      if (f.hidePast && daysUntil(b.due_date) < 0 && ACTIVE_BID.includes(b.status)) return false;
      if (q && !`${b.title} ${b.agency} ${b.location} ${b.trades} ${b.notes} ${b.solicitation_id}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }
  function renderBids(origin) {
    const f = state.bidFilter;
    const mine = state.bids.filter(b => b.origin === origin);
    const kinds = [...new Set(mine.map(b => b.kind).filter(Boolean))];
    if (f.kind && !kinds.includes(f.kind)) f.kind = '';
    const isEmail = origin === 'Email';
    $('#main').innerHTML = `
      <h2 class="page">${isEmail ? 'Email invites' : 'Bids found online'}</h2>
      <p class="sub">${isEmail ? 'Bid invitations that came straight to PGS by email from GCs and customers. The morning check adds new ones from the inbox.' : 'Public bids, GC subcontractor requests and prequalifications the daily search finds on bid sites. Check each listing on the official site before bidding.'}</p>
      <div class="toolbar">
        <input type="search" id="bq" placeholder="Search title, agency, location" value="${esc(f.q)}" aria-label="Search bids">
        <select id="bstatus" aria-label="Status">
          <option value="active">Active (hide won/lost/pass)</option><option value="all">All statuses</option>
          ${state.meta.bidStatuses.map(s => `<option>${esc(s)}</option>`).join('')}
        </select>
        <select id="bfit" aria-label="Fit"><option value="">Any fit</option><option>High</option><option>Medium</option><option>Low</option></select>
        <select id="bkind" aria-label="Type"><option value="">Any type</option>${kinds.map(k => `<option>${esc(k)}</option>`).join('')}</select>
        <label class="m" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="bpast" style="width:auto" ${f.hidePast ? 'checked' : ''}> Hide past due</label>
        <span class="spacer"></span><span class="count" id="bcount"></span>
        <a class="btn small" href="/api/export/bids.csv">Export CSV</a>
        <button class="btn primary small" id="addBid">Add bid</button>
      </div>
      <div class="table-wrap"><table><thead><tr><th>Due</th><th>Opportunity</th><th>Location</th><th>Value</th><th>Fit</th><th>Status</th></tr></thead><tbody id="btbody"></tbody></table></div>`;
    $('#bstatus').value = f.status; $('#bfit').value = f.fit; $('#bkind').value = f.kind;
    const draw = () => {
      const rows = filteredBids(origin);
      $('#bcount').textContent = `${rows.length} of ${mine.length}`;
      $('#btbody').innerHTML = rows.map(b => `
        <tr data-id="${b.id}">
          <td>${duePill(b)}${b.due_time ? `<div class="m">${esc(b.due_time)}</div>` : ''}</td>
          <td><div class="t">${esc(b.title)}</div><div class="m">${esc(b.agency)}${b.kind ? ' · ' + esc(b.kind) : ''}${b.prevailing_wage === 'yes' ? ' · <span class="pill pw">Prevailing wage</span>' : ''}</div></td>
          <td class="m">${esc(b.location)}</td>
          <td class="num">${esc(b.est_value) || '<span class="m">—</span>'}</td>
          <td>${fitPill(b.fit)}</td>
          <td><select data-status="${b.id}" aria-label="Status">${state.meta.bidStatuses.map(s => `<option ${s === b.status ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></td>
        </tr>`).join('') || `<tr><td colspan="6" class="empty">No bids match these filters.</td></tr>`;
      $('#btbody').querySelectorAll('tr[data-id]').forEach(tr => tr.addEventListener('click', e => { if (e.target.tagName !== 'SELECT') openBid(+tr.dataset.id); }));
      $('#btbody').querySelectorAll('select[data-status]').forEach(s => s.addEventListener('change', async () => {
        await saveBid(+s.dataset.status, { status: s.value }); toast('Status saved'); }));
    };
    $('#bq').addEventListener('input', e => { f.q = e.target.value; draw(); });
    $('#bstatus').addEventListener('change', e => { f.status = e.target.value; draw(); });
    $('#bfit').addEventListener('change', e => { f.fit = e.target.value; draw(); });
    $('#bkind').addEventListener('change', e => { f.kind = e.target.value; draw(); });
    $('#bpast').addEventListener('change', e => { f.hidePast = e.target.checked; draw(); });
    $('#addBid').addEventListener('click', () => openBid(null, origin));
    draw();
  }
  async function saveBid(id, patch) {
    const updated = await api(`/api/bids/${id}`, { method: 'PATCH', body: patch });
    const i = state.bids.findIndex(b => b.id === id); if (i >= 0) state.bids[i] = updated;
    state.tasks = await api('/api/tasks');
  }
  function openBid(id, origin = 'Email') {
    const b = id ? state.bids.find(x => x.id === id) : { status: 'New', fit: 'Medium', kind: origin === 'Email' ? 'GC invite' : 'Public bid', origin };
    const field = (k, label, type = 'text', full = false) => `<label class="${full ? 'full' : ''}">${label}${type === 'textarea' ? `<textarea name="${k}">${esc(b[k])}</textarea>` : `<input type="${type}" name="${k}" value="${esc(b[k])}">`}</label>`;
    const sel = (k, label, opts) => `<label>${label}<select name="${k}">${opts.map(o => `<option ${o === b[k] ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
    const link = safeUrl(b.url);
    openDrawer(id ? b.title : 'Add a bid', `
      ${id ? `<dl class="facts">
        <dt>Agency / GC</dt><dd>${esc(b.agency)}</dd>
        <dt>Due</dt><dd>${esc(fmtDate(b.due_date)) || '—'} ${esc(b.due_time)}</dd>
        <dt>Scope</dt><dd>${esc(b.summary)}</dd>
        <dt>Trades</dt><dd>${esc(b.trades) || '—'}</dd>
        <dt>Set-aside</dt><dd>${esc(b.set_aside) || '—'}</dd>
        <dt>Prevailing wage</dt><dd>${esc(b.prevailing_wage) || 'unknown'}</dd>
        <dt>Found</dt><dd>${esc(fmtDate(b.found_date))} · ${esc(b.source)}</dd>
        <dt>Source</dt><dd>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">Open listing</a>` : '—'}</dd>
      </dl>` : ''}
      <form class="form" id="bidForm">
        ${field('title', 'Title', 'text', true)}
        ${field('agency', 'Agency or GC')}${field('solicitation_id', 'Solicitation #')}
        ${field('location', 'Location')}${field('trades', 'Trades')}
        ${field('due_date', 'Due date', 'date')}${field('due_time', 'Due time')}
        ${field('est_value', 'Value')}${sel('fit', 'Fit', ['High', 'Medium', 'Low'])}
        ${sel('status', 'Status', state.meta.bidStatuses)}${sel('kind', 'Type', ['Public bid', 'GC sub request', 'GC invite', 'Prequalification'])}
        ${sel('prevailing_wage', 'Prevailing wage', ['unknown', 'yes', 'no'])}${field('url', 'Listing link', 'url')}
        <label>Came in by<select name="origin"><option value="Email" ${b.origin === 'Email' ? 'selected' : ''}>Email invite</option><option value="Online" ${b.origin === 'Online' ? 'selected' : ''}>Found online</option></select></label>
        ${id ? '' : field('summary', 'Scope', 'textarea', true)}
        ${field('notes', 'Office notes', 'textarea', true)}
        <div class="actions"><button type="button" class="btn ghost" id="bidCancel">Cancel</button><button class="btn primary">Save</button></div>
      </form>`);
    $('#bidCancel').addEventListener('click', closeDrawer);
    $('#bidForm').addEventListener('submit', async e => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target));
      try {
        if (id) await saveBid(id, body); else { const r = await api('/api/bids', { method: 'POST', body }); if (r.result !== 'added') toast('That bid is already on the list'); state.bids = await api('/api/bids'); state.tasks = await api('/api/tasks'); }
        closeDrawer(); toast('Saved'); render();
      } catch (err) { toast(err.message); }
    });
  }

  // ---------- Companies
  function filteredCos() {
    const f = state.coFilter, q = f.q.toLowerCase();
    return state.companies.filter(c => (!f.region || c.region === f.region) && (!f.status || c.status === f.status) && (!f.priority || c.priority === f.priority)
      && (!q || `${c.name} ${c.portfolio} ${c.contact_name} ${c.notes} ${c.building_types}`.toLowerCase().includes(q)));
  }
  function renderCompanies() {
    const f = state.coFilter;
    $('#main').innerHTML = `
      <h2 class="page">Management companies</h2>
      <p class="sub">Property managers in NYC and Westchester to approach for maintenance, turnover and repair work. Track every contact here.</p>
      <div class="toolbar">
        <input type="search" id="cq" placeholder="Search name, contact, notes" value="${esc(f.q)}" aria-label="Search companies">
        <select id="cregion" aria-label="Region"><option value="">All regions</option><option>NYC</option><option>Westchester</option></select>
        <select id="cstatus" aria-label="Status"><option value="">All statuses</option>${state.meta.companyStatuses.map(s => `<option>${esc(s)}</option>`).join('')}</select>
        <select id="cprio" aria-label="Priority"><option value="">Any priority</option><option>High</option><option>Medium</option><option>Low</option></select>
        <span class="spacer"></span><span class="count" id="ccount"></span>
        <a class="btn small" href="/api/export/companies.csv">Export CSV</a>
        <button class="btn primary small" id="addCo">Add company</button>
      </div>
      <div class="table-wrap"><table class="cos"><thead><tr><th>Company</th><th>Region</th><th>Phone</th><th>Email / vendor page</th><th>Priority</th><th>Status</th><th>Follow up</th></tr></thead><tbody id="ctbody"></tbody></table></div>`;
    $('#cregion').value = f.region; $('#cstatus').value = f.status; $('#cprio').value = f.priority;
    const draw = () => {
      const rows = filteredCos();
      $('#ccount').textContent = `${rows.length} of ${state.companies.length}`;
      $('#ctbody').innerHTML = rows.map(c => {
        const vp = safeUrl(c.vendor_page);
        return `<tr data-id="${c.id}">
          <td><div class="t">${esc(c.name)}</div><div class="m">${esc(c.portfolio)}</div></td>
          <td class="m">${esc(c.region)}</td>
          <td class="num">${esc(c.phone)}</td>
          <td class="m">${esc(c.email)}${c.email && vp ? '<br>' : ''}${vp ? `<a href="${esc(vp)}" target="_blank" rel="noopener">Vendor page</a>` : ''}${!c.email && !vp ? '—' : ''}</td>
          <td>${fitPill(c.priority)}</td>
          <td><select data-status="${c.id}" aria-label="Status">${state.meta.companyStatuses.map(s => `<option ${s === c.status ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></td>
          <td class="num">${c.next_follow_up ? esc(fmtDate(c.next_follow_up)) : '<span class="m">—</span>'}</td></tr>`;
      }).join('') || `<tr><td colspan="7" class="empty">No companies match these filters.</td></tr>`;
      $('#ctbody').querySelectorAll('tr[data-id]').forEach(tr => tr.addEventListener('click', e => { if (!['SELECT', 'A'].includes(e.target.tagName)) openCompany(+tr.dataset.id); }));
      $('#ctbody').querySelectorAll('select[data-status]').forEach(s => s.addEventListener('change', async () => {
        const patch = { status: s.value }; if (s.value === 'Contacted') patch.last_contacted = todayNY();
        await saveCo(+s.dataset.status, patch); toast('Status saved'); }));
    };
    $('#cq').addEventListener('input', e => { f.q = e.target.value; draw(); });
    $('#cregion').addEventListener('change', e => { f.region = e.target.value; draw(); });
    $('#cstatus').addEventListener('change', e => { f.status = e.target.value; draw(); });
    $('#cprio').addEventListener('change', e => { f.priority = e.target.value; draw(); });
    $('#addCo').addEventListener('click', () => openCompany(null));
    draw();
  }
  async function saveCo(id, patch) {
    const updated = await api(`/api/companies/${id}`, { method: 'PATCH', body: patch });
    const i = state.companies.findIndex(c => c.id === id); if (i >= 0) state.companies[i] = updated;
    state.tasks = await api('/api/tasks');
  }
  function openCompany(id) {
    const c = id ? state.companies.find(x => x.id === id) : { status: 'New', priority: 'Medium', region: 'NYC' };
    const field = (k, label, type = 'text', full = false) => `<label class="${full ? 'full' : ''}">${label}${type === 'textarea' ? `<textarea name="${k}">${esc(c[k])}</textarea>` : `<input type="${type}" name="${k}" value="${esc(c[k])}">`}</label>`;
    const sel = (k, label, opts) => `<label>${label}<select name="${k}">${opts.map(o => `<option ${o === c[k] ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
    let sources = []; try { sources = JSON.parse(c.sources || '[]'); } catch {}
    const web = safeUrl(c.website);
    openDrawer(id ? c.name : 'Add a company', `
      ${id ? `<dl class="facts">
        <dt>Portfolio</dt><dd>${esc(c.portfolio)}</dd>
        <dt>Website</dt><dd>${web ? `<a href="${esc(web)}" target="_blank" rel="noopener">${esc(web.replace(/^https?:\/\/(www\.)?/, ''))}</a>` : '—'}</dd>
        <dt>Address</dt><dd>${esc(c.address) || '—'}</dd>
        <dt>Why PGS fits</dt><dd>${esc(c.why_fit) || '—'}</dd>
        <dt>Last contacted</dt><dd>${esc(fmtDate(c.last_contacted)) || '—'}</dd>
        <dt>Sources</dt><dd>${sources.filter(safeUrl).slice(0, 4).map(s => `<a href="${esc(s)}" target="_blank" rel="noopener">${esc(s.replace(/^https?:\/\/(www\.)?/, '').slice(0, 50))}</a>`).join('<br>') || '—'}</dd>
      </dl>` : ''}
      <form class="form" id="coForm">
        ${field('name', 'Company', 'text', true)}
        ${sel('region', 'Region', ['NYC', 'Westchester'])}${field('portfolio', 'Portfolio')}
        ${field('phone', 'Phone', 'tel')}${field('email', 'Email', 'email')}
        ${field('contact_name', 'Contact name')}${field('contact_title', 'Contact title')}
        ${field('website', 'Website', 'url')}${field('vendor_page', 'Vendor page', 'url')}
        ${sel('status', 'Status', state.meta.companyStatuses)}${sel('priority', 'Priority', ['High', 'Medium', 'Low'])}
        ${field('last_contacted', 'Last contacted', 'date')}${field('next_follow_up', 'Next follow-up', 'date')}
        ${field('notes', 'Office notes', 'textarea', true)}
        <div class="actions"><button type="button" class="btn ghost" id="coCancel">Cancel</button><button class="btn primary">Save</button></div>
      </form>`);
    $('#coCancel').addEventListener('click', closeDrawer);
    $('#coForm').addEventListener('submit', async e => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target));
      try {
        if (id) await saveCo(id, body); else { const r = await api('/api/companies', { method: 'POST', body }); if (r.result !== 'added') toast('That company is already on the list'); state.companies = await api('/api/companies'); state.tasks = await api('/api/tasks'); }
        closeDrawer(); toast('Saved'); render();
      } catch (err) { toast(err.message); }
    });
  }

  // ---------- To-do
  function taskGroup(t) {
    if (t.done) return 'Done';
    const d = daysUntil(t.due_date);
    if (d === null) return 'No date';
    if (d < 0) return 'Overdue';
    if (d === 0) return 'Today';
    if (d <= 7) return 'Next 7 days';
    return 'Later';
  }
  const openTasks = () => state.tasks.filter(t => !t.done);
  function taskRow(t, compact = false) {
    const link = safeUrl(t.link);
    const d = daysUntil(t.due_date);
    const due = t.due_date ? `<span class="${d < 0 && !t.done ? 'pill soon' : d !== null && d <= 2 && !t.done ? 'pill medium' : 'num m'}">${esc(fmtDate(t.due_date))}</span>` : '';
    const linkLabel = t.category === 'Vendor registration' ? 'Open vendor page' : t.category === 'Bid deadline' ? 'Open listing' : 'Open link';
    const rel = t.related_type === 'company' ? 'View company' : t.related_type === 'bid' ? 'View bid' : t.related_type === 'sub' ? 'View subcontractor' : '';
    return `<div class="task ${t.done ? 'done' : ''}" data-task="${t.id}">
      <input type="checkbox" class="tcheck" data-check="${t.id}" ${t.done ? 'checked' : ''} aria-label="Mark done">
      <div class="tbody"><div class="t">${esc(t.title)}</div>
        <div class="m">${esc(t.category)}${t.notes && !compact ? ' · ' + esc(t.notes) : ''}</div>
        ${compact ? '' : `<div class="tlinks">${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${linkLabel}</a>` : ''}${rel ? `<a href="#" data-rel="${esc(t.related_type)}:${t.related_id}">${rel}</a>` : ''}${!t.auto ? `<a href="#" data-del="${t.id}">Delete</a>` : ''}</div>`}
      </div><div class="tdue">${due}</div></div>`;
  }
  function wireTasks(root) {
    root.querySelectorAll('[data-check]').forEach(cb => cb.addEventListener('change', async () => {
      const id = +cb.dataset.check;
      try {
        const upd = await api(`/api/tasks/${id}`, { method: 'PATCH', body: { done: cb.checked } });
        const i = state.tasks.findIndex(t => t.id === id); if (i >= 0) state.tasks[i] = upd;
        if (upd.category === 'Vendor registration' && cb.checked) state.companies = await api('/api/companies');
        toast(cb.checked ? 'Done' : 'Reopened'); render();
      } catch (err) { toast(err.message); }
    }));
    root.querySelectorAll('[data-rel]').forEach(a => a.addEventListener('click', e => { e.preventDefault();
      const [k, id] = a.dataset.rel.split(':'); ({ company: openCompany, bid: openBid, sub: openSub })[k](+id); }));
    root.querySelectorAll('[data-del]').forEach(a => a.addEventListener('click', async e => { e.preventDefault();
      if (!confirm('Delete this task?')) return;
      await api(`/api/tasks/${a.dataset.del}`, { method: 'DELETE' }); state.tasks = state.tasks.filter(t => t.id !== +a.dataset.del); render(); }));
  }
  function renderTodo() {
    const f = state.taskFilter;
    const cats = state.meta.taskCategories || [];
    const list = state.tasks.filter(t => (f.show === 'done' ? t.done : !t.done) && (!f.cat || t.category === f.cat));
    const order = f.show === 'done' ? ['Done'] : ['Overdue', 'Today', 'Next 7 days', 'Later', 'No date'];
    const groups = order.map(g => [g, list.filter(t => taskGroup(t) === g)]).filter(([, a]) => a.length);
    if (f.show === 'done') groups.forEach(([, a]) => a.sort((x, y) => String(y.done_at).localeCompare(String(x.done_at))));
    const counts = Object.fromEntries(cats.map(c => [c, openTasks().filter(t => t.category === c).length]));
    $('#main').innerHTML = `
      <h2 class="page">To-do</h2>
      <p class="sub">Your office tasks. The app adds vendor registrations, bid deadlines, follow-ups and new applications by itself and checks them off when the job is done.</p>
      <form class="quickadd" id="taskForm">
        <input name="title" placeholder="Add a task, e.g. Call Rose Associates about vendor approval" aria-label="Task" required>
        <input type="date" name="due_date" aria-label="Due date">
        <select name="category" aria-label="Category">${cats.map(c => `<option ${c === 'Office' ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
        <button class="btn primary">Add</button>
      </form>
      <div class="toolbar">
        <div class="seg"><button data-show="open" class="${f.show === 'open' ? 'on' : ''}">Open (${openTasks().length})</button><button data-show="done" class="${f.show === 'done' ? 'on' : ''}">Done</button></div>
        <div class="chips"><button data-cat="" class="${!f.cat ? 'on' : ''}">All</button>${cats.map(c => `<button data-cat="${esc(c)}" class="${f.cat === c ? 'on' : ''}">${esc(c)}${counts[c] ? ` <span class="cnt">${counts[c]}</span>` : ''}</button>`).join('')}</div>
      </div>
      <div id="taskList">${groups.map(([g, a]) => `<div class="tgroup"><h3>${esc(g)} <span class="m">${a.length}</span></h3><div class="card tasks">${a.map(t => taskRow(t)).join('')}</div></div>`).join('') || `<div class="card"><div class="empty">${f.show === 'done' ? 'Nothing checked off yet.' : 'All caught up.'}</div></div>`}</div>`;
    $('#taskForm').addEventListener('submit', async e => {
      e.preventDefault(); const body = Object.fromEntries(new FormData(e.target));
      try { const t = await api('/api/tasks', { method: 'POST', body }); state.tasks.push(t); toast('Added'); render(); } catch (err) { toast(err.message); }
    });
    $('#main').querySelectorAll('[data-show]').forEach(b => b.addEventListener('click', () => { f.show = b.dataset.show; render(); }));
    $('#main').querySelectorAll('[data-cat]').forEach(b => b.addEventListener('click', () => { f.cat = b.dataset.cat; render(); }));
    wireTasks($('#main'));
  }

  // ---------- Subcontractors
  const yes = v => /^yes/i.test(String(v || '').trim());
  const splitList = v => String(v || '').split(/\s*,\s*/).filter(Boolean);
  function coiState(exp, answer, label) {
    if (exp) {
      const d = daysUntil(exp);
      if (d < 0) return `${label} expired ${fmtDate(exp)}`;
      if (d <= 30) return `${label} expires ${fmtDate(exp)}`;
      return '';
    }
    return yes(answer) ? `${label} certificate not on file` : `No ${label === 'GL' ? 'general liability' : "workers' comp"}`;
  }
  function subIssues(x) {
    if (['Prospect', 'Invited', 'Not approved'].includes(x.status)) return [];
    const out = [];
    const gl = coiState(x.gl_coi_expires, x.gl_answer, 'GL'); if (gl) out.push(gl);
    const wc = coiState(x.wc_coi_expires, x.wc_answer, 'WC'); if (wc) out.push(wc);
    if (x.w9_on_file !== 'Yes') out.push('W-9 missing');
    if (x.agreement_signed !== 'Yes') out.push('Agreement not signed');
    return out;
  }
  function insCell(answer, exp) {
    if (exp) { const d = daysUntil(exp); return d < 0 ? `<span class="pill past">Expired</span>` : d <= 30 ? `<span class="pill soon">${esc(fmtDate(exp))}</span>` : `<span class="pill high">On file</span>`; }
    return yes(answer) ? '<span class="pill medium">Says yes</span>' : (answer ? '<span class="pill past">No</span>' : '<span class="m">—</span>');
  }
  function filteredSubs() {
    const f = state.subFilter, q = f.q.toLowerCase();
    return state.subs.filter(x => {
      if (f.status === 'pipeline' && x.status === 'Not approved') return false;
      if (f.status && !['pipeline', 'all'].includes(f.status) && x.status !== f.status) return false;
      if (f.trade && !splitList(x.trades).includes(f.trade)) return false;
      if (f.flag === 'issues' && !subIssues(x).length) return false;
      if (f.flag === 'ready' && (subIssues(x).length || ['Prospect', 'Invited'].includes(x.status))) return false;
      if (q && !`${x.company} ${x.contact_name} ${x.email} ${x.trades} ${x.service_area} ${x.notes}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }
  function renderSubs() {
    const f = state.subFilter;
    const trades = [...new Set(state.subs.flatMap(x => splitList(x.trades)))].sort();
    const apps = state.subs.filter(x => x.submitted_on).length;
    const formUrl = state.meta.formUrl;
    $('#main').innerHTML = `
      <h2 class="page">Subcontractors</h2>
      <p class="sub">Trade partners who applied through the <a href="${esc(formUrl)}" target="_blank" rel="noopener">website application form</a>, plus prospects to invite. New applications are added every morning.</p>
      <div class="kpis">
        <div class="kpi"><div class="label">Applications received</div><div class="value">${apps}</div><div class="hint">From the website form</div></div>
        <div class="kpi"><div class="label">To review</div><div class="value">${state.subs.filter(x => ['New application', 'Reviewing'].includes(x.status)).length}</div><div class="hint">New or reviewing</div></div>
        <div class="kpi"><div class="label">Waiting on documents</div><div class="value">${state.subs.filter(x => x.status === 'Docs requested').length}</div><div class="hint">COI, W-9 or agreement</div></div>
        <div class="kpi"><div class="label">Approved partners</div><div class="value">${state.subs.filter(x => x.status === 'Approved').length}</div><div class="hint">${state.subs.filter(x => x.status === 'Approved' && !subIssues(x).length).length} with paperwork complete</div></div>
        <div class="kpi"><div class="label">Prospects to invite</div><div class="value">${state.subs.filter(x => x.status === 'Prospect').length}</div><div class="hint">${state.subs.filter(x => x.status === 'Invited').length} invited, not applied yet</div></div>
      </div>
      <div class="toolbar">
        <input type="search" id="sq" placeholder="Search company, contact, trade, area" value="${esc(f.q)}" aria-label="Search subcontractors">
        <select id="sstatus" aria-label="Status"><option value="pipeline">All except not approved</option><option value="all">All statuses</option>${state.meta.subStatuses.map(s => `<option>${esc(s)}</option>`).join('')}</select>
        <select id="strade" aria-label="Trade"><option value="">Any trade</option>${trades.map(t => `<option>${esc(t)}</option>`).join('')}</select>
        <select id="sflag" aria-label="Paperwork"><option value="">Any paperwork</option><option value="issues">Missing paperwork</option><option value="ready">Paperwork complete</option></select>
        <span class="spacer"></span><span class="count" id="scount"></span>
        <a class="btn small" href="/api/export/subs.csv">Export CSV</a>
        <button class="btn primary small" id="addSub">Add prospect</button>
      </div>
      <div class="table-wrap"><table class="subs"><thead><tr><th>Company</th><th>Service area</th><th>Crew · years</th><th>Liability</th><th>Workers' comp</th><th>Paperwork</th><th>Status</th><th>Applied</th></tr></thead><tbody id="stbody"></tbody></table></div>`;
    $('#sstatus').value = f.status; $('#strade').value = f.trade; $('#sflag').value = f.flag;
    const draw = () => {
      const rows = filteredSubs();
      $('#scount').textContent = `${rows.length} of ${state.subs.length}`;
      $('#stbody').innerHTML = rows.map(x => {
        const iss = subIssues(x);
        const pending = ['Prospect', 'Invited'].includes(x.status);
        return `<tr data-id="${x.id}">
          <td><div class="t">${esc(x.company)}</div><div class="m">${esc(x.contact_name)}${x.contact_name && x.trades ? ' · ' : ''}${esc(splitList(x.trades).join(', '))}</div></td>
          <td class="m">${esc(splitList(x.service_area).join(', ')) || '—'}</td>
          <td class="num">${esc(x.crew_size) || '—'}${x.years_in_business ? ' · ' + esc(x.years_in_business) + ' yrs' : ''}</td>
          <td>${pending ? '<span class="m">—</span>' : insCell(x.gl_answer, x.gl_coi_expires)}</td>
          <td>${pending ? '<span class="m">—</span>' : insCell(x.wc_answer, x.wc_coi_expires)}</td>
          <td>${pending ? '<span class="m">Not applied</span>' : iss.length ? `<span class="m">${esc(iss.join(', '))}</span>` : '<span class="pill high">Complete</span>'}</td>
          <td><select data-status="${x.id}" aria-label="Status">${state.meta.subStatuses.map(s => `<option ${s === x.status ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></td>
          <td class="num">${x.submitted_on ? esc(fmtDate(x.submitted_on.slice(0, 10))) : '<span class="m">—</span>'}</td></tr>`;
      }).join('') || `<tr><td colspan="8" class="empty">No subcontractors match these filters.</td></tr>`;
      $('#stbody').querySelectorAll('tr[data-id]').forEach(tr => tr.addEventListener('click', e => { if (!['SELECT', 'A'].includes(e.target.tagName)) openSub(+tr.dataset.id); }));
      $('#stbody').querySelectorAll('select[data-status]').forEach(s => s.addEventListener('change', async () => {
        const patch = { status: s.value }; if (s.value === 'Invited') patch.invited_on = todayNY();
        await saveSub(+s.dataset.status, patch); toast('Status saved'); draw(); }));
    };
    $('#sq').addEventListener('input', e => { f.q = e.target.value; draw(); });
    $('#sstatus').addEventListener('change', e => { f.status = e.target.value; draw(); });
    $('#strade').addEventListener('change', e => { f.trade = e.target.value; draw(); });
    $('#sflag').addEventListener('change', e => { f.flag = e.target.value; draw(); });
    $('#addSub').addEventListener('click', () => openSub(null));
    draw();
  }
  async function saveSub(id, patch) {
    const updated = await api(`/api/subs/${id}`, { method: 'PATCH', body: patch });
    const i = state.subs.findIndex(x => x.id === id); if (i >= 0) state.subs[i] = updated;
    state.tasks = await api('/api/tasks');
  }
  function inviteText(x) {
    const hi = x.contact_name ? `Hello ${x.contact_name.split(' ')[0]},` : 'Hello,';
    return `${hi}\n\nPrime Group Solutions is adding insured trade partners for work in NYC and Westchester. If you'd like to work with us, please fill out our subcontractor application:\n${state.meta.formUrl}\n\nIt covers your company, trades and insurance. We'll be in touch after we review it.\n\nThank you,\nPrime Group Solutions`;
  }
  function docsText(x) {
    const hi = x.contact_name ? `Hello ${x.contact_name.split(' ')[0]},` : 'Hello,';
    const need = [];
    if (!x.gl_coi_expires) need.push('a current general liability certificate of insurance');
    if (!x.wc_coi_expires) need.push("a current workers' compensation certificate (or your exemption)");
    if (x.w9_on_file !== 'Yes') need.push('a signed W-9');
    const list = need.length ? need.map(n => '- ' + n).join('\n') : '- updated certificates of insurance';
    return `${hi}\n\nThank you for applying to work with Prime Group Solutions. To finish your review, please send:\n${list}\n\nThank you,\nPrime Group Solutions`;
  }
  function openSub(id) {
    const x = id ? state.subs.find(s => s.id === id) : { status: 'Prospect', source: 'Added by office' };
    const field = (k, label, type = 'text', full = false) => `<label class="${full ? 'full' : ''}">${label}${type === 'textarea' ? `<textarea name="${k}">${esc(x[k])}</textarea>` : `<input type="${type}" name="${k}" value="${esc(x[k])}">`}</label>`;
    const sel = (k, label, opts) => `<label>${label}<select name="${k}">${opts.map(o => `<option ${o === (x[k] || '') ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
    const applied = !!x.submitted_on;
    const iss = subIssues(x);
    const msg = !id ? '' : applied ? (iss.length ? docsText(x) : '') : inviteText(x);
    const msgLabel = applied ? 'Document request' : 'Invitation to apply';
    const web = safeUrl(x.website);
    openDrawer(id ? x.company : 'Add a prospect', `
      ${id ? `<dl class="facts">
        <dt>Contact</dt><dd>${esc(x.contact_name) || '—'}${x.email ? ` · <a href="mailto:${esc(x.email)}">${esc(x.email)}</a>` : ''}${x.phone ? ' · ' + esc(x.phone) : ''}</dd>
        ${web ? `<dt>Website</dt><dd><a href="${esc(web)}" target="_blank" rel="noopener">${esc(web.replace(/^https?:\/\/(www\.)?/, ''))}</a></dd>` : ''}
        <dt>Trades</dt><dd>${esc(splitList(x.trades).join(', ')) || '—'}</dd>
        <dt>Service area</dt><dd>${esc(splitList(x.service_area).join(', ')) || '—'}</dd>
        ${applied ? `<dt>Applied</dt><dd>${esc(x.submitted_on)} · website form</dd>
        <dt>Crew · years</dt><dd>${esc(x.crew_size) || '—'} · ${esc(x.years_in_business) || '—'} years</dd>
        <dt>They told us</dt><dd>General liability: ${esc(x.gl_answer) || '—'}<br>Workers' comp: ${esc(x.wc_answer) || '—'}<br>Licensed: ${esc(x.licensed_answer) || '—'} · References: ${esc(x.references_answer) || '—'}<br>Language: ${esc(x.language) || '—'}</dd>
        <dt>Their message</dt><dd>${esc(x.applicant_message) || '—'}</dd>` : `<dt>Source</dt><dd>${esc(x.source) || '—'}</dd>${x.invited_on ? `<dt>Invited</dt><dd>${esc(fmtDate(x.invited_on))}</dd>` : ''}`}
        <dt>Open items</dt><dd>${applied ? (iss.length ? esc(iss.join(', ')) : 'None. Paperwork complete.') : 'Has not applied yet.'}</dd>
      </dl>
      ${msg ? `<div class="card msg"><h3>${msgLabel}</h3><textarea id="msgText" rows="9">${esc(msg)}</textarea>
        <div class="actions" style="justify-content:flex-start">
          <button type="button" class="btn small" id="copyMsg">Copy text</button>
          ${x.email ? `<a class="btn small" id="mailMsg" href="#">Open in email</a>` : ''}
          ${!applied && x.status !== 'Invited' ? '<button type="button" class="btn small" id="markInvited">Mark invited</button>' : ''}
          ${applied && x.status !== 'Docs requested' ? '<button type="button" class="btn small" id="markDocs">Mark documents requested</button>' : ''}
        </div><p class="m" style="margin:6px 0 0">Nothing is sent from this app. Open in email starts a message you review and send yourself.</p></div>` : ''}` : ''}
      <form class="form" id="subForm">
        ${field('company', 'Company', 'text', true)}
        ${field('contact_name', 'Contact name')}${field('phone', 'Phone', 'tel')}
        ${field('email', 'Email', 'email')}${field('website', 'Website', 'url')}
        ${field('trades', 'Trades (comma separated)')}${field('service_area', 'Service area')}
        ${sel('status', 'Status', state.meta.subStatuses)}${sel('rating', 'Rating', ['', 'A – first call', 'B – good', 'C – backup only'])}
        ${id && applied ? `${field('gl_coi_expires', 'GL certificate expires', 'date')}${field('wc_coi_expires', "Workers' comp certificate expires", 'date')}
        ${sel('w9_on_file', 'W-9 on file', ['', 'Yes', 'No'])}${sel('agreement_signed', 'Sub agreement signed', ['', 'Yes', 'No'])}` : ''}
        ${field('next_follow_up', 'Next follow-up', 'date')}${field('invited_on', 'Invited on', 'date')}
        ${field('notes', 'Office notes', 'textarea', true)}
        <div class="actions"><button type="button" class="btn ghost" id="subCancel">Cancel</button><button class="btn primary">Save</button></div>
      </form>`);
    $('#subCancel').addEventListener('click', closeDrawer);
    if ($('#copyMsg')) $('#copyMsg').addEventListener('click', async () => { try { await navigator.clipboard.writeText($('#msgText').value); toast('Copied'); } catch { $('#msgText').select(); toast('Press Ctrl+C to copy'); } });
    if ($('#mailMsg')) $('#mailMsg').addEventListener('click', e => { e.preventDefault();
      const subj = applied ? 'Prime Group Solutions – documents to finish your review' : 'Work with Prime Group Solutions';
      window.location.href = `mailto:${encodeURIComponent(x.email)}?subject=${encodeURIComponent(subj)}&body=${encodeURIComponent($('#msgText').value)}`; });
    if ($('#markInvited')) $('#markInvited').addEventListener('click', async () => { await saveSub(id, { status: 'Invited', invited_on: todayNY() }); toast('Marked invited'); closeDrawer(); render(); });
    if ($('#markDocs')) $('#markDocs').addEventListener('click', async () => { await saveSub(id, { status: 'Docs requested' }); toast('Marked documents requested'); closeDrawer(); render(); });
    $('#subForm').addEventListener('submit', async e => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target));
      try {
        if (id) await saveSub(id, body); else { const r = await api('/api/subs', { method: 'POST', body }); if (r.result !== 'added') toast('That company is already on the list'); state.subs = await api('/api/subs'); state.tasks = await api('/api/tasks'); }
        closeDrawer(); toast('Saved'); render();
      } catch (err) { toast(err.message); }
    });
  }

  // ---------- Runs + settings
  function renderRuns() {
    $('#main').innerHTML = `
      <h2 class="page">Search log</h2>
      <p class="sub">Each automatic search adds new bids and companies here. Items already on file are not added twice, and your statuses and notes are never overwritten.</p>
      <div class="table-wrap"><table style="min-width:600px"><thead><tr><th>When</th><th>Search</th><th>Added</th><th>Updated</th><th>Summary</th></tr></thead><tbody>
      ${state.runs.map(r => `<tr style="cursor:default"><td class="num">${esc(new Date(r.ran_at.replace(' ', 'T') + 'Z').toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' }))}</td><td>${esc(r.kind)}</td><td class="num">${r.added}</td><td class="num">${r.updated}</td><td class="m">${esc(r.summary)}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No searches yet.</td></tr>'}
      </tbody></table></div>`;
  }
  function renderSettings() {
    $('#main').innerHTML = `
      <h2 class="page">Settings</h2>
      <p class="sub">Signed in as office@primegroupsolution.com.</p>
      <div class="grid2">
        <div class="card"><h3>Change password</h3>
          <form class="form" id="pwForm" style="grid-template-columns:1fr">
            <label>Current password<input type="password" name="current" required autocomplete="current-password"></label>
            <label>New password (10+ characters)<input type="password" name="next" required minlength="10" autocomplete="new-password"></label>
            <div class="actions"><button class="btn primary">Update password</button></div>
          </form></div>
        <div class="card"><h3>Automatic searches</h3>
          <p class="m" style="margin:0 0 8px">Every weekday morning the bid finder checks public bid sites (NYS Contract Reporter, City Record, NYCHA, SCA, DASNY, SAM.gov) and your Gmail for new invites, then adds matches here.</p>
          <p class="m" style="margin:0">Every Monday it adds new NYC and Westchester management companies to contact. Each morning, new applications from the website subcontractor form are added to Subcontractors, and on Wednesdays new trade contractors are added as prospects to invite. Nothing is ever emailed or sent from this app.</p></div>
      </div>`;
    $('#pwForm').addEventListener('submit', async e => {
      e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
      try { await api('/api/password', { method: 'POST', body: f }); e.target.reset(); toast('Password updated'); } catch (err) { toast(err.message); }
    });
  }

  boot();
})();
