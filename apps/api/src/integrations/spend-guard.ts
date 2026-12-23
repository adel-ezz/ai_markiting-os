import type { Tx } from '../database/db.service.js';

export type SpendCheck =
  /** A campaign's budget becomes committed (launch or re-launch). */
  | {
      kind: 'commit';
      campaignId: string;
      dailyMicros: number;
      totalMicros: number;
      currency: string;
    }
  /** A platform daily budget change. */
  | { kind: 'daily'; dailyMicros: number; currency: string }
  /** Something starts or resumes spending without changing budgets. */
  | { kind: 'resume' };

/**
 * Implemented by the financial controls (campaigns module). Integrations refuse every spend
 * path while no guard is registered (fail closed).
 */
export interface SpendGuard {
  guarded<T>(
    actor: { companyId: string; userId: string },
    check: SpendCheck,
    fn: (tx: Tx) => Promise<T>,
  ): Promise<T>;
}
