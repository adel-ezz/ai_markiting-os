import { Injectable } from '@nestjs/common';
import {
  checkBrandCompliance,
  Permission,
  type BrandCheckResult,
  type BrandKitData,
} from '@amos/shared';
import { ResourcesService } from '../resources/resources.service.js';

interface Reader {
  companyId: string;
  userId: string;
}

// Brand/profile context is company configuration readable by any member; reads run with
// COMPANY_READ only, never with the caller's broader permissions.
const READ_ONLY = [Permission.COMPANY_READ];

/** Brand intelligence: brand-kit enforcement and the company context given to AI features. */
@Injectable()
export class BrandService {
  constructor(private readonly resources: ResourcesService) {}

  async kit(reader: Reader): Promise<Partial<BrandKitData>> {
    const row = await this.resources.getSingleton(
      { ...reader, permissions: READ_ONLY },
      'brand_kit',
    );
    return row?.data ?? {};
  }

  async check(reader: Reader, text: string): Promise<BrandCheckResult> {
    return checkBrandCompliance(text, await this.kit(reader));
  }

  /** Compact company memory for AI prompts (passed to the model as untrusted data). */
  async aiContext(reader: Reader): Promise<string> {
    const [profile, kit] = await Promise.all([
      this.resources.getSingleton({ ...reader, permissions: READ_ONLY }, 'company_profile'),
      this.kit(reader),
    ]);
    const p = profile?.data ?? {};
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    const lines = [
      str(p['industry']) && `Industry: ${str(p['industry'])}`,
      str(p['description']) && `About: ${str(p['description'])}`,
      str(p['valueProposition']) && `Value proposition: ${str(p['valueProposition'])}`,
      kit.voice ? `Brand voice: ${kit.voice}` : '',
      kit.toneAttributes?.length ? `Tone: ${kit.toneAttributes.join(', ')}` : '',
      kit.bannedTerms?.length ? `Never use: ${kit.bannedTerms.join(', ')}` : '',
      kit.requiredPhrases?.length ? `Include: ${kit.requiredPhrases.join(', ')}` : '',
      kit.disclaimer ? `Required disclaimer: ${kit.disclaimer}` : '',
    ].filter(Boolean);
    return lines.join('\n');
  }
}
