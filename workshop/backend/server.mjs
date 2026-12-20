import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import nodemailer from 'nodemailer';
import twilio from 'twilio';

const app = express();
const port = Number(process.env.PORT || 8000);
const otpStore = new Map();

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;

function normalizePhone(raw) {
  const value = String(raw || '').trim();
  const digits = value.replace(/\D/g, '');

  if (!digits) return '';

  let nationalDigits = '';
  if (digits.startsWith('251') && digits.length === 12) {
    nationalDigits = `0${digits.slice(3)}`;
  } else if (digits.length === 10 && /^[079]/.test(digits)) {
    nationalDigits = digits;
  } else if (digits.length === 9 && /^[79]/.test(digits)) {
    nationalDigits = `0${digits}`;
  } else {
    return '';
  }

  if (!/^0(9|7)[0-9]{8}$/.test(nationalDigits)) return '';
  return `+251${nationalDigits.slice(1)}`;
}

function isValidEthiopianPhone(raw) {
  const value = String(raw || '').trim();
  if (!value) return false;

  const digits = value.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('251')) {
    return /^251[97][0-9]{8}$/.test(digits);
  }
  if (digits.length === 10) {
    return /^0[97][0-9]{8}$/.test(digits);
  }
  if (digits.length === 9) {
    return /^[97][0-9]{8}$/.test(digits);
  }

  return false;
}

function normalizeIdentifier(identifier) {
  const value = String(identifier || '').trim();
  return value.includes('@') ? value.toLowerCase() : normalizePhone(value);
}

function generateOtp() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function getOtpRecord(identifier) {
  return otpStore.get(normalizeIdentifier(identifier));
}

function saveOtp(identifier, code) {
  otpStore.set(normalizeIdentifier(identifier), {
    code,
    expiresAt: Date.now() + 10 * 60 * 1000,
    attempts: 0,
  });
}

function deleteOtp(identifier) {
  otpStore.delete(normalizeIdentifier(identifier));
}

async function sendEmailOtp(identifier, code) {
  const smtpHost = process.env.SMTP_HOST;
  const smtpUser = process.env.SMTP_USER;
  const smtpPassword = process.env.SMTP_PASSWORD;

  if (!smtpHost) {
    console.log(`[DEV OTP] EMAIL OTP for ${identifier}: ${code}`);
    return { provider: 'dev-fallback' };
  }

  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT || 587) === 465,
    auth: smtpUser ? { user: smtpUser, pass: smtpPassword } : undefined,
    ignoreTLS: smtpHost === '127.0.0.1' || smtpHost === 'localhost',
  });

  try {
    await transporter.sendMail({
      from: process.env.SMTP_FROM || 'Credora <no-reply@credora.local>',
      to: identifier,
      subject: 'Your Credora verification code',
      text: `Your Credora verification code is ${code}. It expires in 10 minutes.`,
      html: `<p>Your Credora verification code is <strong>${code}</strong>.</p><p>It expires in 10 minutes.</p>`,
    });

    return { provider: 'smtp' };
  } catch (error) {
    console.warn(`[DEV OTP] SMTP unavailable for ${identifier}; falling back to terminal output.`, error.message || error);
    console.log(`[DEV OTP] EMAIL OTP for ${identifier}: ${code}`);
    return { provider: 'dev-fallback' };
  }
}

async function sendSmsOtp(identifier, code) {
  const phone = normalizePhone(identifier);
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const messagingServiceSid = process.env.TWILIO_MESSAGING_SERVICE_SID;

  if (accountSid && authToken && messagingServiceSid) {
    const client = twilio(accountSid, authToken);
    await client.messages.create({
      body: `Your Credora verification code is ${code}. It expires in 10 minutes.`,
      messagingServiceSid,
      to: phone,
    });
    return { provider: 'twilio' };
  }

  const genericUrl = process.env.SMS_API_URL;
  if (genericUrl) {
    const response = await fetch(genericUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(process.env.SMS_API_TOKEN ? { Authorization: `Bearer ${process.env.SMS_API_TOKEN}` } : {}),
      },
      body: JSON.stringify({
        to: phone,
        message: `Your Credora verification code is ${code}. It expires in 10 minutes.`,
        sender: process.env.SMS_SENDER || 'Credora',
      }),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`SMS provider rejected request: ${text || response.statusText}`);
    }

    return { provider: 'gateway' };
  }

  console.log(`[DEV OTP] SMS OTP for ${phone}: ${code}`);
  return { provider: 'dev-fallback' };
}

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '1mb' }));

app.get('/', (_req, res) => {
  res.json({
    name: 'Credora Demo API',
    status: 'ok',
    environment: process.env.NODE_ENV || 'development',
  });
});

app.use('/api', (req, res, next) => {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

  if (
    req.path === '/auth/login' ||
    req.path === '/auth/register/request-otp' ||
    req.path === '/auth/register/verify-otp' ||
    req.path === '/auth/password/request-otp' ||
    req.path === '/auth/password/verify-otp' ||
    req.path === '/auth/password/reset'
  ) {
    return next();
  }

  if (req.path === '/auth/me' || req.path === '/auth/logout') {
    if (!token) {
      return res.status(401).json({ message: 'Unauthorized' });
    }
    return next();
  }

  next();
});

app.post('/api/auth/login', (req, res) => {
  const identifier = String(req.body.identifier || '').trim();
  const password = String(req.body.password || '').trim();

  if (!identifier || !password) {
    return res.status(400).json({ message: 'Email/phone number and password are required.' });
  }

  return res.json({
    token: `demo-token-${Buffer.from(identifier).toString('base64url')}`,
    user: { id: 1, name: 'Demo User', identifier },
  });
});

