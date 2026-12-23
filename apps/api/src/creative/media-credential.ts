import { ErrorCode } from '@amos/shared';
import type { RequestMeta } from '../common/http/request-meta.js';
import { AppException } from '../common/errors/app.exception.js';
import type { SecretsService } from '../secrets/secrets.service.js';
import type { MediaCallContext } from './providers/image-provider.js';

/**
 * Decrypts the company's own provider key for one media call (audited as `secret.use`, never
 * cached or logged). Mock providers need none.
 */
export async function mediaCredential(
  secrets: SecretsService,
  actor: { companyId: string; userId: string; meta: RequestMeta },
  provider: { id: string; requiresCredential?: boolean },
  secretId: string,
  feature: 'image' | 'video',
): Promise<MediaCallContext> {
  if (!provider.requiresCredential) return {};
  if (!secretId)
    throw new AppException(
      ErrorCode.AI_PROVIDER_UNAVAILABLE,
      `No API credential is configured for the selected ${feature} provider.`,
    );
  return {
    apiKey: await secrets.reveal(
      actor.companyId,
      secretId,
      `${feature}:${provider.id}`,
      actor.meta,
      actor.userId,
      provider.id,
    ),
  };
}
