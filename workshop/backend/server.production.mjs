import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import nodemailer from 'nodemailer';
import twilio from 'twilio';

const app = express();
const port = Number(process.env.PORT || 8000);
const dbPath = process.env.DATABASE_PATH || './credora.sqlite';
const db = new DatabaseSync(dbPath);

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('hex');
const now = () => Date.now();

function query(sql, params = []) { return db.prepare(sql).all(...params); }
function one(sql, params = []) { return db.prepare(sql).get(...params); }
function execute(sql, params = []) { return db.prepare(sql).run(...params); }

db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT UNIQUE,
    phone TEXT UNIQUE,
    password_hash TEXT NOT NULL,
    shop_id INTEGER,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (shop_id) REFERENCES shops(id)
  );

  CREATE TABLE IF NOT EXISTS shops (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT,
    owner_user_id INTEGER,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (owner_user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS otps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    identifier TEXT NOT NULL,
    purpose TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    reset_token_hash TEXT,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shop_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    phone TEXT,
    email TEXT,
    notification_channel TEXT NOT NULL DEFAULT 'sms',
    joined_at TEXT NOT NULL,
    FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS purchases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shop_id INTEGER NOT NULL,
    customer_id INTEGER NOT NULL,
    number TEXT NOT NULL UNIQUE,
    purchase_date TEXT NOT NULL,
    paid REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS purchase_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    purchase_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    quantity REAL NOT NULL,
    unit TEXT NOT NULL,
    unit_cost REAL NOT NULL,
    item_date TEXT NOT NULL,
    FOREIGN KEY (purchase_id) REFERENCES purchases(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS purchase_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shop_id INTEGER NOT NULL,
    purchase_id INTEGER NOT NULL,
    channel TEXT NOT NULL,
    recipient TEXT NOT NULL,
    status TEXT NOT NULL,
    message TEXT,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE,
    FOREIGN KEY (purchase_id) REFERENCES purchases(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    purchase_id INTEGER NOT NULL,
    amount REAL NOT NULL,
    payment_date TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (purchase_id) REFERENCES purchases(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_otps_identifier ON otps(identifier, purpose);
  CREATE INDEX IF NOT EXISTS idx_sessions_hash ON sessions(token_hash);
  CREATE INDEX IF NOT EXISTS idx_customers_shop ON customers(shop_id);
  CREATE INDEX IF NOT EXISTS idx_purchases_shop ON purchases(shop_id);
`);

const allowedOrigin = process.env.FRONTEND_URL || 'http://localhost:5173';
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({ origin(origin, callback) { const allowed = !origin || origin === allowedOrigin || origin === 'http://127.0.0.1:5173'; callback(allowed ? null : new Error('Origin not allowed'), allowed); } }));
app.use(express.json({ limit: '64kb' }));
app.use('/api', rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false }));

function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  let national = '';
  if (/^251[97]\d{8}$/.test(digits)) national = `0${digits.slice(3)}`;
  else if (/^0[97]\d{8}$/.test(digits)) national = digits;
  else if (/^[97]\d{8}$/.test(digits)) national = `0${digits}`;
  if (!/^0[97]\d{8}$/.test(national)) return '';
  return `+251${national.slice(1)}`;
}

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;
function normalizeIdentifier(raw) {
  const value = String(raw || '').trim();
  return emailPattern.test(value) ? value.toLowerCase() : normalizePhone(value);
}

async function sendEmailOtp(identifier, code) {
  const host = process.env.SMTP_HOST;
  if (!host) {
    if (process.env.NODE_ENV === 'production') throw new Error('Email delivery is not configured. Set SMTP_HOST and SMTP credentials.');
    console.log(`[DEV OTP] EMAIL OTP for ${identifier}: ${code}`);
    return 'dev-fallback';
  }
  const transporter = nodemailer.createTransport({
    host,
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT || 587) === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
  });
  await transporter.sendMail({
    from: process.env.SMTP_FROM || 'Credora <no-reply@credora.local>',
    to: identifier,
    subject: 'Your Credora verification code',
    text: `Your Credora verification code is ${code}. It expires in 10 minutes.`,
  });
  return 'smtp';
}

async function sendSmsOtp(identifier, code) {
  const phone = normalizePhone(identifier);
  if (!phone) throw new Error('Invalid Ethiopian phone number');
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const service = process.env.TWILIO_MESSAGING_SERVICE_SID;
  if (sid && token && service) {
    await twilio(sid, token).messages.create({ body: `Your Credora verification code is ${code}. It expires in 10 minutes.`, messagingServiceSid: service, to: phone });
    return 'twilio';
  }
  if (process.env.AFROMESSAGE_API_KEY) {
    const sender = process.env.AFROMESSAGE_SENDER || '';
    const payload = { to: phone, message: `Your Credora verification code is ${code}. It expires in 10 minutes.`, callback: '' };
    if (sender) payload.sender = sender;
    if (process.env.AFROMESSAGE_IDENTIFIER) payload.from = process.env.AFROMESSAGE_IDENTIFIER;
    const response = await fetch('https://api.afromessage.com/api/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.AFROMESSAGE_API_KEY}` },
      body: JSON.stringify(payload),
    });
    const responseBody = await response.json().catch(() => ({}));
    if (!response.ok || responseBody.acknowledge !== 'success') {
      const providerErrors = Array.isArray(responseBody.response?.errors) ? responseBody.response.errors.join(' ') : '';
      throw new Error(providerErrors || responseBody.response?.message || 'AfroMessage rejected the SMS request');
    }
    return 'afromessage';
  }
  if (process.env.SMS_API_URL) {
    const response = await fetch(process.env.SMS_API_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(process.env.SMS_API_TOKEN ? { Authorization: `Bearer ${process.env.SMS_API_TOKEN}` } : {}) }, body: JSON.stringify({ to: phone, message: `Your Credora verification code is ${code}. It expires in 10 minutes.`, sender: process.env.SMS_SENDER || 'Credora' }) });
    if (!response.ok) throw new Error('SMS gateway rejected the OTP request');
    return 'gateway';
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SMS delivery is not configured. Set Twilio credentials or SMS_API_URL.');
  }
  console.log(`[DEV OTP] SMS OTP for ${phone}: ${code}`);
  return 'dev-fallback';
}

