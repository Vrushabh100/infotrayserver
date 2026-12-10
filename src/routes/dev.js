const express = require('express');
const wrapAsync = require('../utils/wrapAsync');
const { authLimiter } = require('../middlewares/rateLimiter');
const authController = require('../controllers/authController');

const router = express.Router();

router.post('/login', authLimiter, wrapAsync(authController.devLogin));

module.exports = router;
