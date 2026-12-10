const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomSegment(length) {
  const size = Number(length) > 0 ? Number(length) : 6;
  const bytes = crypto.randomBytes(size);
  let result = '';
  for (let i = 0; i < size; i += 1) {
    result += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return result;
}

function generatePersonalReferralCode() {
  return `INF-${randomSegment(6)}`;
}

function generateInviteCode() {
  return `INF-INV-${randomSegment(6)}`;
}

module.exports = {
  ALPHABET,
  randomSegment,
  generatePersonalReferralCode,
  generateInviteCode,
};
