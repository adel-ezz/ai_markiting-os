import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  ErrorCode,
  eventsToRows,
  leadEventsSchema,
  type AdPlatform,
  type LeadHookCreated,
  type LeadHookKind,
  type LeadHookView,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { AuditService } from '../audit/audit.service.js';
import { ENV, type Env } from '../config/env.js';
import { Db, type Tx } from '../database/db.service.js';
import { leadHooks } from '../database/schema/index.js';
import { parseSnapLeadWebhook } from '../integrations/adapters/live/snapchat.adapter.js';
import { SecretVault } from '../security/secret-vault.service.js';
import { generateToken, safeEqual, sha256 } from '../security/tokens.js';
import { CrmService, type CrmActor } from './crm.service.js';

type Row = typeof leadHooks.$inferSelect;
interface Actor {
  companyId: string;
  userId: string;
  meta: RequestMeta;
}

/** Deliveries older or newer than this are refused (replay window). */
export const HOOK_MAX_SKEW_SEC = 300;
const HOOK_META: RequestMeta = {
  ip: null,
  userAgent: 'amos-lead-webhook',
  requestId: 'lead-webhook',
};
const secretContext = (companyId: string, id: string) => `lead_hook:${companyId}:${id}`;

/** Hex HMAC-SHA256 of `<timestamp>.<raw body>`: Snap's documented scheme, reused for generic hooks. */
export function hookSignature(secret: string, timestamp: string, rawBody: Buffer | string) {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
}

function view(r: Row): LeadHookView {
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    connectionId: r.connectionId,
    mock: r.mock,
    status: r.status,
    receivedCount: r.receivedCount,
    rejectedCount: r.rejectedCount,
    lastReceivedAt: r.lastReceivedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  };
}

const rejected = () =>
  new AppException(ErrorCode.UNAUTHENTICATED, 'Webhook signature missing, invalid or expired.');

/**
 * Inbound lead webhooks (ADR-0032). The URL token is the only identifier an unauthenticated
 * delivery has; it is stored hashed and unlocks exactly one row through a dedicated RLS policy.
 * Every delivery must carry a fresh HMAC signature; rejected ones are counted, never imported.
 */
