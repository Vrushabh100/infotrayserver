const express = require('express');
const wrapAsync = require('../utils/wrapAsync');
const adminAuth = require('../middlewares/adminAuth');
const { adminLimiter } = require('../middlewares/rateLimiter');
const adminController = require('../controllers/adminController');
const bugReportController = require('../controllers/bugReportController');

const router = express.Router();

router.use(adminLimiter, adminAuth);

router.get('/stats', wrapAsync(adminController.stats));
router.get('/users', wrapAsync(adminController.listUsers));
router.get('/users/:id', wrapAsync(adminController.getUser));
router.patch('/users/:id', wrapAsync(adminController.updateUser));
router.delete('/users/:id', wrapAsync(adminController.deleteUser));
router.get('/payments', wrapAsync(adminController.listPayments));
router.get('/orders', wrapAsync(adminController.listOrders));
router.get('/referrals', wrapAsync(adminController.listReferrals));
router.get('/bug-reports', wrapAsync(bugReportController.adminList));
router.post('/referrals', wrapAsync(adminController.createReferral));
router.patch('/referrals/:id', wrapAsync(adminController.updateReferral));
router.delete('/referrals/:id', wrapAsync(adminController.deleteReferral));
router.get('/settings', wrapAsync(adminController.getSettings));
router.patch('/settings', wrapAsync(adminController.updateSettings));
router.get('/audit', wrapAsync(adminController.getAudit));

module.exports = router;
