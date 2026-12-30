// Run npm run test:client-pagination after installing Playwright Chromium.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';

const origin = 'https://invoiceflow.test';
const path = '/client';
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

function invoice(page) {
  return {
    _id: `synthetic-${page}`, number: `TEST-${page}`, status: 'SENT',
    freelancer: { name: 'Synthetic freelancer' }, total: 10000, currency: 'INR',
    issueDate: '2026-01-01', dueDate: '2026-02-01', isOverdue: false,
  };
}

test('client pagination resets when changing invoice filters', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(10000);
  const overdueRequested = Promise.withResolvers();
  const releaseOverdue = Promise.withResolvers();
  const outstandingRequested = Promise.withResolvers();
  const releaseOutstanding = Promise.withResolvers();
  const requests = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === path) return route.fulfill({ path: 'dist/index.html' });
    if (/^\/assets\/[\w.-]+\.(css|js)$/.test(url.pathname)) return route.fulfill({ path: 'dist' + url.pathname });
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: { role: 'CLIENT', name: 'Example' } } });
    if (url.pathname === '/api/workspace') return route.fulfill({ json: {
      business: {}, owner: { name: 'Example' }, teams: [], hidden: [], permissions: [],
    } });
    if (url.pathname === '/api/workspace/notifications') return route.fulfill({ json: [] });
    if (url.pathname !== '/api/invoices') return route.abort();
    const view = url.searchParams.get('view') || '';
    const number = Number(url.searchParams.get('page'));
    requests.push({ view, number });
    if (view === 'overdue') {
      overdueRequested.resolve();
      await releaseOverdue.promise;
      return route.fulfill({ json: { invoices: [], total: 0, pages: 0 } });
    }
    if (view === 'outstanding') {
      outstandingRequested.resolve();
      await releaseOutstanding.promise;
      return route.fulfill({ status: 500, json: { message: 'Synthetic invoice failure' } });
    }
    return route.fulfill({ json: { invoices: [invoice(number)], total: 101, pages: 2 } });
  });

  try {
    await page.goto(origin + path);
    const filter = page.getByLabel('Show invoices');
    await page.getByText('TEST-1', { exact: true }).waitFor();
    await page.getByText('Page 1 of 2', { exact: true }).waitFor();

    await filter.selectOption('overdue');
    await overdueRequested.promise;
    await page.getByText('Loading invoices…', { exact: true }).waitFor();
    assert.equal(await page.getByText(/Page \d+ of \d+/).count(), 0);
    assert.equal(await page.getByRole('button', { name: /Next/ }).count(), 0);
    releaseOverdue.resolve();
    await page.getByText('No invoices yet.', { exact: true }).waitFor();
    assert.equal(await page.getByText(/Page \d+ of \d+/).count(), 0);
    assert.deepEqual(requests.filter(r => r.view === 'overdue'), [{ view: 'overdue', number: 1 }]);

    // Normal pagination still works after returning to a multi-page result.
    await filter.selectOption('');
    await page.getByText('Page 1 of 2', { exact: true }).waitFor();
    await page.getByRole('button', { name: /Next/ }).click();
    await page.getByText('TEST-2', { exact: true }).waitFor();
    await page.getByText('Page 2 of 2', { exact: true }).waitFor();

    // A failed filter request also exposes no stale pagination.
    await filter.selectOption('outstanding');
    await outstandingRequested.promise;
    assert.equal(await page.getByText(/Page \d+ of \d+/).count(), 0);
    releaseOutstanding.resolve();
    await page.getByText('Synthetic invoice failure', { exact: true }).waitFor();
    assert.equal(await page.getByText(/Page \d+ of \d+/).count(), 0);
    assert.deepEqual(requests.filter(r => r.view === 'outstanding'), [{ view: 'outstanding', number: 1 }]);
  } finally {
    releaseOverdue.resolve();
    releaseOutstanding.resolve();
  }
});
