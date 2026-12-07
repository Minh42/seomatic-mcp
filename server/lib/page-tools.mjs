/**
 * Page-level local tools: check_hreflang, check_page_speed and check_on_page.
 * Pure HTML helpers are exported for tests; makePageTools() gets the shared
 * fetch helpers from local-tools.mjs. Descriptions avoid angle brackets on
 * purpose: directory sites strip them as HTML.
 */

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const BAD_URL = 'url must be an http(s) URL or a domain, e.g. https://example.com';

// ---------- tool definitions ----------

export const HREFLANG_TOOL = {
  name: 'check_hreflang',
  title: 'Are this page\'s hreflang language alternates correct?',
  description:
    'Checks the hreflang annotations of one page, the way Google reads them for international and multi-language sites. ' +
    'It collects the alternates from the page\'s HTML link tags (rel=alternate with an hreflang attribute) and from the ' +
    'HTTP Link header, then flags: invalid language-region codes (en_US instead of en-US, UK instead of GB), the same ' +
    'code pointing at two URLs, relative URLs, a missing self-reference, and a missing x-default. It then fetches each ' +
    'alternate (up to sample, default 10, in parallel, redirects not followed) and checks that it answers 200, that its ' +
    'canonical is itself, and that it links back to this page (Google ignores pairs without return links). Runs locally ' +
    'with no account; each fetch times out after 15 seconds. hreflang listed only in an XML sitemap is not read. Use it ' +
    'when the wrong language version ranks in a country, after launching a translated site, or when Search Console ' +
    'reports hreflang errors. For whether a single URL can be indexed at all, use check_indexability.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'One language version of the page, e.g. https://example.com/en/pricing.' },
      sample: {
        type: 'integer',
        minimum: 0,
        maximum: 20,
        default: 10,
        description: 'How many alternates to fetch and check for return links (0-20, default 10).',
      },
    },
    required: ['url'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The URL asked about.' },
      final_url: { type: 'string', description: 'Where redirects ended; return links must point here.' },
      status: { type: 'integer', description: 'HTTP status (0 = could not fetch).' },
      alternates: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            hreflang: { type: 'string' },
            href: { type: 'string', description: 'Absolute URL of the alternate.' },
            source: { type: 'string', enum: ['html', 'header'] },
            valid_code: { type: 'boolean' },
          },
          required: ['hreflang', 'href', 'source', 'valid_code'],
        },
      },
      self_reference: { type: 'boolean', description: 'true when one alternate is this page.' },
      x_default: { type: 'boolean' },
      checked: {
        type: 'array',
        description: 'The alternates that were fetched.',
        items: {
          type: 'object',
          properties: {
            hreflang: { type: 'string' },
            url: { type: 'string' },
            status: { type: 'integer' },
            returns_link: { type: 'boolean', description: 'Its own hreflang set lists this page.' },
            canonical_ok: { type: 'boolean', description: 'Its canonical is absent or itself.' },
          },
          required: ['hreflang', 'url', 'status', 'returns_link', 'canonical_ok'],
        },
      },
      unchecked: { type: 'integer', description: 'Other alternates not fetched because of the sample size.' },
      problems: { type: 'array', items: { type: 'string' } },
    },
    required: ['url', 'final_url', 'status', 'alternates', 'self_reference', 'x_default', 'checked', 'unchecked', 'problems'],
  },
  annotations: { title: 'Are this page\'s hreflang language alternates correct?', ...READ_ONLY },
};

