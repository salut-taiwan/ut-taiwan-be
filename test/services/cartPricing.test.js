'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { deriveModuleCartEntry } = require('../../services/cartPricing');

for (const price of [50000, null, 0, '0.00', '50000.00', 'abc']) {
  test(`all books can be requested for catalogue price ${price}`, () => {
    for (const available of [true, false]) {
      const mod = { price_student: price, is_available: available };
      assert.deepEqual(deriveModuleCartEntry(mod), { priceSnapshot: 0, isRequest: true });
    }
  });
}

test('a missing module requires review', () => {
  assert.deepEqual(deriveModuleCartEntry(undefined), { priceSnapshot: 0, isRequest: true });
});
