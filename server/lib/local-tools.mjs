/**
 * Local tools that run on this machine with no SEOmatic account:
 * check_indexability, check_crawler_access, check_sitemap,
 * check_structured_data and check_llms_txt, plus the page tools
 * (page-tools.mjs) and check_links (link-tools.mjs). check_page lives in server.mjs.
 * They only read public URLs.
 */

import { CRAWLERS, parseRobots, robotsVerdict, parseSitemap, metaRobots, hasNoindex, xRobotsNoindex } from './parse.mjs';
import { readHead } from './checks.mjs';
import { PAGE_TOOLS, makePageTools } from './page-tools.mjs';
import { LINKS_TOOL, makeLinkTools } from './link-tools.mjs';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_HOPS = 10;
const TIMEOUT_MS = 15_000;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

export const INDEXABILITY_TOOL = {
  name: 'check_indexability',
  title: 'Can Google index this URL?',
  description:
    'Answers whether Google can index one URL, and if not, exactly why. Runs locally with no account. It follows the redirect ' +
    'chain hop by hop (up to 10), then checks the final URL for: HTTP status, an X-Robots-Tag noindex header, a meta robots or ' +
    'googlebot noindex tag, a robots.txt rule blocking Googlebot from that path, and a canonical pointing to a different URL ' +
    '(a hint, not a block). Use it when a page is missing from Google, after a migration, or before asking Search Console why. ' +
    'It sees the HTML the server sends; content added later by JavaScript is not read. Pass the exact URL you care about, ' +
    'path and query included (a bare domain checks the home page); the answer is about where its redirects end. Each fetch ' +
    'times out after 15 seconds. This is the only tool that judges indexing. Pass url for one URL, or urls for a list of ' +
    'up to 20 (checked in parallel, robots.txt read once per site): the answer is then results, one per URL in the same ' +
    'order, plus indexable_count. For the URLs listed in the XML sitemap, check_sitemap with indexability: true runs this ' +
    'same test on a sample. For a scored overview of a page use check_page; for robots.txt verdicts for crawlers other ' +
    'than Googlebot use check_crawler_access; for broken links and redirects across a site use check_links.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'One URL to check, e.g. https://example.com/blog/post. A bare domain is read as https://. Give url or urls, not both.' },
      urls: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        maxItems: 20,
        description: 'Instead of url: 1 to 20 URLs to check in one call, e.g. a list from Search Console or a migration sheet.',
      },
    },
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The URL asked about.' },
      final_url: { type: 'string', description: 'Where the redirects ended.' },
      status: { type: 'integer', description: 'HTTP status of the final URL (0 = could not fetch).' },
      indexable: { type: 'boolean', description: 'true when nothing found blocks indexing.' },
      blockers: { type: 'array', items: { type: 'string' }, description: 'Each reason Google cannot index it.' },
      warnings: { type: 'array', items: { type: 'string' }, description: 'Things that may stop it ranking as this URL.' },
      redirects: {
        type: 'array',
        items: {
          type: 'object',
          properties: { url: { type: 'string' }, status: { type: 'integer' } },
          required: ['url', 'status'],
        },
        description: 'Each hop before the final URL.',
      },
      canonical: { type: ['string', 'null'], description: 'The canonical URL the page declares, resolved.' },
      robots_rule: { type: ['string', 'null'], description: 'The robots.txt rule that applies to Googlebot, if any.' },
      results: {
        type: 'array',
        items: { type: 'object' },
        description: 'With urls: one result per URL, in order, each with the fields above (url, final_url, status, indexable, blockers, warnings, redirects, canonical, robots_rule). With url this is absent and the fields above are the answer.',
      },
      indexable_count: { type: 'integer', description: 'With urls: how many of them are indexable.' },
    },
  },
  annotations: { title: 'Can Google index this URL?', ...READ_ONLY },
};

