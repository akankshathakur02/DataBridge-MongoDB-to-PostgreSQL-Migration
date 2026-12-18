import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export function requireOperatorToken(expectedToken: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const authHeader = req.header('authorization');
    const tokenHeader = req.header('x-operator-token');
    let provided = '';

    if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
      provided = authHeader.slice(7).trim();
    } else if (tokenHeader) {
      provided = tokenHeader.trim();
    }

    if (!provided || !expectedToken) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Missing or invalid operator token'
        }
      });
      return;
    }

    const a = Buffer.from(provided);
    const b = Buffer.from(expectedToken);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Missing or invalid operator token'
        }
      });
      return;
    }

    next();
  };
}
