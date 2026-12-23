const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const adminOnly = require('../middleware/adminOnly');
const ctrl = require('../controllers/moduleController');

router.get('/', auth, ctrl.listModules);
router.get('/search', auth, ctrl.searchModules);
router.post('/', auth, adminOnly, ctrl.createModule);
router.get('/:id', auth, ctrl.getModule);

module.exports = router;
