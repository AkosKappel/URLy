import AxeBuilder from '@axe-core/playwright';
import type { browser } from 'wxt/browser';
import { expect, openSites, test } from './fixtures';

// The extension API global inside the popup page.
declare const chrome: typeof browser;

const readClipboard = (page: import('@playwright/test').Page) =>
  page.evaluate(() => navigator.clipboard.readText());

test('copies the URLs of open tabs', async ({ context, page, popupUrl }) => {
  await openSites(context, ['https://one.test/', 'https://two.test/a?b=1']);
  await page.goto(popupUrl);

  await expect(page.locator('#copy-count')).toHaveText('2');
  await page.getByRole('button', { name: 'Copy 2 URLs' }).click();
  await expect(page.getByRole('status')).toHaveText('Copied 2 URLs');
  expect(await readClipboard(page)).toBe(
    'https://one.test/\nhttps://two.test/a?b=1',
  );
});

test('copies Markdown and remembers the format', async ({
  context,
  page,
  popupUrl,
}) => {
  await openSites(context, ['https://one.test/']);
  await page.goto(popupUrl);

  await page.getByLabel('Format').selectOption({ label: 'Markdown links' });
  await page.getByRole('button', { name: 'Copy 1 URL' }).click();
  expect(await readClipboard(page)).toBe('[one.test](https://one.test/)');

  await page.reload();
  await expect(page.getByLabel('Format')).toHaveValue('markdown');
});

test('copies with a custom template', async ({ context, page, popupUrl }) => {
  await openSites(context, ['https://one.test/a', 'https://two.test/b']);
  await page.goto(popupUrl);

  await page.getByLabel('Format').selectOption({ label: 'Custom template' });
  await page.getByRole('textbox', { name: 'Template' }).fill('* {host}: {url}');
  await expect(
    page.getByLabel('Preview of the copied text').getByRole('listitem'),
  ).toHaveText([
    '* one.test: https://one.test/a',
    '* two.test: https://two.test/b',
  ]);
  await page.getByRole('button', { name: 'Copy 2 URLs' }).click();
  expect(await readClipboard(page)).toBe(
    '* one.test: https://one.test/a\n* two.test: https://two.test/b',
  );
});

test('copies only the chosen tab group', async ({
  context,
  page,
  popupUrl,
}) => {
  await openSites(context, ['https://one.test/', 'https://two.test/']);
  await page.goto(popupUrl);
  await expect(page.getByLabel('Tab group')).toBeHidden();

  await page.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://two.test/*' });
    const groupId = await chrome.tabs.group({ tabIds: tab!.id! });
    await chrome.tabGroups.update(groupId, { title: 'Reading' });
  });
  await page.reload();

  await page.getByLabel('Tab group').selectOption({ label: 'Reading' });
  await expect(page.locator('#copy-label')).toHaveText('tab in this group');
  await page.getByRole('button', { name: 'Copy 1 URL' }).click();
  expect(await readClipboard(page)).toBe('https://two.test/');

  await page.getByLabel('Tab group').selectOption({ label: 'All tabs' });
  await expect(page.locator('#copy-count')).toHaveText('2');
});

test('removes tracking parameters and merges the duplicates', async ({
  context,
  page,
  popupUrl,
}) => {
  await openSites(context, [
    'https://one.test/?utm_source=mail&id=1',
    'https://one.test/?id=1&fbclid=abc',
  ]);
  await page.goto(popupUrl);
  await expect(page.locator('#copy-count')).toHaveText('2');

  await expect(page.locator('#copy-note')).toBeHidden();
  await page.getByRole('checkbox', { name: 'Remove tracking' }).check();
  await expect(page.locator('#copy-count')).toHaveText('1');
  await expect(page.locator('#copy-note')).toHaveText('1 duplicate skipped');
  await page.getByRole('button', { name: 'Copy 1 URL' }).click();
  expect(await readClipboard(page)).toBe('https://one.test/?id=1');
});

test('opens links pasted into the text box', async ({ page, popupUrl }) => {
  await page.goto(popupUrl);
  await page.getByRole('tab', { name: 'Open' }).click();

  await page
    .getByRole('textbox', { name: 'Text with links' })
    .fill('Read https://one.test/x and www.two.test, then https://one.test/x');
  await expect(page.locator('#open-count')).toHaveText('2');
  await expect(page.locator('#open-note')).toHaveText('1 duplicate skipped');

  await page.getByRole('button', { name: 'Open 2 tabs' }).click();
  await expect(page.getByRole('status')).toHaveText('Opened 2 tabs');
  // Extension-opened tabs skip Playwright routing, so ask the browser what
  // each tab was asked to load. A new tab can report an empty URL for a
  // moment, so poll until both are set.
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await chrome.tabs.query({})).map((tab) => tab.pendingUrl ?? tab.url),
      ),
    )
    .toEqual(
      expect.arrayContaining(['https://one.test/x', 'https://www.two.test/']),
    );
});

