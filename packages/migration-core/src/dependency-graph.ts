import type { CollectionMapping, MigrationMapping } from '@databridge/shared';
import { MappingValidationError } from './errors.js';

export function resolveDependencyOrder(mapping: MigrationMapping): CollectionMapping[] {
  const byCollection = new Map<string, CollectionMapping>();
  for (const col of mapping.collections) {
    if (byCollection.has(col.sourceCollection)) {
      throw new MappingValidationError(
        `Duplicate sourceCollection "${col.sourceCollection}" in mapping "${mapping.id}"`
      );
    }
    byCollection.set(col.sourceCollection, col);
  }

  // Adjacency list: dep -> dependents (dep must run before dependent)
  const dependents = new Map<string, Set<string>>();
  const inDegree = new Map<string, number>();

  for (const col of mapping.collections) {
    dependents.set(col.sourceCollection, new Set());
    inDegree.set(col.sourceCollection, 0);
  }

  for (const col of mapping.collections) {
    const deps = new Set<string>();

    for (const field of col.fields) {
      if (field.foreignKey) {
        const target = field.foreignKey.targetCollection;
        if (!byCollection.has(target)) {
          throw new MappingValidationError(
            `Collection "${col.sourceCollection}" field "${field.targetColumn}" references missing collection "${target}"`
          );
        }
        if (target === col.sourceCollection) {
          throw new MappingValidationError(
            `Self-referential foreign key cycle detected on collection "${col.sourceCollection}"`
          );
        }
        deps.add(target);
      }
    }

    for (const arr of col.arrays) {
      if (arr.policy === 'join_table' && arr.relatedCollection) {
        const target = arr.relatedCollection;
        if (!byCollection.has(target)) {
          throw new MappingValidationError(
            `Collection "${col.sourceCollection}" array "${arr.sourcePath}" references missing collection "${target}"`
          );
        }
        if (target === col.sourceCollection) {
          throw new MappingValidationError(
            `Self-referential join-table cycle detected on collection "${col.sourceCollection}"`
          );
        }
        deps.add(target);
      }
    }

    for (const dep of deps) {
      dependents.get(dep)!.add(col.sourceCollection);
      inDegree.set(col.sourceCollection, (inDegree.get(col.sourceCollection) ?? 0) + 1);
    }
  }

  // Kahn's algorithm with deterministic tie-breaking by collection name
  const queue: string[] = [];
  for (const [name, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(name);
  }
  queue.sort();

  const sorted: CollectionMapping[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    sorted.push(byCollection.get(current)!);

    const nextNodes = Array.from(dependents.get(current) ?? []).sort();
    for (const next of nextNodes) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        queue.push(next);
        queue.sort();
      }
    }
  }

  if (sorted.length !== mapping.collections.length) {
    const remaining = mapping.collections
      .map((c) => c.sourceCollection)
      .filter((name) => !sorted.some((s) => s.sourceCollection === name));
    throw new MappingValidationError(
      `Dependency cycle detected among collections: ${remaining.join(' -> ')}`
    );
  }

  return sorted;
}
