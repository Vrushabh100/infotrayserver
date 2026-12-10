class ApiError extends Error {
  constructor(code, message, status = 400) {
    super(message || 'Request failed');
    this.name = 'ApiError';
    this.code = String(code || 'REQUEST_FAILED').toUpperCase();
    this.status = Number(status) || 400;
    this.expose = this.status < 500;
  }
}

function errorPayload(code, message) {
  return {
    error: {
      code: String(code || 'REQUEST_FAILED').toUpperCase(),
      message: String(message || 'Request failed'),
    },
  };
}

function validationError(message) {
  return new ApiError('VALIDATION_ERROR', message, 400);
}

function notFoundError(message = 'Not found') {
  return new ApiError('NOT_FOUND', message, 404);
}

module.exports = {
  ApiError,
  errorPayload,
  validationError,
  notFoundError,
};