export const PAGE_SPEED_TOOL = {
  name: 'check_page_speed',
  title: 'What slows this page down on the server and in its HTML?',
  description:
    'Measures one page from this machine and reads its HTML for the usual speed problems. Measured: redirect hops, ' +
    'time to first byte, total download time, HTML size, compression (gzip, br, zstd), Cache-Control. Read from the ' +
    'HTML: render-blocking scripts in the head (no async, defer or type=module), stylesheets in the head, images without ' +
    'width and height (layout shift), images below the first three without loading=lazy, a missing viewport meta tag, ' +
    'preconnect hints and the number of third-party script hosts. It then fetches a sample of the head scripts and ' +
    'stylesheets (up to sample, default 5, in parallel) and flags ones served uncompressed or without a long cache ' +
    'lifetime. Runs locally with no account; each fetch times out after 15 seconds. On its own this is a lab check of ' +
    'the server and markup from this machine, and one timing from one place varies. Set field_data: true to add Core ' +
    'Web Vitals from real Chrome users (Chrome UX Report, the 28-day 75th percentile of LCP, INP, CLS, FCP and TTFB, ' +
    'for the page or else its whole origin) plus the Lighthouse mobile performance score: this sends the URL to ' +
    'Google\'s public PageSpeed Insights API (uses PAGESPEED_API_KEY when set, works without one at a low shared quota) ' +
    'and can take up to 60 seconds; low-traffic sites have no field data. Use it when a page feels slow, before and ' +
    'after a speed fix, or to find the cheap wins. check_page only reports the response time.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The page to measure, e.g. https://example.com/. A bare domain measures the home page.' },
      sample: {
        type: 'integer',
        minimum: 0,
        maximum: 20,
        default: 5,
        description: 'How many head scripts and stylesheets to fetch and check (0-20, default 5).',
      },
      field_data: {
        type: 'boolean',
        default: false,
        description: 'Also fetch Core Web Vitals field data and the Lighthouse score from Google PageSpeed Insights (sends the URL to Google; default false).',
      },
    },
    required: ['url'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string' },
      final_url: { type: 'string' },
      status: { type: 'integer', description: 'HTTP status (0 = could not fetch).' },
      redirects: { type: 'integer', description: 'Redirect hops before the page.' },
      ttfb_ms: { type: 'integer', description: 'Time to the response headers of the final URL, in ms.' },
      total_ms: { type: 'integer', description: 'Time until the whole HTML was read, redirects included, in ms.' },
      html_bytes: { type: 'integer', description: 'Size of the HTML after decompression.' },
      content_encoding: { type: ['string', 'null'] },
      cache_control: { type: ['string', 'null'] },
      viewport: { type: 'boolean' },
      render_blocking_scripts: { type: 'array', items: { type: 'string' } },
      head_stylesheets: { type: 'array', items: { type: 'string' } },
      images: { type: 'integer' },
      images_without_dimensions: { type: 'integer' },
      images_not_lazy: { type: 'integer', description: 'Images after the first three without loading=lazy.' },
      third_party_script_hosts: { type: 'array', items: { type: 'string' } },
      preconnects: { type: 'array', items: { type: 'string' } },
      assets: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            url: { type: 'string' },
            status: { type: 'integer' },
            content_encoding: { type: ['string', 'null'] },
            cache_control: { type: ['string', 'null'] },
            ok: { type: 'boolean' },
          },
          required: ['url', 'status', 'content_encoding', 'cache_control', 'ok'],
        },
      },
      field_data: {
        type: ['object', 'null'],
        properties: {
          scope: { type: ['string', 'null'], description: '"page" or "origin" (the whole site, when the page has too little traffic); null when Chrome has no data.' },
          overall: { type: ['string', 'null'], description: 'FAST, AVERAGE or SLOW as Google rates the page.' },
          lcp_ms: { type: ['integer', 'null'], description: 'Largest Contentful Paint, p75 (good at 2500 ms or less).' },
          inp_ms: { type: ['integer', 'null'], description: 'Interaction to Next Paint, p75 (good at 200 ms or less).' },
          cls: { type: ['number', 'null'], description: 'Cumulative Layout Shift, p75 (good at 0.1 or less).' },
          fcp_ms: { type: ['integer', 'null'] },
          ttfb_ms: { type: ['integer', 'null'] },
          lab_performance_score: { type: ['integer', 'null'], description: 'Lighthouse mobile performance score, 0-100.' },
          error: { type: ['string', 'null'], description: 'Why the data could not be fetched.' },
        },
        description: 'Only with field_data: true; otherwise null.',
      },
      problems: { type: 'array', items: { type: 'string' } },
    },
    required: [
      'url', 'final_url', 'status', 'redirects', 'ttfb_ms', 'total_ms', 'html_bytes', 'content_encoding', 'cache_control',
      'viewport', 'render_blocking_scripts', 'head_stylesheets', 'images', 'images_without_dimensions', 'images_not_lazy',
      'third_party_script_hosts', 'preconnects', 'assets', 'field_data', 'problems',
    ],
  },
  annotations: { title: 'What slows this page down on the server and in its HTML?', ...READ_ONLY },
};

export const ON_PAGE_TOOL = {
  name: 'check_on_page',
  title: 'Check the on-page content of up to 10 pages',
  description:
    'Reads the content and markup of 1 to 10 pages in one call and reports, per page: title and its length, meta ' +
    'description and its length, the H1 count and the heading outline (skipped levels such as H2 to H4), visible word ' +
    'count, images with no alt attribute, internal and external link counts, internal links marked nofollow, links with ' +
    'no anchor text, the html lang attribute, canonical, Open Graph (og:title, og:description, og:image) and the Twitter ' +
    'card. Across the pages it flags duplicate titles and duplicate meta descriptions. Runs locally with no account; the ' +
    'pages are fetched in parallel, redirects followed, 15-second timeout each. It reads the HTML the server sends, not ' +
    'content added later by JavaScript. Length limits are guidance (Google cuts titles near 60 characters and ' +
    'descriptions near 160), not rules. Use it to review new or rewritten pages, or a batch of URLs from check_sitemap. ' +
    'check_page gives one page a quick presence score; this tool goes into the content of many pages.',
  inputSchema: {
    type: 'object',
    properties: {
      urls: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        maxItems: 10,
        description: 'The pages to read, 1 to 10, e.g. ["https://example.com/", "https://example.com/pricing"].',
      },
    },
    required: ['urls'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      pages: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            url: { type: 'string' },
            final_url: { type: 'string' },
            status: { type: 'integer', description: 'HTTP status (0 = could not fetch).' },
            title: { type: ['string', 'null'] },
            title_length: { type: 'integer' },
            meta_description: { type: ['string', 'null'] },
            meta_description_length: { type: 'integer' },
            h1_count: { type: 'integer' },
            headings: { type: 'array', items: { type: 'string' }, description: 'Outline as "h2: text", first 30.' },
            word_count: { type: 'integer' },
            images: { type: 'integer' },
            images_missing_alt: { type: 'integer' },
            internal_links: { type: 'integer' },
            external_links: { type: 'integer' },
            lang: { type: ['string', 'null'] },
            canonical: { type: ['string', 'null'] },
            open_graph: {
              type: 'object',
              properties: { title: { type: 'boolean' }, description: { type: 'boolean' }, image: { type: 'boolean' } },
              required: ['title', 'description', 'image'],
            },
            twitter_card: { type: ['string', 'null'] },
            problems: { type: 'array', items: { type: 'string' } },
          },
          required: [
            'url', 'final_url', 'status', 'title', 'title_length', 'meta_description', 'meta_description_length', 'h1_count',
            'headings', 'word_count', 'images', 'images_missing_alt', 'internal_links', 'external_links', 'lang', 'canonical',
            'open_graph', 'twitter_card', 'problems',
          ],
        },
      },
      duplicates: { type: 'array', items: { type: 'string' }, description: 'Titles or descriptions shared by several pages.' },
    },
    required: ['pages', 'duplicates'],
  },
  annotations: { title: 'Check the on-page content of up to 10 pages', ...READ_ONLY },
};

