const User = require('../models/User');
const userService = require('../services/userService');
const { ApiError } = require('../utils/errors');
const {
  normalizeUsername,
  isValidUsername,
  isSafeColor,
  asString,
} = require('../utils/validation');

const ALLOWED_FIELDS = ['name', 'username', 'bio', 'company', 'country', 'avatarColor'];

function stringField(body, field, maxLength) {
  if (body[field] === undefined) return undefined;
  try {
    return asString(body[field], field, maxLength, { allowEmpty: true });
  } catch (error) {
    throw new ApiError('VALIDATION_ERROR', error.message, 400);
  }
}

module.exports.getProfile = async (req, res, next) => {
  try {
    return res.json({ user: await userService.serializeUser(req.user) });
  } catch (error) {
    return next(error);
  }
};

module.exports.updateProfile = async (req, res, next) => {
  try {
    const body = req.body || {};
    const present = ALLOWED_FIELDS.filter((field) => body[field] !== undefined);
    if (!present.length) {
      throw new ApiError('VALIDATION_ERROR', 'No profile fields were provided', 400);
    }

    const name = stringField(body, 'name', 100);
    const bio = stringField(body, 'bio', 300);
    const company = stringField(body, 'company', 100);
    const country = stringField(body, 'country', 60);

    if (name !== undefined) req.user.name = name;
    if (bio !== undefined) req.user.bio = bio;
    if (company !== undefined) req.user.company = company;
    if (country !== undefined) req.user.country = country;

    if (body.username !== undefined) {
      if (typeof body.username !== 'string') {
        throw new ApiError('VALIDATION_ERROR', 'username must be a string', 400);
      }
      const username = normalizeUsername(body.username);
      if (!isValidUsername(username)) {
        throw new ApiError(
          'VALIDATION_ERROR',
          'username must be 3-30 characters using lowercase letters, numbers, dots, underscores or hyphens',
          400
        );
      }
      if (username !== req.user.username) {
        const taken = await User.exists({ username, _id: { $ne: req.user._id } });
        if (taken) throw new ApiError('USERNAME_TAKEN', 'That username is already taken.', 409);
        req.user.username = username;
      }
    }

    if (body.avatarColor !== undefined) {
      if (typeof body.avatarColor !== 'string' || !isSafeColor(body.avatarColor)) {
        throw new ApiError('VALIDATION_ERROR', 'avatarColor must be a safe hex colour such as #1D4ED8', 400);
      }
      req.user.avatarColor = body.avatarColor.trim();
    }

    try {
      await req.user.save();
    } catch (error) {
      if (error && error.code === 11000) {
        throw new ApiError('USERNAME_TAKEN', 'That username is already taken.', 409);
      }
      throw error;
    }

    return res.json({ user: await userService.serializeUser(req.user) });
  } catch (error) {
    return next(error);
  }
};
