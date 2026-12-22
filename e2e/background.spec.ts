import type { BrowserContext, Page, Worker } from '@playwright/test';
import type { browser, Browser } from 'wxt/browser';
import { expect, openSites, test } from './fixtures';

// The extension API global inside the service worker.
declare const chrome: typeof browser;

async function startWorker(
  context: BrowserContext,
  page: Page,
  popupUrl: string,
) {
  await page.goto(popupUrl);
  return (
    context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  );
}

// Playwright cannot press extension shortcuts or click context menus, so these
// fire the events the browser would send.
type Dispatcher = { dispatch: (...args: unknown[]) => void };

const pressShortcut = (worker: Worker, command: string) =>
  worker.evaluate((name) => {
    (chrome.commands.onCommand as unknown as Dispatcher).dispatch(name);
  }, command);

const clickMenu = (
  worker: Worker,
  info: Partial<Browser.contextMenus.OnClickData>,
) =>
  worker.evaluate((data) => {
    (chrome.contextMenus.onClicked as unknown as Dispatcher).dispatch(data);
  }, info);

const expectBadge = (worker: Worker, text: string) =>
  expect
    .poll(() => worker.evaluate(() => chrome.action.getBadgeText({})), {
      intervals: [50],
    })
    .toBe(text);

const tabUrls = (worker: Worker) =>
  worker.evaluate(async () =>
    (await chrome.tabs.query({})).map((tab) => tab.pendingUrl ?? tab.url),
  );

const readClipboard = (page: Page) =>
  page.evaluate(() => navigator.clipboard.readText());

test('the shortcut copies tabs and closes the offscreen document', async ({
  context,
  page,
  popupUrl,
}) => {
  await openSites(context, ['https://one.test/', 'https://two.test/']);
  const worker = await startWorker(context, page, popupUrl);

  await pressShortcut(worker, 'copy-tabs');
  await expectBadge(worker, '2');
  expect(await readClipboard(page)).toBe(
    'https://one.test/\nhttps://two.test/',
  );
  expect(await worker.evaluate(() => chrome.offscreen.hasDocument())).toBe(
    false,
  );
  await expectBadge(worker, '');
});

test('overlapping copies both finish, the last one wins', async ({
  context,
  page,
  popupUrl,
}) => {
  await openSites(context, ['https://one.test/']);
  const worker = await startWorker(context, page, popupUrl);

  await worker.evaluate(() => {
    const menu = chrome.contextMenus.onClicked as unknown as Dispatcher;
    menu.dispatch({ menuItemId: 'copy-as:plain' });
    menu.dispatch({ menuItemId: 'copy-as:markdown' });
  });
  await expect
    .poll(() => readClipboard(page))
    .toBe('[one.test](https://one.test/)');
  await expectBadge(worker, '1');
});

test('the selection menu opens the links in the selection', async ({
  context,
  page,
  popupUrl,
}) => {
  const worker = await startWorker(context, page, popupUrl);

  await clickMenu(worker, {
    menuItemId: 'open-selection',
    selectionText: 'See https://one.test/x and www.two.test.',
  });
  await expectBadge(worker, '2');
  await expect
    .poll(() => tabUrls(worker))
    .toEqual(
      expect.arrayContaining(['https://one.test/x', 'https://www.two.test/']),
    );
});

test('the selection menu opens nothing above 20 links', async ({
  context,
  page,
  popupUrl,
}) => {
  const worker = await startWorker(context, page, popupUrl);
  const before = (await tabUrls(worker)).length;

  await clickMenu(worker, {
    menuItemId: 'open-selection',
    selectionText: Array.from(
      { length: 21 },
      (_, i) => `https://s${i}.test/`,
    ).join(' '),
  });
  await expectBadge(worker, '20+');
  expect(await tabUrls(worker)).toHaveLength(before);
});

test('the selection menu follows the Remove tracking setting', async ({
  context,
  page,
  popupUrl,
}) => {
  const worker = await startWorker(context, page, popupUrl);
  // The popup saves its mode on start, which would overwrite an earlier change.
  await expect
    .poll(() => worker.evaluate(() => chrome.storage.local.get('settings')))
    .toHaveProperty('settings.mode');
  await worker.evaluate(() =>
    chrome.storage.local.set({ settings: { openClean: true } }),
  );

  await clickMenu(worker, {
    menuItemId: 'open-selection',
    selectionText: 'https://one.test/?id=1&utm_source=x',
  });
  await expect.poll(() => tabUrls(worker)).toContain('https://one.test/?id=1');
});

test('registers the context menu items', async ({
  context,
  page,
  popupUrl,
}) => {
  const worker = await startWorker(context, page, popupUrl);
  // update() rejects for unknown IDs, so it doubles as an existence check.
  const missing = await worker.evaluate(async () => {
    const ids = [
      'copy-tabs',
      'copy-as',
      'copy-as:plain',
      'copy-as:custom',
      'open-clipboard',
      'open-selection',
    ];
    const results = await Promise.allSettled(
      ids.map((id) => chrome.contextMenus.update(id, {})),
    );
    return ids.filter((_, i) => results[i]?.status === 'rejected');
  });
  expect(missing).toEqual([]);
});