test('removes tracking from links before opening them', async ({
  page,
  popupUrl,
}) => {
  await page.goto(popupUrl);
  await page.getByRole('tab', { name: 'Open' }).click();
  await page
    .getByRole('textbox', { name: 'Text with links' })
    .fill('https://one.test/?id=1&utm_source=x https://one.test/?id=1');
  await expect(page.locator('#open-count')).toHaveText('2');

  await page.getByRole('checkbox', { name: 'Remove tracking' }).check();
  await expect(page.locator('#open-count')).toHaveText('1');
  await page.getByRole('button', { name: 'Open 1 tab' }).click();
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await chrome.tabs.query({})).map((tab) => tab.pendingUrl ?? tab.url),
      ),
    )
    .toContain('https://one.test/?id=1');
});

test('a quick switch to Open survives a slow start', async ({
  page,
  popupUrl,
}) => {
  // A busy browser answers the settings read late; the reader may already
  // have switched to Open and pasted by then (this failed CI on 2026-12-02).
  await page.addInitScript(() => {
    const get = chrome.storage.local.get.bind(chrome.storage.local);
    Object.assign(chrome.storage.local, {
      get: (keys: string[]) =>
        new Promise((resolve) => setTimeout(() => resolve(get(keys)), 1500)),
    });
  });
  await page.goto(popupUrl, { waitUntil: 'commit' });
  await page.getByRole('tab', { name: 'Open' }).click();
  const box = page.getByRole('textbox', { name: 'Text with links' });
  await box.fill('https://one.test/x');
  await page.waitForTimeout(2000);
  await expect(box).toBeVisible();
  await expect(box).toHaveValue('https://one.test/x');
});

test('long lists scroll inside the text box, not the popup', async ({
  page,
  popupUrl,
}) => {
  await page.goto(popupUrl);
  await page.getByRole('tab', { name: 'Open' }).click();
  const box = page.getByRole('textbox');
  const before = await box.boundingBox();
  const pageHeight = () =>
    page.evaluate(() => document.querySelector('main')!.offsetHeight);
  const mainBefore = await pageHeight();

  await box.fill(
    Array.from({ length: 100 }, (_, i) => `https://s${i}.test/`).join('\n'),
  );
  expect((await box.boundingBox())?.height).toBe(before?.height);
  expect(await pageHeight()).toBe(mainBefore);
  expect(
    await box.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    ),
  ).toBe(true);
});

test('opens links in a new window', async ({ page, popupUrl }) => {
  await page.goto(popupUrl);
  await page.getByRole('tab', { name: 'Open' }).click();
  await page.getByLabel('In a new window').check();
  await page
    .getByRole('textbox', { name: 'Text with links' })
    .fill('https://one.test/ https://two.test/');
  await page.getByRole('button', { name: 'Open 2 tabs' }).click();
  await expect(page.getByRole('status')).toHaveText('Opened 2 tabs');

  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await chrome.windows.getAll({ populate: true })).map((window) =>
          window.tabs?.map((tab) => tab.pendingUrl ?? tab.url),
        ),
      ),
    )
    .toContainEqual(['https://one.test/', 'https://two.test/']);
});

test('says when the links could not be opened and keeps the text', async ({
  page,
  popupUrl,
}) => {
  await page.goto(popupUrl);
  await page.evaluate(() => {
    chrome.windows.create = () => Promise.reject(new Error('refused'));
  });
  await page.getByRole('tab', { name: 'Open' }).click();
  await page.getByLabel('In a new window').check();
  const box = page.getByRole('textbox', { name: 'Text with links' });
  await box.fill('https://one.test/');
  await page.getByRole('button', { name: 'Open 1 tab' }).click();
  await expect(page.getByRole('status')).toHaveText(
    'Could not open the links. Try again.',
  );
  await expect(box).toHaveValue('https://one.test/');
});

