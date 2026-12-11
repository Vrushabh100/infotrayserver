/*
 * Infotray Server
 *
 * COPYING THIS EXTENSION'S FUNCTIONALITIES, CODE, DESIGN, AND IDEA ARE STRICTLY RESTRICTED. THIS IDEA IS PATENTED, INCLUDING FUNCTIONALITIES, DESIGN, FUNCTIONS, FEATURES, AND CODE AND BUILDS.
 *
 * Copyright (c) 2026 Infotray. All rights reserved. Proprietary and confidential.
 * See NOTICE.md and LICENSE. No license is granted except by a separate written agreement.
 */

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const env = require('./src/config/env');
const { ensureDb, connectDB, closeDB } = require('./src/db');
const { apiLimiter, adminLimiter, webhookLimiter } = require('./src/middlewares/rateLimiter');
const adminAuth = require('./src/middlewares/adminAuth');
const adminController = require('./src/controllers/adminController');
const paymentController = require('./src/controllers/paymentController');
const wrapAsync = require('./src/utils/wrapAsync');
const { sanitizeRequestInput } = require('./src/utils/validation');
const { notFound, errorHandler, sanitizeErrorForLog } = require('./src/middlewares/errorHandler');
const routes = require('./src/routes');

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.set('json escape', true);

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    hsts: env.isProduction
      ? {
          maxAge: 15552000,
          includeSubDomains: true,
          preload: false,
        }
      : false,
  })
);

app.use((req, res, next) => {
  if (env.isProduction && req.headers['x-forwarded-proto']) {
    const proto = String(req.headers['x-forwarded-proto']).split(',')[0].trim().toLowerCase();
    if (proto && proto !== 'https') {
      return res.redirect(307, `https://${req.get('host')}${req.originalUrl}`);
    }
  }
  return next();
});

app.use((req, res, next) => {
  const selfOrigin = `${req.protocol}://${req.get('host')}`;
  return cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      if (origin === selfOrigin) return callback(null, true);
      if (env.isOriginAllowed(origin)) return callback(null, true);
      const error = new Error('CORS origin not allowed');
      error.status = 403;
      return callback(error);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Admin-Key', 'X-Device-Id'],
    maxAge: 86400,
  })(req, res, next);
});

function healthPayload() {
  return {
    ok: true,
    service: 'infotray-server',
    time: new Date().toISOString(),
  };
}

function healthHandler(req, res) {
  return res.status(200).json(healthPayload());
}

app.get('/health', healthHandler);
app.get('/api/health', healthHandler);
app.get('/api/admin/health', adminLimiter, adminAuth, wrapAsync(adminController.health));

app.get('/', (req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'infotray-server',
    time: new Date().toISOString(),
    health: '/api/health',
  });
});

// Must be registered BEFORE express.json(): Razorpay signs the exact raw bytes.
app.post(
  '/api/payments/webhook',
  webhookLimiter,
  express.raw({ type: '*/*', limit: '1mb' }),
  ensureDb,
  wrapAsync(paymentController.webhook)
);

app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => {
  try {
    sanitizeRequestInput(req);
    return next();
  } catch (error) {
    return next(error);
  }
});

app.use('/api', apiLimiter, ensureDb, routes);
app.use(notFound);
app.use(errorHandler);

let server = null;
let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] received ${signal}; shutting down`);
  const finish = async () => {
    await closeDB().catch((error) => {
      console.error('[server] MongoDB close failed', sanitizeErrorForLog(error && error.message));
    });
    process.exit(0);
  };
  if (server) {
    server.close(() => finish());
    setTimeout(finish, 10000).unref();
  } else {
    await finish();
  }
}

if (require.main === module) {
  server = app.listen(env.port, '0.0.0.0', () => {
    console.log(`infotray-server listening on 0.0.0.0:${env.port} (${env.nodeEnv}, payments=${env.paymentsMode})`);
  });

  connectDB()
    .then(() => console.log(`[db] connected to MongoDB database "${env.dbName}"`))
    .catch((error) => {
      console.error('[db] initial connection failed; API will retry lazily:', sanitizeErrorForLog(error && error.message));
    });

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    console.error('[process] unhandled rejection:', sanitizeErrorForLog(reason && (reason.message || reason)));
  });
}

module.exports = app;
module.exports.healthPayload = healthPayload;
