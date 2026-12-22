import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import type { Browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
  buildClipboard,
  groupLabel,
  loadSettings,
  queryTabs,
  saveSettings,
  type Settings,
} from './copy';

const tab = (url: string, extra: Partial<Browser.tabs.Tab> = {}) =>
  ({ url, title: url, ...extra }) as Browser.tabs.Tab;

// tabs.query's callback overload confuses spyOn's inferred type.
const mockQuery = () =>
  vi.spyOn(fakeBrowser.tabs, 'query') as unknown as MockInstance<
    (info: Browser.tabs.QueryInfo) => Promise<Browser.tabs.Tab[]>
  >;

beforeEach(() => {
  fakeBrowser.reset();
  vi.restoreAllMocks();
});

describe('settings', () => {
  it('starts from defaults', async () => {
    expect(await loadSettings()).toMatchObject({
      mode: 'copy',
      format: 'plain',
      allWindows: false,
      clean: false,
      newWindow: false,
      openClean: false,
    });
  });

  it('merges partial saves', async () => {
    await saveSettings({ format: 'csv' });
    await saveSettings({ clean: true });
    expect(await loadSettings()).toMatchObject({ format: 'csv', clean: true });
  });

  it('keeps every change when saves overlap', async () => {
    await Promise.all([
      saveSettings({ clean: true }),
      saveSettings({ allWindows: true }),
      saveSettings({ newWindow: true }),
    ]);
    expect(await loadSettings()).toMatchObject({
      clean: true,
      allWindows: true,
      newWindow: true,
    });
  });

  it('still saves after a failed save', async () => {
    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(
      new Error('disk full'),
    );
    await expect(saveSettings({ clean: true })).rejects.toThrow('disk full');
    await saveSettings({ newWindow: true });
    expect((await loadSettings()).newWindow).toBe(true);
  });

  it('falls back when a stored format is no longer known', async () => {
    await fakeBrowser.storage.local.set({ settings: { format: 'xml' } });
    expect((await loadSettings()).format).toBe('plain');
  });
});

describe('queryTabs', () => {
  it('queries normal windows when all windows is on', async () => {
    const query = mockQuery().mockResolvedValue([tab('https://a.com/')]);
    expect((await queryTabs(true)).scope).toBe('all');
    expect(query).toHaveBeenCalledWith({ windowType: 'normal' });
  });

  it('uses selected tabs when more than one is highlighted', async () => {
    const selected = [tab('https://a.com/'), tab('https://b.com/')];
    mockQuery().mockResolvedValue(selected);
    expect(await queryTabs(false)).toEqual({
      tabs: selected,
      scope: 'selected',
    });
  });

  it('uses only the chosen group, even with all windows on', async () => {
    const query = mockQuery().mockResolvedValue([tab('https://a.com/')]);
    expect((await queryTabs(true, 7)).scope).toBe('group');
    expect(query).toHaveBeenCalledExactlyOnceWith({ groupId: 7 });
  });

  it('uses the whole window when only the active tab is highlighted', async () => {
    const query = mockQuery()
      .mockResolvedValueOnce([tab('https://a.com/')])
      .mockResolvedValueOnce([tab('https://a.com/'), tab('https://b.com/')]);
    const result = await queryTabs(false);
    expect(result.scope).toBe('window');
    expect(result.tabs).toHaveLength(2);
    expect(query).toHaveBeenLastCalledWith({ currentWindow: true });
  });
});

describe('groupLabel', () => {
  const group = (title?: string) =>
    ({ id: 1, title, color: 'blue' }) as Browser.tabGroups.TabGroup;

  it('uses the title, or the color for an unnamed group', () => {
    expect(groupLabel(group('Work'))).toBe('Work');
    expect(groupLabel(group(''))).toBe('Unnamed blue group');
  });
});

describe('buildClipboard', () => {
  const settings = (changes: Partial<Settings>) =>
    ({ format: 'plain', template: '', clean: false, ...changes }) as Settings;
  const tabs = [
    tab('https://a.com/?utm_source=x'),
    tab('https://a.com/'),
    tab('chrome://newtab/'),
  ];

  it('counts copyable links and leaves html empty for text formats', () => {
    expect(buildClipboard(tabs, settings({}))).toEqual({
      text: 'https://a.com/?utm_source=x\nhttps://a.com/',
      html: undefined,
      count: 2,
    });
  });

  it('removes tracking before counting', () => {
    expect(buildClipboard(tabs, settings({ clean: true })).count).toBe(1);
  });

  it('adds rich HTML for the HTML format', () => {
    const content = buildClipboard(tabs, settings({ format: 'html' }));
    expect(content.html).toBe(content.text);
    expect(content.html).toContain('<a href="https://a.com/">');
  });
});
