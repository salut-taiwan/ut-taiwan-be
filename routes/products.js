const auth = require('../middleware/auth');
const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/productController');

router.get('/', auth, ctrl.listProducts);
router.get('/:id', auth, ctrl.getProduct);
router.get('/:id/claim-cta', auth, ctrl.getClaimCta);

module.exports = router;
