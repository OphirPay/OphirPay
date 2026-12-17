import { test, expect, type Page, type Route } from '@playwright/test';

/**
 * E2E coverage for the payment streams UI.
 *
 * All API calls are mocked via page.route so the tests are deterministic and
 * do not depend on a running backend. The mocking pattern mirrors
 * e2e/escrow-dispute.spec.ts.
 */

type Stream = {
  id: string;
  recipient: string;
  token: string;
  totalAmount: string;
  claimedAmount: string;
  vestedAmount: string;
  startTime: string;
  endTime: string;
  status: 'active' | 'completed' | 'cancelled';
};

const ACTIVE_STREAM: Stream = {
  id: 'stream-1',
  recipient: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  token: 'USDC',
  totalAmount: '1000',
  claimedAmount: '250',
  vestedAmount: '400',
  startTime: '2024-01-01T00:00:00.000Z',
  endTime: '2024-12-31T00:00:00.000Z',
  status: 'active',
};

const CANCEL_SPLIT = {
  recipientAmount: '400',
  senderAmount: '600',
  feeAmount: '0',
};

async function mockStreamsApi(page: Page, streams: Stream[] = [ACTIVE_STREAM]) {
  await page.route('**/api/streams**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();

    // Detail route: /api/streams/:id
    const detailMatch = url.pathname.match(/\/api\/streams\/([^/]+)$/);
    if (detailMatch) {
      const id = detailMatch[1];

      if (method === 'GET') {
        const stream = streams.find((s) => s.id === id);
        if (!stream) {
          await route.fulfill({
            status: 404,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'Stream not found' }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(stream),
        });
        return;
      }

      if (method === 'POST' && url.pathname.endsWith('/cancel')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(CANCEL_SPLIT),
        });
        return;
      }
    }

    // Cancel preview route: /api/streams/:id/cancel-preview
    if (url.pathname.endsWith('/cancel-preview') && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(CANCEL_SPLIT),
      });
      return;
    }

    // List route: /api/streams
    if (method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ streams }),
      });
      return;
    }

    // Create route: POST /api/streams
    if (method === 'POST') {
      const body = request.postDataJSON() as Partial<Stream>;
      const created: Stream = {
        ...ACTIVE_STREAM,
        ...body,
        id: 'stream-created',
        claimedAmount: '0',
        vestedAmount: '0',
        status: 'active',
      };
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify(created),
      });
      return;
    }

    await route.continue();
  });
}

test.describe('Payment streams', () => {
  test.describe('/streams create form', () => {
    test('shows validation errors for empty submit', async ({ page }) => {
      await mockStreamsApi(page);
      await page.goto('/streams');

      const submitButton = page.getByRole('button', { name: /create stream/i });
      await expect(submitButton).toBeVisible();
      await submitButton.click();

      // Validation messages should be surfaced for required fields.
      await expect(page.getByText(/recipient.*required/i)).toBeVisible();
      await expect(page.getByText(/amount.*required/i)).toBeVisible();
    });

    test('submits a valid create form', async ({ page }) => {
      await mockStreamsApi(page);

      let createPayload: Record<string, unknown> | null = null;
      await page.route('**/api/streams', async (route) => {
        if (route.request().method() === 'POST') {
          createPayload = route.request().postDataJSON() as Record<string, unknown>;
          await route.fulfill({
            status: 201,
            contentType: 'application/json',
            body: JSON.stringify({
              ...ACTIVE_STREAM,
              id: 'stream-created',
              claimedAmount: '0',
              vestedAmount: '0',
            }),
          });
          return;
        }
        await route.fallback();
      });

      await page.goto('/streams');

      await page.getByLabel(/recipient/i).fill(ACTIVE_STREAM.recipient);
      await page.getByLabel(/amount/i).fill('1000');
      await page.getByLabel(/start/i).fill('2024-01-01');
      await page.getByLabel(/end/i).fill('2024-12-31');

      await page.getByRole('button', { name: /create stream/i }).click();

      await expect.poll(() => createPayload).not.toBeNull();
      expect(createPayload).toMatchObject({
        recipient: ACTIVE_STREAM.recipient,
        totalAmount: '1000',
      });
    });
  });

  test.describe('/streams/[id] detail page', () => {
    test('renders vested and claimed amounts and the vesting chart', async ({ page }) => {
      await mockStreamsApi(page);
      await page.goto(`/streams/${ACTIVE_STREAM.id}`);

      await expect(page.getByText(/vested/i)).toBeVisible();
      await expect(page.getByText(/claimed/i)).toBeVisible();

      // Vested and claimed values from mocked data.
      await expect(page.getByText('400')).toBeVisible();
      await expect(page.getByText('250')).toBeVisible();

      // Vesting progress chart should be rendered.
      const chart = page.locator('[data-testid="vesting-progress-chart"]');
      await expect(chart).toBeVisible();
    });
  });

  test.describe('cancel dialog', () => {
    test('shows the split preview returned by the API', async ({ page }) => {
      await mockStreamsApi(page);
      await page.goto(`/streams/${ACTIVE_STREAM.id}`);

      const cancelButton = page.getByRole('button', { name: /cancel/i });
      await expect(cancelButton).toBeVisible();
      await cancelButton.click();

      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();

      // Split preview values returned by the API.
      await expect(dialog.getByText(CANCEL_SPLIT.recipientAmount)).toBeVisible();
      await expect(dialog.getByText(CANCEL_SPLIT.senderAmount)).toBeVisible();
    });
  });
});