async function sendPurchaseReceipt(customer, message) {
  if (!customer) return { channel: 'none', recipient: '', status: 'failed', message: 'Customer not found' };
  try {
    if (customer.notification_channel === 'email' && customer.email) {
      const host = process.env.SMTP_HOST;
      if (!host) { console.log(`[DEV RECEIPT] EMAIL for ${customer.email}: ${message}`); return { channel: 'email', recipient: customer.email, status: 'dev-fallback', message }; }
      const transporter = nodemailer.createTransport({ host, port: Number(process.env.SMTP_PORT || 587), secure: Number(process.env.SMTP_PORT || 587) === 465, auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined });
      await transporter.sendMail({ from: process.env.SMTP_FROM || 'Credora <no-reply@credora.local>', to: customer.email, subject: 'Credora purchase receipt', text: message });
      return { channel: 'email', recipient: customer.email, status: 'accepted', message };
    }
    if (customer.notification_channel === 'sms' && customer.phone) {
      const phone = normalizePhone(customer.phone);
      const sid = process.env.TWILIO_ACCOUNT_SID;
      const token = process.env.TWILIO_AUTH_TOKEN;
      const service = process.env.TWILIO_MESSAGING_SERVICE_SID;
      if (sid && token && service) { await twilio(sid, token).messages.create({ body: message, messagingServiceSid: service, to: phone }); return { channel: 'sms', recipient: phone, status: 'accepted', message }; }
      if (process.env.AFROMESSAGE_API_KEY) { const sender = process.env.AFROMESSAGE_SENDER || ''; const payload = { to: phone, message, callback: '' }; if (sender) payload.sender = sender; if (process.env.AFROMESSAGE_IDENTIFIER) payload.from = process.env.AFROMESSAGE_IDENTIFIER; const response = await fetch('https://api.afromessage.com/api/send', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.AFROMESSAGE_API_KEY}` }, body: JSON.stringify(payload) }); const responseBody = await response.json().catch(() => ({})); if (!response.ok || responseBody.acknowledge !== 'success') { const providerErrors = Array.isArray(responseBody.response?.errors) ? responseBody.response.errors.join(' ') : ''; throw new Error(providerErrors || responseBody.response?.message || 'AfroMessage rejected receipt'); } return { channel: 'sms', recipient: phone, status: 'accepted', message }; }
      if (process.env.SMS_API_URL) { const response = await fetch(process.env.SMS_API_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.SMS_API_TOKEN || ''}` }, body: JSON.stringify({ to: phone, message, sender: process.env.SMS_SENDER || 'Credora' }) }); if (!response.ok) throw new Error('SMS gateway rejected receipt'); return { channel: 'sms', recipient: phone, status: 'accepted', message }; }
      if (process.env.NODE_ENV === 'production') throw new Error('SMS delivery is not configured. Set Twilio credentials or SMS_API_URL.');
      console.log(`[DEV RECEIPT] SMS for ${phone}: ${message}`);
      return { channel: 'sms', recipient: phone, status: 'dev-fallback', message };
    }
    return { channel: customer.notification_channel || 'sms', recipient: customer.phone || customer.email || '', status: 'failed', message: 'Missing delivery contact' };
  } catch (error) {
    return { channel: customer.notification_channel || 'sms', recipient: customer.phone || customer.email || '', status: 'failed', message: error.message || 'Delivery failed' };
  }
}

