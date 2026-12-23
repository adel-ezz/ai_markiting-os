import { Global, Module } from '@nestjs/common';
import { PasswordService } from './password.service.js';
import { FetchTransport, NodeFetchTransport, SafeFetcher } from './safe-fetcher.js';
import { KeyRotationService } from './key-rotation.service.js';
import { SecretVault } from './secret-vault.service.js';

@Global()
@Module({
  providers: [
    PasswordService,
    SecretVault,
    KeyRotationService,
    { provide: FetchTransport, useClass: NodeFetchTransport },
    {
      provide: SafeFetcher,
      inject: [FetchTransport],
      useFactory: (t: FetchTransport) => new SafeFetcher(t),
    },
  ],
  exports: [PasswordService, SecretVault, KeyRotationService, SafeFetcher, FetchTransport],
})
export class SecurityModule {}
