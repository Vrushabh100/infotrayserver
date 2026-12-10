const planService = require('../services/planService');

module.exports.getPlan = async (req, res, next) => {
  try {
    return res.json({ plan: planService.planForUser(req.user) });
  } catch (error) {
    return next(error);
  }
};
