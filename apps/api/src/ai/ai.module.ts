import { SecretsModule } from '../secrets/secrets.module.js';
import { Module } from '@nestjs/common';
import { ResourcesModule } from '../resources/resources.module.js';
import { BrandModule } from '../brand/brand.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { CompaniesModule } from '../companies/companies.module.js';
import { KnowledgeModule } from '../knowledge/knowledge.module.js';
import { AiController } from './ai.controller.js';
import { AiService } from './ai.service.js';
import { BudgetService } from './budget.service.js';
import { McpController } from './mcp.controller.js';
import { ProviderRegistry } from './providers/provider-registry.js';
import { BuiltinTools } from './tools/builtin-tools.js';
import { ToolExecutor } from './tools/tool-executor.js';
import { ToolRegistry } from './tools/tool-registry.js';

@Module({
  imports: [
    ApprovalsModule,
    CompaniesModule,
    KnowledgeModule,
    BrandModule,
    ResourcesModule,
    SecretsModule,
  ],
  controllers: [AiController, McpController],
  providers: [AiService, BudgetService, ProviderRegistry, ToolRegistry, ToolExecutor, BuiltinTools],
  exports: [AiService, BudgetService, ProviderRegistry, ToolRegistry, ToolExecutor],
})
export class AiModule {}
