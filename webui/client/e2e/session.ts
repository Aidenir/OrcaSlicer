import { test as base } from '@playwright/test';
export { expect, type Page } from '@playwright/test';

export const test = base.extend({
  page: async ({ page }, runPage) => {
    await page.route('**/api/v1/auth', (route) => route.fulfill({ json: { state: 'disabled' } }));
    await runPage(page);
  },
});