export const CRAWLER_TOOL = {
  name: 'check_crawler_access',
  title: 'Which search and AI crawlers may read this URL?',
  description:
    'Reads the site\'s robots.txt and reports, for one path, whether each crawler may fetch it and which rule decides, using ' +
    'the standard robots.txt rules (RFC 9309: the crawler\'s own group, else *; longest rule wins; Allow wins a tie). Runs ' +
    'locally with no account. By default it covers search crawlers (Googlebot, Bingbot, Applebot), AI search and AI user ' +
    'agents (OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot, Perplexity-User) and AI training ' +
    'crawlers (GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, CCBot), each labelled by kind. Blocking a training ' +
    'crawler does not remove a site from AI search answers; blocking an AI search crawler does. It reads robots.txt only: a ' +
    'firewall or CDN bot rule can still block a crawler robots.txt allows. Only the path and query of url matter (a bare domain checks /). ' +
    'Pass bots to check other crawlers, e.g. ["Bytespider"]. Returns one row per crawler (allowed, deciding rule, group used) ' +
    'plus the robots.txt status: a 4xx robots.txt allows everything; a 5xx or unreachable one blocks everything. One fetch, ' +
    '15-second timeout. It answers "may this crawler fetch this path" only; whether Google will index the URL (status, ' +
    'noindex, canonical, redirects) is check_indexability.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'A page or a whole site, e.g. https://example.com/pricing or example.com (checks /).' },
      bots: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 30,
        description: 'Optional crawler names (user-agent product tokens) to check instead of the default list, e.g. ["GPTBot"].',
      },
    },
    required: ['url'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      robots_url: { type: 'string' },
      robots_status: { type: 'integer', description: 'HTTP status of robots.txt; 4xx means everything is allowed.' },
      path: { type: 'string' },
      crawlers: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            bot: { type: 'string' },
            kind: { type: 'string', description: 'search, ai_search, ai_user, ai_training or other.' },
            allowed: { type: 'boolean' },
            rule: { type: ['string', 'null'], description: 'The deciding rule, null when no rule matches.' },
            group: { type: ['string', 'null'], description: 'The user-agent group used: the bot\'s own, *, or none.' },
          },
          required: ['bot', 'kind', 'allowed'],
        },
      },
      sitemaps: { type: 'array', items: { type: 'string' }, description: 'Sitemap: lines in robots.txt.' },
      note: { type: 'string' },
    },
    required: ['robots_url', 'robots_status', 'path', 'crawlers', 'sitemaps'],
  },
  annotations: { title: 'Which crawlers may read this URL?', ...READ_ONLY },
};

export const SITEMAP_TOOL = {
  name: 'check_sitemap',
  title: 'Check a site\'s XML sitemap',
  description:
    'Finds and reads a site\'s XML sitemap (the Sitemap: lines in robots.txt, else /sitemap.xml), follows a sitemap index into ' +
    'up to 5 child sitemaps, and reports how many URLs it lists, the newest lastmod date, and URLs on another host. Then it ' +
    'fetches a sample of the listed URLs and flags any that do not answer 200 (redirects, 404s, errors): a sitemap should only ' +
    'list live, canonical pages. Runs locally with no account. url is a site (sitemaps found as above) or a sitemap URL ' +
    '(read as given). sample sets how many listed URLs to fetch, spread evenly over the list (0 skips them; at most 20, fetched ' +
    'in parallel). At most 10 sitemap files are read; .gz sitemaps are skipped; each fetch times out after 15 seconds. ' +
    'Set indexability: true to run the full check_indexability test (redirects, noindex, canonical, Googlebot robots.txt ' +
    'rule) on every sampled URL instead of only its status: the bulk way to find listed pages Google cannot index. ' +
    'Use it after a launch or migration, or when Search Console reports sitemap or "discovered, not indexed" problems. ' +
    'For one URL\'s full redirect chain use check_indexability; for other crawlers\' robots.txt access use check_crawler_access.',
  inputSchema: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: 'The site (e.g. example.com) or a sitemap URL (e.g. https://example.com/sitemap_index.xml).',
      },
      sample: {
        type: 'integer',
        minimum: 0,
        maximum: 20,
        default: 5,
        description: 'How many listed URLs to fetch and check (0-20, default 5).',
      },
      indexability: {
        type: 'boolean',
        default: false,
        description: 'true runs the full check_indexability test on each sampled URL (slower); false checks only that it answers 200.',
      },
    },
    required: ['url'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      sitemaps: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            url: { type: 'string' },
            status: { type: 'integer' },
            kind: { type: 'string', description: 'index, urlset or unknown.' },
            entries: { type: 'integer' },
          },
          required: ['url', 'status', 'kind', 'entries'],
        },
      },
      url_count: { type: 'integer', description: 'URLs listed in the sitemaps read.' },
      newest_lastmod: { type: ['string', 'null'] },
      other_host_urls: { type: 'integer', description: 'Listed URLs on a different host than the sitemap.' },
      sample: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            url: { type: 'string' },
            status: { type: 'integer' },
            ok: { type: 'boolean', description: 'Answers 200 without a redirect and, with indexability: true, is indexable.' },
            indexable: { type: 'boolean', description: 'Only with indexability: true.' },
            blockers: { type: 'array', items: { type: 'string' }, description: 'Only with indexability: true.' },
            final_url: { type: 'string', description: 'Only with indexability: true, when the listed URL redirects.' },
          },
          required: ['url', 'status', 'ok'],
        },
      },
      problems: { type: 'array', items: { type: 'string' } },
    },
    required: ['sitemaps', 'url_count', 'newest_lastmod', 'other_host_urls', 'sample', 'problems'],
  },
  annotations: { title: 'Check a site\'s XML sitemap', ...READ_ONLY },
};

