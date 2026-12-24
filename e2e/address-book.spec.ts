import { expect,test } from '@playwright/test';

import {
  clickButton,
  expectToast,
  fillByLabel,
  gotoApp,
} from './helpers';

const VALID_ADDRESS =
  'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
const SECOND_VALID_ADDRESS =
  'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const INVALID_ADDRESS = 'NOT-A-VALID-STELLAR-ADDRESS';

test.describe('Address book', () => {
  test.beforeEach(async ({ page }) => {
    await gotoApp(page, '/address-book');
  });

  test('adds, edits, and deletes a contact', async ({ page }) => {
    const label = `Test Contact ${Date.now()}`;

    // Add a contact
    await fillByLabel(page, /label|name/i, label);
    await fillByLabel(page, /address/i, VALID_ADDRESS);
    await clickButton(page, /add|save|create/i);

    await expectToast(page, /added|saved|created/i);
    await expect(page.getByText(label)).toBeVisible();
    await expect(page.getByText(VALID_ADDRESS)).toBeVisible();

    // Edit the contact's label
    const row = page
      .locator('tr, li, [data-testid*="contact"], [data-testid*="address"]')
      .filter({ hasText: label })
      .first();

    await row.getByRole('button', { name: /edit/i }).click();

    const updatedLabel = `${label} Edited`;
    const editLabelInput = page.getByLabel(/label|name/i).last();
    await editLabelInput.fill(updatedLabel);
    await clickButton(page, /save|update|confirm/i);

    await expectToast(page, /updated|saved/i);
    await expect(page.getByText(updatedLabel)).toBeVisible();

    // Delete the contact with confirmation
    const updatedRow = page
      .locator('tr, li, [data-testid*="contact"], [data-testid*="address"]')
      .filter({ hasText: updatedLabel })
      .first();

    await updatedRow.getByRole('button', { name: /delete|remove/i }).click();

    // Confirm the deletion dialog
    const confirmButton = page
      .getByRole('button', { name: /confirm|delete|yes|remove/i })
      .last();
    await confirmButton.click();

    await expectToast(page, /deleted|removed/i);
    await expect(page.getByText(updatedLabel)).toHaveCount(0);
  });

  test('imports a CSV with one valid and one invalid row', async ({ page }) => {
    const validLabel = `CSV Valid ${Date.now()}`;
    const csv = [
      'label,address',
      `${validLabel},${VALID_ADDRESS}`,
      `CSV Invalid,${INVALID_ADDRESS}`,
    ].join('\n');

    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: 'contacts.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csv, 'utf-8'),
    });

    // Trigger import if there is a separate import button
    const importButton = page.getByRole('button', { name: /import/i });
    if (await importButton.count()) {
      await importButton.first().click();
    }

    // Assert the import report shows 1 added and 1 rejected
    await expect(page.getByText(/1\s*(added|imported)/i)).toBeVisible();
    await expect(page.getByText(/1\s*(rejected|invalid|failed)/i)).toBeVisible();

    // The valid contact should now be listed
    await expect(page.getByText(validLabel)).toBeVisible();
    await expect(page.getByText(VALID_ADDRESS)).toBeVisible();
  });

  test('saved contact appears in the send page autocomplete', async ({ page }) => {
    const label = `Autocomplete Contact ${Date.now()}`;

    // Save a contact first
    await fillByLabel(page, /label|name/i, label);
    await fillByLabel(page, /address/i, SECOND_VALID_ADDRESS);
    await clickButton(page, /add|save|create/i);
    await expectToast(page, /added|saved|created/i);

    // Navigate to the send page
    await gotoApp(page, '/send');

    // Type the contact's label/address into the recipient autocomplete
    const recipientInput = page
      .getByLabel(/recipient|to|address/i)
      .first();
    await recipientInput.click();
    await recipientInput.fill(label);

    // The saved contact should appear in the dropdown
    await expect(
      page.getByRole('option', { name: new RegExp(label, 'i') })
        .or(page.getByText(label))
    ).toBeVisible();

    // Also verify the address is offered
    await expect(page.getByText(SECOND_VALID_ADDRESS)).toBeVisible();
  });
});