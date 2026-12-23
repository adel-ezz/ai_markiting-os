import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  CHANNEL_ASPECTS,
  copyLimit,
  ErrorCode,
  QC_MANUAL_ITEMS,
  type Aspect,
  type Channel,
  type CopyFormat,
  type QcCheck,
  type QcReviewRequest,
  type ResourceRecord,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import { AssetsService } from '../assets/assets.service.js';
import { decodePng, paletteMatch } from '../common/media/png-decode.js';

/** Minimum share of pixels near a brand colour before the palette check passes (heuristic). */
const MIN_PALETTE_SHARE = 0.15;
import { BrandService } from '../brand/brand.service.js';
import { resources } from '../database/schema/index.js';
import { ResourcesService, type ResourceActor } from '../resources/resources.service.js';

const MOCK_MARKER = '[Mock AI response';
const MEDIA_FORMATS: readonly CopyFormat[] = ['primary_text', 'caption', 'video_script'];

interface CreativeData {
  channel: Channel;
  format: CopyFormat;
  text: string;
  imageAssetId: string;
  videoProjectId: string;
}

/**
 * Creative quality control (ADR-0016). A QC review records automated checks plus a human
 * checklist for one exact version of a creative. A transition guard makes approval impossible
 * unless the latest review for the current version passed — so nothing is publishable without a
 * recorded human approval of exactly what will be published.
 */
@Injectable()
export class CreativeQcService implements OnModuleInit {
  constructor(
    private readonly resources: ResourcesService,
    private readonly brand: BrandService,
    private readonly assets: AssetsService,
  ) {}

  onModuleInit(): void {
    this.resources.registerTransitionGuard(
      'creative',
      'approved',
      async ({ tx, actor, current, contentChanged }) => {
        if (contentChanged)
          throw new AppException(
            ErrorCode.INVALID_STATUS_TRANSITION,
            'Approve without changing content; edits require a new QC review.',
          );
        const [review] = await tx
          .select({ status: resources.status })
          .from(resources)
          .where(
            and(
              eq(resources.companyId, actor.companyId),
              eq(resources.kind, 'qc_review'),
              sql`${resources.data}->>'creativeId' = ${current.id}`,
              sql`(${resources.data}->>'creativeVersion')::int = ${current.version}`,
            ),
          )
          .orderBy(desc(resources.createdAt))
          .limit(1);
        if (review?.status !== 'passed')
          throw new AppException(
            ErrorCode.QC_NOT_PASSED,
            'This version of the creative has no passing QC review.',
          );
      },
    );
  }

  async automatedChecks(actor: ResourceActor, creative: ResourceRecord): Promise<QcCheck[]> {
    const d = creative.data as unknown as CreativeData;
    const checks: QcCheck[] = [];
    const brand = await this.brand.check(actor, d.text);
    checks.push({
      code: 'brand_compliant',
      severity: 'error',
      passed: brand.compliant,
      ...(brand.compliant ? {} : { detail: brand.issues.map((i) => i.code).join(', ') }),
    });
    const length = d.text.replace(/^\[Mock AI response[^\]]*\]\s*/, '').length;
    const limit = copyLimit(d.channel, d.format);
    checks.push({
      code: 'within_length',
      severity: 'error',
      passed: length <= limit,
      detail: `${String(length)}/${String(limit)}`,
    });
    const hasMedia = Boolean(d.imageAssetId || d.videoProjectId);
    checks.push({
      code: 'media_present',
      severity: 'warning',
      passed: hasMedia || !MEDIA_FORMATS.includes(d.format),
    });
    let mock = d.text.includes(MOCK_MARKER);
    const assetIds: string[] = d.imageAssetId ? [d.imageAssetId] : [];
    if (d.videoProjectId) {
      const project = await this.resources
        .get(actor, 'video_project', d.videoProjectId)
        .catch(() => null);
      const pd = project?.data as
        | {
            videoAssetId: string;
            subtitles: unknown[];
            aspect: Aspect;
            generatedBy: { mock: boolean } | null;
          }
        | undefined;
      checks.push({
        code: 'subtitles_present',
        severity: 'error',
        passed: (pd?.subtitles.length ?? 0) > 0,
      });
      const fits = pd ? CHANNEL_ASPECTS[d.channel].includes(pd.aspect) : false;
      checks.push({
        code: 'aspect_fits_channel',
        severity: 'error',
        passed: fits,
        ...(pd ? { detail: pd.aspect } : {}),
      });
      if (pd?.generatedBy?.mock) mock = true;
      assetIds.push(pd?.videoAssetId ?? 'missing');
    }
    for (const id of assetIds) {
      try {
        const asset = (await this.assets.get(actor, id)) as { scanStatus: string; tags: string[] };
        if (asset.tags.includes('mock')) mock = true;
        checks.push({
          code: 'media_scanned',
          severity: 'warning',
          passed: asset.scanStatus === 'clean',
          detail: asset.scanStatus,
        });
      } catch {
        checks.push({ code: 'media_scanned', severity: 'error', passed: false, detail: 'missing' });
      }
    }
    if (d.imageAssetId) {
      const palette = await this.paletteCheck(actor, d.imageAssetId);
      if (palette) checks.push(palette);
    }
    checks.push({ code: 'mock_content', severity: 'warning', passed: !mock });
    return checks;
  }

  /**
   * Brand palette heuristic for PNG images: share of pixels close to a brand-kit colour. Warning
   * only (reviewers decide); skipped when there is no palette or the image cannot be decoded.
   */
  private async paletteCheck(actor: ResourceActor, assetId: string): Promise<QcCheck | null> {
    const colors = (await this.brand.kit(actor)).colors ?? [];
    if (!colors.length) return null;
    const content = await this.assets.content(actor, assetId).catch(() => null);
    if (!content) return null;
    const img = decodePng(Buffer.from(content.data));
    if (!img) return null;
    const { share } = paletteMatch(img, colors);
    return {
      code: 'brand_palette',
      severity: 'warning',
      passed: share >= MIN_PALETTE_SHARE,
      detail: `${Math.round(share * 100)}%`,
    };
  }

  async review(
    actor: ResourceActor,
    creativeId: string,
    req: QcReviewRequest,
  ): Promise<ResourceRecord> {
    const creative = await this.resources.get(actor, 'creative', creativeId);
    if (creative.status !== 'in_review')
      throw new AppException(
        ErrorCode.INVALID_STATUS_TRANSITION,
        'Submit the creative for review before running QC.',
      );
    const automated = await this.automatedChecks(actor, creative);
    const manualOk = QC_MANUAL_ITEMS.every((k) => req.manual[k]);
    const passed = manualOk && automated.every((c) => c.passed || c.severity !== 'error');
    return this.resources.create(actor, 'qc_review', {
      name: `QC: ${creative.name}`.slice(0, 200),
      status: passed ? 'passed' : 'failed',
      data: {
        creativeId: creative.id,
        creativeVersion: creative.version,
        automated,
        manual: req.manual,
        notes: req.notes,
        passed,
      },
    });
  }

  async latest(
    actor: Omit<ResourceActor, 'meta'>,
    creativeId: string,
  ): Promise<ResourceRecord | null> {
    await this.resources.get(actor, 'creative', creativeId);
    const rows = await this.resources.list(actor, 'qc_review', { limit: 200 });
    return rows.find((r) => r.data['creativeId'] === creativeId) ?? null;
  }
}