export const STRUCTURED_DATA_TOOL = {
  name: 'check_structured_data',
  title: 'Is this page\'s JSON-LD valid and complete?',
  description:
    'Reads every JSON-LD block (script tags of type application/ld+json) on one page, reports blocks that are not valid JSON, ' +
    'lists each schema.org item by @type (following @graph and arrays), and names the properties Google needs for a rich ' +
    'result that the item lacks, for Article/BlogPosting/NewsArticle, Product, Organization, LocalBusiness, WebSite, ' +
    'BreadcrumbList, FAQPage, HowTo, Event, Recipe, SoftwareApplication, VideoObject, Review and Person. Other types are ' +
    'listed without a field check. Runs locally with no account; one fetch that follows redirects, 15-second timeout. It ' +
    'reads the HTML the server sends: JSON-LD injected later by JavaScript, microdata and RDFa are not read. Use it after ' +
    'adding schema, when rich results disappear, or before asking AI engines to quote a page. check_page only says ' +
    'whether any JSON-LD exists; this tool says whether it is right.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The page to read, e.g. https://example.com/blog/post. A bare domain reads the home page.' },
    },
    required: ['url'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The URL asked about.' },
      final_url: { type: 'string', description: 'Where redirects ended.' },
      status: { type: 'integer', description: 'HTTP status (0 = could not fetch).' },
      blocks: { type: 'integer', description: 'JSON-LD script blocks found.' },
      invalid_blocks: { type: 'integer', description: 'Blocks that are not valid JSON.' },
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            types: { type: 'array', items: { type: 'string' } },
            checked: { type: 'boolean', description: 'true when the type has a field check.' },
            missing: { type: 'array', items: { type: 'string' }, description: 'Needed properties the item lacks.' },
          },
          required: ['types', 'checked', 'missing'],
        },
      },
      problems: { type: 'array', items: { type: 'string' } },
    },
    required: ['url', 'final_url', 'status', 'blocks', 'invalid_blocks', 'items', 'problems'],
  },
  annotations: { title: 'Is this page\'s JSON-LD valid and complete?', ...READ_ONLY },
};

export const LLMS_TXT_TOOL = {
  name: 'check_llms_txt',
  title: 'Is this site\'s llms.txt well formed?',
  description:
    'Fetches a site\'s /llms.txt and checks it against the llmstxt.org format: plain text or Markdown (not an HTML page), ' +
    'an H1 site name on the first line, a blockquote summary line, ## sections, and Markdown links. It then fetches a sample of the ' +
    'linked URLs and flags any that do not answer 200, and reports whether /llms-full.txt exists. Runs locally with no ' +
    'account. url is any page of the site (only its origin is used) or the llms.txt URL itself. sample sets how many links ' +
    'to fetch (0-20, default 5, spread over the list, fetched in parallel); each fetch times out after 15 seconds. ' +
    'llms.txt is optional and has no measured effect on Google rankings or AI citations; use this tool when the site ' +
    'publishes one and wants it correct. check_page only says whether the file exists.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The site (e.g. example.com) or the llms.txt URL (e.g. https://example.com/docs/llms.txt).' },
      sample: {
        type: 'integer',
        minimum: 0,
        maximum: 20,
        default: 5,
        description: 'How many linked URLs to fetch and check (0-20, default 5).',
      },
    },
    required: ['url'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      llms_url: { type: 'string' },
      status: { type: 'integer', description: 'HTTP status of llms.txt (0 = could not fetch).' },
      title: { type: ['string', 'null'], description: 'The H1 site name.' },
      summary: { type: ['string', 'null'], description: 'The > summary line.' },
      sections: { type: 'array', items: { type: 'string' }, description: 'The ## section names.' },
      link_count: { type: 'integer' },
      full_status: { type: 'integer', description: 'HTTP status of /llms-full.txt.' },
      sample: {
        type: 'array',
        items: {
          type: 'object',
          properties: { url: { type: 'string' }, status: { type: 'integer' }, ok: { type: 'boolean' } },
          required: ['url', 'status', 'ok'],
        },
      },
      problems: { type: 'array', items: { type: 'string' } },
    },
    required: ['llms_url', 'status', 'title', 'summary', 'sections', 'link_count', 'full_status', 'sample', 'problems'],
  },
  annotations: { title: 'Is this site\'s llms.txt well formed?', ...READ_ONLY },
};

export const LOCAL_TOOLS = [INDEXABILITY_TOOL, CRAWLER_TOOL, SITEMAP_TOOL, STRUCTURED_DATA_TOOL, LLMS_TXT_TOOL, ...PAGE_TOOLS, LINKS_TOOL];

/**
 * Properties Google needs for a rich result, per schema.org type. An entry
 * that is an array means "one of these".
 */
