/**
 * check_links: crawls a site's internal links from one start page and reports
 * broken links and the redirect map. Pure link extraction is exported for tests.
 */

import { attrs } from './page-tools.mjs';

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const BAD_URL = 'url must be an http(s) URL or a domain, e.g. https://example.com';

export const LINKS_TOOL = {
  name: 'check_links',
  title: 'Which internal links are broken or redirect?',
  description:
    'Crawls a site from one start page by following its internal links (same host, www ignored), the way a search ' +
    'crawler discovers pages, and reports every internal link that is broken (4xx, 5xx, unreachable) or redirects, with ' +
    'the pages that link to it. The redirects form a redirect map: each old URL, its status (301, 302, 307, 308) and ' +
    'where it points, so internal links can be updated to the final URL and redirect chains spotted. Runs locally with ' +
    'no account. Every URL is fetched once, without following redirects; a redirect target on the same host is queued ' +
    'and checked too. max_pages caps the URLs fetched (default 30, at most 100), 5 at a time, each with a 15-second ' +
    'timeout; links found but not fetched are counted in unchecked. Set external: true to also check up to 20 links to ' +
    'other sites. It reads the HTML the server sends, so links added later by JavaScript are not found, and it does not ' +
    'read robots.txt or judge indexing. Use it after a migration, a redesign or URL changes, or when Search Console ' +
    'reports 404s. URLs listed in the XML sitemap are checked by check_sitemap; whether one URL can be indexed is ' +
    'check_indexability.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The page to start from, e.g. https://example.com/. A bare domain starts at the home page.' },
      max_pages: {
        type: 'integer',
        minimum: 1,
        maximum: 100,
        default: 30,
        description: 'Most URLs to fetch on the site, the start page included (1-100, default 30).',
      },
      external: {
        type: 'boolean',
        default: false,
        description: 'Also check up to 20 links to other sites found on the crawled pages (default false).',
      },
    },
    required: ['url'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      start_url: { type: 'string' },
      host: { type: 'string', description: 'The host crawled.' },
      pages_crawled: { type: 'integer', description: 'HTML pages fetched and read for links.' },
      urls_checked: { type: 'integer', description: 'Internal URLs fetched (pages, redirects and errors).' },
      unchecked: { type: 'integer', description: 'Internal URLs found but not fetched because of max_pages.' },
      broken: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            url: { type: 'string' },
            status: { type: 'integer', description: '0 = could not fetch.' },
            linked_from: { type: 'array', items: { type: 'string' }, description: 'Up to 5 pages that link here.' },
            external: { type: 'boolean' },
          },
          required: ['url', 'status', 'linked_from', 'external'],
        },
      },
      redirects: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            url: { type: 'string' },
            status: { type: 'integer' },
            to: { type: 'string', description: 'The Location it points to, resolved.' },
            linked_from: { type: 'array', items: { type: 'string' } },
          },
          required: ['url', 'status', 'to', 'linked_from'],
        },
        description: 'The redirect map of internal links.',
      },
      external_checked: { type: 'integer' },
      problems: { type: 'array', items: { type: 'string' } },
    },
    required: ['start_url', 'host', 'pages_crawled', 'urls_checked', 'unchecked', 'broken', 'redirects', 'external_checked', 'problems'],
  },
  annotations: { title: 'Which internal links are broken or redirect?', ...READ_ONLY },
};

const bareHost = h => h.replace(/^www\./, '').toLowerCase();

