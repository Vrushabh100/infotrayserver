const jwt = require('jsonwebtoken');
const env = require('../config/env');

const DAY_MS = 24 * 60 * 60 * 1000;

function issueToken(user) {
  const days = env.jwtExpiresDays;
  const expiresAt = new Date(Date.now() + days * DAY_MS);
  const tokenVersion = Number(user.tokenVersion) || 0;
  const userId = String(user._id);
  const token = jwt.sign(
    {
      sub: userId,
      uid: userId,
      tv: tokenVersion,
      iss: 'infotray-server',
    },
    env.jwtSecret,
    {
      algorithm: 'HS256',
      expiresIn: `${days}d`,
    }
  );
  return { token, expiresAt };
}

module.exports = {
  DAY_MS,
  issueToken,
};