function createOtp(identifier, purpose) {
  const normalized = normalizeIdentifier(identifier);
  const code = String(Math.floor(100000 + Math.random() * 900000));
  execute('DELETE FROM otps WHERE identifier = ? AND purpose = ?', [normalized, purpose]);
  execute('INSERT INTO otps (identifier,purpose,code_hash,expires_at,attempts,created_at) VALUES (?,?,?,?,0,?)', [normalized, purpose, sha256(code), now() + 10 * 60 * 1000, now()]);
  return code;
}

function getOtp(identifier, purpose) {
  return one('SELECT * FROM otps WHERE identifier = ? AND purpose = ? ORDER BY id DESC LIMIT 1', [normalizeIdentifier(identifier), purpose]);
}

function verifyOtp(identifier, purpose, code) {
  const record = getOtp(identifier, purpose);
  if (!record) return { ok: false, message: 'No verification code was requested for this contact.' };
  if (record.expires_at < now()) { execute('DELETE FROM otps WHERE id = ?', [record.id]); return { ok: false, message: 'The verification code has expired.' }; }
  if (record.code_hash !== sha256(String(code))) {
    const attempts = record.attempts + 1;
    if (attempts >= 5) execute('DELETE FROM otps WHERE id = ?', [record.id]);
    else execute('UPDATE otps SET attempts = ? WHERE id = ?', [attempts, record.id]);
    return { ok: false, message: attempts >= 5 ? 'Too many attempts. Request a new code.' : 'The verification code is incorrect.' };
  }
  return { ok: true, record };
}

