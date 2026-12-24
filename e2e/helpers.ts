// SPDX-License-Identifier: MIT

import { expect, type Page } from "@playwright/test";

import { fakeFreighterInitScript } from "./helpers/stellar-mock";

/** Navigate to an app route. */
export async function gotoApp(page: Page, path: string): Promise<void> {
  await page.goto(path);
}

/** Assert that a toast/status message matching the given text is visible. */
export async function expectToast(
  page: Page,
  message: RegExp | string
): Promise<void> {
  await expect(
    page.getByRole("status").filter({ hasText: message }).first()
  ).toBeVisible();
}

/** Fill the input associated with a label. */
export async function fillByLabel(
  page: Page,
  label: RegExp | string,
  value: string
): Promise<void> {
  await page.getByLabel(label).first().fill(value);
}

/** Click a button by its accessible name. */
export async function clickButton(
  page: Page,
  name: RegExp | string
): Promise<void> {
  await page.getByRole("button", { name }).first().click();
}

/** Inject a deterministic fake Freighter wallet with the given address. */
export async function mockWallet(
  page: Page,
  options: { address: string }
): Promise<void> {
  await page.addInitScript(fakeFreighterInitScript(options.address));
}
