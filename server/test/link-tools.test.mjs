import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../lib/server.mjs';
import { pageLinks } from '../lib/link-tools.mjs';
import { fieldFromPsi } from '../lib/page-tools.mjs';

const call = (server, name, args) =>
  server.onMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });

function site(routes) {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    const r = typeof routes === 'function' ? routes(url) : routes[url];
    if (!r) return new Response('not found', { status: 404 });
    if (r === 'throw') throw new TypeError('fetch failed');
    const [status, body, headers = {}] = r;
    const res = new Response(status >= 300 && status < 400 ? null : body, { status, headers });
    Object.defineProperty(res, 'url', { value: url });
    return res;
  };
  return { fetchImpl, seen };
}
const html = { 'content-type': 'text/html; charset=utf-8' };

test('pageLinks: resolves, drops fragments, mailto, scripts and comments, honours base href', () => {
  const links = pageLinks(
    '<base href="/docs/"><a href="a#x">A</a><a href="#top">t</a><a href="mailto:x@y.z">m</a><!-- <a href="/hidden">h</a> -->' +
      '<script>var s = \'<a href="/js">\'</script><a href="https://other.com/p">o</a><a href=ftp://x>f</a><a href="a">dup</a>',
    'https://x.com/start'
  );
  assert.deepEqual(links, ['https://x.com/docs/a', 'https://other.com/p']);
});