function getBearer(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

function authenticate(req, res, next) {
  const token = getBearer(req);
  if (!token) return res.status(401).json({ message: 'Unauthorized' });
  const session = one('SELECT s.*, u.name, u.email, u.phone, u.shop_id FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?', [sha256(token)]);
  if (!session || session.expires_at < now()) { if (session) execute('DELETE FROM sessions WHERE id=?', [session.id]); return res.status(401).json({ message: 'Unauthorized' }); }
  req.user = { id: session.user_id, name: session.name, email: session.email, phone: session.phone, shop_id: session.shop_id };
  next();
}

function issueSession(userId) {
  const token = randomToken();
  execute('INSERT INTO sessions (user_id,token_hash,expires_at,created_at) VALUES (?,?,?,?)', [userId, sha256(token), now() + 7 * 24 * 60 * 60 * 1000, now()]);
  return token;
}

app.get('/', (_req, res) => res.json({ name: 'Credora API', status: 'ok', environment: process.env.NODE_ENV || 'development' }));
app.get('/api/delivery/status', (_req, res) => {
  const smtpConfigured = Boolean(process.env.SMTP_HOST);
  const twilioConfigured = Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_MESSAGING_SERVICE_SID);
  const smsGatewayConfigured = Boolean(process.env.SMS_API_URL);
  const afromessageConfigured = Boolean(process.env.AFROMESSAGE_NAME && process.env.AFROMESSAGE_API_KEY);
  res.json({
    email: smtpConfigured ? 'configured' : 'not-configured',
    sms: afromessageConfigured ? 'afromessage-configured' : twilioConfigured ? 'twilio-configured' : smsGatewayConfigured ? 'gateway-configured' : 'not-configured',
    localEmailInbox: process.env.SMTP_HOST === '127.0.0.1' || process.env.SMTP_HOST === 'localhost',
  });
});

app.post('/api/auth/register/request-otp', async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const password = String(req.body.password || '');
    const identifier = normalizeIdentifier(req.body.identifier);
    const method = String(req.body.method || '').trim().toLowerCase();
    if (!name || !password || !identifier) return res.status(400).json({ message: 'Name, identifier and password are required.' });
    if (password.length < 8) return res.status(400).json({ message: 'Password must contain at least 8 characters.' });
    const isPhone = method === 'phone' || (!method && !emailPattern.test(String(req.body.identifier || '').trim()));
    if (isPhone && !normalizePhone(req.body.identifier)) return res.status(400).json({ message: 'Enter a valid Ethiopian Telebirr or Safaricom number.' });
    if (!isPhone && !emailPattern.test(identifier)) return res.status(400).json({ message: 'Enter a valid email address.' });
    const code = createOtp(identifier, 'register');
    const provider = isPhone ? await sendSmsOtp(identifier, code) : await sendEmailOtp(identifier, code);
    res.json({ message: provider === 'dev-fallback' ? 'Development mode: the OTP was generated and printed to the backend terminal.' : 'Verification code sent successfully.', expires_in: 600, channel: isPhone ? 'sms' : 'email', provider });
  } catch (error) { console.error(error); res.status(500).json({ message: error instanceof Error ? error.message : 'Unable to send the verification code.' }); }
});

app.post('/api/auth/register/verify-otp', async (req, res) => {
  const identifier = normalizeIdentifier(req.body.identifier);
  const result = verifyOtp(identifier, 'register', req.body.otp);
  if (!result.ok) return res.status(400).json({ message: result.message });
  const password = String(req.body.password || '');
  const name = String(req.body.name || '').trim();
  if (password.length < 8 || !name) return res.status(400).json({ message: 'Name and a password of at least 8 characters are required.' });
  const email = emailPattern.test(identifier) ? identifier : null;
  const phone = email ? null : identifier;
  if (one(email ? 'SELECT id FROM users WHERE email=?' : 'SELECT id FROM users WHERE phone=?', [identifier])) return res.status(409).json({ message: 'An account already exists for this contact.' });
  const transaction = db.exec.bind(db);
  transaction('BEGIN');
  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const shopResult = execute('INSERT INTO shops (name,phone,created_at) VALUES (?,?,?)', [`${name}'s Shop`, phone, now()]);
    const shopId = Number(shopResult.lastInsertRowid);
    const userResult = execute('INSERT INTO users (name,email,phone,password_hash,shop_id,created_at) VALUES (?,?,?,?,?,?)', [name, email, phone, passwordHash, shopId, now()]);
    const userId = Number(userResult.lastInsertRowid);
    execute('UPDATE shops SET owner_user_id=? WHERE id=?', [userId, shopId]);
    execute('DELETE FROM otps WHERE id=?', [result.record.id]);
    transaction('COMMIT');
    const token = issueSession(userId);
    res.json({ token, user: { id: userId, name, email, phone } });
  } catch (error) { transaction('ROLLBACK'); throw error; }
});