@Injectable()
export class LeadHooksService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly vault: SecretVault,
    private readonly crm: CrmService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private url(token: string) {
    const base = (
      this.env.APP_BASE_URL ??
      this.env.CORS_ORIGINS[0] ??
      'http://localhost:5173'
    ).replace(/\/+$/, '');
    return `${base}/api/v1/hooks/leads/${token}`;
  }

  /**
   * Creates a hook. Without `secret`, a random signing secret is generated and returned once;
   * a platform-issued secret (Snapchat) is stored but never returned. `register` runs after the
   * row exists so the URL is valid before the platform is told about it.
   */
  async create(
    actor: Actor,
    input: {
      kind: LeadHookKind;
      name: string;
      currency: string;
      mock: boolean;
      connectionId?: string;
      register?: (url: string) => Promise<{ forms: number; secret: string }>;
    },
  ): Promise<LeadHookCreated> {
    const token = generateToken();
    const url = this.url(token);
    const generated = input.register ? '' : randomBytes(32).toString('hex');
    const id = randomUUID();
    const sealed = this.vault.encrypt(generated || 'pending', secretContext(actor.companyId, id));
    await this.db.tx(actor, async (tx) => {
      await tx.insert(leadHooks).values({
        id,
        companyId: actor.companyId,
        kind: input.kind,
        name: input.name.slice(0, 120),
        connectionId: input.connectionId ?? null,
        mock: input.mock,
        currency: input.currency,
        tokenHash: sha256(token),
        secretKeyVersion: sealed.keyVersion,
        secretWrappedKey: sealed.wrappedKey,
        secretCiphertext: sealed.ciphertext,
        // A platform hook stays disabled until the platform has issued its secret.
        status: input.register ? 'disabled' : 'active',
        createdBy: actor.userId || null,
      });
    });
    let forms: number | undefined;
    if (input.register) {
      let reg: { forms: number; secret: string };
      try {
        reg = await input.register(url);
      } catch (e) {
        await this.db.tx(actor, (tx) => tx.delete(leadHooks).where(eq(leadHooks.id, id)));
        throw e;
      }
      forms = reg.forms;
      if (reg.secret) {
        const s = this.vault.encrypt(reg.secret, secretContext(actor.companyId, id));
        await this.db.tx(actor, (tx) =>
          tx
            .update(leadHooks)
            .set({
              secretKeyVersion: s.keyVersion,
              secretWrappedKey: s.wrappedKey,
              secretCiphertext: s.ciphertext,
              status: 'active',
              updatedAt: new Date(),
            })
            .where(eq(leadHooks.id, id)),
        );
      }
    }
    const row = await this.db.tx(actor, async (tx) => {
      const r = await this.find(tx, actor.companyId, id);
      await this.audit.record(
        tx,
        {
          action: 'crm.lead_hook_create',
          companyId: actor.companyId,
          actorUserId: actor.userId || null,
          targetType: 'lead_hook',
          targetId: id,
          metadata: { kind: input.kind, mock: input.mock, forms: forms ?? null, status: r.status },
        },
        actor.meta,
      );
      return r;
    });
    return {
      hook: view(row),
      url,
      ...(generated ? { secret: generated } : {}),
      ...(forms !== undefined ? { forms } : {}),
    };
  }

  private async find(tx: Tx, companyId: string, id: string): Promise<Row> {
    const [r] = await tx
      .select()
      .from(leadHooks)
      .where(and(eq(leadHooks.companyId, companyId), eq(leadHooks.id, id)));
    if (!r) throw new AppException(ErrorCode.NOT_FOUND, 'Webhook not found.');
    return r;
  }

  list(actor: Actor): Promise<LeadHookView[]> {
    return this.db.tx(actor, async (tx) =>
      (
        await tx
          .select()
          .from(leadHooks)
          .where(eq(leadHooks.companyId, actor.companyId))
          .orderBy(desc(leadHooks.createdAt))
      ).map(view),
    );
  }

  async setStatus(actor: Actor, id: string, status: 'active' | 'disabled') {
    return this.db.tx(actor, async (tx) => {
      const r = await this.find(tx, actor.companyId, id);
      if (
        status === 'active' &&
        this.vault.decrypt(this.sealed(r), secretContext(r.companyId, r.id)) === 'pending'
      )
        throw new AppException(
          ErrorCode.CONFLICT,
          'The platform has not issued a signing secret yet.',
        );
      await tx.update(leadHooks).set({ status, updatedAt: new Date() }).where(eq(leadHooks.id, id));
      await this.audit.record(
        tx,
        {
          action: 'crm.lead_hook_status',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'lead_hook',
          targetId: id,
          metadata: { status },
        },
        actor.meta,
      );
      return view({ ...r, status });
    });
  }

  async remove(actor: Actor, id: string) {
    await this.db.tx(actor, async (tx) => {
      await this.find(tx, actor.companyId, id);
      await tx.delete(leadHooks).where(eq(leadHooks.id, id));
      await this.audit.record(
        tx,
        {
          action: 'crm.lead_hook_delete',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'lead_hook',
          targetId: id,
        },
        actor.meta,
      );
    });
  }

  private sealed(r: Row) {
    return {
      keyVersion: r.secretKeyVersion,
      wrappedKey: r.secretWrappedKey,
      ciphertext: r.secretCiphertext,
    };
  }

  private bind(tx: Tx, token: string) {
    return tx.execute(sql`SELECT set_config('app.hook_token_hash', ${sha256(token)}, true)`);
  }

  /**
   * Handles one delivery. Unknown or disabled tokens get a 404; a bad signature or a timestamp
   * outside the replay window gets a 401 and is counted on the hook. Imports are idempotent by
   * the sender's lead id, so a retried delivery never duplicates a lead.
   */
  async receive(
    token: string,
    sig: { timestamp: string; signature: string },
    rawBody: Buffer | undefined,
    body: unknown,
  ): Promise<{ accepted: number }> {
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw this.notFound();
    const hook = await this.db.tx({}, async (tx) => {
      await this.bind(tx, token);
      const [r] = await tx
        .select()
        .from(leadHooks)
        .where(and(eq(leadHooks.tokenHash, sha256(token)), eq(leadHooks.status, 'active')));
      return r;
    });
    if (!hook) throw this.notFound();
    const secret = this.vault.decrypt(this.sealed(hook), secretContext(hook.companyId, hook.id));
    if (
      !rawBody ||
      !this.verify(secret, sig) ||
      !safeEqual(hookSignature(secret, sig.timestamp, rawBody), sig.signature.toLowerCase())
    ) {
      await this.count(token, 'rejected');
      throw rejected();
    }
    const actor: CrmActor = {
      companyId: hook.companyId,
      userId: '',
      permissions: [],
      meta: HOOK_META,
    };
    const accepted = await this.import(hook, actor, body);
    await this.count(token, 'received');
    return { accepted };
  }

  private async import(hook: Row, actor: CrmActor, body: unknown): Promise<number> {
    if (hook.kind === 'generic') {
      const parsed = leadEventsSchema.safeParse(body);
      if (!parsed.success)
        throw new AppException(
          ErrorCode.VALIDATION_FAILED,
          'Invalid lead events.',
          parsed.error.issues.slice(0, 20).map((i) => ({
            path: i.path.join('.'),
            message: i.message,
          })),
        );
      const r = await this.crm.importRows(actor, eventsToRows(parsed.data.events, hook.currency), {
        provider: 'webhook',
        mock: hook.mock,
        audit: { action: 'crm.lead_hook_receive', targetType: 'lead_hook', targetId: hook.id },
      });
      return r.created + r.updated;
    }
    const lead = parseSnapLeadWebhook(body);
    if (!lead) throw new AppException(ErrorCode.VALIDATION_FAILED, 'Unrecognised lead event.');
    await this.crm.importPlatformLeads(actor, {
      platform: 'snapchat' satisfies AdPlatform,
      currency: hook.currency,
      mock: hook.mock,
      items: [lead],
    });
    return 1;
  }

  private verify(secret: string, sig: { timestamp: string; signature: string }) {
    if (secret === 'pending') return false;
    if (!/^\d{10,13}$/.test(sig.timestamp) || !/^[0-9a-fA-F]{64}$/.test(sig.signature))
      return false;
    const n = Number(sig.timestamp);
    const sec = sig.timestamp.length === 13 ? n / 1000 : n;
    return Math.abs(Date.now() / 1000 - sec) <= HOOK_MAX_SKEW_SEC;
  }

  private async count(token: string, what: 'received' | 'rejected') {
    await this.db.tx({}, async (tx) => {
      await this.bind(tx, token);
      await tx
        .update(leadHooks)
        .set(
          what === 'received'
            ? { receivedCount: sql`${leadHooks.receivedCount} + 1`, lastReceivedAt: new Date() }
            : { rejectedCount: sql`${leadHooks.rejectedCount} + 1` },
        )
        .where(eq(leadHooks.tokenHash, sha256(token)));
    });
  }

  private notFound() {
    return new AppException(ErrorCode.NOT_FOUND, 'Not found.');
  }
}
