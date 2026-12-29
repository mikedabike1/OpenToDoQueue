export class ValidationError extends Error {
  /**
   * @param {string} message
   * @param {number} [statusCode]
   * @param {any} [details]
   */
  constructor(message, statusCode = 400, details = null) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

export function parseId(raw, label = 'ID') {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new ValidationError(`Invalid ${label}: must be a positive integer.`);
  }
  return num;
}

export function parseRefId(raw, label = 'ID') {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) {
    return raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new ValidationError(`Invalid ${label}: cannot be empty.`);
    }
    return trimmed;
  }
  throw new ValidationError(`Invalid ${label}.`);
}
