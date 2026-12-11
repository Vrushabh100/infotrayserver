const mongoose = require('mongoose');

const EMAIL_RE =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const USERNAME_RE = /^[a-z0-9._-]{3,30}$/;
const SAFE_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function normalizeEmail(value) {
  if (value === undefined || value === null) return '';
  return String(value).trim().toLowerCase();
}

function normalizeUsername(value) {
  return String(value === undefined || value === null ? '' : value)
    .trim()
    .toLowerCase();
}

function normalizeCode(value) {
  return String(value === undefined || value === null ? '' : value)
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

function isValidEmail(value) {
  const email = normalizeEmail(value);
  return email.length <= 254 && EMAIL_RE.test(email);
}

function isValidUsername(value) {
  return USERNAME_RE.test(normalizeUsername(value));
}

function isSafeColor(value) {
  return SAFE_COLOR_RE.test(String(value || '').trim());
}

function isObjectId(value) {
  return mongoose.Types.ObjectId.isValid(String(value || ''));
}

function asString(value, field, maxLength, options = {}) {
  const { required = false, trim = true, allowEmpty = true } = options;
  if (value === undefined || value === null) {
    if (required) {
      const error = new Error(`${field} is required`);
      error.code = 'VALIDATION_ERROR';
      error.status = 400;
      throw error;
    }
    return '';
  }
  if (typeof value !== 'string') {
    const error = new Error(`${field} must be a string`);
    error.code = 'VALIDATION_ERROR';
    error.status = 400;
    throw error;
  }
  const result = trim ? value.trim() : value;
  if (!allowEmpty && !result) {
    const error = new Error(`${field} is required`);
    error.code = 'VALIDATION_ERROR';
    error.status = 400;
    throw error;
  }
  if (result.length > maxLength) {
    const error = new Error(`${field} is too long`);
    error.code = 'VALIDATION_ERROR';
    error.status = 400;
    throw error;
  }
  return result;
}

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sanitizeObject(value, depth = 0) {
  if (depth > 12) return undefined;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeObject(item, depth + 1)).filter((item) => item !== undefined);
  }
  if (!value || typeof value !== 'object') return value;

  const clean = {};
  for (const key of Object.keys(value)) {
    if (key.startsWith('$') || key.includes('.') || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }
    const item = sanitizeObject(value[key], depth + 1);
    if (item !== undefined) clean[key] = item;
  }
  return clean;
}

function sanitizeRequestInput(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    req.body = sanitizeObject(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    const cleaned = sanitizeObject(req.query) || {};
    Object.defineProperty(req, 'query', {
      value: cleaned,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
}

const MAX_PAGE = 10000;

function parsePagination(query, options = {}) {
  const defaultLimit = options.defaultLimit || 25;
  const maxLimit = options.maxLimit || 100;
  const page = Math.min(MAX_PAGE, Math.max(1, Number.parseInt(query && query.page, 10) || 1));
  const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(query && query.limit, 10) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
}

function parseDate(value, field = 'date') {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') {
    const error = new Error(`${field} must be an ISO date string`);
    error.code = 'VALIDATION_ERROR';
    error.status = 400;
    throw error;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    const error = new Error(`${field} is invalid`);
    error.code = 'VALIDATION_ERROR';
    error.status = 400;
    throw error;
  }
  return parsed;
}

function isHttpUrl(value) {
  try {
    const parsed = new URL(String(value || ''));
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch (error) {
    return false;
  }
}

module.exports = {
  EMAIL_RE,
  USERNAME_RE,
  normalizeEmail,
  normalizeUsername,
  normalizeCode,
  isValidEmail,
  isValidUsername,
  isSafeColor,
  isObjectId,
  asString,
  escapeRegex,
  sanitizeObject,
  sanitizeRequestInput,
  MAX_PAGE,
  parsePagination,
  parseDate,
  isHttpUrl,
};
