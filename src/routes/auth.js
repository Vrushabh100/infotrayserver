const express = require('express');
const wrapAsync = require('../utils/wrapAsync');
const auth = require('../middlewares/auth');
const { authLimiter } = require('../middlewares/rateLimiter');
const authController = require('../controllers/authController');

const router = express.Router();

router.post('/google', authLimiter, wrapAsync(authController.googleLogin));
router.post('/google/code', authLimiter, wrapAsync(authController.googleCodeLogin));
router.get('/me', auth, wrapAsync(authController.me));
router.post('/logout', auth, wrapAsync(authController.logout));

module.exports = router;
