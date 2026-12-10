const express = require('express');
const wrapAsync = require('../utils/wrapAsync');
const auth = require('../middlewares/auth');
const { paymentLimiter, paymentConfirmLimiter } = require('../middlewares/rateLimiter');
const paymentController = require('../controllers/paymentController');

const router = express.Router();

// The raw-body Razorpay webhook is mounted in app.js before express.json().
// Do not duplicate it here.

router.get('/checkout', wrapAsync(paymentController.checkoutPage));
router.post('/create-order', auth, paymentLimiter, wrapAsync(paymentController.createOrder));
router.post('/verify', auth, wrapAsync(paymentController.verify));
router.post('/confirm', paymentConfirmLimiter, wrapAsync(paymentController.confirm));
router.post('/mock-confirm', paymentConfirmLimiter, wrapAsync(paymentController.mockConfirm));
router.get('/status', auth, wrapAsync(paymentController.status));
router.post('/mock-pay', auth, paymentLimiter, wrapAsync(paymentController.mockPay));
router.get('/history', auth, wrapAsync(paymentController.history));
router.get('/order/:orderId', wrapAsync(paymentController.getOrder));

module.exports = router;