test('check_links: broken links, redirect map, chains, unchecked and externals', async () => {
  const { fetchImpl, seen } = site({
    'https://x.com/': [200, '<a href="/a">a</a><a href="/old">old</a><a href="/gone">g</a><a href="https://www.x.com/b">b</a><a href="https://ext.com/dead">e</a><a href="/file.pdf">pdf</a>', html],
    'https://x.com/a': [200, '<a href="/">home</a><a href="/chain">c</a><a href="/c1">c1</a><a href="/c2">c2</a>', html],
    'https://x.com/old': [301, null, { location: '/a' }],
    'https://x.com/chain': [301, null, { location: '/old' }],
    'https://www.x.com/b': [200, '<p>no links</p>', html],
    'https://x.com/file.pdf': [200, '%PDF', { 'content-type': 'application/pdf' }],
    'https://ext.com/dead': [404, 'no'],
  });
  const r = (await call(createServer({ fetchImpl }), 'check_links', { url: 'x.com', external: true })).result;
  const s = r.structuredContent;
  assert.equal(s.host, 'x.com');
  assert.equal(s.pages_crawled, 3);
  assert.deepEqual(s.broken.map(b => [b.url, b.status, b.external]).sort(), [
    ['https://ext.com/dead', 404, true],
    ['https://x.com/c1', 404, false],
    ['https://x.com/c2', 404, false],
    ['https://x.com/gone', 404, false],
  ]);
  assert.deepEqual(s.broken.find(b => b.url === 'https://x.com/gone').linked_from, ['https://x.com/']);
  assert.deepEqual(s.redirects.map(x => [x.url, x.status, x.to]), [
    ['https://x.com/old', 301, 'https://x.com/a'],
    ['https://x.com/chain', 301, 'https://x.com/old'],
  ]);
  assert.ok(s.problems.some(p => /Redirect chain: https:\/\/x.com\/chain/.test(p)));
  assert.ok(s.problems.some(p => /old redirects \(301\).*update the links on https:\/\/x.com\//.test(p)));
  assert.equal(s.unchecked, 0);
  // Every internal URL is fetched once, never with redirects followed.
  const internal = seen.filter(x => !x.url.startsWith('https://ext.com'));
  assert.equal(new Set(internal.map(x => x.url)).size, internal.length);
  assert.ok(internal.every(x => x.init.redirect === 'manual'));
  assert.match(r.content[0].text, /REDIRECT 301: https:\/\/x.com\/old -> https:\/\/x.com\/a/);

  const capped = (await call(createServer({ fetchImpl }), 'check_links', { url: 'x.com', max_pages: 2 })).result.structuredContent;
  assert.equal(capped.urls_checked, 2);
  assert.ok(capped.unchecked > 0);
  assert.equal(capped.external_checked, 0);
  assert.equal((await call(createServer({ fetchImpl }), 'check_links', { url: 'ftp://x' })).result.isError, true);
});

test('check_indexability: urls batch shares robots.txt and keeps order; url and urls are exclusive', async () => {
  const { fetchImpl, seen } = site({
    'https://x.com/robots.txt': [200, 'User-agent: *\nDisallow: /private'],
    'https://x.com/a': [200, '<title>a</title>', html],
    'https://x.com/private/b': [200, '<title>b</title>', html],
    'https://x.com/c': [200, '<meta name="robots" content="noindex">', html],
  });
  const s = createServer({ fetchImpl });
  const r = (await call(s, 'check_indexability', { urls: ['https://x.com/a', 'x.com/private/b', 'https://x.com/c', 'https://x.com/d'] })).result;
  const out = r.structuredContent;
  assert.deepEqual(out.results.map(x => [x.url, x.indexable]), [
    ['https://x.com/a', true],
    ['https://x.com/private/b', false],
    ['https://x.com/c', false],
    ['https://x.com/d', false],
  ]);
  assert.equal(out.indexable_count, 1);
  assert.equal(seen.filter(x => x.url.endsWith('/robots.txt')).length, 1);
  assert.match(r.content[0].text, /^1\/4 indexable\n/);
  assert.equal((await call(s, 'check_indexability', { url: 'x.com', urls: ['x.com'] })).result.isError, true);
  assert.equal((await call(s, 'check_indexability', { urls: [] })).result.isError, true);
  assert.equal((await call(s, 'check_indexability', { urls: Array(21).fill('x.com') })).result.isError, true);
  assert.match((await call(s, 'check_indexability', { urls: ['x.com', 'ftp://y'] })).result.content[0].text, /^urls\[1\] must be/);
  // The single-URL answer is unchanged.
  const one = (await call(s, 'check_indexability', { url: 'https://x.com/a' })).result.structuredContent;
  assert.equal(one.indexable, true);
  assert.equal(one.results, undefined);
});

const PSI_PAGE = {
  loadingExperience: {
    overall_category: 'SLOW',
    metrics: {
      LARGEST_CONTENTFUL_PAINT_MS: { percentile: 3900 },
      INTERACTION_TO_NEXT_PAINT: { percentile: 150 },
      CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 25 },
      FIRST_CONTENTFUL_PAINT_MS: { percentile: 1800 },
      EXPERIMENTAL_TIME_TO_FIRST_BYTE: { percentile: 700 },
    },
  },
  lighthouseResult: { categories: { performance: { score: 0.42 } } },
};

test('fieldFromPsi: page, origin fallback and no data', () => {
  assert.deepEqual(fieldFromPsi(PSI_PAGE), {
    scope: 'page', overall: 'SLOW', lcp_ms: 3900, inp_ms: 150, cls: 0.25, fcp_ms: 1800, ttfb_ms: 700, lab_performance_score: 42, error: null,
  });
  const origin = fieldFromPsi({
    loadingExperience: { origin_fallback: true, metrics: { LARGEST_CONTENTFUL_PAINT_MS: { percentile: 2000 } } },
    originLoadingExperience: { overall_category: 'FAST', metrics: { LARGEST_CONTENTFUL_PAINT_MS: { percentile: 2100 } } },
  });
  assert.equal(origin.scope, 'origin');
  assert.equal(origin.lcp_ms, 2100);
  const none = fieldFromPsi({ loadingExperience: {}, lighthouseResult: { categories: { performance: { score: 0.9 } } } });
  assert.equal(none.scope, null);
  assert.equal(none.lab_performance_score, 90);
});

test('check_page_speed field_data: off by default, PSI on request with key, errors reported', async () => {
  const psiCalls = [];
  const base = {
    'https://x.com/': [200, '<meta name="viewport" content="width=device-width"><p>hi</p>', html],
  };
  const make = psi => async (url, init) => {
    if (url.startsWith('https://www.googleapis.com/pagespeedonline/')) {
      psiCalls.push(url);
      return psi();
    }
    return site(base).fetchImpl(url, init);
  };
  const ok = createServer({ fetchImpl: make(() => Response.json(PSI_PAGE)), env: { PAGESPEED_API_KEY: 'k1' } });
  const off = (await call(ok, 'check_page_speed', { url: 'x.com' })).result;
  assert.equal(off.structuredContent.field_data, null);
  assert.equal(psiCalls.length, 0);
  assert.match(off.content[0].text, /set field_data: true/);
  const on = (await call(ok, 'check_page_speed', { url: 'x.com', field_data: true })).result;
  assert.equal(psiCalls.length, 1);
  const q = new URL(psiCalls[0]).searchParams;
  assert.equal(q.get('url'), 'https://x.com/');
  assert.equal(q.get('strategy'), 'mobile');
  assert.equal(q.get('key'), 'k1');
  assert.equal(on.structuredContent.field_data.lcp_ms, 3900);
  assert.ok(on.structuredContent.problems.some(p => /LCP p75\); good is 2500/.test(p)));
  assert.ok(on.structuredContent.problems.some(p => /CLS p75\)/.test(p)));
  assert.ok(!on.structuredContent.problems.some(p => /INP/.test(p)));
  assert.match(on.content[0].text, /Core Web Vitals \(real Chrome users, p75, page\): LCP 3900 ms/);

  const limited = createServer({ fetchImpl: make(() => Response.json({ error: { message: 'Quota exceeded' } }, { status: 429 })) });
  const l = (await call(limited, 'check_page_speed', { url: 'x.com', field_data: true })).result.structuredContent;
  assert.match(l.field_data.error, /quota reached.*PAGESPEED_API_KEY/);
  assert.equal(new URL(psiCalls.at(-1)).searchParams.get('key'), null);
  assert.ok(l.problems.some(p => /^Field data: PageSpeed Insights quota/.test(p)));
});
