'use strict';

// These products remain in the database for historical order lookup.
const retiredCategories = ['jas-almamater', 'almet', 'almamater'];
const isAlmamater = product => retiredCategories.includes(product?.category);
const closedMessage = 'Almamater tidak dipesan terpisah. Hapus almamater dari keranjang untuk melanjutkan.';
module.exports = { retiredCategories, isAlmamater, closedMessage };
