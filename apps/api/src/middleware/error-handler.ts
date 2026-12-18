import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { DataBridgeError } from '@databridge/migration-core';

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestId = req.id ? String(req.id) : undefined;

  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid request payload',
        details: err.flatten(),
        requestId
      }
    });
    return;
  }

  if (err instanceof DataBridgeError) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        details: err.details,
        requestId
      }
    });
    return;
  }

  req.log?.error({ err }, 'Unhandled API error');
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected internal error occurred',
      requestId
    }
  });
}
