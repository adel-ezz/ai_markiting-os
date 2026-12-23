import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Permission, type ResourceRecord } from '@amos/shared';
import { Badge, Card } from '../../ui';
import { ResourceListPage } from '../resources/ResourceListPage';
import { StatusActions } from '../resources/StatusActions';
import { QcPanel } from './QcPanel';

function CreativePreview({
  companyId,
  creative,
  canReview,
  onClose,
  onReviewed,
}: {
  companyId: string;
  creative: ResourceRecord;
  canReview: boolean;
  onClose: () => void;
  onReviewed: () => void;
}) {
  const { t } = useTranslation();
  const d = creative.data as {
    channel: string;
    text: string;
    imageAssetId: string;
    videoProjectId: string;
    brand: { compliant: boolean } | null;
  };
  return (
    <Card
      title={creative.name}
      actions={
        <button type="button" className="btn-secondary" onClick={onClose}>
          {t('common.close')}
        </button>
      }
    >
      <div data-testid="creative-preview" className="creative-preview">
        {d.imageAssetId && (
          <img
            src={`/api/v1/companies/${companyId}/assets/${d.imageAssetId}/content?inline=1`}
            alt={t('creative.generatedAlt')}
          />
        )}
        <div>
          <p>
            <Badge tone="info">{t(`channels.${d.channel}`)}</Badge>{' '}
            {d.brand && (
              <Badge tone={d.brand.compliant ? 'ok' : 'danger'}>
                {d.brand.compliant ? t('brand.compliant') : t('brand.nonCompliant')}
              </Badge>
            )}
          </p>
          <p className="prewrap">{d.text}</p>
          {d.videoProjectId && <Badge tone="info">{t('video.attached')}</Badge>}
        </div>
      </div>
      <QcPanel
        companyId={companyId}
        creative={creative}
        canReview={canReview}
        onReviewed={onReviewed}
      />
    </Card>
  );
}

export function CreativesPage({
  companyId,
  canWrite,
  can,
}: {
  companyId: string;
  canWrite: boolean;
  can: (p: Permission) => boolean;
}) {
  const { t } = useTranslation();
  const [viewing, setViewing] = useState<ResourceRecord | null>(null);
  const [tick, setTick] = useState(0);
  return (
    <div>
      {viewing && (
        <CreativePreview
          companyId={companyId}
          creative={viewing}
          canReview={can(Permission.CONTENT_APPROVE)}
          onClose={() => {
            setViewing(null);
          }}
          onReviewed={() => {
            setTick((n) => n + 1);
          }}
        />
      )}
      <ResourceListPage
        companyId={companyId}
        kind="creative"
        canWrite={canWrite}
        allowCreate={false}
        refreshKey={tick}
        summary={(r) => t(`channels.${String(r.data['channel'])}`)}
        extraActions={(r, reload) => (
          <>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setViewing(r);
              }}
            >
              {t('common.view')}
            </button>
            <StatusActions
              companyId={companyId}
              record={r}
              can={can}
              canWrite={canWrite}
              onChanged={() => {
                setViewing(null);
                reload();
              }}
            />
          </>
        )}
      />
    </div>
  );
}
