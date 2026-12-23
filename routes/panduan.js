const auth = require('../middleware/auth');
const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/panduanController');

router.get('/', auth, ctrl.getCategories);

module.exports = router;