export const SCHEMA_NEEDS = {
  Article: ['headline', 'author', 'datePublished', 'image'],
  BlogPosting: ['headline', 'author', 'datePublished', 'image'],
  NewsArticle: ['headline', 'author', 'datePublished', 'image'],
  Product: ['name', ['offers', 'review', 'aggregateRating']],
  Organization: ['name', 'url', 'logo'],
  LocalBusiness: ['name', 'address'],
  WebSite: ['name', 'url'],
  BreadcrumbList: ['itemListElement'],
  FAQPage: ['mainEntity'],
  HowTo: ['name', 'step'],
  Event: ['name', 'startDate', 'location'],
  Recipe: ['name', 'image'],
  SoftwareApplication: ['name', ['offers', 'aggregateRating', 'review']],
  VideoObject: ['name', 'thumbnailUrl', 'uploadDate'],
  Review: ['itemReviewed', 'author', 'reviewRating'],
  Person: ['name'],
};

/** Every JSON-LD block in an HTML string, raw. */
export function jsonLdBlocks(htmlText) {
  const out = [];
  const re = /<script\b[^>]*\btype\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;
  let m;
  while ((m = re.exec(htmlText))) out.push(m[1]);
  return out;
}

/** Flatten parsed JSON-LD into its schema.org items (arrays, @graph). */
export function schemaItems(value, out = []) {
  if (Array.isArray(value)) {
    for (const v of value) schemaItems(v, out);
  } else if (value && typeof value === 'object') {
    if (value['@type'] !== undefined) out.push(value);
    if (Array.isArray(value['@graph'])) schemaItems(value['@graph'], out);
  }
  return out;
}

const present = v => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0);

/** Which needed properties an item lacks, and whether its type has a check. */
export function missingFields(item) {
  const types = (Array.isArray(item['@type']) ? item['@type'] : [item['@type']]).map(String);
  const known = types.filter(t => SCHEMA_NEEDS[t]);
  const missing = new Set();
  for (const t of known) {
    for (const need of SCHEMA_NEEDS[t]) {
      if (Array.isArray(need)) {
        if (!need.some(n => present(item[n]))) missing.add(need.join(' or '));
      } else if (!present(item[need])) missing.add(need);
    }
  }
  return { types, checked: known.length > 0, missing: [...missing] };
}

/** Parse llms.txt per llmstxt.org: H1, > summary, ## sections, Markdown links. */
export function parseLlmsTxt(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const firstIdx = lines.findIndex(l => l.trim());
  const first = firstIdx >= 0 ? lines[firstIdx].trim() : '';
  const title = /^#\s+\S/.test(first) ? first.replace(/^#\s+/, '').trim() : null;
  let summary = null;
  for (const l of lines.slice(firstIdx + 1)) {
    const t = l.trim();
    if (!t) continue;
    if (t.startsWith('>')) summary = t.replace(/^>\s*/, '');
    break;
  }
  const sections = lines.filter(l => /^##\s+\S/.test(l.trim())).map(l => l.trim().replace(/^##\s+/, ''));
  const links = [];
  const re = /\[([^\]]*)\]\(\s*([^)\s]+)[^)]*\)/g;
  let m;
  while ((m = re.exec(text))) links.push(m[2]);
  return { title, summary, sections, links, h1Count: lines.filter(l => /^#\s+\S/.test(l.trim())).length };
}

/** Read at most maxBytes of a response body as text. */
export async function readCapped(res, maxBytes = MAX_BYTES) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  while (size < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    size += value.byteLength;
  }
  reader.cancel().catch(() => {});
  return Buffer.concat(chunks).subarray(0, maxBytes).toString('utf8');
}

const discard = res => res.body?.cancel?.()?.catch?.(() => {});