test('trying again after a failure skips the links already open', async ({
  page,
  popupUrl,
}) => {
  await page.goto(popupUrl);
  await page.evaluate(() => {
    const create = chrome.tabs.create.bind(chrome.tabs);
    let calls = 0;
    chrome.tabs.create = ((options: Parameters<typeof create>[0]) =>
      ++calls === 2
        ? Promise.reject(new Error('refused'))
        : create(options)) as typeof chrome.tabs.create;
  });
  await page.getByRole('tab', { name: 'Open' }).click();
  const box = page.getByRole('textbox', { name: 'Text with links' });
  await box.fill(
    'See https://one.test/, https://two.test/ https://three.test/',
  );
  await page.getByRole('button', { name: 'Open 3 tabs' }).click();
  await expect(page.getByRole('status')).toHaveText(
    'Could not open the links. Try again.',
  );
  await expect(box).toHaveValue('https://two.test/\nhttps://three.test/');

  await page.getByRole('button', { name: 'Open 2 tabs' }).click();
  await expect(page.getByRole('status')).toHaveText('Opened 2 tabs');
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await chrome.tabs.query({}))
          .map((tab) => tab.pendingUrl || tab.url)
          .filter((url) => url?.startsWith('https:')),
      ),
    )
    .toEqual(['https://one.test/', 'https://two.test/', 'https://three.test/']);
});

// The test browser cannot allow an extension in private windows, so the
// window the popup belongs to is stubbed.
test('a new window for links from a private window is private too', async ({
  page,
  popupUrl,
}) => {
  await page.goto(popupUrl);
  await page.evaluate(() => {
    const getCurrent = chrome.windows.getCurrent.bind(chrome.windows);
    chrome.windows.getCurrent = (async () => ({
      ...(await getCurrent()),
      incognito: true,
    })) as typeof chrome.windows.getCurrent;
    chrome.windows.create = ((options: object) => {
      document.title = JSON.stringify(options);
      return Promise.resolve();
    }) as unknown as typeof chrome.windows.create;
  });
  await page.getByRole('tab', { name: 'Open' }).click();
  await page.getByLabel('In a new window').check();
  await page
    .getByRole('textbox', { name: 'Text with links' })
    .fill('https://one.test/');
  await page.getByRole('button', { name: 'Open 1 tab' }).click();
  await expect(page).toHaveTitle(
    JSON.stringify({ url: ['https://one.test/'], incognito: true }),
  );
});

test('asks before opening more than 20 tabs', async ({ page, popupUrl }) => {
  await page.goto(popupUrl);
  await page.getByRole('tab', { name: 'Open' }).click();
  const many = Array.from({ length: 21 }, (_, i) => `https://s${i}.test/`);
  await page.getByRole('textbox').fill(many.join('\n'));

  await page.getByRole('button', { name: 'Open 21 tabs' }).click();
  await expect(
    page.getByRole('button', { name: 'Yes, open all 21 tabs' }),
  ).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Click again');
});

test('a double-click opens the links once and never confirms', async ({
  page,
  popupUrl,
}) => {
  await page.goto(popupUrl);
  await page.getByRole('tab', { name: 'Open' }).click();
  const tabCount = () =>
    page.evaluate(async () => (await chrome.tabs.query({})).length);
  const sites = (count: number) =>
    Array.from({ length: count }, (_, i) => `https://s${i}.test/`).join('\n');
  const before = await tabCount();

  await page.getByRole('textbox').fill(sites(21));
  await page.getByRole('button', { name: 'Open 21 tabs' }).dblclick();
  await expect(
    page.getByRole('button', { name: 'Yes, open all 21 tabs' }),
  ).toBeVisible();
  expect(await tabCount()).toBe(before);

  await page.getByRole('textbox').fill(sites(5));
  await page.getByRole('button', { name: 'Open 5 tabs' }).dblclick();
  await expect(page.getByRole('status')).toHaveText('Opened 5 tabs');
  expect(await tabCount()).toBe(before + 5);
});

test('pasting in Copy mode switches to Open mode', async ({
  page,
  popupUrl,
}) => {
  await page.goto(popupUrl);
  await page.evaluate(() => navigator.clipboard.writeText('https://one.test/'));
  await page.keyboard.press('ControlOrMeta+V');

  await expect(page.getByRole('tab', { name: 'Open' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.locator('#open-count')).toHaveText('1');
});

test('has no detectable accessibility issues', async ({ page, popupUrl }) => {
  await page.goto(popupUrl);
  await page.getByRole('combobox', { name: 'Format' }).selectOption('custom');
  for (const scheme of ['light', 'dark'] as const) {
    // Reduced motion skips the color transitions axe would otherwise sample.
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    for (const mode of ['Copy', 'Open']) {
      await page.getByRole('tab', { name: mode }).click();
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations, `${mode} mode, ${scheme}`).toEqual([]);
    }
  }
});
