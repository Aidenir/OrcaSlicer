import { expect, test } from './session';

test('standalone start page has install icons and an offline retry without caching API responses', async ({
  page,
  context,
}) => {
  await page.goto('/home');
  const manifest = await page.evaluate(async () => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!;
    const response = await fetch(link.href);
    const data = await response.json();
    const sizes = await Promise.all(
      data.icons.map(async (icon: { src: string }) => {
        const image = new Image();
        image.src = new URL(icon.src, link.href).href;
        await image.decode();
        return [image.naturalWidth, image.naturalHeight];
      }),
    );
    // Vite development deliberately leaves registration to this test.
    await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    return { start: new URL(data.start_url, link.href).pathname, display: data.display, sizes };
  });
  expect(manifest).toEqual({
    start: '/home',
    display: 'standalone',
    sizes: [
      [192, 192],
      [512, 512],
    ],
  });
  await context.setOffline(true);
  await page.goto(manifest.start);
  await expect(page.getByRole('heading', { name: 'OrcaSlicer offline' })).toBeVisible();
  expect(
    await page.evaluate(() =>
      fetch('/api/v1/projects').then(
        () => true,
        () => false,
      ),
    ),
  ).toBe(false);
  await context.setOffline(false);
  await page.getByRole('link', { name: 'Try again' }).click();
  await expect(page.locator('.projects')).toBeVisible();
});
