import test from 'node:test';
import assert from 'node:assert/strict';

const base = process.env.TEST_API_URL || 'http://localhost:8000/api';

async function json(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

test('protected and shop routes reject unauthorized access', async () => {
  const me = await json(`${base}/auth/me`);
  assert.equal(me.response.status, 401);

  const customers = await json(`${base}/shops/1/customers`, {
    headers: { Authorization: 'Bearer invalid-token' },
  });
  assert.equal(customers.response.status, 401);
});

test('bad login is rejected and persisted account login works', async () => {
  const bad = await json(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'audit@credora.test', password: 'WrongPassword1!' }),
  });
  assert.equal(bad.response.status, 401);

  const login = await json(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'audit@credora.test', password: 'Secret123!' }),
  });
  assert.equal(login.response.status, 200);
  assert.ok(login.data.token);

  const headers = {
    Authorization: `Bearer ${login.data.token}`,
    'Content-Type': 'application/json',
  };
  const me = await json(`${base}/auth/me`, { headers });
  assert.equal(me.response.status, 200);
  assert.equal(me.data.user.email, 'audit@credora.test');

  const logout = await json(`${base}/auth/logout`, { method: 'POST', headers });
  assert.equal(logout.response.status, 200);

  const revoked = await json(`${base}/auth/me`, { headers });
  assert.equal(revoked.response.status, 401);
});

test('customer, purchase, payment, and notification APIs persist data', async () => {
  const login = await json(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'audit@credora.test', password: 'Secret123!' }),
  });
  assert.equal(login.response.status, 200);

  const me = await json(`${base}/auth/me`, { headers: { Authorization: `Bearer ${login.data.token}` } });
  const shopId = me.data.user.shop_id;
  const headers = { Authorization: `Bearer ${login.data.token}`, 'Content-Type': 'application/json' };

  const customer = await json(`${base}/shops/${shopId}/customers`, {
    method: 'POST', headers,
    body: JSON.stringify({ name: 'Test Buyer', phone: '0710766709', notification_channel: 'sms' }),
  });
  assert.equal(customer.response.status, 201);
  assert.equal(customer.data.customer.phone, '+251710766709');

  const purchase = await json(`${base}/shops/${shopId}/purchases`, {
    method: 'POST', headers,
    body: JSON.stringify({ customerId: customer.data.customer.id, date: '2026-12-20', paid: 500, items: [{ name: 'Cement', quantity: 2, unit: 'Bag', unitCost: 850, date: '2026-12-20' }] }),
  });
  assert.equal(purchase.response.status, 201);

  const purchaseId = purchase.data.purchase.id;
  const overpay = await json(`${base}/shops/${shopId}/purchases/${purchaseId}/payments`, {
    method: 'POST', headers,
    body: JSON.stringify({ amount: 5000 }),
  });
  assert.equal(overpay.response.status, 400);

  const payment = await json(`${base}/shops/${shopId}/purchases/${purchaseId}/payments`, {
    method: 'POST', headers,
    body: JSON.stringify({ amount: 200, date: '2026-12-20' }),
  });
  assert.equal(payment.response.status, 201);
  assert.equal(payment.data.purchase.paid, 700);

  const notifications = await json(`${base}/shops/${shopId}/purchases/${purchaseId}/notifications`, { headers });
  assert.equal(notifications.response.status, 200);
  assert.ok(notifications.data.notifications.length >= 2);
});

test('Ethiopian and invalid phone formats are validated', async () => {
  for (const identifier of ['0710766709', '0910766709', '+251710766709', '251710766709']) {
    const response = await json(`${base}/auth/register/request-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Phone Test', identifier, password: 'Secret123!', method: 'phone' }),
    });
    assert.equal(response.response.status, 200);
  }

  const invalid = await json(`${base}/auth/register/request-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Phone Test', identifier: '123456789', password: 'Secret123!', method: 'phone' }),
  });
  assert.equal(invalid.response.status, 400);
});
