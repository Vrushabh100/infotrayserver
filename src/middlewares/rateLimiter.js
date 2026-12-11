const rateLimitPackage = require('express-rate-limit');
const env = require('../config/env');
const { errorPayload } = require('../utils/errors');

const rateLimit = typeof rateLimitPackage === 'function' ? rateLimitPackage : rateLimitPackage.rateLimit;
const isDev = !env.isProduction;

function limiter(config) {
  return rateLimit({
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler(req, res) {
      res.status(429).json(errorPayload('RATE_LIMITED', config.message || 'Too many requests, please try again later.'));
    },
    ...config,
  });
}

const authLimiter = limiter({
  windowMs: 15 * 60 * 1000,
  limit: isDev ? 200 : 30,
  message: 'Too many authentication attempts, please try again later.',
});

const referralValidateLimiter = limiter({
  windowMs: 15 * 60 * 1000,
  limit: isDev ? 300 : 40,
  message: 'Too many referral code checks, please try again later.',
});

const paymentLimiter = limiter({
  windowMs: 60 * 60 * 1000,
  limit: isDev ? 200 : 30,
  message: 'Too many payment requests, please try again later.',
});

const paymentConfirmLimiter = limiter({
  windowMs: 15 * 60 * 1000,
  limit: isDev ? 300 : 60,
  message: 'Too many payment confirmation attempts, please try again later.',
});

const bugReportLimiter = limiter({
  windowMs: 60 * 60 * 1000,
  limit: isDev ? 100 : 20,
  message: 'Too many bug reports, please try again later.',
});

const webhookLimiter = limiter({
  windowMs: 60 * 1000,
  limit: isDev ? 1000 : 120,
  message: 'Too many payment webhook requests, please try again later.',
});

const adminLimiter = limiter({
  windowMs: 15 * 60 * 1000,
  limit: isDev ? 300 : 120,
  message: 'Too many admin requests, please try again later.',
});

const apiLimiter = limiter({
  windowMs: 15 * 60 * 1000,
  limit: isDev ? 5000 : 500,
  message: 'Too many requests, please try again later.',
});

module.exports = {
  authLimiter,
  referralValidateLimiter,
  paymentLimiter,
  paymentConfirmLimiter,
  bugReportLimiter,
  webhookLimiter,
  adminLimiter,
  apiLimiter,
};
