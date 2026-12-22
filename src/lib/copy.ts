import { browser, type Browser } from 'wxt/browser';
import { storage } from 'wxt/utils/storage';
import {
  copyableLinks,
  DEFAULT_TEMPLATE,
  formatLinks,
  isCopyFormat,
  type CopyFormat,
} from './urls';

export interface Settings {
  mode: 'copy' | 'open';
  allWindows: boolean;
  format: CopyFormat;
  template: string;
  clean: boolean;
  newWindow: boolean;
  openClean: boolean;
}

const DEFAULTS: Settings = {
  mode: 'copy',
  allWindows: false,
  format: 'plain',
  template: DEFAULT_TEMPLATE,
  clean: false,
  newWindow: false,
  openClean: false,
};

const settingsItem = storage.defineItem<Partial<Settings>>('local:settings', {
  fallback: {},
});

export async function loadSettings(): Promise<Settings> {
  const saved = await settingsItem.getValue();
  const settings = { ...DEFAULTS, ...saved };
  if (!isCopyFormat(settings.format)) settings.format = DEFAULTS.format;
  return settings;
}

let lastSave: Promise<void> = Promise.resolve();

// One save at a time: overlapping ones would read the same old settings and
// overwrite each other's changes.
export function saveSettings(changes: Partial<Settings>): Promise<void> {
  const save = lastSave.then(async () =>
    settingsItem.setValue({ ...(await settingsItem.getValue()), ...changes }),
  );
  // A failed save must not block the ones after it.
  lastSave = save.catch(() => {});
  return save;
}

export type Scope = 'window' | 'selected' | 'all' | 'group';

export const queryGroups = (allWindows: boolean) =>
  browser.tabGroups.query(
    allWindows ? {} : { windowId: browser.windows.WINDOW_ID_CURRENT },
  );

export const groupLabel = (group: Browser.tabGroups.TabGroup) =>
  group.title || `Unnamed ${group.color} group`;

// A chosen group wins. Otherwise highlighted tabs win when more than one is
// selected (Ctrl/Shift-click), matching how the browser treats multi-tab
// actions.
export async function queryTabs(
  allWindows: boolean,
  groupId?: number,
): Promise<{ tabs: Browser.tabs.Tab[]; scope: Scope }> {
  if (groupId !== undefined)
    return { tabs: await browser.tabs.query({ groupId }), scope: 'group' };
  if (allWindows)
    return {
      tabs: await browser.tabs.query({ windowType: 'normal' }),
      scope: 'all',
    };
  const highlighted = await browser.tabs.query({
    currentWindow: true,
    highlighted: true,
  });
  if (highlighted.length > 1) return { tabs: highlighted, scope: 'selected' };
  return {
    tabs: await browser.tabs.query({ currentWindow: true }),
    scope: 'window',
  };
}

export interface ClipboardContent {
  text: string;
  html?: string;
  count: number;
}

export function buildClipboard(
  tabs: Browser.tabs.Tab[],
  settings: Settings,
): ClipboardContent {
  const links = copyableLinks(tabs, { clean: settings.clean });
  const text = formatLinks(links, settings.format, settings.template);
  return {
    text,
    // Rich editors (Docs, Notion, mail) paste the HTML format as real links.
    html: settings.format === 'html' ? text : undefined,
    count: links.length,
  };
}

// Uses a copy event rather than navigator.clipboard because it also works in
// unfocused documents (Chrome's offscreen document, Firefox's background page)
// and can set plain text and HTML in one go.
export function writeClipboard({
  text,
  html,
}: Omit<ClipboardContent, 'count'>) {
  const onCopy = (event: ClipboardEvent) => {
    event.preventDefault();
    event.clipboardData?.setData('text/plain', text);
    if (html) event.clipboardData?.setData('text/html', html);
  };
  document.addEventListener('copy', onCopy, { once: true });
  try {
    return document.execCommand('copy');
  } finally {
    document.removeEventListener('copy', onCopy);
  }
}

// The read counterpart of writeClipboard, for the same unfocused documents.
// execCommand('paste') needs the clipboardRead permission and an editable
// target to paste into.
export function readClipboard(): string {
  const field = document.createElement('textarea');
  document.body.append(field);
  field.focus();
  try {
    document.execCommand('paste');
    return field.value;
  } finally {
    field.remove();
  }
}
