import { SecretsModule } from '../secrets/secrets.module.js';
import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { AssetsModule } from '../assets/assets.module.js';
import { BrandModule } from '../brand/brand.module.js';
import { ResourcesModule } from '../resources/resources.module.js';
import { CreativeController } from './creative.controller.js';
import { CreativeQcService } from './creative-qc.service.js';
import { CreativeService } from './creative.service.js';
import { ImageProviderRegistry } from './providers/image-provider.registry.js';

@Module({
  imports: [AiModule, AssetsModule, BrandModule, ResourcesModule, SecretsModule],
  controllers: [CreativeController],
  providers: [CreativeService, CreativeQcService, ImageProviderRegistry],
  exports: [CreativeService, ImageProviderRegistry],
})
export class CreativeModule {}
