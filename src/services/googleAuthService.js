const { OAuth2Client } = require('google-auth-library');
const env = require('../config/env');
const { ApiError } = require('../utils/errors');
const { isHttpUrl } = require('../utils/validation');

function client() {
  if (!env.google.clientId || !env.google.clientSecret) {
    throw new ApiError('GOOGLE_NOT_CONFIGURED', 'Google authentication is not configured on the server.', 503);
  }
  return new OAuth2Client(env.google.clientId, env.google.clientSecret);
}

function assertVerifiedPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new ApiError('INVALID_GOOGLE_TOKEN', 'Google did not return a valid identity token.', 401);
  }
  if (typeof payload.sub !== 'string' || !payload.sub.trim()) {
    throw new ApiError('INVALID_GOOGLE_TOKEN', 'Google token is missing a subject.', 401);
  }
  if (typeof payload.email !== 'string' || !payload.email.trim()) {
    throw new ApiError('INVALID_GOOGLE_TOKEN', 'Google token is missing an email address.', 401);
  }
  if (payload.email_verified !== true) {
    throw new ApiError(
      'EMAIL_NOT_VERIFIED',
      'Your Google email is not verified. Verify it with Google and try again.',
      403
    );
  }
}

async function verifyIdToken(idToken) {
  if (typeof idToken !== 'string' || !idToken.trim() || idToken.length > 20000) {
    throw new ApiError('INVALID_GOOGLE_TOKEN', 'A valid Google ID token is required.', 400);
  }
  if (!env.google.clientId) {
    throw new ApiError('GOOGLE_NOT_CONFIGURED', 'Google authentication is not configured on the server.', 503);
  }

  const authClient = client();
  let ticket;
  try {
    ticket = await authClient.verifyIdToken({
      idToken: idToken.trim(),
      audience: env.google.clientId,
    });
  } catch (error) {
    throw new ApiError('INVALID_GOOGLE_TOKEN', 'Invalid or expired Google ID token.', 401);
  }

  const payload = ticket.getPayload();
  assertVerifiedPayload(payload);
  return payload;
}

async function exchangeCode({ code, redirectUri, codeVerifier }) {
  if (typeof code !== 'string' || !code.trim() || code.length > 5000) {
    throw new ApiError('VALIDATION_ERROR', 'code is required', 400);
  }
  if (typeof redirectUri !== 'string' || !isHttpUrl(redirectUri) || redirectUri.length > 1000) {
    throw new ApiError('VALIDATION_ERROR', 'redirectUri must be a valid http(s) URL', 400);
  }
  if (codeVerifier !== undefined && codeVerifier !== null && typeof codeVerifier !== 'string') {
    throw new ApiError('VALIDATION_ERROR', 'codeVerifier must be a string', 400);
  }
  if (codeVerifier && codeVerifier.length > 300) {
    throw new ApiError('VALIDATION_ERROR', 'codeVerifier is too long', 400);
  }

  const authClient = client();
  let tokens;
  try {
    const response = await authClient.getToken({
      code: code.trim(),
      redirect_uri: redirectUri,
      ...(codeVerifier ? { codeVerifier } : {}),
    });
    tokens = response.tokens;
  } catch (error) {
    throw new ApiError('GOOGLE_EXCHANGE_FAILED', 'Google authorization code exchange failed.', 401);
  }

  if (!tokens || !tokens.id_token) {
    throw new ApiError('GOOGLE_EXCHANGE_FAILED', 'Google did not return an identity token.', 401);
  }

  const payload = await verifyIdToken(tokens.id_token);
  return { payload, tokens };
}

module.exports = {
  verifyIdToken,
  exchangeCode,
  assertVerifiedPayload,
};
