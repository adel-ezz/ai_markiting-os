import type { ReactNode } from 'react';
import { Permission, type ResourceRecord } from '@amos/shared';
import { AiSettingsPage } from '../settings/AiSettingsPage';
import { AdvisorPage } from '../advisor/AdvisorPage';
import { MediaBuyingPage } from '../media-buying/MediaBuyingPage';
import { ApprovalsPage } from '../approvals/ApprovalsPage';
import { AssetsPage } from '../assets/AssetsPage';
import { AssistantPage } from '../assistant/AssistantPage';
import { BrandPage } from '../brand/BrandPage';
import { KnowledgePage } from '../knowledge/KnowledgePage';
import { MembersPage } from '../members/MembersPage';
import { OnboardingWizard } from '../onboarding/OnboardingWizard';
import { IntegrationWizard } from '../setup/IntegrationWizard';
import { SetupPage } from '../setup/SetupPage';
import { ResourceListPage } from '../resources/ResourceListPage';
import { SingletonPage } from '../resources/SingletonPage';
import { CopyStudio } from '../creative/CopyStudio';
import { CreativesPage } from '../creative/CreativesPage';
import { ImageStudio } from '../creative/ImageStudio';
import { ResearchPage } from '../research/ResearchPage';
import { VideoStudio } from '../video/VideoStudio';
import { IntegrationsPage } from '../integrations/IntegrationsPage';
import { CampaignsPage } from '../campaigns/CampaignsPage';
import { AnalyticsPage } from '../analytics/AnalyticsPage';
import { ReportsPage } from '../analytics/ReportsPage';
import { CrmConnectionsPage } from '../crm/CrmConnectionsPage';
import { LeadQualityPage } from '../crm/LeadQualityPage';
import { LeadsPage } from '../crm/LeadsPage';
import { ExperimentsPage } from '../optimization/ExperimentsPage';
import { PlaybookPage } from '../optimization/PlaybookPage';
import { RecommendationsPage } from '../optimization/RecommendationsPage';
import { IntelligencePage } from '../optimization/IntelligencePage';
import { OperationsPage } from '../optimization/OperationsPage';
import { SpendControlsPage } from '../campaigns/SpendControlsPage';
import { StatusActions } from '../resources/StatusActions';
import { PlansPage } from '../strategy/PlansPage';
import { NotificationsPage } from '../notifications/NotificationsPage';
import { GovernancePage } from '../governance/GovernancePage';
import { OverviewPage } from './OverviewPage';

export interface SectionContext {
  companyId: string;
  can: (p: Permission) => boolean;
  rest: string[];
}

