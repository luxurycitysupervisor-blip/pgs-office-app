// PGS Office – bid finder and management-company leads
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 10000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'office@primegroupsolution.com').toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const INGEST_TOKEN = process.env.INGEST_TOKEN || '';
const IS_PROD = process.env.NODE_ENV === 'production';

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(path.join(DATA_DIR, 'pgs-office.db'));
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, pw_hash TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS login_attempts (ip TEXT, at INTEGER);
CREATE TABLE IF NOT EXISTS bids (
  id INTEGER PRIMARY KEY, dedupe_key TEXT UNIQUE, title TEXT NOT NULL, agency TEXT, solicitation_id TEXT, location TEXT, trades TEXT,
  due_date TEXT, due_time TEXT, est_value TEXT, prevailing_wage TEXT, set_aside TEXT, summary TEXT, url TEXT, source TEXT, kind TEXT,
  fit TEXT, status TEXT DEFAULT 'New', notes TEXT, found_date TEXT, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS companies (
  id INTEGER PRIMARY KEY, dedupe_key TEXT UNIQUE, name TEXT NOT NULL, region TEXT, portfolio TEXT, website TEXT, phone TEXT, email TEXT,
  address TEXT, vendor_page TEXT, contact_name TEXT, contact_title TEXT, building_types TEXT, why_fit TEXT, sources TEXT,
  status TEXT DEFAULT 'New', priority TEXT, notes TEXT, last_contacted TEXT, next_follow_up TEXT, found_date TEXT, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS subs (
  id INTEGER PRIMARY KEY, dedupe_key TEXT UNIQUE, company TEXT NOT NULL, contact_name TEXT, email TEXT, phone TEXT, website TEXT, trades TEXT, service_area TEXT,
  crew_size TEXT, years_in_business TEXT, gl_answer TEXT, wc_answer TEXT, licensed_answer TEXT, references_answer TEXT, language TEXT, applicant_message TEXT,
  submitted_on TEXT, source TEXT, status TEXT DEFAULT 'New application', rating TEXT, gl_coi_expires TEXT, wc_coi_expires TEXT, w9_on_file TEXT, agreement_signed TEXT,
  invited_on TEXT, next_follow_up TEXT, notes TEXT, found_date TEXT, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY, dedupe_key TEXT UNIQUE, title TEXT NOT NULL, category TEXT, due_date TEXT, link TEXT, related_type TEXT, related_id INTEGER,
  notes TEXT, auto INTEGER DEFAULT 0, done INTEGER DEFAULT 0, done_at TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY, kind TEXT, ran_at TEXT DEFAULT CURRENT_TIMESTAMP, added INTEGER, updated INTEGER, skipped INTEGER, summary TEXT);
`);

// migrations
const bidCols = db.prepare('PRAGMA table_info(bids)').all().map(c => c.name);
if (!bidCols.includes('origin')) {
  db.exec(`ALTER TABLE bids ADD COLUMN origin TEXT`);
  db.exec(`UPDATE bids SET origin = CASE WHEN kind = 'GC invite' OR source LIKE '%mail%' OR source LIKE '%invite%' THEN 'Email' ELSE 'Online' END`);
}
const ORIGINS = ['Email', 'Online'];
const guessOrigin = b => /e-?mail|gmail|inbox|invite/i.test(`${b.source || ''}`) ? 'Email' : 'Online';

const norm = s => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
const bidKey = b => (b.solicitation_id ? norm(b.solicitation_id) + '|' : '') + norm(b.title).slice(0, 80) + '|' + norm(b.agency).slice(0, 40);
const coKey = c => norm(c.name).replace(/\b(inc|llc|corp|corporation|co|company|the|group|services|management|mgmt|realty|real estate)\b/g, '').replace(/\s+/g, ' ').trim() || norm(c.name);

const BID_FIELDS = ['origin','title','agency','solicitation_id','location','trades','due_date','due_time','est_value','prevailing_wage','set_aside','summary','url','source','kind','fit','status','notes','found_date'];
const CO_FIELDS = ['name','region','portfolio','website','phone','email','address','vendor_page','contact_name','contact_title','building_types','why_fit','sources','status','priority','notes','last_contacted','next_follow_up','found_date'];
const SUB_APPLICANT_FIELDS = ['company','contact_name','email','phone','website','trades','service_area','crew_size','years_in_business','gl_answer','wc_answer','licensed_answer','references_answer','language','applicant_message','submitted_on'];
const SUB_FIELDS = [...SUB_APPLICANT_FIELDS, 'source','status','rating','gl_coi_expires','wc_coi_expires','w9_on_file','agreement_signed','invited_on','next_follow_up','notes','found_date'];
const SUB_STATUSES = ['Prospect','Invited','New application','Reviewing','Docs requested','Approved','On hold','Not approved'];
const subKey = c => { const e = String(c.email || '').trim().toLowerCase(); return e ? 'e:' + e : 'c:' + coKey({ name: c.company }); };
const BID_STATUSES = ['New','Reviewing','Bidding','Submitted','Won','Lost','Pass'];
const CO_STATUSES = ['New','To contact','Contacted','Vendor application sent','Follow up','Meeting set','Approved vendor','Not interested'];

const clean = (v) => v == null ? '' : (Array.isArray(v) ? JSON.stringify(v) : String(v)).slice(0, 4000);

function insertBid(b) {
  // the finder may send "scope" and "value"; store them as summary and est_value
  b = { ...b };
  if (!b.summary && b.scope) b.summary = b.scope;
  if (!b.est_value && b.value) b.est_value = b.value;
  const row = {}; BID_FIELDS.forEach(f => row[f] = clean(b[f]));
  if (!row.title) return 'skipped';
  if (!BID_STATUSES.includes(row.status)) row.status = 'New';
  if (!ORIGINS.includes(row.origin)) row.origin = guessOrigin(row);
  row.found_date = row.found_date || new Date().toISOString().slice(0, 10);
  const key = bidKey(row);
  const existing = db.prepare('SELECT id, status, origin FROM bids WHERE dedupe_key = ?').get(key);
  if (existing) {
    // a bid we found online that later arrives as an email invite moves to the email list
    if (row.origin === 'Email' && existing.origin !== 'Email') db.prepare(`UPDATE bids SET origin = 'Email' WHERE id = ?`).run(existing.id);
    // refresh public facts only; never overwrite the office's status or notes
    db.prepare(`UPDATE bids SET due_date = COALESCE(NULLIF(?, ''), due_date), due_time = COALESCE(NULLIF(?, ''), due_time),
      url = COALESCE(NULLIF(url, ''), ?), est_value = COALESCE(NULLIF(est_value, ''), ?), summary = COALESCE(NULLIF(summary, ''), ?),
      prevailing_wage = COALESCE(NULLIF(?, ''), prevailing_wage), updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .run(row.due_date, row.due_time, row.url, row.est_value, row.summary, row.prevailing_wage, existing.id);
    return 'updated';
  }
  db.prepare(`INSERT INTO bids (dedupe_key, ${BID_FIELDS.join(',')}) VALUES (@dedupe_key, ${BID_FIELDS.map(f => '@' + f).join(',')})`).run({ ...row, dedupe_key: key });
  return 'added';
}
function insertCompany(c) {
  if (c && !c.vendor_page && c.vendor_url) c = { ...c, vendor_page: c.vendor_url };
  const row = {}; CO_FIELDS.forEach(f => row[f] = clean(c[f]));
  if (!row.name) return 'skipped';
  if (!CO_STATUSES.includes(row.status)) row.status = 'New';
  row.found_date = row.found_date || new Date().toISOString().slice(0, 10);
  const key = coKey(row);
  const existing = db.prepare('SELECT id FROM companies WHERE dedupe_key = ?').get(key);
  if (existing) {
    db.prepare(`UPDATE companies SET website = COALESCE(NULLIF(website, ''), ?), phone = COALESCE(NULLIF(phone, ''), ?), email = COALESCE(NULLIF(email, ''), ?),
      vendor_page = COALESCE(NULLIF(vendor_page, ''), ?), contact_name = COALESCE(NULLIF(contact_name, ''), ?), contact_title = COALESCE(NULLIF(contact_title, ''), ?),
      updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(row.website, row.phone, row.email, row.vendor_page, row.contact_name, row.contact_title, existing.id);
    return 'updated';
  }
  db.prepare(`INSERT INTO companies (dedupe_key, ${CO_FIELDS.join(',')}) VALUES (@dedupe_key, ${CO_FIELDS.map(f => '@' + f).join(',')})`).run({ ...row, dedupe_key: key });
  return 'added';
}

function insertSub(c) {
  const row = {}; SUB_FIELDS.forEach(f => row[f] = clean(c[f]));
  if (!row.company) return 'skipped';
  const applied = !!row.submitted_on;
  if (!SUB_STATUSES.includes(row.status)) row.status = applied ? 'New application' : 'Prospect';
  row.found_date = row.found_date || new Date().toISOString().slice(0, 10);
  const key = subKey(row);
  const byName = 'c:' + coKey({ name: row.company });
  const existing = db.prepare('SELECT id, status, submitted_on FROM subs WHERE dedupe_key = ? OR dedupe_key = ? OR (? != \'\' AND lower(email) = ?)').get(key, byName, row.email.toLowerCase(), row.email.toLowerCase());
  if (existing) {
    // refresh what the applicant told us; keep the office's review fields
    const sets = SUB_APPLICANT_FIELDS.map(f => `${f} = COALESCE(NULLIF(?, ''), ${f})`);
    const vals = SUB_APPLICANT_FIELDS.map(f => row[f]);
    let extra = '';
    if (applied && ['Prospect', 'Invited'].includes(existing.status)) extra = ", status = 'New application'";
    db.prepare(`UPDATE subs SET ${sets.join(', ')}${extra}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(...vals, existing.id);
    return (applied && !existing.submitted_on) ? 'added' : 'updated';
  }
  db.prepare(`INSERT INTO subs (dedupe_key, ${SUB_FIELDS.join(',')}) VALUES (@dedupe_key, ${SUB_FIELDS.map(f => '@' + f).join(',')})`).run({ ...row, dedupe_key: key });
  return 'added';
}

// To-do list: office tasks plus tasks the app creates from the lists
const TASK_CATS = ['Vendor registration', 'Bid deadline', 'Management follow-up', 'Subcontractor', 'Office'];
const todayNY = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
function syncAutoTasks() {
  const today = todayNY();
  const want = new Map();
  const put = t => want.set(t.dedupe_key, t);
  for (const c of db.prepare(`SELECT * FROM companies WHERE status NOT IN ('Approved vendor','Not interested','Vendor application sent')`).all()) {
    const vp = /^https?:\/\//i.test(c.vendor_page || '') ? c.vendor_page : '';
    if (vp) {
      const isForm = /vendor|bcscoi|supplier|register/i.test(vp);
      put({ dedupe_key: `vendor:${c.id}`, title: isForm ? `Register as an approved vendor with ${c.name}` : `Ask ${c.name} how to become an approved vendor`,
        category: 'Vendor registration', due_date: '', link: vp, related_type: 'company', related_id: c.id,
        notes: isForm ? 'Fill out their vendor portal. Have the PGS COI, W-9 and trade list ready.' : 'Their site has no vendor portal. Use their contact page or call.' });
    } else if (/vendor/i.test(c.email || '')) {
      put({ dedupe_key: `vendor:${c.id}`, title: `Email ${c.name}'s vendor team to get approved`, category: 'Vendor registration', due_date: '',
        link: '', related_type: 'company', related_id: c.id, notes: `Vendor email: ${c.email}` });
    }
    if (c.next_follow_up && c.next_follow_up <= addDays(today, 7))
      put({ dedupe_key: `cofu:${c.id}:${c.next_follow_up}`, title: `Follow up with ${c.name}`, category: 'Management follow-up', due_date: c.next_follow_up,
        link: '', related_type: 'company', related_id: c.id, notes: c.phone ? `Phone: ${c.phone}` : '' });
  }
  for (const b of db.prepare(`SELECT * FROM bids WHERE status IN ('Reviewing','Bidding') AND due_date != ''`).all()) {
    if (b.due_date >= today && b.due_date <= addDays(today, 14))
      put({ dedupe_key: `bid:${b.id}:${b.due_date}`, title: `Submit bid: ${b.title}`, category: 'Bid deadline', due_date: b.due_date,
        link: /^https?:\/\//i.test(b.url || '') ? b.url : '', related_type: 'bid', related_id: b.id, notes: [b.agency, b.due_time].filter(Boolean).join(' · ') });
  }
  for (const x of db.prepare(`SELECT * FROM subs WHERE status NOT IN ('Not approved')`).all()) {
    if (x.status === 'New application')
      put({ dedupe_key: `subnew:${x.id}`, title: `Review subcontractor application: ${x.company}`, category: 'Subcontractor', due_date: '',
        link: '', related_type: 'sub', related_id: x.id, notes: x.trades || '' });
    if (x.next_follow_up && x.next_follow_up <= addDays(today, 7))
      put({ dedupe_key: `subfu:${x.id}:${x.next_follow_up}`, title: `Follow up with ${x.company}`, category: 'Subcontractor', due_date: x.next_follow_up,
        link: '', related_type: 'sub', related_id: x.id, notes: x.status });
  }
  const ins = db.prepare(`INSERT OR IGNORE INTO tasks (dedupe_key, title, category, due_date, link, related_type, related_id, notes, auto) VALUES (@dedupe_key, @title, @category, @due_date, @link, @related_type, @related_id, @notes, 1)`);
  const tx = db.transaction(() => {
    for (const t of want.values()) ins.run(t);
    // close app-made tasks whose reason is gone (company approved, bid submitted, application reviewed)
    for (const t of db.prepare('SELECT id, dedupe_key FROM tasks WHERE auto = 1 AND done = 0').all())
      if (!want.has(t.dedupe_key)) db.prepare(`UPDATE tasks SET done = 1, done_at = CURRENT_TIMESTAMP, notes = TRIM(COALESCE(notes,'') || ' (closed automatically)') WHERE id = ?`).run(t.id);
  });
  tx();
}

// First start: admin user and seed data
if (!db.prepare('SELECT COUNT(*) n FROM users').get().n) {
  const pw = ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  db.prepare('INSERT INTO users (email, pw_hash) VALUES (?, ?)').run(ADMIN_EMAIL, bcrypt.hashSync(pw, 12));
  if (!ADMIN_PASSWORD) console.log(`[setup] Created ${ADMIN_EMAIL} with temporary password: ${pw}`);
}
const seedPath = path.join(__dirname, 'seed', 'seed.json');
if (!db.prepare('SELECT COUNT(*) n FROM bids').get().n && fs.existsSync(seedPath)) {
  const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
  const tx = db.transaction(() => { (seed.bids || []).forEach(insertBid); (seed.companies || []).forEach(insertCompany); });
  tx();
  db.prepare('INSERT INTO runs (kind, added, updated, skipped, summary) VALUES (?,?,?,?,?)')
    .run('Initial load', (seed.bids || []).length + (seed.companies || []).length, 0, 0, `Loaded ${(seed.bids||[]).length} bids and ${(seed.companies||[]).length} management companies.`);
}

syncAutoTasks();
setInterval(() => { try { syncAutoTasks(); } catch (e) { console.error(e); } }, 60 * 60 * 1000);

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());
app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

app.get('/healthz', (req, res) => res.json({ ok: true }));

function currentUser(req) {
  const t = req.cookies && req.cookies.pgs_session;
  if (!t) return null;
  const s = db.prepare('SELECT s.user_id, s.expires_at, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE token = ?').get(t);
  if (!s || s.expires_at < Date.now()) return null;
  return { id: s.user_id, email: s.email };
}
const requireAuth = (req, res, next) => { const u = currentUser(req); if (!u) return res.status(401).json({ error: 'Please log in.' }); req.user = u; next(); };

app.post('/api/login', (req, res) => {
  const ip = req.ip || '';
  const since = Date.now() - 15 * 60 * 1000;
  db.prepare('DELETE FROM login_attempts WHERE at < ?').run(since);
  if (db.prepare('SELECT COUNT(*) n FROM login_attempts WHERE ip = ?').get(ip).n >= 10)
    return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const email = String(req.body.email || '').trim().toLowerCase();
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!u || !bcrypt.compareSync(String(req.body.password || ''), u.pw_hash)) {
    db.prepare('INSERT INTO login_attempts (ip, at) VALUES (?, ?)').run(ip, Date.now());
    return res.status(401).json({ error: 'Email or password is not correct.' });
  }
  const token = crypto.randomBytes(32).toString('hex');
  const days = 30;
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(token, u.id, Date.now() + days * 864e5);
  res.cookie('pgs_session', token, { httpOnly: true, sameSite: 'lax', secure: IS_PROD, maxAge: days * 864e5 });
  res.json({ email: u.email });
});
app.post('/api/logout', (req, res) => {
  if (req.cookies.pgs_session) db.prepare('DELETE FROM sessions WHERE token = ?').run(req.cookies.pgs_session);
  res.clearCookie('pgs_session'); res.json({ ok: true });
});
app.get('/api/me', requireAuth, (req, res) => res.json({ email: req.user.email }));
app.post('/api/password', requireAuth, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(String(req.body.current || ''), u.pw_hash)) return res.status(400).json({ error: 'Current password is not correct.' });
  const nw = String(req.body.next || '');
  if (nw.length < 10) return res.status(400).json({ error: 'New password needs at least 10 characters.' });
  db.prepare('UPDATE users SET pw_hash = ? WHERE id = ?').run(bcrypt.hashSync(nw, 12), u.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(u.id, req.cookies.pgs_session);
  res.json({ ok: true });
});

