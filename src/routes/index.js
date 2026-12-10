const express = require('express');

const router = express.Router();

router.use('/auth', require('./auth'));
router.use('/profile', require('./profile'));
router.use('/referral', require('./referral'));
router.use('/plan', require('./plan'));
router.use('/payments', require('./payments'));
router.use('/bug-reports', require('./bugReports'));
router.use('/admin', require('./admin'));
router.use('/dev', require('./dev'));

module.exports = router;
