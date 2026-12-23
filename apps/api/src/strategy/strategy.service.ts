import { Injectable } from '@nestjs/common';
import {
  buildPlanSkeleton,
  ErrorCode,
  Permission,
  PlanInputError,
  type PlanGenerateRequest,
  type ResourceRecord,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import { AiService } from '../ai/ai.service.js';
import { ResourcesService, type ResourceActor } from '../resources/resources.service.js';

/**
 * Objective-aware campaign planning. The numbers (KPIs, budget split, timeline) are computed
 * deterministically; the AI only writes the narrative rationale, so a model can never change the
 * budget or swap in KPIs that are misleading for the objective.
 */
@Injectable()
export class StrategyService {
  constructor(
    private readonly resources: ResourcesService,
    private readonly ai: AiService,
  ) {}

  async generatePlan(actor: ResourceActor, req: PlanGenerateRequest): Promise<ResourceRecord> {
    let skeleton;
    try {
      skeleton = buildPlanSkeleton(req);
    } catch (err) {
      if (err instanceof PlanInputError)
        throw new AppException(ErrorCode.VALIDATION_FAILED, err.message, [
          { path: err.path, message: err.message },
        ]);
      throw err;
    }
    let strategyNote = '';
    if (req.strategyId) {
      const s = await this.resources.get(actor, 'strategy', req.strategyId);
      strategyNote = JSON.stringify({ name: s.name, status: s.status, ...s.data });
    }
    let rationale = '';
    if (req.withRationale) {
      if (!actor.permissions.includes(Permission.AI_USE))
        throw new AppException(ErrorCode.FORBIDDEN, 'Your role does not allow AI features.');
      const out = await this.ai.generate(actor, {
        feature: 'campaign_plan',
        instruction: [
          `Explain, in under 200 words, the rationale for this ${req.objective} campaign plan.`,
          'Do not change any numbers. Mention why the listed KPIs fit the objective.',
        ].join('\n'),
        sources: [
          { label: 'plan_numbers', content: JSON.stringify(skeleton) },
          ...(strategyNote ? [{ label: 'strategy', content: strategyNote }] : []),
        ],
        maxOutputTokens: 600,
      });
      rationale = out.text;
    }
    return this.resources.create(actor, 'campaign_plan', {
      name: req.name,
      data: { ...skeleton, rationale, strategyId: req.strategyId ?? '' },
    });
  }
}
