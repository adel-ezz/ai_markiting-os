import { SecretsModule } from '../secrets/secrets.module.js';
import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { AssetsModule } from '../assets/assets.module.js';
import { BrandModule } from '../brand/brand.module.js';
import { ENV, type Env } from '../config/env.js';
import { ResourcesModule } from '../resources/resources.module.js';
import { VideoProviderRegistry } from './providers/video-provider.registry.js';
import { VideoController } from './video.controller.js';
import { FfmpegRenderer, VideoRenderer } from './video-renderer.js';
import { VideoService } from './video.service.js';

@Module({
  imports: [AiModule, AssetsModule, BrandModule, ResourcesModule, SecretsModule],
  controllers: [VideoController],
  providers: [
    VideoService,
    VideoProviderRegistry,
    {
      provide: VideoRenderer,
      inject: [ENV],
      useFactory: (env: Env) => new FfmpegRenderer(env.FFMPEG_PATH, env.VIDEO_RENDER_TIMEOUT_MS),
    },
  ],
  exports: [VideoService, VideoProviderRegistry],
})
export class VideoModule {}