app.post('/api/auth/register/request-otp', async (req, res) => {
  try {
    const identifier = String(req.body.identifier || '').trim();
    const name = String(req.body.name || '').trim();
    const password = String(req.body.password || '').trim();
    const requestedMethod = String(req.body.method || '').trim().toLowerCase();

    if (!identifier || !password || !name) {
      return res.status(400).json({ message: 'Full name, identifier and password are required.' });
    }

    const isPhone = requestedMethod === 'phone' || (!requestedMethod && !emailPattern.test(identifier));

    if (isPhone) {
      if (!isValidEthiopianPhone(identifier)) {
        return res.status(400).json({ message: 'Enter a valid Ethiopian Telebirr or Safaricom number starting with 09, 07, 9, 7, 2519, 2517, +2519 or +2517.' });
      }
    } else if (!emailPattern.test(identifier)) {
      return res.status(400).json({ message: 'Enter a valid email address.' });
    }

    const otp = generateOtp();
    saveOtp(identifier, otp);

    const provider = isPhone ? await sendSmsOtp(identifier, otp) : await sendEmailOtp(identifier, otp);

    return res.json({
      message:
        provider.provider === 'dev-fallback'
          ? 'Development mode: the OTP was generated and printed to the backend terminal. Configure SMTP or SMS credentials to deliver it to the real contact.'
          : 'Verification code sent successfully.',
      expires_in: 600,
      channel: isPhone ? 'sms' : 'email',
      provider: provider.provider,
    });
  } catch (error) {
    console.error('register request otp failed:', error);
    return res.status(500).json({
      message: error instanceof Error ? error.message : 'Unable to send the verification code.',
    });
  }
});

app.post('/api/auth/register/verify-otp', (req, res) => {
  const identifier = String(req.body.identifier || '').trim();
  const otp = String(req.body.otp || '').trim();

  if (!identifier || !otp) {
    return res.status(400).json({ message: 'Identifier and verification code are required.' });
  }

  const record = getOtpRecord(identifier);
  if (!record) {
    return res.status(400).json({ message: 'No OTP was requested for this contact.' });
  }

  if (Date.now() > record.expiresAt) {
    deleteOtp(identifier);
    return res.status(400).json({ message: 'The verification code has expired.' });
  }

  if (record.code !== otp) {
    record.attempts += 1;
    if (record.attempts >= 5) {
      deleteOtp(identifier);
      return res.status(400).json({ message: 'Too many attempts. Please request a new code.' });
    }
    return res.status(400).json({ message: 'The verification code is incorrect.' });
  }

  deleteOtp(identifier);
  return res.json({
    token: `demo-token-${Buffer.from(identifier + ':verified').toString('base64url')}`,
    user: { id: 2, name: identifier },
  });
});

app.post('/api/auth/password/request-otp', async (req, res) => {
  try {
    const identifier = String(req.body.identifier || '').trim();

    if (!identifier) {
      return res.status(400).json({ message: 'Email or phone number is required.' });
    }

    const otp = generateOtp();
    saveOtp(identifier, otp);

    const provider = identifier.includes('@') ? await sendEmailOtp(identifier, otp) : await sendSmsOtp(identifier, otp);

    return res.json({
      message:
        provider.provider === 'dev-fallback'
          ? 'Development mode: the reset code was generated and printed to the backend terminal. Configure SMTP or SMS credentials to deliver it to the real contact.'
          : 'If the account exists, a reset code has been sent.',
      provider: provider.provider,
    });
  } catch (error) {
    console.error('password request otp failed:', error);
    return res.status(500).json({
      message: error instanceof Error ? error.message : 'Unable to send the reset code.',
    });
  }
});

app.post('/api/auth/password/verify-otp', (req, res) => {
  const identifier = String(req.body.identifier || '').trim();
  const otp = String(req.body.otp || '').trim();

  if (!identifier || !otp) {
    return res.status(400).json({ message: 'Identifier and verification code are required.' });
  }

  const record = getOtpRecord(identifier);
  if (!record) {
    return res.status(400).json({ message: 'No reset code was requested for this contact.' });
  }

  if (Date.now() > record.expiresAt) {
    deleteOtp(identifier);
    return res.status(400).json({ message: 'The reset code has expired.' });
  }

  if (record.code !== otp) {
    record.attempts += 1;
    if (record.attempts >= 5) {
      deleteOtp(identifier);
      return res.status(400).json({ message: 'Too many attempts. Please request a new code.' });
    }
    return res.status(400).json({ message: 'The reset code is incorrect.' });
  }

  deleteOtp(identifier);
  return res.json({
    reset_token: `reset-token-${Buffer.from(identifier + ':reset').toString('base64url')}`,
  });
});

app.post('/api/auth/password/reset', (req, res) => {
  const identifier = String(req.body.identifier || '').trim();
  const token = String(req.body.reset_token || '').trim();
  const password = String(req.body.password || '').trim();

  if (!identifier || !token || !password) {
    return res.status(400).json({ message: 'A valid identifier, reset token and password are required.' });
  }

  return res.json({
    message: 'Password updated successfully.',
  });
});

app.get('/api/auth/me', (_req, res) => {
  return res.json({
    id: 1,
    name: 'Demo User',
    email: 'demo@credora.test',
    role: 'shop_owner',
  });
});

app.post('/api/auth/logout', (_req, res) => {
  return res.json({ message: 'Logged out successfully.' });
});

app.use((req, res) => {
  res.status(404).json({
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
});

app.listen(port, '0.0.0.0', () => {
  console.log(`Credora demo API listening on http://0.0.0.0:${port}`);
});