export const PAGE_TOOLS = [HREFLANG_TOOL, PAGE_SPEED_TOOL, ON_PAGE_TOOL];

// ---------- pure HTML helpers ----------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
export const decode = s =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k.startsWith('#x')) return String.fromCodePoint(parseInt(k.slice(2), 16) || 32);
    if (k.startsWith('#')) return String.fromCodePoint(parseInt(k.slice(1), 10) || 32);
    return ENTITIES[k] ?? m;
  });

const stripComments = html => html.replace(/<!--[\s\S]*?-->/g, '');

/** Attributes of one tag's inside (the text between the tag name and the closing bracket), keys lower-cased. */
export function attrs(inside) {
  const out = {};
  const re = /([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(inside))) {
    const k = m[1].toLowerCase();
    if (!(k in out)) out[k] = decode(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

/** Every start tag of one element name, as attribute maps, in document order. */
export function tags(html, name) {
  const out = [];
  const re = new RegExp(`<${name}(?=[\\s/>])([^>]*)>`, 'gi');
  let m;
  while ((m = re.exec(html))) out.push(attrs(m[1]));
  return out;
}

const relHas = (a, v) => (a.rel || '').toLowerCase().split(/\s+/).includes(v);

/** The head part of a document (everything before the body starts). */
export const headOf = html => {
  const clean = stripComments(html);
  const i = clean.search(/<body[\s>]/i);
  return i >= 0 ? clean.slice(0, i) : clean;
};

/** A valid hreflang value: x-default, or language (ISO 639-1/2) with optional script and region (ISO 3166-1 or UN M.49). */
export function hreflangProblem(code) {
  if (/^x-default$/i.test(code)) return null;
  if (code.includes('_')) return `"${code}" uses an underscore; hreflang uses a hyphen (${code.replace(/_/g, '-')}).`;
  const m = code.match(/^([a-z]{2,3})(?:-([a-z]{4}))?(?:-([a-z]{2}|\d{3}))?$/i);
  if (!m) return `"${code}" is not a language code; use a language such as en, optionally with a region such as en-GB.`;
  if (m[3] && /^uk$/i.test(m[3])) return `"${code}": the region code for the United Kingdom is GB, not UK.`;
  if (m[3] && /^eu$/i.test(m[3])) return `"${code}": EU is not a country code; hreflang regions are single countries.`;
  return null;
}

/** hreflang alternates from link tags and a Link header. hrefs stay as written. */
export function hreflangLinks(html, linkHeader) {
  const out = [];
  for (const a of tags(headOf(html), 'link')) {
    if (relHas(a, 'alternate') && a.hreflang && a.href !== undefined) out.push({ hreflang: a.hreflang.trim(), href: a.href.trim(), source: 'html' });
  }
  if (linkHeader) {
    for (const part of linkHeader.split(/,(?=\s*<)/)) {
      const m = part.match(/<([^>]*)>(.*)$/s);
      if (!m) continue;
      const params = m[2];
      const rel = params.match(/;\s*rel\s*=\s*"?([^";]+)"?/i);
      const hl = params.match(/;\s*hreflang\s*=\s*"?([^";\s]+)"?/i);
      if (rel && hl && rel[1].toLowerCase().split(/\s+/).includes('alternate')) {
        out.push({ hreflang: hl[1].trim(), href: m[1].trim(), source: 'header' });
      }
    }
  }
  return out;
}

const sameUrl = (a, b) => {
  try {
    const x = new URL(a);
    const y = new URL(b);
    x.hash = '';
    y.hash = '';
    return x.href === y.href;
  } catch {
    return false;
  }
};

/** The canonical href in the head, or null. */
export function canonicalOf(html) {
  const c = tags(headOf(html), 'link').find(a => relHas(a, 'canonical') && a.href);
  return c ? c.href.trim() : null;
}

/** Speed facts read from HTML alone. */
export function speedFacts(html, pageUrl) {
  const head = headOf(html);
  const body = stripComments(html);
  const abs = h => {
    try {
      return new URL(h, pageUrl).href;
    } catch {
      return null;
    }
  };
  const blocking = tags(head, 'script')
    .filter(a => a.src && !('async' in a) && !('defer' in a) && (a.type || '').toLowerCase() !== 'module')
    .map(a => abs(a.src))
    .filter(Boolean);
  const styles = tags(head, 'link')
    .filter(a => relHas(a, 'stylesheet') && a.href && !/^print$/i.test(a.media || ''))
    .map(a => abs(a.href))
    .filter(Boolean);
  const imgs = tags(body, 'img');
  const noDims = imgs.filter(a => !(a.width && a.height) && !/aspect-ratio|(^|;)\s*(width|height)\s*:/i.test(a.style || '')).length;
  const notLazy = imgs.slice(3).filter(a => (a.loading || '').toLowerCase() !== 'lazy').length;
  let pageHost = '';
  try {
    pageHost = new URL(pageUrl).hostname.replace(/^www\./, '');
  } catch {}
  const hosts = new Set();
  for (const a of tags(body, 'script')) {
    if (!a.src) continue;
    try {
      const h = new URL(a.src, pageUrl).hostname.replace(/^www\./, '');
      if (h !== pageHost && !h.endsWith(`.${pageHost}`)) hosts.add(h);
    } catch {}
  }
  const preconnects = tags(head, 'link')
    .filter(a => (relHas(a, 'preconnect') || relHas(a, 'dns-prefetch')) && a.href)
    .map(a => a.href);
  const viewport = tags(head, 'meta').some(a => (a.name || '').toLowerCase() === 'viewport' && a.content);
  return {
    render_blocking_scripts: blocking,
    head_stylesheets: styles,
    images: imgs.length,
    images_without_dimensions: noDims,
    images_not_lazy: notLazy,
    third_party_script_hosts: [...hosts].sort(),
    preconnects,
    viewport,
  };
}

/** Visible text: scripts, styles, templates, svg and tags removed, entities decoded. */
export function visibleText(html) {
  const b = stripComments(html).match(/<body[^>]*>([\s\S]*)$/i);
  return decode(
    (b ? b[1] : stripComments(html))
      .replace(/<(script|style|template|svg|noscript|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

const textOf = s => decode(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

/** On-page facts for one page (no network). */
export function onPageFacts(html, pageUrl) {
  const clean = stripComments(html);
  const head = headOf(html);
  const metas = tags(head, 'meta');
  const meta = (key, v) => {
    const m = metas.find(a => (a[key] || '').toLowerCase() === v && a.content !== undefined);
    return m ? m.content.trim() : null;
  };
  const t = head.match(/<title[^>]*>([\s\S]*?)<\/title\s*>/i);
  const title = t ? textOf(t[1]) || null : null;
  const description = meta('name', 'description') || null;
  const headings = [];
  const re = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi;
  let m;
  while ((m = re.exec(clean))) headings.push({ level: Number(m[1]), text: textOf(m[2]) });
  const skips = [];
  for (let i = 1; i < headings.length; i++) {
    if (headings[i].level > headings[i - 1].level + 1) skips.push(`H${headings[i - 1].level} to H${headings[i].level} before "${headings[i].text.slice(0, 60)}"`);
  }
  const imgs = tags(clean, 'img');
  let pageHost = '';
  try {
    pageHost = new URL(pageUrl).hostname.replace(/^www\./, '');
  } catch {}
  let internal = 0;
  let external = 0;
  let nofollowInternal = 0;
  let empty = 0;
  const are = /<a(?=[\s>])([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  while ((m = are.exec(clean))) {
    const a = attrs(m[1]);
    if (!a.href || /^(#|javascript:|mailto:|tel:)/i.test(a.href.trim())) continue;
    let u;
    try {
      u = new URL(a.href.trim(), pageUrl);
    } catch {
      continue;
    }
    if (!['http:', 'https:'].includes(u.protocol)) continue;
    const isInternal = u.hostname.replace(/^www\./, '') === pageHost;
    if (isInternal) internal++;
    else external++;
    if (isInternal && /\bnofollow\b/i.test(a.rel || '')) nofollowInternal++;
    const anchor = textOf(m[2]) || (a['aria-label'] || '').trim() || (a.title || '').trim();
    const imgAlt = tags(m[2], 'img').some(i => (i.alt || '').trim());
    if (!anchor && !imgAlt) empty++;
  }
  const htmlTag = clean.match(/<html(?=[\s>])([^>]*)>/i);
  const lang = htmlTag ? attrs(htmlTag[1]).lang?.trim() || null : null;
  const og = p => Boolean(meta('property', `og:${p}`) || meta('name', `og:${p}`));
  const words = visibleText(html).split(' ').filter(w => /[\p{L}\p{N}]/u.test(w)).length;
  const missingAlt = imgs.filter(a => !('alt' in a)).length;
  const h1 = headings.filter(h => h.level === 1).length;
  const facts = {
    title,
    title_length: title ? [...title].length : 0,
    meta_description: description,
    meta_description_length: description ? [...description].length : 0,
    h1_count: h1,
    headings: headings.slice(0, 30).map(h => `h${h.level}: ${h.text.slice(0, 120)}`),
    word_count: words,
    images: imgs.length,
    images_missing_alt: missingAlt,
    internal_links: internal,
    external_links: external,
    lang,
    canonical: canonicalOf(html),
    open_graph: { title: og('title'), description: og('description'), image: og('image') },
    twitter_card: meta('name', 'twitter:card') || meta('property', 'twitter:card'),
  };
  const p = [];
  if (!title) p.push('No title.');
  else if (facts.title_length > 60) p.push(`Title is ${facts.title_length} characters; Google usually cuts it near 60.`);
  else if (facts.title_length < 15) p.push(`Title is only ${facts.title_length} characters; say what the page is about.`);
  if (!description) p.push('No meta description; Google writes its own snippet.');
  else if (facts.meta_description_length > 160) p.push(`Meta description is ${facts.meta_description_length} characters; Google usually cuts it near 160.`);
  else if (facts.meta_description_length < 50) p.push(`Meta description is only ${facts.meta_description_length} characters.`);
  if (h1 === 0) p.push('No H1.');
  else if (h1 > 1) p.push(`${h1} H1 headings; one main heading reads clearer.`);
  for (const s of skips.slice(0, 5)) p.push(`Heading level skipped: ${s}.`);
  if (words < 200) p.push(`Only ${words} visible words in the HTML; thin pages rarely rank or get quoted (or the content is added by JavaScript).`);
  if (missingAlt) p.push(`${missingAlt} of ${imgs.length} images have no alt attribute (use alt="" for decorative ones).`);
  if (nofollowInternal) p.push(`${nofollowInternal} internal links are nofollow; that wastes the link to your own page.`);
  if (empty) p.push(`${empty} links have no anchor text, aria-label or image alt.`);
  if (!lang) p.push('The html tag has no lang attribute.');
  if (!facts.canonical) p.push('No canonical link.');
  const ogMissing = ['title', 'description', 'image'].filter(k => !facts.open_graph[k]);
  if (ogMissing.length) p.push(`Open Graph missing ${ogMissing.map(k => `og:${k}`).join(', ')}; shared links show a poor preview.`);
  return { ...facts, problems: p };
}

const pick = (list, n) => {
  const step = list.length > n ? list.length / n : 1;
  const out = [];
  for (let i = 0; i < Math.min(n, list.length); i++) out.push(list[Math.floor(i * step)]);
  return out;
};

const sampleOf = (args, dflt) => Math.max(0, Math.min(20, Number.isInteger(args.sample) ? args.sample : dflt));

// ---------- handlers ----------

/** Core Web Vitals from a PageSpeed Insights v5 response. */
export function fieldFromPsi(json) {
  const pick = (exp, key) => {
    const v = exp?.metrics?.[key]?.percentile;
    return Number.isFinite(v) ? v : null;
  };
  const page = json?.loadingExperience;
  const origin = json?.originLoadingExperience;
  const hasMetrics = exp => exp && exp.metrics && Object.keys(exp.metrics).length > 0;
  let exp = null;
  let scope = null;
  if (hasMetrics(page) && !page.origin_fallback) {
    exp = page;
    scope = 'page';
  } else if (hasMetrics(origin) || hasMetrics(page)) {
    exp = hasMetrics(origin) ? origin : page;
    scope = 'origin';
  }
  const cls = pick(exp, 'CUMULATIVE_LAYOUT_SHIFT_SCORE');
  const score = json?.lighthouseResult?.categories?.performance?.score;
  return {
    scope,
    overall: exp?.overall_category || null,
    lcp_ms: pick(exp, 'LARGEST_CONTENTFUL_PAINT_MS'),
    inp_ms: pick(exp, 'INTERACTION_TO_NEXT_PAINT'),
    cls: cls === null ? null : cls / 100,
    fcp_ms: pick(exp, 'FIRST_CONTENTFUL_PAINT_MS'),
    ttfb_ms: pick(exp, 'EXPERIMENTAL_TIME_TO_FIRST_BYTE'),
    lab_performance_score: Number.isFinite(score) ? Math.round(score * 100) : null,
    error: null,
  };
}

const PSI = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';

export function makePageTools({ get, getText, readCapped, normalizeUrl, discard, maxHops = 10, now = () => Date.now(), fetchImpl, ua, env = {} }) {
  const emptyField = error => ({
    scope: null, overall: null, lcp_ms: null, inp_ms: null, cls: null, fcp_ms: null, ttfb_ms: null, lab_performance_score: null, error,
  });

  async function fieldData(pageUrl) {
    if (!fetchImpl) return emptyField('No HTTP client available.');
    const q = new URLSearchParams({ url: pageUrl, strategy: 'mobile', category: 'performance' });
    const key = (env.PAGESPEED_API_KEY || '').trim();
    if (key) q.set('key', key);
    try {
      const res = await fetchImpl(`${PSI}?${q}`, { signal: AbortSignal.timeout(60_000), headers: { 'user-agent': ua || 'seomatic-mcp-local' } });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = json?.error?.message ? String(json.error.message).slice(0, 200) : `HTTP ${res.status}`;
        return emptyField(res.status === 429 ? `PageSpeed Insights quota reached (${msg}); set PAGESPEED_API_KEY or try later.` : `PageSpeed Insights error: ${msg}`);
      }
      return fieldFromPsi(json);
    } catch (e) {
      return emptyField(e?.name === 'TimeoutError' ? 'PageSpeed Insights did not answer within 60 seconds.' : 'Could not reach PageSpeed Insights.');
    }
  }

  async function checkHreflang(args) {
    const target = normalizeUrl(args?.url);
    if (!target) return { error: BAD_URL };
    const sampleSize = sampleOf(args, 10);
    const problems = [];
    let status = 0;
    let finalUrl = target.href;
    let html = '';
    let linkHeader = null;
    try {
      const res = await get(target.href);
      status = res.status;
      finalUrl = res.url || target.href;
      linkHeader = res.headers.get('link');
      html = await readCapped(res);
    } catch {
      status = 0;
    }
    if (status !== 200) problems.push(`The page answered HTTP ${status || 'nothing'}; Google reads hreflang only on 200 pages.`);
    const raw = status === 200 ? hreflangLinks(html, linkHeader) : [];
    const alternates = [];
    for (const a of raw) {
      let href;
      try {
        href = new URL(a.href, finalUrl).href;
      } catch {
        problems.push(`hreflang="${a.hreflang}" has an invalid URL "${a.href.slice(0, 100)}".`);
        continue;
      }
      if (!/^https?:\/\//i.test(a.href)) problems.push(`hreflang="${a.hreflang}" uses a relative URL (${a.href.slice(0, 100)}); Google needs absolute URLs.`);
      const bad = hreflangProblem(a.hreflang);
      if (bad) problems.push(bad);
      alternates.push({ hreflang: a.hreflang, href, source: a.source, valid_code: !bad });
    }
    const byCode = new Map();
    for (const a of alternates) {
      const k = a.hreflang.toLowerCase();
      if (!byCode.has(k)) byCode.set(k, new Set());
      byCode.get(k).add(a.href);
    }
    for (const [k, set] of byCode) {
      if (set.size > 1) problems.push(`hreflang="${k}" points to ${set.size} different URLs (${[...set].slice(0, 3).join(', ')}); each code needs one URL.`);
    }
    const selfRef = alternates.some(a => sameUrl(a.href, finalUrl));
    const xDefault = byCode.has('x-default');
    if (status === 200 && !alternates.length) problems.push('No hreflang alternates in the HTML or the Link header.');
    if (alternates.length) {
      if (!selfRef) problems.push(`No alternate points to this page (${finalUrl}); each version must list itself too.`);
      if (!xDefault) problems.push('No x-default; add one for visitors whose language has no version (often the home or language picker).');
      const canon = canonicalOf(html);
      if (canon) {
        try {
          if (!sameUrl(new URL(canon, finalUrl).href, finalUrl)) problems.push(`This page's canonical points to ${new URL(canon, finalUrl).href}; Google ignores hreflang on a non-canonical page.`);
        } catch {}
      }
    }
    const unique = [];
    const seenHref = new Set();
    for (const a of alternates) {
      if (sameUrl(a.href, finalUrl) || seenHref.has(a.href)) continue;
      seenHref.add(a.href);
      unique.push(a);
    }
    const checked = await Promise.all(
      pick(unique, sampleSize).map(async a => {
        try {
          const res = await get(a.href, 'manual');
          if (res.status !== 200) {
            discard(res);
            return { hreflang: a.hreflang, url: a.href, status: res.status, returns_link: false, canonical_ok: false };
          }
          const h = await readCapped(res);
          const back = hreflangLinks(h, res.headers.get('link')).some(x => {
            try {
              return sameUrl(new URL(x.href, a.href).href, finalUrl);
            } catch {
              return false;
            }
          });
          const c = canonicalOf(h);
          let canonOk = true;
          if (c) {
            try {
              canonOk = sameUrl(new URL(c, a.href).href, a.href);
            } catch {
              canonOk = false;
            }
          }
          return { hreflang: a.hreflang, url: a.href, status: 200, returns_link: back, canonical_ok: canonOk };
        } catch {
          return { hreflang: a.hreflang, url: a.href, status: 0, returns_link: false, canonical_ok: false };
        }
      })
    );
    for (const c of checked) {
      if (c.status !== 200) {
        problems.push(
          c.status >= 300 && c.status < 400
            ? `${c.url} (${c.hreflang}) redirects (${c.status}); hreflang must point to the final URL.`
            : `${c.url} (${c.hreflang}) answered ${c.status || 'nothing'}; hreflang must point to live 200 pages.`
        );
        continue;
      }
      if (!c.returns_link) problems.push(`${c.url} (${c.hreflang}) does not link back to ${finalUrl}; Google ignores the pair without a return link.`);
      if (!c.canonical_ok) problems.push(`${c.url} (${c.hreflang}) has a canonical pointing elsewhere; Google ignores hreflang to a non-canonical URL.`);
    }
    const unchecked = unique.length - checked.length;
    return { url: target.href, final_url: finalUrl, status, alternates, self_reference: selfRef, x_default: xDefault, checked, unchecked, problems };
  }

  async function checkPageSpeed(args) {
    const target = normalizeUrl(args?.url);
    if (!target) return { error: BAD_URL };
    const sampleSize = sampleOf(args, 5);
    const problems = [];
    const started = now();
    let current = target;
    let res = null;
    let redirects = 0;
    let ttfb = 0;
    for (let hop = 0; hop <= maxHops; hop++) {
      const t0 = now();
      try {
        res = await get(current.href, 'manual');
      } catch {
        res = null;
        break;
      }
      ttfb = now() - t0;
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc && hop < maxHops) {
        discard(res);
        try {
          current = new URL(loc, current);
        } catch {
          break;
        }
        redirects++;
        continue;
      }
      break;
    }
    const status = res ? res.status : 0;
    const html = res ? await readCapped(res).catch(() => '') : '';
    const totalMs = now() - started;
    const enc = res?.headers.get('content-encoding') || null;
    const cache = res?.headers.get('cache-control') || null;
    const bytes = Buffer.byteLength(html);
    if (!res) problems.push(`Could not fetch ${current.href} (network error or timeout).`);
    else if (status !== 200) problems.push(`The page answered HTTP ${status}.`);
    if (redirects) problems.push(`${redirects} redirect hop(s) before the page; each costs a round trip. Link to ${current.href} directly.`);
    if (res && ttfb > 800) problems.push(`Time to first byte was ${ttfb} ms; Google's guidance is 800 ms or less. Look at server caching or a CDN.`);
    if (res && bytes > 1024 && !enc) problems.push('The HTML is sent uncompressed; turn on gzip or brotli.');
    if (bytes > 500 * 1024) problems.push(`The HTML is ${Math.round(bytes / 1024)} KB; large inline scripts, styles or data slow the first render.`);
    const facts = speedFacts(html, current.href);
    if (html && !facts.viewport) problems.push('No viewport meta tag; phones render the desktop layout zoomed out.');
    if (facts.render_blocking_scripts.length) problems.push(`${facts.render_blocking_scripts.length} script(s) in the head block rendering; add defer or async.`);
    if (facts.head_stylesheets.length > 3) problems.push(`${facts.head_stylesheets.length} stylesheets in the head; combine them or inline the critical CSS.`);
    if (facts.images_without_dimensions) problems.push(`${facts.images_without_dimensions} of ${facts.images} images have no width and height; they shift the layout (CLS) as they load.`);
    if (facts.images_not_lazy) problems.push(`${facts.images_not_lazy} images below the first three are not loading="lazy".`);
    if (facts.third_party_script_hosts.length > 5) problems.push(`Scripts from ${facts.third_party_script_hosts.length} other hosts; each adds a connection and main-thread work.`);
    const assetUrls = pick([...facts.render_blocking_scripts, ...facts.head_stylesheets], sampleSize);
    const assets = await Promise.all(
      assetUrls.map(async u => {
        try {
          const r = await get(u);
          discard(r);
          const e = r.headers.get('content-encoding') || null;
          const cc = r.headers.get('cache-control') || null;
          const age = cc && cc.match(/max-age\s*=\s*(\d+)/i);
          const longCache = Boolean(cc && (/immutable/i.test(cc) || (age && Number(age[1]) >= 86400)));
          const len = Number(r.headers.get('content-length') || 0);
          const compressed = Boolean(e) || (len > 0 && len < 1024);
          return { url: u, status: r.status, content_encoding: e, cache_control: cc, ok: r.status === 200 && compressed && longCache, compressed, longCache };
        } catch {
          return { url: u, status: 0, content_encoding: null, cache_control: null, ok: false, compressed: false, longCache: false };
        }
      })
    );
    for (const a of assets) {
      if (a.status !== 200) problems.push(`${a.url} answered ${a.status || 'nothing'}.`);
      else {
        if (!a.compressed) problems.push(`${a.url} is served uncompressed.`);
        if (!a.longCache) problems.push(`${a.url} has no long cache lifetime (${a.cache_control || 'no Cache-Control'}); use a versioned file name with max-age=31536000, immutable.`);
      }
      delete a.compressed;
      delete a.longCache;
    }
    let field = null;
    if (args.field_data === true && res) {
      field = await fieldData(current.href);
      if (field.error) problems.push(`Field data: ${field.error}`);
      else if (!field.scope) problems.push('Chrome UX Report has no field data for this page or site (too little traffic); judge by the lab numbers.');
      else {
        const where = field.scope === 'origin' ? ' (whole site; the page alone has too little traffic)' : '';
        if (field.lcp_ms !== null && field.lcp_ms > 2500) problems.push(`Real users wait ${field.lcp_ms} ms for the largest content (LCP p75${where}); good is 2500 ms or less.`);
        if (field.inp_ms !== null && field.inp_ms > 200) problems.push(`Interactions take ${field.inp_ms} ms to respond (INP p75${where}); good is 200 ms or less.`);
        if (field.cls !== null && field.cls > 0.1) problems.push(`Layout shift is ${field.cls} (CLS p75${where}); good is 0.1 or less.`);
      }
    }
    return {
      url: target.href,
      final_url: current.href,
      status,
      redirects,
      ttfb_ms: ttfb,
      total_ms: totalMs,
      html_bytes: bytes,
      content_encoding: enc,
      cache_control: cache,
      ...facts,
      assets,
      field_data: field,
      problems,
    };
  }

  async function checkOnPage(args) {
    const list = args?.urls;
    if (!Array.isArray(list) || !list.length || list.length > 10) return { error: 'urls must be a list of 1 to 10 page URLs, e.g. ["https://example.com/"]' };
    const targets = list.map(u => normalizeUrl(u));
    const badIdx = targets.findIndex(t => !t);
    if (badIdx >= 0) return { error: `urls[${badIdx}] ${BAD_URL.slice(4)}` };
    const pages = await Promise.all(
      targets.map(async t => {
        const r = await getText(t.href);
        if (r.status !== 200) {
          return {
            url: t.href, final_url: r.url, status: r.status, title: null, title_length: 0, meta_description: null,
            meta_description_length: 0, h1_count: 0, headings: [], word_count: 0, images: 0, images_missing_alt: 0,
            internal_links: 0, external_links: 0, lang: null, canonical: null,
            open_graph: { title: false, description: false, image: false }, twitter_card: null,
            problems: [`The page answered HTTP ${r.status || 'nothing'}.`],
          };
        }
        return { url: t.href, final_url: r.url, status: r.status, ...onPageFacts(r.text, r.url) };
      })
    );
    const duplicates = [];
    for (const [key, label] of [['title', 'title'], ['meta_description', 'meta description']]) {
      const groups = new Map();
      for (const p of pages) {
        if (!p[key]) continue;
        const k = p[key].toLowerCase();
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(p.final_url);
      }
      for (const [k, urls] of groups) {
        const distinct = [...new Set(urls)];
        if (distinct.length > 1) duplicates.push(`Same ${label} "${k.slice(0, 80)}" on ${distinct.join(', ')}.`);
      }
    }
    return { pages, duplicates };
  }

  const toText = {
    check_hreflang: r =>
      `${r.final_url} (HTTP ${r.status}): ${r.alternates.length} hreflang alternate(s)` +
      `${r.alternates.length ? `, self-reference ${r.self_reference ? 'yes' : 'no'}, x-default ${r.x_default ? 'yes' : 'no'}` : ''}` +
      r.alternates.slice(0, 20).map(a => `\n${a.hreflang} -> ${a.href} [${a.source}]`).join('') +
      (r.alternates.length > 20 ? `\n... ${r.alternates.length - 20} more in structuredContent.alternates` : '') +
      (r.checked.length
        ? `\nChecked: ${r.checked.filter(c => c.status === 200 && c.returns_link && c.canonical_ok).length}/${r.checked.length} alternates answer 200, link back and are canonical${r.unchecked ? ` (${r.unchecked} more not fetched; raise sample to check them)` : ''}`
        : '') +
      (r.problems.length ? r.problems.map(p => `\nPROBLEM: ${p}`).join('') : '\nNo problems found.'),
    check_page_speed: r =>
      `${r.final_url} (HTTP ${r.status}): first byte ${r.ttfb_ms} ms, total ${r.total_ms} ms, ${Math.round(r.html_bytes / 1024)} KB HTML ` +
      `(${r.content_encoding || 'uncompressed'}), ${r.redirects} redirect(s)` +
      `\n${r.render_blocking_scripts.length} render-blocking script(s), ${r.head_stylesheets.length} head stylesheet(s), ${r.images} image(s), ` +
      `${r.third_party_script_hosts.length} third-party script host(s)` +
      (r.assets.length ? `\nAssets: ${r.assets.filter(a => a.ok).length}/${r.assets.length} compressed and long-cached` : '') +
      (r.field_data && r.field_data.scope
        ? `\nCore Web Vitals (real Chrome users, p75, ${r.field_data.scope}): LCP ${r.field_data.lcp_ms ?? '-'} ms, INP ${r.field_data.inp_ms ?? '-'} ms, ` +
          `CLS ${r.field_data.cls ?? '-'}, overall ${r.field_data.overall || '-'}` +
          (r.field_data.lab_performance_score !== null ? `; Lighthouse mobile ${r.field_data.lab_performance_score}/100` : '')
        : r.field_data
          ? `\nNo Core Web Vitals field data${r.field_data.lab_performance_score !== null ? `; Lighthouse mobile ${r.field_data.lab_performance_score}/100` : ''}.`
          : '\nLab check from this machine; set field_data: true for Core Web Vitals from real users.') +
      (r.problems.length ? r.problems.map(p => `\nPROBLEM: ${p}`).join('') : '\nNo problems found.'),
    check_on_page: r =>
      r.pages
        .map(
          p =>
            `${p.final_url} (HTTP ${p.status}): ${p.title ? `"${p.title.slice(0, 80)}" (${p.title_length})` : 'no title'}, ` +
            `${p.word_count} words, ${p.h1_count} H1, ${p.images_missing_alt}/${p.images} images without alt, ` +
            `${p.internal_links} internal / ${p.external_links} external links` +
            (p.problems.length ? p.problems.map(x => `\n  PROBLEM: ${x}`).join('') : '\n  No problems found.')
        )
        .join('\n') + r.duplicates.map(d => `\nDUPLICATE: ${d}`).join(''),
  };

  return {
    handlers: { check_hreflang: checkHreflang, check_page_speed: checkPageSpeed, check_on_page: checkOnPage },
    toText,
  };
}
