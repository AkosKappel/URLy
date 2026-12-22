import { browser, type Browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import {
  buildClipboard,
  loadSettings,
  queryTabs,
  readClipboard,
  writeClipboard,
  type ClipboardContent,
} from '@/lib/copy';
import {
  CONFIRM_ABOVE,
  extractUrls,
  FORMATS,
  isCopyFormat,
  type CopyFormat,
} from '@/lib/urls';

const COPY_AS_PREFIX = 'copy-as:';

const OFFSCREEN_URL = '/offscreen.html';

let creatingOffscreen: Promise<void> | undefined;

// Real failures reach the callers, which show the error badge. Concurrent
// calls share one creation, since a second document is refused.
async function createOffscreen() {
  if (await browser.offscreen.hasDocument()) return;
  creatingOffscreen ??= browser.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: [browser.offscreen.Reason.CLIPBOARD],
      justification:
        'Copy tab URLs and read links from the clipboard for shortcuts and menus',
    })
    .finally(() => (creatingOffscreen = undefined));
  await creatingOffscreen;
}

// Firefox background pages have a DOM and can use the clipboard directly.
async function writeFromBackground(content: ClipboardContent) {
  if (import.meta.env.FIREFOX) return writeClipboard(content);
  await createOffscreen();
  return browser.runtime.sendMessage<unknown, boolean>({
    type: 'urly:write-clipboard',
    ...content,
  });
}

async function readFromBackground() {
  if (import.meta.env.FIREFOX) return readClipboard();
  await createOffscreen();
  return browser.runtime.sendMessage<unknown, string>({
    type: 'urly:read-clipboard',
  });
}

// Optional, so installing URLy shows no clipboard warning. Must be called
// synchronously in the click or shortcut handler: Firefox only allows
// permission prompts during a user action.
const requestClipboardRead = () =>
  browser.permissions.request({ permissions: ['clipboardRead'] });

async function flashBadge(text: string, color: string) {
  await browser.action.setBadgeBackgroundColor({ color });
  await browser.action.setBadgeText({ text });
  setTimeout(() => void browser.action.setBadgeText({ text: '' }), 1500);
}

async function copyTabs(format?: CopyFormat) {
  try {
    const saved = await loadSettings();
    const settings = format ? { ...saved, format } : saved;
    const { tabs } = await queryTabs(settings.allWindows);
    const content = buildClipboard(tabs, settings);
    if (content.count === 0) return flashBadge('0', '#5a6573');
    const ok = await writeFromBackground(content);
    await flashBadge(
      ok ? String(content.count) : '!',
      ok ? '#1f7a4d' : '#b42318',
    );
  } catch {
    await flashBadge('!', '#b42318');
  }
}

async function openLinks(urls: string[], tab?: Browser.tabs.Tab) {
  // Next to the page the links came from, in order.
  for (const [offset, url] of urls.entries())
    await browser.tabs.create({
      url,
      active: false,
      windowId: tab?.windowId,
      index: tab ? tab.index + 1 + offset : undefined,
    });
}

async function openClipboard(
  granted: Promise<boolean>,
  tab?: Browser.tabs.Tab,
) {
  try {
    if (!(await granted)) return flashBadge('!', '#b42318');
    await openFound(await readFromBackground(), tab);
  } catch {
    await flashBadge('!', '#b42318');
  }
}

// Shortcuts and menus have nowhere to confirm, so large lists go through the
// popup, which asks first.
async function openFound(text: string, tab?: Browser.tabs.Tab) {
  const { openClean } = await loadSettings();
  const urls = extractUrls(text, { clean: openClean });
  if (urls.length === 0) return flashBadge('0', '#5a6573');
  if (urls.length > CONFIRM_ABOVE) return flashBadge('20+', '#b54708');
  await openLinks(urls, tab);
  await flashBadge(String(urls.length), '#1f7a4d');
}

export default defineBackground(() => {
  browser.runtime.onInstalled.addListener(() => {
    browser.contextMenus.create({
      id: 'copy-tabs',
      title: 'Copy tab URLs',
      contexts: ['action'],
    });
    browser.contextMenus.create({
      id: 'copy-as',
      title: 'Copy tab URLs as',
      contexts: ['action'],
    });
    for (const [format, label] of Object.entries(FORMATS))
      browser.contextMenus.create({
        id: `${COPY_AS_PREFIX}${format}`,
        parentId: 'copy-as',
        title: label,
        contexts: ['action'],
      });
    browser.contextMenus.create({
      id: 'open-clipboard',
      title: 'Open links from clipboard',
      contexts: ['action'],
    });
    browser.contextMenus.create({
      id: 'open-selection',
      title: 'Open links in selection',
      contexts: ['selection'],
    });
  });

  browser.contextMenus.onClicked.addListener((info, tab) => {
    const id = String(info.menuItemId);
    if (id === 'copy-tabs') void copyTabs();
    const format = id.slice(COPY_AS_PREFIX.length);
    if (id.startsWith(COPY_AS_PREFIX) && isCopyFormat(format))
      void copyTabs(format);
    if (id === 'open-clipboard')
      void openClipboard(requestClipboardRead(), tab);
    if (id === 'open-selection')
      void openFound(info.selectionText ?? '', tab).catch(() =>
        flashBadge('!', '#b42318'),
      );
  });

  browser.commands.onCommand.addListener((command, tab) => {
    if (command === 'copy-tabs') void copyTabs();
    if (command === 'open-clipboard')
      void openClipboard(requestClipboardRead(), tab);
  });
});