app.post('/api/auth/login', async (req, res) => {
  const identifier = normalizeIdentifier(req.body.identifier);
  const password = String(req.body.password || '');
  if (!identifier || !password) return res.status(400).json({ message: 'Email or phone number and password are required.' });
  const user = one(emailPattern.test(identifier) ? 'SELECT * FROM users WHERE email=?' : 'SELECT * FROM users WHERE phone=?', [identifier]);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) return res.status(401).json({ message: 'Invalid email/phone number or password.' });
  res.json({ token: issueSession(user.id), user: { id: user.id, name: user.name, email: user.email, phone: user.phone } });
});

app.post('/api/auth/password/request-otp', async (req, res) => {
  const identifier = normalizeIdentifier(req.body.identifier);
  if (!identifier) return res.status(400).json({ message: 'Email or phone number is required.' });
  const user = one(emailPattern.test(identifier) ? 'SELECT id FROM users WHERE email=?' : 'SELECT id FROM users WHERE phone=?', [identifier]);
  if (!user) return res.json({ message: 'If the account exists, a reset code has been sent.', provider: 'none' });
  const code = createOtp(identifier, 'reset');
  let provider;
  try {
    provider = emailPattern.test(identifier) ? await sendEmailOtp(identifier, code) : await sendSmsOtp(identifier, code);
  } catch (error) { console.error(error); return res.status(500).json({ message: error instanceof Error ? error.message : 'Unable to send the reset code.' }); }
  res.json({ message: 'If the account exists, a reset code has been sent.', provider });
});

app.post('/api/auth/password/verify-otp', (req, res) => {
  const identifier = normalizeIdentifier(req.body.identifier);
  const result = verifyOtp(identifier, 'reset', req.body.otp);
  if (!result.ok) return res.status(400).json({ message: result.message });
  const resetToken = randomToken();
  execute('UPDATE otps SET reset_token_hash=? WHERE id=?', [sha256(resetToken), result.record.id]);
  res.json({ reset_token: resetToken });
});

app.post('/api/auth/password/reset', async (req, res) => {
  const identifier = normalizeIdentifier(req.body.identifier);
  const resetToken = String(req.body.reset_token || '');
  const password = String(req.body.password || '');
  if (!identifier || !resetToken || password.length < 8) return res.status(400).json({ message: 'A valid reset token and password of at least 8 characters are required.' });
  const record = one('SELECT * FROM otps WHERE identifier=? AND purpose=? AND reset_token_hash=?', [identifier, 'reset', sha256(resetToken)]);
  if (!record || record.expires_at < now()) return res.status(400).json({ message: 'The reset token is invalid or expired.' });
  const user = one(emailPattern.test(identifier) ? 'SELECT * FROM users WHERE email=?' : 'SELECT * FROM users WHERE phone=?', [identifier]);
  if (!user) return res.status(400).json({ message: 'Account not found.' });
  execute('UPDATE users SET password_hash=? WHERE id=?', [await bcrypt.hash(password, 12), user.id]);
  execute('DELETE FROM otps WHERE id=?', [record.id]);
  execute('DELETE FROM sessions WHERE user_id=?', [user.id]);
  res.json({ message: 'Password updated successfully.' });
});

app.get('/api/auth/me', authenticate, (req, res) => res.json({ user: req.user }));
app.post('/api/auth/logout', authenticate, (req, res) => { const token = getBearer(req); execute('DELETE FROM sessions WHERE token_hash=?', [sha256(token)]); res.json({ message: 'Logged out successfully.' }); });

function requireShop(req, res, next) {
  const shopId = Number(req.params.shopId);
  if (!req.user.shop_id || shopId !== req.user.shop_id) return res.status(403).json({ message: 'Forbidden' });
  next();
}

app.get('/api/shops/:shopId/customers', authenticate, requireShop, (req, res) => {
  const shopId = Number(req.params.shopId);
  const customers = query('SELECT id,name,phone,email,notification_channel,joined_at AS joined FROM customers WHERE shop_id=? ORDER BY id DESC', [shopId]);
  res.json({ customers });
});

