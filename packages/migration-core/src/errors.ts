export class DataBridgeError extends Error {
  public readonly code: string;
  public readonly retryable: boolean;
  public readonly statusCode: number;
  public readonly details?: unknown;

  constructor(
    code: string,
    message: string,
    options: { retryable?: boolean; statusCode?: number; details?: unknown; cause?: unknown } = {}
  ) {
    super(message, { cause: options.cause });
    this.name = this.constructor.name;
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.statusCode = options.statusCode ?? 500;
    this.details = options.details;
  }
}

export class MappingValidationError extends DataBridgeError {
  constructor(message: string, details?: unknown) {
    super('MAPPING_VALIDATION_ERROR', message, { statusCode: 422, retryable: false, details });
  }
}

export class ConnectionError extends DataBridgeError {
  constructor(message: string, cause?: unknown) {
    super('CONNECTION_ERROR', message, { statusCode: 503, retryable: true, cause });
  }
}

export class TransientDbError extends DataBridgeError {
  constructor(message: string, cause?: unknown) {
    super('TRANSIENT_DB_ERROR', message, { statusCode: 503, retryable: true, cause });
  }
}

export class DocumentValidationError extends DataBridgeError {
  public readonly reasonCode: string;
  public readonly fieldName?: string;

  constructor(reasonCode: string, message: string, fieldName?: string) {
    super('DOCUMENT_VALIDATION_ERROR', message, { statusCode: 422, retryable: false });
    this.reasonCode = reasonCode;
    this.fieldName = fieldName;
  }
}

export class JobStateError extends DataBridgeError {
  constructor(message: string, details?: unknown) {
    super('JOB_STATE_ERROR', message, { statusCode: 409, retryable: false, details });
  }
}

const RETRYABLE_PG_CODES = new Set([
  '40001', // serialization_failure
  '40P01', // deadlock_detected
  '55P03', // lock_not_available
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
  '08000', // connection_exception
  '08003', // connection_does_not_exist
  '08006'  // connection_failure
]);

const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND'
]);

export function isRetryableDbError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if (err instanceof DataBridgeError) return err.retryable;

  const maybeErr = err as { code?: string; name?: string; hasErrorLabel?: (label: string) => boolean };
  if (maybeErr.code && (RETRYABLE_PG_CODES.has(maybeErr.code) || RETRYABLE_NETWORK_CODES.has(maybeErr.code))) {
    return true;
  }
  if (typeof maybeErr.hasErrorLabel === 'function') {
    if (maybeErr.hasErrorLabel('TransientTransactionError') || maybeErr.hasErrorLabel('RetryableWriteError')) {
      return true;
    }
  }
  if (maybeErr.name === 'MongoNetworkError' || maybeErr.name === 'MongoServerSelectionError') {
    return true;
  }
  return false;
}