// Bids
app.get('/api/bids', requireAuth, (req, res) => res.json(db.prepare(`SELECT * FROM bids ORDER BY CASE WHEN due_date = '' THEN 1 ELSE 0 END, due_date, id DESC`).all()));
app.post('/api/bids', requireAuth, (req, res) => { const r = insertBid({ ...req.body, source: req.body.source || 'Added by office' }); syncAutoTasks(); res.json({ result: r }); });
app.patch('/api/bids/:id', requireAuth, (req, res) => {
  const sets = [], vals = [];
  for (const f of BID_FIELDS) if (f in req.body) {
    if (f === 'status' && !BID_STATUSES.includes(req.body[f])) continue;
    if (f === 'origin' && !ORIGINS.includes(req.body[f])) continue;
    sets.push(`${f} = ?`); vals.push(clean(req.body[f]));
  }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to change.' });
  db.prepare(`UPDATE bids SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(...vals, req.params.id);
  syncAutoTasks();
  res.json(db.prepare('SELECT * FROM bids WHERE id = ?').get(req.params.id));
});

// Companies
app.get('/api/companies', requireAuth, (req, res) => res.json(db.prepare(`SELECT * FROM companies ORDER BY CASE priority WHEN 'High' THEN 0 WHEN 'Medium' THEN 1 ELSE 2 END, name`).all()));
app.post('/api/companies', requireAuth, (req, res) => { const r = insertCompany(req.body); syncAutoTasks(); res.json({ result: r }); });
app.patch('/api/companies/:id', requireAuth, (req, res) => {
  const sets = [], vals = [];
  for (const f of CO_FIELDS) if (f in req.body) {
    if (f === 'status' && !CO_STATUSES.includes(req.body[f])) continue;
    sets.push(`${f} = ?`); vals.push(clean(req.body[f]));
  }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to change.' });
  db.prepare(`UPDATE companies SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(...vals, req.params.id);
  syncAutoTasks();
  res.json(db.prepare('SELECT * FROM companies WHERE id = ?').get(req.params.id));
});

// Subcontractors
app.get('/api/subs', requireAuth, (req, res) => res.json(db.prepare(`SELECT * FROM subs ORDER BY CASE status WHEN 'New application' THEN 0 WHEN 'Reviewing' THEN 1 WHEN 'Docs requested' THEN 2 WHEN 'Approved' THEN 3 WHEN 'Invited' THEN 4 WHEN 'Prospect' THEN 5 ELSE 6 END, submitted_on DESC, company`).all()));
app.post('/api/subs', requireAuth, (req, res) => { const r = insertSub({ ...req.body, source: req.body.source || 'Added by office' }); syncAutoTasks(); res.json({ result: r }); });
app.patch('/api/subs/:id', requireAuth, (req, res) => {
  const sets = [], vals = [];
  for (const f of SUB_FIELDS) if (f in req.body) {
    if (f === 'status' && !SUB_STATUSES.includes(req.body[f])) continue;
    sets.push(`${f} = ?`); vals.push(clean(req.body[f]));
  }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to change.' });
  db.prepare(`UPDATE subs SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(...vals, req.params.id);
  syncAutoTasks();
  res.json(db.prepare('SELECT * FROM subs WHERE id = ?').get(req.params.id));
});

// To-do
app.get('/api/tasks', requireAuth, (req, res) => res.json(db.prepare(`SELECT * FROM tasks ORDER BY done, CASE WHEN due_date = '' OR due_date IS NULL THEN 1 ELSE 0 END, due_date, id`).all()));
app.post('/api/tasks', requireAuth, (req, res) => {
  const title = clean(req.body.title).trim(); if (!title) return res.status(400).json({ error: 'Add a short description.' });
  const cat = TASK_CATS.includes(req.body.category) ? req.body.category : 'Office';
  const r = db.prepare('INSERT INTO tasks (dedupe_key, title, category, due_date, link, notes, auto) VALUES (?,?,?,?,?,?,0)')
    .run('manual:' + crypto.randomBytes(8).toString('hex'), title, cat, clean(req.body.due_date), clean(req.body.link), clean(req.body.notes));
  res.json(db.prepare('SELECT * FROM tasks WHERE id = ?').get(r.lastInsertRowid));
});
app.patch('/api/tasks/:id', requireAuth, (req, res) => {
  const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id); if (!t) return res.status(404).json({ error: 'Not found.' });
  const sets = [], vals = [];
  for (const f of ['title', 'due_date', 'link', 'notes', 'category']) if (f in req.body) { sets.push(`${f} = ?`); vals.push(clean(req.body[f])); }
  if ('done' in req.body) { const d = req.body.done ? 1 : 0; sets.push('done = ?', 'done_at = ?'); vals.push(d, d ? new Date().toISOString() : null); }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to change.' });
  db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...vals, t.id);
  // finishing a vendor registration moves the company forward
  if (req.body.done && t.category === 'Vendor registration' && t.related_type === 'company')
    db.prepare(`UPDATE companies SET status = 'Vendor application sent', last_contacted = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status IN ('New','To contact','Contacted','Follow up')`).run(todayNY(), t.related_id);
  res.json(db.prepare('SELECT * FROM tasks WHERE id = ?').get(t.id));
});
app.delete('/api/tasks/:id', requireAuth, (req, res) => {
  const t = db.prepare('SELECT auto FROM tasks WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Not found.' });
  if (t.auto) return res.status(400).json({ error: 'App-made tasks can be checked off, not deleted.' });
  db.prepare('DELETE FROM tasks WHERE id = ?').run(req.params.id); res.json({ ok: true });
});

app.get('/api/runs', requireAuth, (req, res) => res.json(db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT 50').all()));
app.get('/api/meta', requireAuth, (req, res) => res.json({ bidStatuses: BID_STATUSES, companyStatuses: CO_STATUSES, subStatuses: SUB_STATUSES, taskCategories: TASK_CATS, formUrl: 'https://www.primegroupsolution.com/subcontractors' }));

function toCsv(rows, fields) {
  const esc = v => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return [fields.join(','), ...rows.map(r => fields.map(f => esc(r[f])).join(','))].join('\n');
}
app.get('/api/export/:what.csv', requireAuth, (req, res) => {
  const map = { bids: ['bids', BID_FIELDS, 'bids'], companies: ['companies', CO_FIELDS, 'management-companies'], subs: ['subs', SUB_FIELDS, 'subcontractors'] };
  const m = map[req.params.what]; if (!m) return res.status(404).end();
  const rows = db.prepare(`SELECT * FROM ${m[0]}`).all();
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="pgs-${m[2]}.csv"`);
  res.send(toCsv(rows, m[1]));
});

// Daily finder posts new results here
app.post('/api/ingest', (req, res) => {
  const auth = req.headers.authorization || '';
  const tok = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!INGEST_TOKEN || tok.length !== INGEST_TOKEN.length || !crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(INGEST_TOKEN)))
    return res.status(401).json({ error: 'unauthorized' });
  const counts = { added: 0, updated: 0, skipped: 0 };
  const tx = db.transaction(() => {
    for (const b of (req.body.bids || [])) counts[insertBid(b)]++;
    for (const c of (req.body.companies || [])) counts[insertCompany(c)]++;
    for (const c of (req.body.subs || [])) counts[insertSub(c)]++;
  });
  tx();
  syncAutoTasks();
  if (!(req.body.quiet && counts.added === 0)) db.prepare('INSERT INTO runs (kind, added, updated, skipped, summary) VALUES (?,?,?,?,?)')
    .run(clean(req.body.kind || 'Daily search'), counts.added, counts.updated, counts.skipped, clean(req.body.summary || ''));
  res.json(counts);
});
// Lets the finder skip items already on file
app.get('/api/ingest/known', (req, res) => {
  const tok = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (!INGEST_TOKEN || tok !== INGEST_TOKEN) return res.status(401).json({ error: 'unauthorized' });
  res.json({
    bids: db.prepare("SELECT title, agency, solicitation_id, due_date, status, origin, (summary <> '') AS has_summary FROM bids").all(),
    companies: db.prepare('SELECT name FROM companies').all().map(r => r.name),
    subs: db.prepare('SELECT company, email, status, submitted_on FROM subs').all(),
  });
});

app.use(express.static(path.join(__dirname, 'public'), { index: false, maxAge: '1h' }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`PGS Office listening on ${PORT}`));
