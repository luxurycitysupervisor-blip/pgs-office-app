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
CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY, kind TEXT, ran_at TEXT DEFAULT CURRENT_TIMESTAMP, added INTEGER, updated INTEGER, skipped INTEGER, summary TEXT);
`);

const norm = s => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
const bidKey = b => (b.solicitation_id ? norm(b.solicitation_id) + '|' : '') + norm(b.title).slice(0, 80) + '|' + norm(b.agency).slice(0, 40);
const coKey = c => norm(c.name).replace(/\b(inc|llc|corp|corporation|co|company|the|group|services|management|mgmt|realty|real estate)\b/g, '').replace(/\s+/g, ' ').trim() || norm(c.name);

const BID_FIELDS = ['title','agency','solicitation_id','location','trades','due_date','due_time','est_value','prevailing_wage','set_aside','summary','url','source','kind','fit','status','notes','found_date'];
const CO_FIELDS = ['name','region','portfolio','website','phone','email','address','vendor_page','contact_name','contact_title','building_types','why_fit','sources','status','priority','notes','last_contacted','next_follow_up','found_date'];
const SUB_APPLICANT_FIELDS = ['company','contact_name','email','phone','website','trades','service_area','crew_size','years_in_business','gl_answer','wc_answer','licensed_answer','references_answer','language','applicant_message','submitted_on'];
const SUB_FIELDS = [...SUB_APPLICANT_FIELDS, 'source','status','rating','gl_coi_expires','wc_coi_expires','w9_on_file','agreement_signed','invited_on','next_follow_up','notes','found_date'];
const SUB_STATUSES = ['Prospect','Invited','New application','Reviewing','Docs requested','Approved','On hold','Not approved'];
const subKey = c => { const e = String(c.email || '').trim().toLowerCase(); return e ? 'e:' + e : 'c:' + coKey({ name: c.company }); };
const BID_STATUSES = ['New','Reviewing','Bidding','Submitted','Won','Lost','Pass'];
const CO_STATUSES = ['New','To contact','Contacted','Follow up','Meeting set','Approved vendor','Not interested'];

const clean = (v) => v == null ? '' : (Array.isArray(v) ? JSON.stringify(v) : String(v)).slice(0, 4000);

function insertBid(b) {
  const row = {}; BID_FIELDS.forEach(f => row[f] = clean(b[f]));
  if (!row.title) return 'skipped';
  if (!BID_STATUSES.includes(row.status)) row.status = 'New';
  row.found_date = row.found_date || new Date().toISOString().slice(0, 10);
  const key = bidKey(row);
  const existing = db.prepare('SELECT id, status FROM bids WHERE dedupe_key = ?').get(key);
  if (existing) {
    // refresh public facts only; never overwrite the office's status or notes
    db.prepare(`UPDATE bids SET due_date = COALESCE(NULLIF(?, ''), due_date), due_time = COALESCE(NULLIF(?, ''), due_time),
      url = COALESCE(NULLIF(url, ''), ?), est_value = COALESCE(NULLIF(est_value, ''), ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .run(row.due_date, row.due_time, row.url, row.est_value, existing.id);
    return 'updated';
  }
  db.prepare(`INSERT INTO bids (dedupe_key, ${BID_FIELDS.join(',')}) VALUES (@dedupe_key, ${BID_FIELDS.map(f => '@' + f).join(',')})`).run({ ...row, dedupe_key: key });
  return 'added';
}
function insertCompany(c) {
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
app.post('/api/bids', requireAuth, (req, res) => { const r = insertBid({ ...req.body, source: req.body.source || 'Added by office' }); res.json({ result: r }); });
app.patch('/api/bids/:id', requireAuth, (req, res) => {
  const sets = [], vals = [];
  for (const f of BID_FIELDS) if (f in req.body) {
    if (f === 'status' && !BID_STATUSES.includes(req.body[f])) continue;
    sets.push(`${f} = ?`); vals.push(clean(req.body[f]));
  }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to change.' });
  db.prepare(`UPDATE bids SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(...vals, req.params.id);
  res.json(db.prepare('SELECT * FROM bids WHERE id = ?').get(req.params.id));
});

// Companies
app.get('/api/companies', requireAuth, (req, res) => res.json(db.prepare(`SELECT * FROM companies ORDER BY CASE priority WHEN 'High' THEN 0 WHEN 'Medium' THEN 1 ELSE 2 END, name`).all()));
app.post('/api/companies', requireAuth, (req, res) => res.json({ result: insertCompany(req.body) }));
app.patch('/api/companies/:id', requireAuth, (req, res) => {
  const sets = [], vals = [];
  for (const f of CO_FIELDS) if (f in req.body) {
    if (f === 'status' && !CO_STATUSES.includes(req.body[f])) continue;
    sets.push(`${f} = ?`); vals.push(clean(req.body[f]));
  }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to change.' });
  db.prepare(`UPDATE companies SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(...vals, req.params.id);
  res.json(db.prepare('SELECT * FROM companies WHERE id = ?').get(req.params.id));
});

// Subcontractors
app.get('/api/subs', requireAuth, (req, res) => res.json(db.prepare(`SELECT * FROM subs ORDER BY CASE status WHEN 'New application' THEN 0 WHEN 'Reviewing' THEN 1 WHEN 'Docs requested' THEN 2 WHEN 'Approved' THEN 3 WHEN 'Invited' THEN 4 WHEN 'Prospect' THEN 5 ELSE 6 END, submitted_on DESC, company`).all()));
app.post('/api/subs', requireAuth, (req, res) => res.json({ result: insertSub({ ...req.body, source: req.body.source || 'Added by office' }) }));
app.patch('/api/subs/:id', requireAuth, (req, res) => {
  const sets = [], vals = [];
  for (const f of SUB_FIELDS) if (f in req.body) {
    if (f === 'status' && !SUB_STATUSES.includes(req.body[f])) continue;
    sets.push(`${f} = ?`); vals.push(clean(req.body[f]));
  }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to change.' });
  db.prepare(`UPDATE subs SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(...vals, req.params.id);
  res.json(db.prepare('SELECT * FROM subs WHERE id = ?').get(req.params.id));
});

app.get('/api/runs', requireAuth, (req, res) => res.json(db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT 50').all()));
app.get('/api/meta', requireAuth, (req, res) => res.json({ bidStatuses: BID_STATUSES, companyStatuses: CO_STATUSES, subStatuses: SUB_STATUSES, formUrl: 'https://www.primegroupsolution.com/subcontractors' }));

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
  if (!(req.body.quiet && counts.added === 0)) db.prepare('INSERT INTO runs (kind, added, updated, skipped, summary) VALUES (?,?,?,?,?)')
    .run(clean(req.body.kind || 'Daily search'), counts.added, counts.updated, counts.skipped, clean(req.body.summary || ''));
  res.json(counts);
});
// Lets the finder skip items already on file
app.get('/api/ingest/known', (req, res) => {
  const tok = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (!INGEST_TOKEN || tok !== INGEST_TOKEN) return res.status(401).json({ error: 'unauthorized' });
  res.json({
    bids: db.prepare('SELECT title, agency, solicitation_id, due_date, status FROM bids').all(),
    companies: db.prepare('SELECT name FROM companies').all().map(r => r.name),
    subs: db.prepare('SELECT company, email, status, submitted_on FROM subs').all(),
  });
});

app.use(express.static(path.join(__dirname, 'public'), { index: false, maxAge: '1h' }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`PGS Office listening on ${PORT}`));
