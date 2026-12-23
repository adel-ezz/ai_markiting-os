import { z } from 'zod';
import type { Permission } from '../roles.js';

/**
 * Typed document resources (ADR-0012): configuration and content entities stored in the shared
 * `resources` table, validated per kind by a Zod schema. Money, metrics, PII and workflow-critical
 * entities use dedicated relational tables instead.
 */
export type FieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'select'
  | 'tags'
  | 'date'
  | 'datetime'
  | 'url'
  | 'boolean'
  | 'color-list';

export interface FieldDef {
  readonly key: string;
  readonly type: FieldType;
  readonly options?: readonly string[];
  readonly required?: boolean;
}

export interface ResourceKindDef {
  readonly kind: string;
  /** Permission needed to list/read. */
  readonly read: Permission;
  /** Permission needed to create/update/delete. */
  readonly write: Permission;
  /** At most one row per company (e.g. brand kit). */
  readonly singleton?: boolean;
  readonly statuses: readonly string[];
  readonly initialStatus: string;
  /** Allowed status transitions; omitted = any status may change to any other. */
  readonly transitions?: Readonly<Record<string, readonly string[]>>;
  /** Extra permission required to move INTO a status (e.g. content approval). */
  readonly transitionPermissions?: Readonly<Record<string, Permission>>;
  readonly data: z.ZodObject;
  readonly fields: readonly FieldDef[];
  /**
   * Integrity of generated records through the generic API:
   * - 'generated': created only by its generator; the generic API may rename, change status or
   *   delete it, but never edit its data (e.g. plan numbers, AI output provenance).
   * - 'system': created only by the server (e.g. QC reviews); read-only through the generic API.
   */
  readonly managed?: 'generated' | 'system';
}

export const tags = (max = 50) => z.array(z.string().trim().min(1).max(120)).max(max).default([]);
export const text = (max = 500) => z.string().trim().max(max).default('');
export const longText = (max = 10_000) => z.string().trim().max(max).default('');
export const optionalUrl = z
  .union([z.url({ protocol: /^https?$/ }).max(2048), z.literal('')])
  .default('');
export const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use #RRGGBB colours');

export const resourceNameSchema = z.string().trim().min(1).max(200);

export const listResourcesQuery = z.object({
  status: z.string().max(40).optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export interface ResourceRecord<D = Record<string, unknown>> {
  id: string;
  kind: string;
  name: string;
  status: string;
  data: D;
  version: number;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}
