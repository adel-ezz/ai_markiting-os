import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { AiRunResponse } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { Badge, Card, ErrorAlert, MockBadge, PageHeader, formatDate } from '../../ui';

interface ConversationRow {
  id: string;
  title: string;
  updatedAt: string;
}
interface MessageRow {
  role: 'user' | 'assistant';
  content: string;
}

interface Turn {
  role: 'user' | 'assistant';
  content: string;
  meta?: AiRunResponse;
}

/** Employee chat with the AI assistant. Every answer shows provider, mock status and brand check. */
export function AssistantPage({ companyId }: { companyId: string }) {
  const { t, i18n } = useTranslation();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [message, setMessage] = useState('');
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const history = useAsync(
    () => api.get<{ data: ConversationRow[] }>(`/companies/${companyId}/ai/conversations`),
    [companyId],
  );

  const open = (id: string) => {
    setError(null);
    api
      .get<{ data: MessageRow[] }>(`/companies/${companyId}/ai/conversations/${id}/messages`)
      .then((r) => {
        setConversationId(id);
        setTurns(r.data.map((m) => ({ role: m.role, content: m.content })));
      }, setError);
  };

  const send = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const text = message.trim();
    if (!text) return;
    setBusy(true);
    setError(null);
    setTurns((x) => [...x, { role: 'user', content: text }]);
    setMessage('');
    api
      .post<AiRunResponse>(`/companies/${companyId}/ai/run`, {
        message: text,
        ...(conversationId ? { conversationId } : {}),
      })
      .then((r) => {
        setConversationId(r.conversationId);
        setTurns((x) => [...x, { role: 'assistant', content: r.reply, meta: r }]);
        if (r.conversationId !== conversationId) history.reload();
      }, setError)
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <div>
      <PageHeader
        title={t('assistant.title')}
        subtitle={t('assistant.subtitle')}
        actions={
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              setTurns([]);
              setConversationId(undefined);
            }}
          >
            {t('assistant.new')}
          </button>
        }
      />
      <div className="chat-layout">
        <nav className="chat-history" aria-label={t('assistant.history')}>
          <h2 className="small">{t('assistant.history')}</h2>
          {history.state.status === 'ready' && history.state.data.data.length === 0 && (
            <p className="muted small">{t('assistant.noHistory')}</p>
          )}
          {history.state.status === 'ready' && (
            <ul className="plain-list">
              {history.state.data.data.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className="link-button"
                    aria-current={c.id === conversationId ? 'true' : undefined}
                    onClick={() => {
                      open(c.id);
                    }}
                  >
                    {c.title}
                  </button>
                  <span className="small muted"> {formatDate(c.updatedAt, i18n.language)}</span>
                </li>
              ))}
            </ul>
          )}
        </nav>
        <Card>
          <ol className="chat" aria-live="polite" data-testid="chat">
            {turns.length === 0 && <li className="muted">{t('assistant.empty')}</li>}
            {turns.map((turn, i) => (
              <li key={i} className={`bubble ${turn.role}`}>
                <p>{turn.content}</p>
                {turn.meta && (
                  <div className="bubble-meta">
                    {turn.meta.mock && <MockBadge />}
                    <Badge tone={turn.meta.brand.compliant ? 'ok' : 'warn'}>
                      {turn.meta.brand.compliant ? t('brand.compliant') : t('brand.nonCompliant')}
                    </Badge>
                    {turn.meta.toolCalls.map((c, n) => (
                      <Badge
                        key={n}
                        tone={
                          c.status === 'executed'
                            ? 'info'
                            : c.status === 'approval_required'
                              ? 'warn'
                              : 'danger'
                        }
                      >
                        {c.tool}: {t(`toolStatus.${c.status}`, { defaultValue: c.status })}
                      </Badge>
                    ))}
                    {turn.meta.citations.length > 0 && (
                      <span className="muted">
                        {t('assistant.sources')}:{' '}
                        {turn.meta.citations.map((c) => c.title).join(', ')}
                      </span>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ol>
          {error !== null && <ErrorAlert error={error} />}
          <form className="form chat-input" onSubmit={send}>
            <label htmlFor="chat-msg" className="sr-only">
              {t('assistant.message')}
            </label>
            <textarea
              id="chat-msg"
              rows={2}
              maxLength={8000}
              value={message}
              placeholder={t('assistant.placeholder')}
              onChange={(e) => {
                setMessage(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
            />
            <button type="submit" disabled={busy || !message.trim()}>
              {busy ? t('assistant.thinking') : t('assistant.send')}
            </button>
          </form>
        </Card>
      </div>
    </div>
  );
}
