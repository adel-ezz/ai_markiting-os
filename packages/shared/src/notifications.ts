/** In-app notifications (Phase 12, ADR-0022). Email delivery arrives with PP-04. */
export const NOTIFICATION_KINDS = [
  'approval_requested',
  'approval_decided',
  'emergency_stop',
  'auto_action',
  'report_ready',
  'performance_alert',
  'operations_alert',
  'operations_escalation',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export interface NotificationView {
  id: string;
  kind: NotificationKind;
  /** Interpolation values for the localized message (never personal data). */
  params: Record<string, string | number | boolean>;
  /** Workspace section to open, e.g. "approvals". */
  link: string;
  readAt: string | null;
  createdAt: string;
}
