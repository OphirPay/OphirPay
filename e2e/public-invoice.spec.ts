import { test, expect, Page } from '@playwright/test';

type RequestStatus = 'pending' | 'paid' | 'expired' | 'cancelled';

interface MockRequest {
  id: string;
  status: RequestStatus;
  address: string;
  amount: string;
  currency: string;
  description?: string;
  createdAt: string;
  expiresAt?: string;
}

const ADDRESS = '0x1111111111111111111111111111111111111111';
const OTHER_ADDRESS = '0x2222222222222222222222222222222222222222';

const REQUESTS: Record<RequestStatus, MockRequest> = {
  pending: {
    id: 'req-pending',
    status: 'pending',
    address: ADDRESS,
    amount: '100',
    currency: 'USDC',
    description: 'Pending invoice',
    createdAt: '2024-01-01T00:00:00.000Z',
    expiresAt: '2099-01-01T00:00:00.000Z',
  },
  paid: {
    id: 'req-paid',
    status: 'paid',
    address: ADDRESS,
    amount: '100',
    currency: 'USDC',
    description: 'Paid invoice',
    createdAt: '2024-01-01T00:00:00.000Z',
  },
  expired: {
    id: 'req-expired',
    status: 'expired',
    address: ADDRESS,
    amount: '100',
    currency: 'USDC',
    description: 'Expired invoice',
    createdAt: '2024-01-01T00:00:00.000Z',
    expiresAt: '2024-01-02T00:00:00.000Z',
  },
  cancelled: {
    id: 'req-cancelled',
    status: 'cancelled',
    address: ADDRESS,
    amount: '100',
    currency: 'USDC',
    description: 'Cancelled invoice',
    createdAt: '2024-01-01T00:00:00.000Z',
  },
};

async function mockRequestApi(page: Page, request: MockRequest) {
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();

    if (url.includes(`/api/requests/${request.id}`) || url.includes('/api/requests/')) {
      const requestedAddress = new URL(url).searchParams.get('address');
      if (requestedAddress && requestedAddress.toLowerCase() !== request.address.toLowerCase()) {
        await route.fulfill({
          status: 404,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Not found' }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(request),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({}),
    });
  });
}

test.describe('Public invoice page /pay/[address]', () => {
  test('pending request shows wallet handoff and confirmation form', async ({ page }) => {
    await mockRequestApi(page, REQUESTS.pending);

    await page.goto(`/pay/${ADDRESS}?id=${REQUESTS.pending.id}`);

    await expect(page.getByText(/connect wallet|wallet/i).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /pay|confirm/i }).first()).toBeVisible();
  });

  test('paid request shows paid message and no pay button', async ({ page }) => {
    await mockRequestApi(page, REQUESTS.paid);

    await page.goto(`/pay/${ADDRESS}?id=${REQUESTS.paid.id}`);

    await expect(page.getByText(/paid/i).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /^pay$/i })).toHaveCount(0);
  });

  test('expired request shows expired message and no pay button', async ({ page }) => {
    await mockRequestApi(page, REQUESTS.expired);

    await page.goto(`/pay/${ADDRESS}?id=${REQUESTS.expired.id}`);

    await expect(page.getByText(/expired/i).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /^pay$/i })).toHaveCount(0);
  });

  test('cancelled request shows cancelled message and no pay button', async ({ page }) => {
    await mockRequestApi(page, REQUESTS.cancelled);

    await page.goto(`/pay/${ADDRESS}?id=${REQUESTS.cancelled.id}`);

    await expect(page.getByText(/cancelled|canceled/i).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /^pay$/i })).toHaveCount(0);
  });

  test('mismatched address returns 404', async ({ page }) => {
    await mockRequestApi(page, REQUESTS.pending);

    const response = await page.goto(`/pay/${OTHER_ADDRESS}?id=${REQUESTS.pending.id}`);

    expect(response?.status()).toBe(404);
  });
});