import { expect, test } from './session';

const HEALTH = {
  status: 'ok',
  app: 'OrcaSlicer',
  version: '2.6.0-dev',
  build_id: 'test',
  commit: '1a2b3c4d5e',
  api: 'v1',
  config_options: 1200,
};

const job = (state: string, percent: number, message: string) => ({
  id: '1',
  kind: 'slice',
  info: { plate: 1 },
  state,
  percent,
  message,
  warnings: [],
  created: 1,
});

test.use({ locale: 'en-US' });

test('shows a job the server reports, and cancels it', async ({ page }) => {
  await page.route('**/api/v1/health', (route) => route.fulfill({ json: HEALTH }));
  await page.route('**/api/v1/jobs', (route) => route.fulfill({ json: { jobs: [] } }));
  let cancelled = false;
  await page.route('**/api/v1/jobs/1/cancel', (route) => {
    cancelled = true;
    return route.fulfill({ status: 202, json: job('running', 40, 'Generating perimeters') });
  });

  let send: ((message: object) => void) | null = null;
  await page.routeWebSocket('**/api/v1/events', (ws) => {
    send = (message) => ws.send(JSON.stringify(message));
    send({ seq: 0, type: 'hello', data: { resync: false } });
  });

  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Online');
  await expect.poll(() => send !== null).toBe(true);
  const emit = (message: object) => send!(message);

  emit({ seq: 1, type: 'job.started', data: job('running', 0, 'Slicing') });
  emit({ seq: 2, type: 'job.progress', data: { id: '1', percent: 40, message: 'Generating perimeters' } });
  const bar = page.locator('.statusbar-job');
  await expect(bar).toContainText('Generating perimeters');
  await expect(bar).toContainText('40%');
  await expect(page.getByRole('progressbar', { name: 'Generating perimeters' })).toHaveAttribute(
    'value',
    '40',
  );

  // An active job must stay cancellable when the footer disappears on a phone.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('contentinfo')).toHaveCount(0);
  await expect(bar).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => cancelled).toBe(true);
  emit({ seq: 3, type: 'job.finished', data: job('cancelled', 40, 'Generating perimeters') });
  await expect(bar).toHaveCount(0);
  await expect(page.locator('.job-failures')).toHaveCount(0);
  const failure = { ...job('failed', 20, ''), id: '2', kind: 'export', error: 'Could not write file.' };
  emit({ seq: 4, type: 'job.finished', data: failure });
  await expect(page.locator('.job-failures [role=alert]')).toHaveText(failure.error);
  await page.getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.locator('.job-failures')).toHaveCount(0);
});
