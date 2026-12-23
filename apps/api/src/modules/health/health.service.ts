import { Inject, Injectable } from '@nestjs/common';
import type { HealthResponse } from '@amos/shared';
import pg from 'pg';
import { PG_POOL } from '../../database/db.service.js';

const SERVICE_VERSION = '0.25.0';

@Injectable()
export class HealthService {
  private readonly startedAt = Date.now();

  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  liveness(): HealthResponse {
    return this.build({});
  }

  async readiness(): Promise<HealthResponse> {
    return this.build({ database: await this.checkDatabase() });
  }

  private async checkDatabase(): Promise<'up' | 'down' | 'not_configured'> {
    try {
      await this.pool.query('SELECT 1');
      return 'up';
    } catch {
      return 'down';
    }
  }

  private build(checks: HealthResponse['checks']): HealthResponse {
    return {
      status: Object.values(checks).includes('down') ? 'degraded' : 'ok',
      service: 'amos-api',
      version: SERVICE_VERSION,
      uptimeSeconds: Math.round((Date.now() - this.startedAt) / 1000),
      timestamp: new Date().toISOString(),
      checks,
    };
  }
}
