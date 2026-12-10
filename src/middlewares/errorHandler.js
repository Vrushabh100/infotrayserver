const { errorPayload } = require('../utils/errors');

function sanitizeErrorForLog(value) {
  let text = String(value === undefined || value === null ? '' : value);
  text = text.replace(/mongodb(?:\+srv)?:\/\/[^\s"']+/gi, '[redacted-uri]');
  text = text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]');
  text = text.replace(/(authorization\s*[:=]\s*)(?:bearer\s+)?[^\s,;]+/gi, '$1[redacted]');
  text = text.replace(/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]');
  text = text.replace(
    /((?:password|secret|token|access_token|refresh_token|id_token|api[_-]?key|signature)\s*[:=]\s*)[^\s,;&"']+/gi,
    '$1[redacted]'
  );
  text = text.replace(/([?&](?:token|key|email|signature|secret)=)[^&\s"']+/gi, '$1[redacted]');
  text = text.replace(/\b[A-Fa-f0-9]{32,}\b/g, '[redacted]');
  if (text.length > 300) text = `${text.slice(0, 300)}...`;
  return text;
}

function notFound(req, res) {
  res.status(404).json(errorPayload('NOT_FOUND', 'Not found'));
}

function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  let status = Number(err && (err.status || err.statusCode)) || 500;
  let code = err && typeof err.code === 'string' && /^[A-Z0-9_]+$/.test(err.code) ? err.code : '';
  let message = (err && err.message) || 'Request failed';

  if (err && err.name === 'ValidationError') {
    status = 400;
    code = 'VALIDATION_ERROR';
    message = 'Invalid request data';
  } else if (err && err.name === 'CastError') {
    status = 400;
    code = 'VALIDATION_ERROR';
    message = 'Invalid request data';
  } else if (err && err.code === 11000) {
    status = 409;
    code = 'CONFLICT';
    message = 'A record with that value already exists';
  } else if (err && err.type === 'entity.parse.failed') {
    status = 400;
    code = 'INVALID_JSON';
    message = 'Request body is not valid JSON';
  } else if (err && err.type === 'entity.too.large') {
    status = 413;
    code = 'PAYLOAD_TOO_LARGE';
    message = 'Request body is too large';
  } else if (err && err.message === 'CORS origin not allowed') {
    status = 403;
    code = 'CORS_FORBIDDEN';
    message = 'This browser origin is not allowed';
  }

  if (!code) {
    if (status === 400) code = 'VALIDATION_ERROR';
    else if (status === 401) code = 'UNAUTHORIZED';
    else if (status === 403) code = 'FORBIDDEN';
    else if (status === 404) code = 'NOT_FOUND';
    else if (status === 429) code = 'RATE_LIMITED';
    else code = 'INTERNAL_ERROR';
  }

  const explicitApiError = err && err.name === 'ApiError';

  if (status >= 500 && !explicitApiError) {
    console.error('[error]', {
      method: req.method,
      path: String(req.originalUrl || req.url || '').split('?')[0],
      status,
      name: (err && err.name) || 'Error',
      code: (err && err.code) || undefined,
      message: sanitizeErrorForLog(err && err.message),
    });
    return res.status(status).json(errorPayload('INTERNAL_ERROR', 'Internal server error'));
  }

  if (status === 429 && !err.message) message = 'Too many requests, please try again later.';
  return res.status(status).json(errorPayload(code, sanitizeErrorForLog(message)));
}

module.exports = {
  notFound,
  errorHandler,
  sanitizeErrorForLog,
};
