import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createCompanyAndOpen, currentCompanyId, seedWorkspace, signUpAndSignIn } from './helpers';

/** WCAG 2.0/2.1/2.2 A and AA rules that axe can check automatically. */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function scan(page: Page, where: string) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  return r.violations.map((v) => ({
    where,
    id: v.id,
    impact: v.impact,
    nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')),
  }));
}

for (const lang of ['en', 'ar'] as const) {
  test(`accessibility (axe, WCAG 2.2 AA) of every workspace page — ${lang}`, async ({ page }) => {
    test.setTimeout(180_000);
    await signUpAndSignIn(page, `a11y-${lang}`);
    await createCompanyAndOpen(page, `A11y ${lang}`);
    await seedWorkspace(page, currentCompanyId(page));
    await page.reload();
    const found = [...(await scan(page, 'overview'))];
    if (lang === 'ar') {
      await page.getByLabel('Language').selectOption('ar');
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    }
    const links = page.getByRole('navigation').last().getByRole('link');
    const hrefs: string[] = [];
    for (const l of await links.all()) hrefs.push((await l.getAttribute('href')) ?? '');
    for (const href of hrefs) {
      await page.goto(`/${href}`);
      found.push(...(await scan(page, href.split('/').pop() ?? href)));
    }
    expect(found, JSON.stringify(found, null, 1)).toEqual([]);
  });
}
