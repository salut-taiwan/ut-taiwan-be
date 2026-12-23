const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const ctrl = require('../controllers/cartController');

const canOrder = require('../middleware/canOrder');
router.use(auth);

router.get('/', ctrl.getCart);
router.post('/items', canOrder, ctrl.addItem);
router.post('/packages', canOrder, ctrl.addPackage);
router.post('/merch', canOrder, ctrl.addMerch);
router.put('/items/:itemId', canOrder, ctrl.updateItem);
router.patch('/items/:itemId/convert-to-request', canOrder, ctrl.convertItemToRequest);
router.delete('/items/:itemId', ctrl.removeItem);
router.delete('/', ctrl.clearCart);

module.exports = router;
