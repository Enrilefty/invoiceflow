// Run npm run test:report-period after installing Playwright Chromium.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';

const origin = 'https://invoiceflow.test';
const path = '/freelancer/reports';
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

function report(period) {
  const totals = { revenue: 0, tax: 0, collected: 0, expenses: 0, profit: 0 };
  return {
    period, currency: 'INR', totals, categories: [], asOf: '2026-01-01',
    bands: [], ageing: [], forecast: [],
    rows: [{ month: period.length === 4 ? `${period}-01` : period, ...totals }],
  };
}

test('yearly selector recovers after clearing the monthly period', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(10000);
  const periods = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === path) return route.fulfill({ path: 'dist/index.html' });
    if (/^\/assets\/[\w.-]+\.(css|js)$/.test(url.pathname)) return route.fulfill({ path: 'dist' + url.pathname });
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: { role: 'FREELANCER', name: 'Example' } } });
    if (url.pathname === '/api/workspace') return route.fulfill({ json: {
      business: {}, owner: { name: 'Example' }, teams: [], hidden: [], permissions: [],
    } });
    if (url.pathname === '/api/workspace/notifications') return route.fulfill({ json: [] });
    if (url.pathname !== '/api/finance/reports') return route.abort();
    const period = url.searchParams.get('period');
    periods.push(period);
    return route.fulfill({ json: report(period) });
  });

  await page.goto(origin + path);
  const year = page.getByLabel('Report year');
  const exportButton = page.getByRole('button', { name: 'Export CSV' });
  await page.getByRole('heading', { name: /Profit and loss/ }).waitFor();
  const initialYear = await year.inputValue();
  assert.equal(periods.at(-1), initialYear);
  assert.equal(await exportButton.isEnabled(), true);

  // Valid year selection still works, and becomes the last valid period.
  await year.selectOption('2025');
  await page.getByRole('heading', { name: /Profit and loss · 2025/ }).waitFor();
  assert.equal(periods.at(-1), '2025');

  for (let attempt = 0; attempt < 2; attempt++) {
    await page.getByRole('button', { name: 'Monthly' }).click();
    const month = page.getByLabel('Report month');
    assert.match(await month.inputValue(), /^2025-\d{2}$/);
    await month.fill('');
    await page.getByText('Choose a reporting period.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Yearly' }).click();
    await page.getByRole('heading', { name: /Profit and loss · 2025/ }).waitFor();
    assert.equal(await year.inputValue(), '2025');
    assert.equal(periods.at(-1), '2025');
    assert.equal(await exportButton.isEnabled(), true);
    assert.equal(await page.getByRole('button', { name: 'Print / PDF' }).isEnabled(), true);
  }

  // Valid month selection still works after recovery.
  await page.getByRole('button', { name: 'Monthly' }).click();
  await page.getByLabel('Report month').fill('2025-06');
  await page.getByRole('heading', { name: /Profit and loss · 2025-06/ }).waitFor();
  assert.equal(periods.at(-1), '2025-06');
});
