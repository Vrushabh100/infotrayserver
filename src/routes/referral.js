const express = require('express');
const wrapAsync = require('../utils/wrapAsync');
const auth = require('../middlewares/auth');
const { referralValidateLimiter } = require('../middlewares/rateLimiter');
const referralController = require('../controllers/referralController');

const router = express.Router();

router.post('/validate', referralValidateLimiter, wrapAsync(referralController.validate));
router.post('/apply', auth, wrapAsync(referralController.apply));
router.get('/me', auth, wrapAsync(referralController.me));

module.exports = router;