app.post('/api/shops/:shopId/customers', authenticate, requireShop, (req, res) => {
  const shopId = Number(req.params.shopId);
  const name = String(req.body.name || '').trim();
  const phone = req.body.phone ? normalizePhone(req.body.phone) : null;
  const email = req.body.email ? String(req.body.email).trim().toLowerCase() : null;
  const channel = req.body.notification_channel || (email ? 'email' : 'sms');
  if (!name) return res.status(400).json({ message: 'Customer name is required.' });
  if (email && !emailPattern.test(email)) return res.status(400).json({ message: 'Invalid customer email.' });
  if (phone === null && channel === 'sms') return res.status(400).json({ message: 'A phone number is required for SMS receipts.' });
  if (channel === 'sms' && !phone) return res.status(400).json({ message: 'Invalid customer phone number.' });
  if (channel === 'email' && !email) return res.status(400).json({ message: 'An email is required for email receipts.' });
  const joined = new Date().toISOString().slice(0, 10);
  const result = execute('INSERT INTO customers (shop_id,name,phone,email,notification_channel,joined_at) VALUES (?,?,?,?,?,?)', [shopId, name, phone, email, channel, joined]);
  res.status(201).json({ customer: one('SELECT id,name,phone,email,notification_channel,joined_at AS joined FROM customers WHERE id=?', [Number(result.lastInsertRowid)]) });
});

function purchaseResponse(purchaseId) {
  const purchase = one('SELECT * FROM purchases WHERE id=?', [purchaseId]);
  if (!purchase) return null;
  const items = query('SELECT id,name,quantity,unit,unit_cost AS unitCost,item_date AS date FROM purchase_items WHERE purchase_id=? ORDER BY id', [purchaseId]);
  return { id: purchase.id, customerId: purchase.customer_id, number: purchase.number, date: purchase.purchase_date, paid: purchase.paid, items };
}

app.get('/api/shops/:shopId/purchases', authenticate, requireShop, (req, res) => {
  const shopId = Number(req.params.shopId);
  const purchases = query('SELECT id FROM purchases WHERE shop_id=? ORDER BY id DESC', [shopId]).map(row => purchaseResponse(row.id));
  res.json({ purchases });
});

app.post('/api/shops/:shopId/purchases', authenticate, requireShop, async (req, res) => {
  const shopId = Number(req.params.shopId);
  const customerId = Number(req.body.customerId);
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  const paid = Number(req.body.paid || 0);
  const customer = one('SELECT id FROM customers WHERE id=? AND shop_id=?', [customerId, shopId]);
  if (!customer) return res.status(400).json({ message: 'Invalid customer.' });
  if (!items.length) return res.status(400).json({ message: 'At least one purchase item is required.' });
  let total = 0;
  for (const item of items) {
    const quantity = Number(item.quantity);
    const unitCost = Number(item.unitCost);
    if (!String(item.name || '').trim() || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitCost) || unitCost <= 0 || !item.date) return res.status(400).json({ message: 'Invalid purchase item.' });
    total += quantity * unitCost;
  }
  if (!Number.isFinite(paid) || paid < 0 || paid > total) return res.status(400).json({ message: 'Payment amount is invalid.' });
  db.exec('BEGIN');
  try {
    const count = one('SELECT COUNT(*) AS count FROM purchases WHERE shop_id=?', [shopId]).count;
    const number = `PUR-${String(count + 1).padStart(4, '0')}`;
    const purchaseDate = String(req.body.date || new Date().toISOString().slice(0, 10));
    const result = execute('INSERT INTO purchases (shop_id,customer_id,number,purchase_date,paid,created_at) VALUES (?,?,?,?,?,?)', [shopId, customerId, number, purchaseDate, paid, now()]);
    const purchaseId = Number(result.lastInsertRowid);
    for (const item of items) execute('INSERT INTO purchase_items (purchase_id,name,quantity,unit,unit_cost,item_date) VALUES (?,?,?,?,?,?)', [purchaseId, String(item.name).trim(), Number(item.quantity), String(item.unit || 'Piece'), Number(item.unitCost), String(item.date)]);
    db.exec('COMMIT');
    const customer = one('SELECT phone,email,notification_channel FROM customers WHERE id=? AND shop_id=?', [customerId, shopId]);
    const receipt = await sendPurchaseReceipt(customer, `Credora purchase ${number}: total ${total.toFixed(2)} ETB, paid ${paid.toFixed(2)} ETB, balance ${(total - paid).toFixed(2)} ETB`);
    execute('INSERT INTO purchase_notifications (shop_id,purchase_id,channel,recipient,status,message,created_at) VALUES (?,?,?,?,?,?,?)', [shopId, purchaseId, receipt.channel, receipt.recipient, receipt.status, receipt.message, now()]);
    res.status(201).json({ purchase: purchaseResponse(purchaseId), notifications: [receipt] });
  } catch (error) { db.exec('ROLLBACK'); throw error; }
});

