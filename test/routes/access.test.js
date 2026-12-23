const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, stubBackend, studentUser, adminUser, freshIp } = require('../helpers/testApp');

test('facility data requires login', async () => {
  for (const path of ['modules', 'modules/search', 'packages', 'products', 'panduan', 'catalog/programs/1/subjects']) {
    await request(app).get('/api/' + path).set('X-Forwarded-For', freshIp()).expect(401);
  }
});

test('nonmembers cannot create orders, including manual requests', async () => {
  const h = stubBackend({ user: studentUser({ salut_approved_at: null }) });
  try {
    for (const path of ['cart/items', 'cart/packages', 'cart/merch', 'orders/checkout']) {
      await request(app).post('/api/' + path).set('X-Forwarded-For', freshIp())
        .set('Authorization', 'Bearer t').send({ manualBooks: [{ code: 'D123', name: 'D' }] }).expect(403);
    }
    assert.equal(h.calls.rpc.length, 0);
    assert.equal(h.calls.insert.length, 0);
  } finally { h.restore(); }
});

for (const user of [studentUser({ salut_approved_at: new Date().toISOString() }), adminUser({ salut_approved_at: null })]) {
  test(user.role + ' with ordering rights cannot add retired merchandise', async () => {
    const h = stubBackend({ user, query: { product_skus: { findFirst: async () => ({
      id: 'sku', products: { category: 'jas-almamater' },
    }) } } });
    try {
      await request(app).post('/api/cart/merch').set('X-Forwarded-For', freshIp())
        .set('Authorization', 'Bearer t').send({ skuId: '22222222-2222-2222-2222-222222222222', quantity: 1 }).expect(409);
      assert.equal(h.calls.insert.length, 0);
    } finally { h.restore(); }
  });
}
