const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/packageController');
const auth = require('../middleware/auth');
const adminOnly = require('../middleware/adminOnly');

router.get('/', auth, ctrl.listPackages);
router.post('/sync', auth, adminOnly, ctrl.syncPackages);
router.get('/:id', auth, ctrl.getPackage);

module.exports = router;
