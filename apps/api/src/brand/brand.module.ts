import { Module } from '@nestjs/common';
import { ResourcesModule } from '../resources/resources.module.js';
import { BrandController } from './brand.controller.js';
import { BrandService } from './brand.service.js';

@Module({
  imports: [ResourcesModule],
  controllers: [BrandController],
  providers: [BrandService],
  exports: [BrandService],
})
export class BrandModule {}