export interface Section {
  id: string;
  group: 'workspace' | 'content' | 'ads' | 'sales' | 'insights' | 'admin';
  /** Needed to see the section (server still enforces every action). */
  permission: Permission;
  hidden?: boolean;
  render: (ctx: SectionContext) => ReactNode;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const productSummary = (r: ResourceRecord) =>
  [str(r.data['type']), str(r.data['category'])].filter(Boolean).join(' · ');

/** Navigation registry: each phase adds its sections here. */
export const SECTIONS: Section[] = [
  {
    id: 'overview',
    group: 'workspace',
    permission: Permission.COMPANY_READ,
    render: (c) => <OverviewPage companyId={c.companyId} can={c.can} />,
  },
  {
    id: 'notifications',
    group: 'workspace',
    permission: Permission.COMPANY_READ,
    // Reached from the bell above the navigation.
    hidden: true,
    render: (c) => <NotificationsPage companyId={c.companyId} />,
  },
  {
    id: 'onboarding',
    group: 'workspace',
    permission: Permission.WORKSPACE_MANAGE,
    hidden: true,
    render: (c) => <OnboardingWizard companyId={c.companyId} />,
  },
  {
    id: 'setup',
    group: 'workspace',
    permission: Permission.WORKSPACE_MANAGE,
    render: (c) => <SetupPage companyId={c.companyId} />,
  },
  {
    id: 'setup-integrations',
    group: 'workspace',
    permission: Permission.WORKSPACE_MANAGE,
    hidden: true,
    render: (c) => <IntegrationWizard companyId={c.companyId} can={c.can} step={c.rest[0]} />,
  },
  {
    id: 'profile',
    group: 'workspace',
    permission: Permission.COMPANY_READ,
    render: (c) => (
      <SingletonPage
        companyId={c.companyId}
        kind="company_profile"
        canWrite={c.can(Permission.WORKSPACE_MANAGE)}
      />
    ),
  },
  {
    id: 'brand',
    group: 'workspace',
    permission: Permission.COMPANY_READ,
    render: (c) => (
      <BrandPage companyId={c.companyId} canWrite={c.can(Permission.WORKSPACE_MANAGE)} />
    ),
  },
  {
    id: 'products',
    group: 'workspace',
    permission: Permission.COMPANY_READ,
    render: (c) => (
      <ResourceListPage
        companyId={c.companyId}
        kind="product"
        canWrite={c.can(Permission.WORKSPACE_MANAGE)}
        summary={productSummary}
      />
    ),
  },
  {
    id: 'audiences',
    group: 'workspace',
    permission: Permission.COMPANY_READ,
    render: (c) => (
      <ResourceListPage
        companyId={c.companyId}
        kind="audience"
        canWrite={c.can(Permission.WORKSPACE_MANAGE)}
      />
    ),
  },
  {
    id: 'assets',
    group: 'workspace',
    permission: Permission.ASSETS_READ,
    render: (c) => (
      <AssetsPage companyId={c.companyId} canWrite={c.can(Permission.ASSETS_MANAGE)} />
    ),
  },
  {
    id: 'knowledge',
    group: 'workspace',
    permission: Permission.KNOWLEDGE_READ,
    render: (c) => (
      <KnowledgePage companyId={c.companyId} canWrite={c.can(Permission.KNOWLEDGE_MANAGE)} />
    ),
  },
  {
    id: 'assistant',
    group: 'workspace',
    permission: Permission.AI_USE,
    render: (c) => <AssistantPage companyId={c.companyId} />,
  },
  {
    id: 'copy',
    group: 'content',
    permission: Permission.COMPANY_READ,
    render: (c) => (
      <CopyStudio
        companyId={c.companyId}
        canWrite={c.can(Permission.CONTENT_MANAGE) && c.can(Permission.AI_USE)}
      />
    ),
  },
  {
    id: 'images',
    group: 'content',
    permission: Permission.ASSETS_READ,
    render: (c) => (
      <ImageStudio
        companyId={c.companyId}
        canWrite={
          c.can(Permission.CONTENT_MANAGE) &&
          c.can(Permission.AI_USE) &&
          c.can(Permission.ASSETS_MANAGE)
        }
      />
    ),
  },
  {
    id: 'video',
    group: 'content',
    permission: Permission.ASSETS_READ,
    render: (c) => (
      <VideoStudio
        companyId={c.companyId}
        canWrite={
          c.can(Permission.CONTENT_MANAGE) &&
          c.can(Permission.AI_USE) &&
          c.can(Permission.ASSETS_MANAGE)
        }
      />
    ),
  },
  {
    id: 'motion-templates',
    group: 'content',
    permission: Permission.COMPANY_READ,
    render: (c) => (
      <ResourceListPage
        companyId={c.companyId}
        kind="motion_template"
        canWrite={c.can(Permission.CONTENT_MANAGE)}
        summary={(r) => `${str(r.data['aspect'])} · ${String(r.data['durationSec'])}s`}
      />
    ),
  },
  {
    id: 'templates',
    group: 'content',
    permission: Permission.COMPANY_READ,
    render: (c) => (
      <ResourceListPage
        companyId={c.companyId}
        kind="design_template"
        canWrite={c.can(Permission.CONTENT_MANAGE)}
        summary={(r) => str(r.data['size'])}
      />
    ),
  },
  {
    id: 'creatives',
    group: 'content',
    permission: Permission.COMPANY_READ,
    render: (c) => (
      <CreativesPage
        companyId={c.companyId}
        canWrite={c.can(Permission.CONTENT_MANAGE)}
        can={c.can}
      />
    ),
  },
  {
    id: 'leads',
    group: 'sales',
    permission: Permission.CRM_READ,
    render: (c) => <LeadsPage companyId={c.companyId} can={c.can} />,
  },
  {
    id: 'crm-connections',
    group: 'sales',
    permission: Permission.CRM_READ,
    render: (c) => <CrmConnectionsPage companyId={c.companyId} can={c.can} />,
  },
  {
    id: 'lead-quality',
    group: 'sales',
    permission: Permission.CRM_READ,
    render: (c) => <LeadQualityPage companyId={c.companyId} />,
  },
  {
    id: 'optimization',
    group: 'insights',
    permission: Permission.CAMPAIGNS_READ,
    render: (c) => <RecommendationsPage companyId={c.companyId} can={c.can} />,
  },
  {
    id: 'playbook',
    group: 'insights',
    permission: Permission.CAMPAIGNS_READ,
    render: (c) => <PlaybookPage companyId={c.companyId} can={c.can} />,
  },
  {
    id: 'experiments',
    group: 'insights',
    permission: Permission.CAMPAIGNS_READ,
    render: (c) => <ExperimentsPage companyId={c.companyId} can={c.can} />,
  },
  {
    id: 'media-buying',
    group: 'insights',
    permission: Permission.CAMPAIGNS_READ,
    render: (c) => <MediaBuyingPage companyId={c.companyId} can={c.can} />,
  },
  {
    id: 'intelligence',
    group: 'insights',
    permission: Permission.CAMPAIGNS_READ,
    render: (c) => <IntelligencePage companyId={c.companyId} can={c.can} />,
  },
  {
    id: 'operations',
    group: 'insights',
    permission: Permission.CAMPAIGNS_READ,
    render: (c) => <OperationsPage companyId={c.companyId} can={c.can} />,
  },
  {
    id: 'operations-settings',
    group: 'insights',
    permission: Permission.CAMPAIGNS_READ,
    render: (c) => (
      <SingletonPage
        companyId={c.companyId}
        kind="operations_settings"
        canWrite={c.can(Permission.OPTIMIZATION_MANAGE)}
      />
    ),
  },
  {
    id: 'media-buying-targets',
    group: 'insights',
    permission: Permission.CAMPAIGNS_READ,
    render: (c) => (
      <SingletonPage
        companyId={c.companyId}
        kind="media_buying_targets"
        canWrite={c.can(Permission.OPTIMIZATION_MANAGE)}
      />
    ),
  },
  {
    id: 'advisor',
    group: 'insights',
    permission: Permission.AI_USE,
    render: (c) => <AdvisorPage companyId={c.companyId} />,
  },
  {
    id: 'expertise',
    group: 'insights',
    permission: Permission.ANALYTICS_READ,
    render: (c) => (
      <ResourceListPage
        companyId={c.companyId}
        kind="expertise_note"
        canWrite={c.can(Permission.OPTIMIZATION_MANAGE)}
        summary={(r) => str(r.data['situation']).slice(0, 140)}
      />
    ),
  },
  {
    id: 'analytics',
    group: 'insights',
    permission: Permission.ANALYTICS_READ,
    render: (c) => <AnalyticsPage companyId={c.companyId} />,
  },
  {
    id: 'reports',
    group: 'insights',
    permission: Permission.ANALYTICS_READ,
    render: (c) => <ReportsPage companyId={c.companyId} can={c.can} />,
  },
  {
    id: 'competitors',
    group: 'insights',
    permission: Permission.COMPANY_READ,
    render: (c) => (
      <ResourceListPage
        companyId={c.companyId}
        kind="competitor"
        canWrite={c.can(Permission.RESEARCH_MANAGE)}
        summary={(r) => str(r.data['website'])}
      />
    ),
  },
  {
    id: 'research',
    group: 'insights',
    permission: Permission.COMPANY_READ,
    render: (c) => (
      <ResearchPage companyId={c.companyId} canWrite={c.can(Permission.RESEARCH_MANAGE)} />
    ),
  },
  {
    id: 'research-domains',
    group: 'insights',
    permission: Permission.COMPANY_READ,
    render: (c) => (
      <SingletonPage
        companyId={c.companyId}
        kind="research_settings"
        canWrite={c.can(Permission.RESEARCH_MANAGE)}
      />
    ),
  },
  {
    id: 'strategies',
    group: 'ads',
    permission: Permission.COMPANY_READ,
    render: (c) => (
      <ResourceListPage
        companyId={c.companyId}
        kind="strategy"
        canWrite={c.can(Permission.RESEARCH_MANAGE)}
        summary={(r) => str(r.data['horizon'])}
        extraActions={(r, reload) => (
          <StatusActions
            companyId={c.companyId}
            record={r}
            can={c.can}
            canWrite={c.can(Permission.RESEARCH_MANAGE)}
            onChanged={reload}
          />
        )}
      />
    ),
  },
  {
    id: 'plans',
    group: 'ads',
    permission: Permission.COMPANY_READ,
    render: (c) => (
      <PlansPage companyId={c.companyId} canWrite={c.can(Permission.RESEARCH_MANAGE)} can={c.can} />
    ),
  },
  {
    id: 'campaigns',
    group: 'ads',
    permission: Permission.CAMPAIGNS_READ,
    render: (c) => <CampaignsPage companyId={c.companyId} can={c.can} />,
  },
  {
    id: 'spend-controls',
    group: 'ads',
    permission: Permission.CAMPAIGNS_READ,
    render: (c) => (
      <SpendControlsPage companyId={c.companyId} canWrite={c.can(Permission.SPEND_APPROVE)} />
    ),
  },
  {
    id: 'integrations',
    group: 'ads',
    permission: Permission.COMPANY_READ,
    render: (c) => <IntegrationsPage companyId={c.companyId} can={c.can} result={c.rest[0]} />,
  },
  {
    id: 'approvals',
    group: 'admin',
    permission: Permission.APPROVALS_READ,
    render: (c) => (
      <ApprovalsPage companyId={c.companyId} canDecide={c.can(Permission.APPROVALS_DECIDE)} />
    ),
  },
  {
    id: 'members',
    group: 'admin',
    permission: Permission.MEMBERS_READ,
    render: (c) => (
      <MembersPage
        companyId={c.companyId}
        canManage={c.can(Permission.MEMBERS_MANAGE)}
        canSecure={c.can(Permission.COMPANY_UPDATE)}
      />
    ),
  },
  {
    id: 'governance',
    group: 'admin',
    permission: Permission.AUDIT_READ,
    render: (c) => (
      <GovernancePage companyId={c.companyId} canEdit={c.can(Permission.COMPANY_UPDATE)} />
    ),
  },
  {
    id: 'creative-settings',
    group: 'admin',
    permission: Permission.AI_SETTINGS,
    render: (c) => <SingletonPage companyId={c.companyId} kind="creative_settings" canWrite />,
  },
  {
    id: 'ai-settings',
    group: 'admin',
    permission: Permission.AI_SETTINGS,
    render: (c) => <AiSettingsPage companyId={c.companyId} />,
  },
];
