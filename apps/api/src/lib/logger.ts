import pino from 'pino';
import { isProd } from '../config.js';

/**
 * Structured logger. Document text, questions, answers, passwords and tokens
 * must NEVER be logged (privacy requirement R2 / LLD §6). We log IDs and counts.
 * The redaction list is a safety net; the real rule is "don't pass content in".
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? (isProd ? 'info' : 'debug'),
  redact: {
    paths: [
      'password',
      '*.password',
      'passwordHash',
      '*.passwordHash',
      'text',
      '*.text',
      'content',
      '*.content',
      'answer',
      '*.answer',
      'token',
      '*.token',
      'authorization',
      'req.headers.authorization',
      'req.headers.cookie',
    ],
    censor: '[redacted]',
  },
  transport: isProd
    ? undefined
    : { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss' } },
});
