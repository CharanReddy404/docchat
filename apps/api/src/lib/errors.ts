/** Application error with an HTTP status and a stable machine-readable code. */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (code: string, msg: string) => new AppError(400, code, msg);
export const unauthorized = (msg = 'Not authenticated') =>
  new AppError(401, 'unauthorized', msg);
export const forbidden = (msg = 'Forbidden') => new AppError(403, 'forbidden', msg);
export const notFound = (msg = 'Not found') => new AppError(404, 'not_found', msg);
export const conflict = (code: string, msg: string) => new AppError(409, code, msg);
export const tooLarge = (msg: string) => new AppError(413, 'payload_too_large', msg);
export const unsupportedType = (msg: string) =>
  new AppError(415, 'unsupported_type', msg);
export const rateLimited = (msg = 'Too many requests') =>
  new AppError(429, 'rate_limited', msg);
export const budgetExceeded = (msg: string) => new AppError(429, 'budget_exceeded', msg);
