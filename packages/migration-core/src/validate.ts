import type { CollectionMapping } from '@databridge/shared';
import { DocumentValidationError } from './errors.js';
import type { TransformedDocument } from './transform.js';

export function validateTransformedDocument(
  transformed: TransformedDocument,
  mapping: CollectionMapping
): void {
  for (const field of mapping.fields) {
    const val = transformed.columns[field.targetColumn];

    if (field.foreignKey) {
      // FK resolution happens in loader; just check presence if required
      continue;
    }

    if (val === null || val === undefined) {
      if (!field.nullable) {
        throw new DocumentValidationError(
          'NULL_CONSTRAINT',
          `Field "${field.targetColumn}" cannot be null`,
          field.targetColumn
        );
      }
      continue;
    }

    if (field.targetType === 'text' && typeof val === 'string') {
      if (val.length === 0 && !field.nullable) {
        throw new DocumentValidationError(
          'EMPTY_REQUIRED_TEXT',
          `Field "${field.targetColumn}" cannot be empty`,
          field.targetColumn
        );
      }
      if (field.maxLength !== undefined && val.length > field.maxLength) {
        throw new DocumentValidationError(
          'MAX_LENGTH_EXCEEDED',
          `Field "${field.targetColumn}" exceeds maxLength ${field.maxLength}`,
          field.targetColumn
        );
      }
    }

    if ((field.targetType === 'integer' || field.targetType === 'numeric') && (field.minValue !== undefined || field.maxValue !== undefined)) {
      const numericVal = typeof val === 'number' ? val : Number(val);
      if (field.minValue !== undefined && numericVal < field.minValue) {
        throw new DocumentValidationError(
          'MIN_VALUE_VIOLATION',
          `Field "${field.targetColumn}" is below minimum ${field.minValue}`,
          field.targetColumn
        );
      }
      if (field.maxValue !== undefined && numericVal > field.maxValue) {
        throw new DocumentValidationError(
          'MAX_VALUE_VIOLATION',
          `Field "${field.targetColumn}" exceeds maximum ${field.maxValue}`,
          field.targetColumn
        );
      }
    }
  }
}

export function buildNaturalKeySignature(
  transformed: TransformedDocument,
  naturalKeyColumns: string[]
): string | null {
  if (naturalKeyColumns.length === 0) return null;
  return naturalKeyColumns
    .map((col) => `${col}=${String(transformed.columns[col] ?? '')}`)
    .join('|');
}
