import { Module } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import { AssetsController } from './assets.controller.js';
import { AssetsService } from './assets.service.js';
import { ClamdScanner, MalwareScanner, SignatureOnlyScanner } from './malware-scanner.js';
import { LocalDiskStorage, StorageAdapter } from './storage.adapter.js';

@Module({
  controllers: [AssetsController],
  providers: [
    AssetsService,
    {
      provide: StorageAdapter,
      inject: [ENV],
      useFactory: (env: Env) => new LocalDiskStorage(env.ASSET_STORAGE_DIR),
    },
    {
      provide: MalwareScanner,
      inject: [ENV],
      useFactory: (env: Env) =>
        env.CLAMAV_HOST
          ? new ClamdScanner(env.CLAMAV_HOST, env.CLAMAV_PORT)
          : new SignatureOnlyScanner(),
    },
  ],
  exports: [AssetsService],
})
export class AssetsModule {}