export function makeLocalTools({ fetchImpl, ua, normalizeUrl, env = {} }) {
  const get = (url, redirect = 'follow') =>
    fetchImpl(url, { redirect, signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': ua } });

  async function getText(url) {
    try {
      const res = await get(url);
      return { status: res.status, url: res.url || url, text: await readCapped(res) };
    } catch {
      return { status: 0, url, text: '' };
    }
  }

  async function robotsFor(origin) {
    const r = await getText(`${origin}/robots.txt`);
    // 4xx: no rules, everything allowed. 5xx / unreachable: Google treats the site as fully disallowed.
    return { ...r, parsed: r.status >= 200 && r.status < 300 ? parseRobots(r.text) : parseRobots('') };
  }

  const pathOf = u => `${u.pathname}${u.search}`;

  /** robots.txt for an origin, fetched once per call when a cache is given (check_sitemap's bulk mode). */
  const robotsCached = (origin, cache) => {
    if (!cache) return robotsFor(origin);
    if (!cache.has(origin)) cache.set(origin, robotsFor(origin));
    return cache.get(origin);
  };

  async function checkIndexability(args, robotsCache) {
    const start = normalizeUrl(args?.url);
    if (!start) return { error: 'url must be an http(s) URL or a domain, e.g. https://example.com' };
    const redirects = [];
    const blockers = [];
    const warnings = [];
    let current = start;
    let res = null;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      try {
        res = await get(current.href, 'manual');
      } catch (e) {
        res = null;
        blockers.push(`Could not fetch ${current.href} (${e.name === 'TimeoutError' ? 'timed out' : 'network error'}).`);
        break;
      }
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc) {
        discard(res);
        redirects.push({ url: current.href, status: res.status });
        let next;
        try {
          next = new URL(loc, current);
        } catch {
          blockers.push(`Redirect from ${current.href} has an invalid Location header.`);
          res = null;
          break;
        }
        if (!['http:', 'https:'].includes(next.protocol)) {
          blockers.push(`Redirect leaves the web (${next.protocol}).`);
          res = null;
          break;
        }
        if (hop === MAX_HOPS) {
          blockers.push(`More than ${MAX_HOPS} redirects; Google stops following long chains.`);
          res = null;
          break;
        }
        current = next;
        continue;
      }
      break;
    }
    const status = res ? res.status : 0;
    let canonical = null;
    let robotsRule = null;
    if (res) {
      if (status !== 200) blockers.push(`The final URL answers HTTP ${status}; only 200 pages are indexed.`);
      const xr = res.headers.get('x-robots-tag');
      if (xRobotsNoindex(xr)) blockers.push(`X-Robots-Tag header says noindex (${xr}).`);
      const type = res.headers.get('content-type') || '';
      const html = /html|xml/i.test(type) || !type ? await readCapped(res) : (discard(res), '');
      for (const m of metaRobots(html)) {
        if (hasNoindex(m.content)) blockers.push(`<meta name="${m.name}" content="${m.content}"> says noindex.`);
      }
      const head = readHead(html);
      if (head.canonical) {
        try {
          canonical = new URL(head.canonical, current).href;
          if (canonical !== current.href) {
            warnings.push(`The canonical points to ${canonical}, so Google will usually index that URL instead of this one.`);
          }
        } catch {
          warnings.push(`The canonical "${head.canonical}" is not a valid URL.`);
        }
      }
      if (redirects.length > 1) warnings.push(`${redirects.length} redirects before the page; link to the final URL directly.`);
      const robots = await robotsCached(current.origin, robotsCache);
      if (robots.status >= 500 || robots.status === 0) {
        warnings.push(`robots.txt answered ${robots.status || 'nothing'}; Google pauses crawling a site whose robots.txt errors.`);
      }
      const v = robotsVerdict(robots.parsed, 'Googlebot', pathOf(current));
      robotsRule = v.rule;
      if (!v.allowed) {
        blockers.push(`robots.txt blocks Googlebot from ${pathOf(current)} (${v.rule}). Google may still list the URL without content.`);
      }
    }
    return {
      url: start.href,
      final_url: current.href,
      status,
      indexable: blockers.length === 0,
      blockers,
      warnings,
      redirects,
      canonical,
      robots_rule: robotsRule,
    };
  }

  async function checkIndexabilityTool(args) {
    const hasUrl = args?.url !== undefined;
    const hasList = args?.urls !== undefined;
    if (hasUrl && hasList) return { error: 'Give url or urls, not both.' };
    if (!hasList) return checkIndexability(args);
    const list = args.urls;
    if (!Array.isArray(list) || !list.length || list.length > 20) return { error: 'urls must be a list of 1 to 20 URLs, e.g. ["https://example.com/a"]' };
    const badIdx = list.findIndex(u => !normalizeUrl(u));
    if (badIdx >= 0) return { error: `urls[${badIdx}] must be an http(s) URL or a domain, e.g. https://example.com` };
    const cache = new Map();
    const results = await Promise.all(list.map(u => checkIndexability({ url: u }, cache)));
    return { results, indexable_count: results.filter(r => r.indexable).length };
  }

  async function checkCrawlerAccess(args) {
    const target = normalizeUrl(args?.url);
    if (!target) return { error: 'url must be an http(s) URL or a domain, e.g. https://example.com' };
    if (args.bots !== undefined && (!Array.isArray(args.bots) || args.bots.some(b => typeof b !== 'string' || !b.trim()))) {
      return { error: 'bots must be a list of crawler names, e.g. ["GPTBot", "PerplexityBot"]' };
    }
    const list = args.bots?.length
      ? args.bots.slice(0, 30).map(b => CRAWLERS.find(c => c.bot.toLowerCase() === b.trim().toLowerCase()) ?? { bot: b.trim(), kind: 'other' })
      : CRAWLERS;
    const robots = await robotsFor(target.origin);
    const path = pathOf(target);
    let note;
    if (robots.status === 0) note = 'robots.txt could not be fetched; crawlers retry and may treat the site as blocked until it answers.';
    else if (robots.status >= 500) note = `robots.txt answered ${robots.status}; Google treats a robots.txt server error as "disallow everything".`;
    else if (robots.status >= 400) note = `robots.txt answered ${robots.status}: no rules, every crawler may read everything.`;
    const blockAll = robots.status === 0 || robots.status >= 500;
    return {
      robots_url: `${target.origin}/robots.txt`,
      robots_status: robots.status,
      path,
      crawlers: list.map(c => {
        if (blockAll) return { bot: c.bot, kind: c.kind, allowed: false, rule: null, group: null };
        const v = robotsVerdict(robots.parsed, c.bot, path);
        return { bot: c.bot, kind: c.kind, allowed: v.allowed, rule: v.rule, group: v.group };
      }),
      sitemaps: robots.parsed.sitemaps,
      ...(note ? { note } : {}),
    };
  }

  async function checkSitemap(args) {
    const target = normalizeUrl(args?.url);
    if (!target) return { error: 'url must be an http(s) URL or a domain, e.g. https://example.com' };
    const sampleSize = Math.max(0, Math.min(20, Number.isInteger(args.sample) ? args.sample : 5));
    if (args.indexability !== undefined && typeof args.indexability !== 'boolean') {
      return { error: 'indexability must be true or false' };
    }
    const problems = [];
    let starts;
    if (/\.xml(\.gz)?$/i.test(target.pathname) || /sitemap/i.test(target.pathname)) {
      starts = [target.href];
    } else {
      const robots = await robotsFor(target.origin);
      starts = robots.parsed.sitemaps
        .map(u => {
          try {
            return new URL(u, target.origin).href;
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .slice(0, 5);
      if (!starts.length) starts = [`${target.origin}/sitemap.xml`];
    }
    const sitemaps = [];
    const urls = [];
    const queue = [...starts];
    const seen = new Set();
    let childBudget = 5;
    while (queue.length && sitemaps.length < 10) {
      const u = queue.shift();
      if (seen.has(u)) continue;
      seen.add(u);
      if (/\.gz$/i.test(u)) {
        problems.push(`${u} is gzipped; this tool reads plain XML only.`);
        continue;
      }
      const r = await getText(u);
      const parsed = r.status === 200 ? parseSitemap(r.text) : { kind: 'unknown', entries: [] };
      sitemaps.push({ url: u, status: r.status, kind: parsed.kind, entries: parsed.entries.length });
      if (r.status !== 200) problems.push(`${u} answered HTTP ${r.status || 'nothing'}.`);
      else if (parsed.kind === 'unknown') problems.push(`${u} is not an XML sitemap.`);
      if (parsed.kind === 'index') {
        for (const e of parsed.entries) {
          if (childBudget <= 0) break;
          queue.push(e.loc);
          childBudget--;
        }
        if (parsed.entries.length > 5) problems.push(`Index lists ${parsed.entries.length} sitemaps; only the first 5 were read.`);
      } else {
        urls.push(...parsed.entries);
      }
    }
    const host = target.hostname.replace(/^www\./, '');
    let otherHost = 0;
    let newest = null;
    for (const e of urls) {
      try {
        if (new URL(e.loc).hostname.replace(/^www\./, '') !== host) otherHost++;
      } catch {
        otherHost++;
      }
      if (e.lastmod && !Number.isNaN(Date.parse(e.lastmod)) && (!newest || Date.parse(e.lastmod) > Date.parse(newest))) {
        newest = e.lastmod;
      }
    }
    if (otherHost) problems.push(`${otherHost} listed URLs are on another host; Google ignores them unless that host is verified for this sitemap.`);
    if (sitemaps.some(s => s.status === 200) && urls.length === 0 && !problems.length) problems.push('The sitemap lists no URLs.');
    const step = urls.length > sampleSize ? urls.length / sampleSize : 1;
    const picks = [];
    for (let i = 0; i < Math.min(sampleSize, urls.length); i++) picks.push(urls[Math.floor(i * step)].loc);
    const robotsCache = new Map();
    const sample = await Promise.all(
      picks.map(async u => {
        if (args.indexability) {
          const r = await checkIndexability({ url: u }, robotsCache);
          if (r.error) return { url: u, status: 0, ok: false, indexable: false, blockers: [r.error] };
          const moved = r.redirects.length > 0;
          return { url: u, status: moved ? r.redirects[0].status : r.status, ok: r.indexable && !moved, indexable: r.indexable, blockers: r.blockers, ...(moved ? { final_url: r.final_url } : {}) };
        }
        try {
          const res = await get(u, 'manual');
          discard(res);
          return { url: u, status: res.status, ok: res.status === 200 };
        } catch {
          return { url: u, status: 0, ok: false };
        }
      })
    );
    for (const s of sample) {
      if (s.blockers) {
        if (!s.indexable) problems.push(`${s.url} is not indexable: ${s.blockers.join(' ')}`);
        if (s.final_url) problems.push(`${s.url} redirects (${s.status}) to ${s.final_url}; list the final URL instead.`);
      } else if (!s.ok) {
        problems.push(
          s.status >= 300 && s.status < 400
            ? `${s.url} redirects (${s.status}); list the final URL instead.`
            : `${s.url} answered ${s.status || 'nothing'}; remove it or fix the page.`
        );
      }
    }
    return { sitemaps, url_count: urls.length, newest_lastmod: newest, other_host_urls: otherHost, sample, problems };
  }

  async function checkStructuredData(args) {
    const target = normalizeUrl(args?.url);
    if (!target) return { error: 'url must be an http(s) URL or a domain, e.g. https://example.com' };
    const r = await getText(target.href);
    const problems = [];
    const items = [];
    let invalid = 0;
    if (r.status !== 200) problems.push(`The page answered HTTP ${r.status || 'nothing'}; Google reads structured data only on 200 pages.`);
    const blocks = r.status === 200 ? jsonLdBlocks(r.text) : [];
    blocks.forEach((raw, i) => {
      const body = raw.trim().replace(/^<!--/, '').replace(/--!?>$/, '').replace(/^\/\/\s*<!\[CDATA\[/, '').replace(/\/\/\s*\]\]>$/, '').trim();
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch (e) {
        invalid++;
        problems.push(`JSON-LD block ${i + 1} is not valid JSON (${e.message.slice(0, 120)}); search engines ignore all of it.`);
        return;
      }
      const found = schemaItems(parsed);
      if (!found.length) problems.push(`JSON-LD block ${i + 1} has no item with an @type.`);
      for (const item of found) items.push(missingFields(item));
    });
    if (r.status === 200 && !blocks.length) problems.push('No JSON-LD found in the HTML the server sends.');
    for (const it of items) {
      if (it.missing.length) problems.push(`${it.types.join('/')} is missing ${it.missing.join(', ')}.`);
    }
    return {
      url: target.href,
      final_url: r.url,
      status: r.status,
      blocks: blocks.length,
      invalid_blocks: invalid,
      items,
      problems,
    };
  }

  async function checkLlmsTxt(args) {
    const target = normalizeUrl(args?.url);
    if (!target) return { error: 'url must be an http(s) URL or a domain, e.g. https://example.com' };
    const sampleSize = Math.max(0, Math.min(20, Number.isInteger(args.sample) ? args.sample : 5));
    const llmsUrl = /\/llms\.txt$/i.test(target.pathname) ? `${target.origin}${target.pathname}` : `${target.origin}/llms.txt`;
    const problems = [];
    let res = null;
    let text = '';
    try {
      res = await get(llmsUrl);
      const type = res.headers.get('content-type') || '';
      if (res.status === 200 && /html/i.test(type)) {
        discard(res);
        problems.push(`${llmsUrl} answers with an HTML page (${type}), not text; it is probably a catch-all page, not an llms.txt.`);
      } else {
        text = res.status === 200 ? await readCapped(res) : (discard(res), '');
      }
    } catch {
      res = null;
    }
    const status = res ? res.status : 0;
    let fullStatus = 0;
    try {
      const f = await get(`${target.origin}/llms-full.txt`, 'manual');
      discard(f);
      fullStatus = f.status;
    } catch {
      fullStatus = 0;
    }
    if (status !== 200) problems.push(`${llmsUrl} answered HTTP ${status || 'nothing'}; there is no llms.txt to read.`);
    const parsed = text ? parseLlmsTxt(text) : { title: null, summary: null, sections: [], links: [], h1Count: 0 };
    if (text) {
      if (!parsed.title) problems.push('The first line is not an H1 (# Site name); llmstxt.org requires it.');
      if (parsed.h1Count > 1) problems.push(`There are ${parsed.h1Count} H1 lines; llmstxt.org allows one.`);
      if (!parsed.summary) problems.push('No > summary line after the H1; it is how a model learns what the site is.');
      if (!parsed.sections.length) problems.push('No ## sections; group the links under ## headings.');
      if (!parsed.links.length) problems.push('No Markdown links; list the pages a model should read as - [name](url): note.');
    }
    const resolved = [];
    for (const l of parsed.links) {
      try {
        const u = new URL(l, llmsUrl);
        if (['http:', 'https:'].includes(u.protocol)) resolved.push(u.href);
      } catch {
        problems.push(`Link "${l.slice(0, 100)}" is not a valid URL.`);
      }
    }
    const step = resolved.length > sampleSize ? resolved.length / sampleSize : 1;
    const picks = [];
    for (let i = 0; i < Math.min(sampleSize, resolved.length); i++) picks.push(resolved[Math.floor(i * step)]);
    const sample = await Promise.all(
      picks.map(async u => {
        try {
          const r = await get(u, 'manual');
          discard(r);
          return { url: u, status: r.status, ok: r.status === 200 };
        } catch {
          return { url: u, status: 0, ok: false };
        }
      })
    );
    for (const x of sample) {
      if (!x.ok) {
        problems.push(
          x.status >= 300 && x.status < 400
            ? `${x.url} redirects (${x.status}); link the final URL.`
            : `${x.url} answered ${x.status || 'nothing'}; fix or remove the link.`
        );
      }
    }
    return {
      llms_url: llmsUrl,
      status,
      title: parsed.title,
      summary: parsed.summary,
      sections: parsed.sections,
      link_count: parsed.links.length,
      full_status: fullStatus,
      sample,
      problems,
    };
  }

  const page = makePageTools({ get, getText, readCapped, normalizeUrl, discard, maxHops: MAX_HOPS, fetchImpl, ua, env });

  const links = makeLinkTools({ get, readCapped, normalizeUrl, discard });

  const toText = {
    ...page.toText,
    ...links.toText,
    check_indexability: r =>
      r.results
        ? `${r.indexable_count}/${r.results.length} indexable\n` + r.results.map(x => toText.check_indexability(x)).join('\n')
        : `${r.url}${r.final_url !== r.url ? ` -> ${r.final_url}` : ''}: ${r.indexable ? 'INDEXABLE' : 'NOT INDEXABLE'} (HTTP ${r.status})` +
      r.blockers.map(b => `\nBLOCKER: ${b}`).join('') +
      r.warnings.map(w => `\nWARNING: ${w}`).join(''),
    check_crawler_access: r =>
      `${r.robots_url} (HTTP ${r.robots_status}), path ${r.path}` +
      (r.note ? `\n${r.note}` : '') +
      r.crawlers.map(c => `\n${c.allowed ? 'ALLOWED' : 'BLOCKED'} ${c.bot} [${c.kind}]${c.rule ? ` by ${c.rule} (group ${c.group})` : ''}`).join(''),
    check_sitemap: r =>
      `${r.url_count} URLs in ${r.sitemaps.length} sitemap file(s)${r.newest_lastmod ? `, newest lastmod ${r.newest_lastmod}` : ''}` +
      r.sitemaps.map(s => `\n${s.url}: HTTP ${s.status}, ${s.kind}, ${s.entries} entries`).join('') +
      (r.sample.length
        ? `\nSample: ${r.sample.filter(s => s.ok).length}/${r.sample.length} ${r.sample.some(s => s.blockers) ? 'indexable' : 'answer 200'}`
        : '') +
      (r.problems.length ? r.problems.map(p => `\nPROBLEM: ${p}`).join('') : '\nNo problems found.'),
    check_structured_data: r =>
      `${r.final_url} (HTTP ${r.status}): ${r.blocks} JSON-LD block(s), ${r.invalid_blocks} invalid, ${r.items.length} item(s)` +
      r.items.map(i => `\n${i.types.join('/')}: ${!i.checked ? 'no field check for this type' : i.missing.length ? `missing ${i.missing.join(', ')}` : 'complete'}`).join('') +
      (r.problems.length ? r.problems.map(p => `\nPROBLEM: ${p}`).join('') : '\nNo problems found.'),
    check_llms_txt: r =>
      `${r.llms_url} (HTTP ${r.status})${r.title ? `: ${r.title}` : ''}, ${r.sections.length} section(s), ${r.link_count} link(s); ` +
      `llms-full.txt HTTP ${r.full_status || 'nothing'}` +
      (r.sample.length ? `\nSample: ${r.sample.filter(s => s.ok).length}/${r.sample.length} links answer 200` : '') +
      (r.problems.length ? r.problems.map(p => `\nPROBLEM: ${p}`).join('') : '\nNo problems found.'),
  };

  const handlers = {
    ...page.handlers,
    check_indexability: checkIndexabilityTool,
    ...links.handlers,
    check_crawler_access: checkCrawlerAccess,
    check_sitemap: checkSitemap,
    check_structured_data: checkStructuredData,
    check_llms_txt: checkLlmsTxt,
  };

  /** Run a local tool; returns an MCP tool result, or null if the name is not local. */
  return async function callLocal(name, args) {
    const h = handlers[name];
    if (!h) return null;
    const r = await h(args ?? {});
    if (r.error) return { content: [{ type: 'text', text: r.error }], isError: true };
    return { content: [{ type: 'text', text: toText[name](r) }], structuredContent: r };
  };
}
