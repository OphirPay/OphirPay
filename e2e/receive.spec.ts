import { expect,test } from '@playwright/test';

import { mockWallet } from './helpers';

const TEST_ADDRESS = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';

test.describe('Receive page', () => {
  test.beforeEach(async ({ page }) => {
    await mockWallet(page, { address: TEST_ADDRESS });
    await page.goto('/receive');
  });

  test('displays the connected address and allows copying it', async ({ page }) => {
    await expect(page.getByText(TEST_ADDRESS)).toBeVisible();

    const copyButton = page.getByRole('button', { name: /copy/i });
    await expect(copyButton).toBeVisible();
    await copyButton.click();

    // Verify the address was written to the clipboard
    const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboardText).toBe(TEST_ADDRESS);
  });

  test('generates a payment link that preserves amount and memo', async ({ page }) => {
    const amount = '25.5';
    const memo = 'Invoice #1234';

    await page.getByLabel(/amount/i).fill(amount);
    await page.getByLabel(/memo/i).fill(memo);

    const paymentLink = page.getByRole('link', { name: new RegExp(`/pay/${TEST_ADDRESS}`) });
    await expect(paymentLink).toBeVisible();

    const href = await paymentLink.getAttribute('href');
    expect(href).toContain(`/pay/${TEST_ADDRESS}`);

    // Open the generated link and verify values are preserved
    await page.goto(href!);
    await expect(page).toHaveURL(new RegExp(`/pay/${TEST_ADDRESS}`));
    await expect(page.getByText(amount)).toBeVisible();
    await expect(page.getByText(memo)).toBeVisible();
  });

  test('renders the QR code image', async ({ page }) => {
    const qrImage = page.getByRole('img', { name: /qr/i });
    await expect(qrImage).toBeVisible();
  });
});