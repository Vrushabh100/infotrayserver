const express = require('express');
const wrapAsync = require('../utils/wrapAsync');
const auth = require('../middlewares/auth');
const planController = require('../controllers/planController');

const router = express.Router();

router.get('/', auth, wrapAsync(planController.getPlan));

module.exports = router;