/** Every http(s) link on a page, resolved against the page (and a base href), without the #fragment. */
export function pageLinks(html, pageUrl) {
  const clean = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, '');
  let base = pageUrl;
  const b = clean.match(/<base(?=[\s>])([^>]*)>/i);
  if (b) {
    try {
      const h = attrs(b[1]).href;
      if (h) base = new URL(h.trim(), pageUrl).href;
    } catch {}
  }
  const out = new Set();
  const re = /<a(?=[\s>])([^>]*)>/gi;
  let m;
  while ((m = re.exec(clean))) {
    const href = (attrs(m[1]).href || '').trim();
    if (!href || /^(#|javascript:|mailto:|tel:|data:)/i.test(href)) continue;
    let u;
    try {
      u = new URL(href, base);
    } catch {
      continue;
    }
    if (!['http:', 'https:'].includes(u.protocol)) continue;
    u.hash = '';
    out.add(u.href);
  }
  return [...out];
}

export function makeLinkTools({ get, readCapped, normalizeUrl, discard }) {
  async function fetchOnce(url) {
    try {
      const res = await get(url, 'manual');
      return { res, status: res.status };
    } catch {
      return { res: null, status: 0 };
    }
  }

  async function checkLinks(args) {
    const start = normalizeUrl(args?.url);
    if (!start) return { error: BAD_URL };
    const maxPages = Math.max(1, Math.min(100, Number.isInteger(args.max_pages) ? args.max_pages : 30));
    start.hash = '';
    const host = bareHost(start.hostname);
    const isInternal = u => bareHost(u.hostname) === host;

    const linkedFrom = new Map(); // url -> Set(page)
    const note = (url, from) => {
      if (!linkedFrom.has(url)) linkedFrom.set(url, new Set());
      if (from) linkedFrom.get(url).add(from);
    };
    const queue = [start.href];
    const seen = new Set([start.href]);
    const externals = new Set();
    const broken = [];
    const redirects = [];
    let pagesCrawled = 0;
    let checked = 0;
    note(start.href, null);

    async function visit(url) {
      const { res, status } = await fetchOnce(url);
      if (!res) {
        broken.push({ url, status: 0 });
        return;
      }
      const loc = res.headers.get('location');
      if (status >= 300 && status < 400) {
        discard(res);
        let to = null;
        try {
          to = loc ? new URL(loc, url) : null;
        } catch {}
        if (!to) {
          broken.push({ url, status });
          return;
        }
        to.hash = '';
        redirects.push({ url, status, to: to.href });
        if (['http:', 'https:'].includes(to.protocol) && isInternal(to)) {
          note(to.href, url);
          if (!seen.has(to.href)) {
            seen.add(to.href);
            queue.push(to.href);
          }
        }
        return;
      }
      if (status !== 200) {
        discard(res);
        broken.push({ url, status });
        return;
      }
      const type = res.headers.get('content-type') || '';
      if (!/html/i.test(type)) {
        discard(res);
        return;
      }
      const html = await readCapped(res).catch(() => '');
      pagesCrawled++;
      for (const link of pageLinks(html, url)) {
        const u = new URL(link);
        if (!isInternal(u)) {
          externals.add(link);
          note(link, url);
          continue;
        }
        note(link, url);
        if (!seen.has(link)) {
          seen.add(link);
          queue.push(link);
        }
      }
    }

    while (queue.length && checked < maxPages) {
      const batch = queue.splice(0, Math.min(5, maxPages - checked));
      checked += batch.length;
      await Promise.all(batch.map(visit));
    }

    let externalChecked = 0;
    if (args.external === true) {
      const list = [...externals].slice(0, 20);
      externalChecked = list.length;
      await Promise.all(
        list.map(async url => {
          // Some sites refuse HEAD-like probes; a GET with redirects followed is what a visitor gets.
          try {
            const r = await get(url, 'follow');
            discard(r);
            if (r.status >= 400) broken.push({ url, status: r.status, external: true });
          } catch {
            broken.push({ url, status: 0, external: true });
          }
        })
      );
    }

    const from = url => [...(linkedFrom.get(url) || [])].slice(0, 5);
    const brokenOut = broken.map(b => ({ url: b.url, status: b.status, linked_from: from(b.url), external: Boolean(b.external) }));
    const redirectsOut = redirects.map(r => ({ ...r, linked_from: from(r.url) }));
    const problems = [];
    for (const b of brokenOut) {
      const where = b.linked_from.length ? ` (linked from ${b.linked_from.join(', ')})` : '';
      problems.push(`${b.external ? 'External link' : 'Broken link'} ${b.url} answered ${b.status || 'nothing'}${where}.`);
    }
    const redirectSet = new Set(redirectsOut.map(r => r.url));
    for (const r of redirectsOut) {
      if (redirectSet.has(r.to)) problems.push(`Redirect chain: ${r.url} -> ${r.to}, which redirects again; point it at the final URL.`);
      else if (r.linked_from.length) problems.push(`${r.url} redirects (${r.status}) to ${r.to}; update the links on ${r.linked_from.join(', ')}.`);
    }
    return {
      start_url: start.href,
      host,
      pages_crawled: pagesCrawled,
      urls_checked: checked,
      unchecked: queue.length,
      broken: brokenOut,
      redirects: redirectsOut,
      external_checked: externalChecked,
      problems,
    };
  }

  const toText = {
    check_links: r =>
      `${r.start_url}: ${r.urls_checked} internal URL(s) checked, ${r.pages_crawled} page(s) read, ` +
      `${r.broken.filter(b => !b.external).length} broken, ${r.redirects.length} redirect(s)` +
      (r.external_checked ? `, ${r.external_checked} external link(s) checked` : '') +
      (r.unchecked ? `\n${r.unchecked} more internal URL(s) found but not fetched; raise max_pages to check them.` : '') +
      r.redirects.slice(0, 30).map(x => `\nREDIRECT ${x.status}: ${x.url} -> ${x.to}`).join('') +
      (r.redirects.length > 30 ? `\n... ${r.redirects.length - 30} more in structuredContent.redirects` : '') +
      (r.problems.length
        ? r.problems.slice(0, 40).map(p => `\nPROBLEM: ${p}`).join('') + (r.problems.length > 40 ? `\n... ${r.problems.length - 40} more problems` : '')
        : '\nNo problems found.'),
  };

  return { handlers: { check_links: checkLinks }, toText };
}
