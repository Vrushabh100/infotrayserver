const express = require('express');
const wrapAsync = require('../utils/wrapAsync');
const auth = require('../middlewares/auth');
const profileController = require('../controllers/profileController');

const router = express.Router();

router.get('/', auth, wrapAsync(profileController.getProfile));
router.patch('/', auth, wrapAsync(profileController.updateProfile));

module.exports = router;
