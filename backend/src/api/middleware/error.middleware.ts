import { Request, Response, NextFunction } from 'express';
import { TradingError } from '../../core/errors/index.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('ErrorMiddleware');

export function errorMiddleware(
  err: Error,
  _req: Request,
  res: Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _next: NextFunction,
): void {
  if (err instanceof TradingError) {
    logger.warn(`Trading error: ${err.message}`, { code: err.code, context: err.context });
    res.status(400).json({ error: err.message, code: err.code });
    return;
  }

  logger.error(`Unhandled error: ${err.message}`, { stack: err.stack });
  res.status(500).json({ error: 'Internal server error' });
}

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.path}` });
}
