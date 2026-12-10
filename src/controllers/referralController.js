const settingsService = require('../services/settingsService');
const referralService = require('../services/referralService');
const { ApiError } = require('../utils/errors');

module.exports.validate = async (req, res, next) => {
  try {
    const rawCode = req.body && req.body.code;
    if (typeof rawCode !== 'string' || !rawCode.trim()) {
      throw new ApiError('VALIDATION_ERROR', 'code is required', 400);
    }
    if (!(await settingsService.isEnabled('referralsEnabled'))) {
      return res.json({
        valid: false,
        code: referralService.normalizeReferralCode(rawCode) || String(rawCode).trim().toUpperCase(),
        type: null,
        plan: null,
        usesLeft: 0,
        message: 'The referral program is temporarily paused.',
      });
    }
    const codeDoc = await referralService.findCode(rawCode);
    return res.json(referralService.publicValidation(rawCode, codeDoc));
  } catch (error) {
    return next(error);
  }
};

module.exports.apply = async (req, res, next) => {
  try {
    const rawCode = req.body && req.body.code;
    if (typeof rawCode !== 'string' || !rawCode.trim()) {
      throw new ApiError('VALIDATION_ERROR', 'code is required', 400);
    }
    if (!(await settingsService.isEnabled('referralsEnabled'))) {
      throw new ApiError('REFERRALS_DISABLED', 'The referral program is temporarily paused.', 403);
    }
    const result = await referralService.redeemCodeForUser(req.user, rawCode);
    return res.json({
      applied: Boolean(result.applied),
      plan: result.plan,
      message: result.message,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports.me = async (req, res, next) => {
  try {
    return res.json(await referralService.personalOverview(req.user));
  } catch (error) {
    return next(error);
  }
};
