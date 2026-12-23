import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initI18n } from '../../i18n';
import { setCsrfToken } from '../../lib/api-client';
import { PlansPage } from './PlansPage';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('PlansPage', () => {
  beforeAll(async () => {
    await initI18n();
  });
  beforeEach(() => {
    vi.restoreAllMocks();
    setCsrfToken('t');
  });

  it('previews objective KPIs and sends only the objective, never client-computed numbers', async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === 'POST') {
        calls.push({ url, body: JSON.parse(init.body as string) as unknown });
        return Promise.resolve(json({ id: 'p1' }, 201));
      }
      return Promise.resolve(json({ data: [] }));
    });
    render(<PlansPage companyId="c1" canWrite can={() => true} />);
    await screen.findByText('No campaign plans yet.');
    fireEvent.change(screen.getByLabelText('Objective'), { target: { value: 'awareness' } });
    const kpis = screen.getByTestId('objective-kpis');
    expect(within(kpis).getAllByText('CPL')).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Launch' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate plan' }));
    await waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    expect(calls[0]?.url).toBe('/api/v1/companies/c1/strategy/plans/generate');
    expect(calls[0]?.body).toMatchObject({ name: 'Launch', objective: 'awareness', budget: 1000 });
    expect(calls[0]?.body).not.toHaveProperty('kpis');
  });

  it('hides the generator for read-only users', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ data: [] }));
    render(<PlansPage companyId="c1" canWrite={false} can={() => false} />);
    await screen.findByText('No campaign plans yet.');
    expect(screen.queryByRole('button', { name: 'Generate plan' })).toBeNull();
  });
});
