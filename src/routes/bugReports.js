const express = require('express');
const wrapAsync = require('../utils/wrapAsync');
const auth = require('../middlewares/auth');
const { bugReportLimiter } = require('../middlewares/rateLimiter');
const bugReportController = require('../controllers/bugReportController');

const router = express.Router();

router.post('/', auth, bugReportLimiter, wrapAsync(bugReportController.create));

module.exports = router;
