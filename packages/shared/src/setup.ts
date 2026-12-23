/**
 * Setup checklist for a company (Phase 18, ADR-0031). Computed by the API from live state, so it
 * cannot drift from what the system actually has. `mode` says whether a configured integration
 * is a mock (synthetic data) or a live adapter; live means "configured", never "verified".
 */
export const SETUP_STEP_IDS = [
  'profile',
  'brand',
  'product',
  'audience',
  'team',
  'ai',
  'ads',
  'spend',
  'targets',
  'license',
] as const;
export type SetupStepId = (typeof SETUP_STEP_IDS)[number];

export type SetupStepState = 'done' | 'todo' | 'mock' | 'attention';

export interface SetupStep {
  id: SetupStepId;
  state: SetupStepState;
  /** Required before the company can run real campaigns (others are recommended). */
  required: boolean;
  /** Workspace section that completes the step. */
  section: string;
  /** Machine-readable detail (e.g. an AI readiness issue code or licence state). */
  detail: string | null;
}

export interface SetupStatus {
  steps: SetupStep[];
  /** Required steps in state `done`, over all required steps. */
  progress: { done: number; total: number };
  /** True only when every required step is `done` (mocks do not count). */
  readyForLive: boolean;
}
