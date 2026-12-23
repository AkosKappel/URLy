export interface TabLike {
  url?: string;
  title?: string;
}

export interface Link {
  url: string;
  title: string;
}

export const FORMATS = {
  plain: 'Plain URLs',
  markdown: 'Markdown links',
  titled: 'Title and URL',
  html: 'HTML links',
  csv: 'CSV',
  json: 'JSON',
  custom: 'Custom template',
} as const;

export type CopyFormat = keyof typeof FORMATS;

export const DEFAULT_TEMPLATE = '{title}\\t{url}';

// Opening dozens of tabs at once is rarely intended; ask first.
export const CONFIRM_ABOVE = 20;

export function isCopyFormat(value: unknown): value is CopyFormat {
  return typeof value === 'string' && Object.hasOwn(FORMATS, value);
}

const COPYABLE_PROTOCOLS = new Set(['http:', 'https:', 'file:']);

export function isCopyable(url: string | undefined): url is string {
  if (!url) return false;
  try {
    return COPYABLE_PROTOCOLS.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

// Click and campaign identifiers that ad and email platforms append to links.
const TRACKING_PARAM =
  /^(utm_\w+|fbclid|gclid|dclid|gbraid|wbraid|gad_source|gad_campaignid|srsltid|_gl|msclkid|yclid|twclid|ttclid|li_fat_id|igshid|igsh|mc_cid|mc_eid|_hsenc|_hsmi|mkt_tok|vero_id|oly_enc_id|oly_anon_id)$/i;

function paramName(part: string): string {
  const [raw = ''] = part.split('=');
  const name = raw.replace(/\+/g, ' ');
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

// Works on the raw query, not URLSearchParams, which would re-encode the
// parameters it keeps (`?flag&q=a%20b` would become `?flag=&q=a+b`).
export function removeTracking(url: string): string {
  const parsed = new URL(url);
  const parts = parsed.search.slice(1).split('&');
  const kept = parts.filter((part) => !TRACKING_PARAM.test(paramName(part)));
  if (kept.length === parts.length) return url;
  parsed.search = kept.filter(Boolean).join('&');
  return parsed.href;
}

export function copyableLinks(tabs: TabLike[], { clean = false } = {}): Link[] {
  const seen = new Set<string>();
  const links: Link[] = [];
  for (const tab of tabs) {
    if (!isCopyable(tab.url)) continue;
    const url = clean ? removeTracking(tab.url) : tab.url;
    if (seen.has(url)) continue;
    seen.add(url);
    links.push({ url, title: tab.title?.trim() || url });
  }
  return links;
}

function markdownLink({ url, title }: Link): string {
  const text = title.replace(/[\\[\]]/g, '\\$&');
  const href = url.replace(/\(/g, '%28').replace(/\)/g, '%29');
  return `[${text}](${href})`;
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const csvField = (text: string) =>
  /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;

// Spreadsheets run a cell that starts like this as a formula, and a page picks its own title. A
// leading quote makes them read it as text.
const spreadsheetSafe = (title: string) =>
  /^[=+\-@]/.test(title) ? `'${title}` : title;

// Tabs in a template mean columns, so a title at the start of a cell must be safe there too.
function startsCell(template: string, offset: number): boolean {
  return (
    /\\t|\t/.test(template) &&
    /(?:^|\\[tn]|\t)$/.test(template.slice(0, offset))
  );
}

function fillTemplate(template: string, link: Link, index: number): string {
  const url = new URL(link.url);
  const values: Record<string, string> = {
    '{title}': link.title,
    '{url}': link.url,
    '{host}': url.host,
    '{domain}': url.hostname.replace(/^www\./, ''),
    '{path}': url.pathname,
    '{index}': String(index + 1),
    '\\t': '\t',
    '\\n': '\n',
  };
  return template.replace(
    /\{(?:title|url|host|domain|path|index)\}|\\[tn]/g,
    (key, offset: number) =>
      key === '{title}' && startsCell(template, offset)
        ? spreadsheetSafe(link.title)
        : (values[key] ?? key),
  );
}

// One string per link, so the popup can number them in its preview.
export function formatEntries(
  links: Link[],
  format: CopyFormat,
  template = DEFAULT_TEMPLATE,
): string[] {
  switch (format) {
    case 'plain':
      return links.map((link) => link.url);
    case 'markdown':
      return links.map(markdownLink);
    case 'titled':
      return links.map(({ title, url }) => `${title}\n${url}`);
    case 'html':
      return links.map(
        ({ title, url }) =>
          `<li><a href="${escapeHtml(url)}">${escapeHtml(title)}</a></li>`,
      );
    case 'csv':
      return links.map(
        ({ title, url }) =>
          `${csvField(spreadsheetSafe(title))},${csvField(url)}`,
      );
    case 'json':
      return links.map((link) => JSON.stringify(link));
    case 'custom':
      return links.map((link, index) => fillTemplate(template, link, index));
  }
}

export function formatLinks(
  links: Link[],
  format: CopyFormat,
  template = DEFAULT_TEMPLATE,
): string {
  if (links.length === 0) return '';
  const entries = formatEntries(links, format, template);
  const indented = entries.map((entry) => `  ${entry}`);
  switch (format) {
    case 'titled':
      return entries.join('\n\n');
    case 'html':
      return ['<ul>', ...indented, '</ul>'].join('\n');
    case 'csv':
      return ['title,url', ...entries].join('\n');
    case 'json':
      return `[\n${indented.join(',\n')}\n]`;
    default:
      return entries.join('\n');
  }
}

// A comma, pipe or Markdown "](" directly before another link ends the current
// one. A link inside a path (web.archive.org/web/https://...) stays whole.
// Escaped brackets and quotes from HTML source, and typographic quotes
// and East Asian punctuation, which often follow a link without a
// space, end it too.
// Browsers percent-encode those in the addresses they copy.
const URL_CANDIDATE =
  /\b(?:https?:\/\/|www\.)(?:(?!(?:[,|]|\]\()(?:https?:\/\/|www\.)|&(?:lt|gt|quot);)[^\s<>"'`“”„«»‹›「」『』【】《》、。，])+/gi;
const TRAILING_PUNCTUATION = '.,;:!?*_~|…‘’！？；：';
const CLOSERS: Record<string, string> = {
  ')': '(',
  ']': '[',
  '}': '{',
  '）': '（',
};

// Copied HTML source escapes these two characters inside links.
const decodeEntities = (text: string) =>
  text.replace(/&(amp|#38|#39);/g, (_, name) => (name === '#39' ? "'" : '&'));

// Strips sentence punctuation and closing brackets that are not part of the
// URL itself, so "(see https://a.com/x_(y))." keeps the balanced "(y)".
// Counts brackets once up front to stay linear on long runs of them.
function trimCandidate(candidate: string): string {
  const counts: Record<string, number> = {};
  for (const char of candidate) counts[char] = (counts[char] ?? 0) + 1;
  let end = candidate.length;
  for (; end > 0; end--) {
    const last = candidate.charAt(end - 1);
    if (TRAILING_PUNCTUATION.includes(last)) continue;
    const opener = CLOSERS[last];
    const closers = counts[last] ?? 0;
    if (!opener || (counts[opener] ?? 0) >= closers) break;
    counts[last] = closers - 1;
  }
  return candidate.slice(0, end);
}

// Every link in the text, in order, including repeats.
export function findUrls(text: string, { clean = false } = {}): string[] {
  const urls: string[] = [];
  for (const { 0: match, index } of text.matchAll(URL_CANDIDATE)) {
    // The label of a Markdown link; its target is the next match.
    if (text.startsWith('](', index + match.length)) continue;
    const candidate = trimCandidate(decodeEntities(match));
    const withScheme = /^www\./i.test(candidate)
      ? `https://${candidate}`
      : candidate;
    try {
      const url = new URL(withScheme);
      if (url.hostname.includes('.') || url.hostname === 'localhost')
        urls.push(clean ? removeTracking(url.href) : url.href);
    } catch {
      // Not a parseable URL; skip it.
    }
  }
  return urls;
}

export function extractUrls(text: string, options?: { clean?: boolean }) {
  return [...new Set(findUrls(text, options))];
}