app.post('/api/shops/:shopId/purchases/:purchaseId/payments', authenticate, requireShop, async (req, res) => {
  const shopId = Number(req.params.shopId);
  const purchaseId = Number(req.params.purchaseId);
  const amount = Number(req.body.amount);
  const purchase = one('SELECT * FROM purchases WHERE id=? AND shop_id=?', [purchaseId, shopId]);
  if (!purchase) return res.status(404).json({ message: 'Purchase not found.' });
  const total = query('SELECT quantity,unit_cost FROM purchase_items WHERE purchase_id=?', [purchaseId]).reduce((sum, item) => sum + item.quantity * item.unit_cost, 0);
  if (!Number.isFinite(amount) || amount <= 0 || purchase.paid + amount > total) return res.status(400).json({ message: 'Payment amount is invalid.' });
  db.exec('BEGIN');
  try {
    const paymentDate = String(req.body.date || new Date().toISOString().slice(0, 10));
    execute('INSERT INTO payments (purchase_id,amount,payment_date,created_at) VALUES (?,?,?,?)', [purchaseId, amount, paymentDate, now()]);
    execute('UPDATE purchases SET paid=paid+? WHERE id=?', [amount, purchaseId]);
    db.exec('COMMIT');
    const customer = one('SELECT c.phone,c.email,c.notification_channel FROM customers c JOIN purchases p ON p.customer_id=c.id WHERE p.id=? AND p.shop_id=?', [purchaseId, shopId]);
    const updated = purchaseResponse(purchaseId);
    const remaining = total - updated.paid;
    const receipt = await sendPurchaseReceipt(customer, `Credora payment receipt: ${amount.toFixed(2)} ETB paid, remaining balance ${remaining.toFixed(2)} ETB`);
    execute('INSERT INTO purchase_notifications (shop_id,purchase_id,channel,recipient,status,message,created_at) VALUES (?,?,?,?,?,?,?)', [shopId, purchaseId, receipt.channel, receipt.recipient, receipt.status, receipt.message, now()]);
    res.status(201).json({ purchase: updated, notifications: [receipt] });
  } catch (error) { db.exec('ROLLBACK'); throw error; }
});

app.get('/api/shops/:shopId/purchases/:purchaseId/notifications', authenticate, requireShop, (req, res) => {
  const shopId = Number(req.params.shopId);
  const purchaseId = Number(req.params.purchaseId);
  const purchase = one('SELECT id FROM purchases WHERE id=? AND shop_id=?', [Number(req.params.purchaseId), shopId]);
  if (!purchase) return res.status(404).json({ message: 'Purchase not found.' });
  res.json({ notifications: query('SELECT id,channel,recipient,status,message,created_at AS createdAt FROM purchase_notifications WHERE shop_id=? AND purchase_id=? ORDER BY id DESC', [shopId, purchaseId]) });
});

app.listen(port, '0.0.0.0', () => console.log(`Credora production API listening on http://0.0.0.0:${port}`));
