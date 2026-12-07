import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../lib/server.mjs';
import { attrs, hreflangLinks, hreflangProblem, speedFacts, onPageFacts, visibleText } from '../lib/page-tools.mjs';

const call = (server, name, args) =>
  server.onMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });

function site(routes) {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    const r = routes[url];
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

test('attribute parser: quotes, bare values, flags, entities, first wins', () => {
  assert.deepEqual(attrs(' rel="alternate" HREFLANG=en-GB href=\'https://x.com/a?b=1&amp;c=2\' async data-x=1 rel=no'), {
    rel: 'alternate',
    hreflang: 'en-GB',
    href: 'https://x.com/a?b=1&c=2',
    async: '',
    'data-x': '1',
  });
});

test('hreflang codes and sources', () => {
  assert.equal(hreflangProblem('en'), null);
  assert.equal(hreflangProblem('en-GB'), null);
  assert.equal(hreflangProblem('zh-Hant-TW'), null);
  assert.equal(hreflangProblem('es-419'), null);
  assert.equal(hreflangProblem('x-default'), null);
  assert.match(hreflangProblem('en_US'), /hyphen \(en-US\)/);
  assert.match(hreflangProblem('en-UK'), /GB, not UK/);
  assert.match(hreflangProblem('english'), /not a language code/);
  const links = hreflangLinks(
    '<head><!-- <link rel="alternate" hreflang="xx" href="/old"> --><link hreflang="de" rel="alternate" href="https://x.com/de"></head><body><link rel="alternate" hreflang="fr" href="/fr"></body>',
    '<https://x.com/en>; rel="alternate"; hreflang="en", <https://x.com/style.css>; rel=preload'
  );
  assert.deepEqual(links, [
    { hreflang: 'de', href: 'https://x.com/de', source: 'html' },
    { hreflang: 'en', href: 'https://x.com/en', source: 'header' },
  ]);
});

test('check_hreflang: return links, canonicals, bad codes, relative URLs, dead alternates', async () => {
  const set = 'link rel="alternate" hreflang="en" href="https://x.com/en"><link rel="alternate" hreflang="de" href="https://x.com/de">';
  const { fetchImpl } = site({
    'https://x.com/en': [200, `<html><head><${set}<link rel="alternate" hreflang="fr_FR" href="/fr"><link rel="alternate" hreflang="es" href="https://x.com/es"><link rel="alternate" hreflang="it" href="https://x.com/it"></head></html>`, html],
    'https://x.com/de': [200, `<html><head><${set}<link rel="canonical" href="https://x.com/de"></head></html>`, html],
    'https://x.com/fr': [200, '<html><head><link rel="canonical" href="https://x.com/"></head></html>', html],
    'https://x.com/es': [301, '', { location: 'https://x.com/es/' }],
  });
  const s = createServer({ fetchImpl });
  const r = (await call(s, 'check_hreflang', { url: 'https://x.com/en' })).result;
  const d = r.structuredContent;
  assert.equal(d.alternates.length, 5);
  assert.equal(d.self_reference, true);
  assert.equal(d.x_default, false);
  const by = Object.fromEntries(d.checked.map(c => [c.hreflang, c]));
  assert.deepEqual(by.de, { hreflang: 'de', url: 'https://x.com/de', status: 200, returns_link: true, canonical_ok: true });
  assert.equal(by.fr_FR.returns_link, false);
  assert.equal(by.fr_FR.canonical_ok, false);
  assert.equal(by.es.status, 301);
  assert.equal(by.it.status, 404);
  const text = d.problems.join('\n');
  assert.match(text, /underscore/);
  assert.match(text, /relative URL \(\/fr\)/);
  assert.match(text, /No x-default/);
  assert.match(text, /x\.com\/fr \(fr_FR\) does not link back/);
  assert.match(text, /x\.com\/es \(es\) redirects \(301\)/);
  assert.match(text, /x\.com\/it \(it\) answered 404/);
  assert.match(r.content[0].text, /Checked: 1\/4/);
});

test('check_hreflang: a page without alternates, and one code on two URLs', async () => {
  const { fetchImpl } = site({
    'https://x.com/': [200, '<html><head><title>x</title></head></html>', html],
    'https://y.com/': [200, '<head><link rel="alternate" hreflang="en" href="https://y.com/"><link rel="alternate" hreflang="EN" href="https://y.com/b"><link rel="alternate" hreflang="x-default" href="https://y.com/"></head>', html],
  });
  const s = createServer({ fetchImpl });
  const a = (await call(s, 'check_hreflang', { url: 'x.com', sample: 0 })).result.structuredContent;
  assert.deepEqual(a.problems, ['No hreflang alternates in the HTML or the Link header.']);
  const b = (await call(s, 'check_hreflang', { url: 'https://y.com/', sample: 0 })).result.structuredContent;
  assert.match(b.problems.join('\n'), /"en" points to 2 different URLs/);
  assert.equal(b.unchecked, 1);
  assert.equal((await call(s, 'check_hreflang', { url: 'ftp://x' })).result.isError, true);
});

test('speed facts from HTML', () => {
  const f = speedFacts(
    '<html><head><meta name="viewport" content="width=device-width"><script src="/a.js"></script><script src="/b.js" defer></script>' +
      '<script type="module" src="/m.js"></script><script>inline()</script><link rel="stylesheet" href="/s.css"><link rel="stylesheet" href="/p.css" media="print">' +
      '<link rel="preconnect" href="https://cdn.y.com"></head><body><img src="1.png" width="10" height="10"><img src="2.png"><img src="3.png" style="aspect-ratio: 1"><img src="4.png" loading="lazy" width="1" height="1"><img src="5.png">' +
      '<script src="https://www.googletagmanager.com/gtm.js" async></script><script src="https://cdn.x.com/z.js"></script></body></html>',
    'https://x.com/'
  );
  assert.deepEqual(f.render_blocking_scripts, ['https://x.com/a.js']);
  assert.deepEqual(f.head_stylesheets, ['https://x.com/s.css']);
  assert.equal(f.images, 5);
  assert.equal(f.images_without_dimensions, 2);
  assert.equal(f.images_not_lazy, 1);
  assert.deepEqual(f.third_party_script_hosts, ['googletagmanager.com']);
  assert.deepEqual(f.preconnects, ['https://cdn.y.com']);
  assert.equal(f.viewport, true);
});

test('check_page_speed: redirects, timing, compression, render-blocking, asset caching', async () => {
  let t = 0;
  const big = 'x'.repeat(2000);
  const { fetchImpl } = site({
    'http://x.com/': [301, '', { location: 'https://x.com/' }],
    'https://x.com/': [200, `<html><head><script src="/a.js"></script><link rel="stylesheet" href="/s.css"></head><body>${big}</body></html>`, { ...html, 'cache-control': 'no-cache' }],
    'https://x.com/a.js': [200, big, { 'content-encoding': 'br', 'cache-control': 'public, max-age=31536000, immutable' }],
    'https://x.com/s.css': [200, big, { 'cache-control': 'max-age=60' }],
  });
  const slow = async (url, init) => {
    t += url === 'https://x.com/' ? 900 : 10;
    return fetchImpl(url, init);
  };
  const s = createServer({ fetchImpl: slow });
  // The clock comes from Date.now; stub it so timings are deterministic.
  const realNow = Date.now;
  Date.now = () => t;
  let r;
  try {
    r = (await call(s, 'check_page_speed', { url: 'http://x.com/' })).result;
  } finally {
    Date.now = realNow;
  }
  const d = r.structuredContent;
  assert.equal(d.final_url, 'https://x.com/');
  assert.equal(d.redirects, 1);
  assert.equal(d.ttfb_ms, 900);
  assert.equal(d.content_encoding, null);
  assert.equal(d.viewport, false);
  assert.deepEqual(d.assets.map(a => a.ok), [true, false]);
  const text = d.problems.join('\n');
  assert.match(text, /1 redirect hop/);
  assert.match(text, /first byte was 900 ms/);
  assert.match(text, /HTML is sent uncompressed/);
  assert.match(text, /No viewport/);
  assert.match(text, /1 script\(s\) in the head block rendering/);
  assert.match(text, /s\.css is served uncompressed/);
  assert.match(text, /s\.css has no long cache lifetime \(max-age=60\)/);
  assert.doesNotMatch(text, /a\.js/);
  assert.match(r.content[0].text, /Lab check from this machine; set field_data: true for Core Web Vitals/);
});

test('check_page_speed: an unreachable page', async () => {
  const s = createServer({ fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  const d = (await call(s, 'check_page_speed', { url: 'x.com' })).result.structuredContent;
  assert.equal(d.status, 0);
  assert.match(d.problems[0], /Could not fetch/);
});

test('on-page facts: lengths, outline, words, alt, links, lang, Open Graph', () => {
  const words = Array.from({ length: 250 }, (_, i) => `word${i}`).join(' ');
  const f = onPageFacts(
    '<!doctype html><html lang="en"><head><title>Pricing &amp; plans for small teams | Example</title>' +
      '<meta name="description" content="Short."><link rel="canonical" href="https://x.com/pricing">' +
      '<meta property="og:title" content="P"><meta name="twitter:card" content="summary"></head><body>' +
      `<h1>Pricing</h1><h2>Plans</h2><h4>Fine print</h4><h1>Again</h1><p>${words}</p><script>var hidden = "a b c d";</script>` +
      '<img src="a.png" alt=""><img src="b.png"><a href="/a">A</a><a href="https://www.x.com/b" rel="nofollow">B</a>' +
      '<a href="https://y.com/">Y</a><a href="/c"><img src="c.png"></a><a href="/d"><img src="d.png" alt="D"></a><a href="#top">top</a></body></html>',
    'https://x.com/pricing'
  );
  assert.equal(f.title, 'Pricing & plans for small teams | Example');
  assert.equal(f.meta_description_length, 6);
  assert.equal(f.h1_count, 2);
  assert.deepEqual(f.headings, ['h1: Pricing', 'h2: Plans', 'h4: Fine print', 'h1: Again']);
  assert.ok(f.word_count >= 250 && f.word_count < 270, String(f.word_count));
  assert.equal(f.images, 4);
  assert.equal(f.images_missing_alt, 2);
  assert.equal(f.internal_links, 4);
  assert.equal(f.external_links, 1);
  assert.equal(f.lang, 'en');
  assert.deepEqual(f.open_graph, { title: true, description: false, image: false });
  assert.equal(f.twitter_card, 'summary');
  const text = f.problems.join('\n');
  assert.match(text, /Meta description is only 6/);
  assert.match(text, /2 H1 headings/);
  assert.match(text, /H2 to H4 before "Fine print"/);
  assert.match(text, /2 of 4 images have no alt/);
  assert.match(text, /1 internal links are nofollow/);
  assert.match(text, /1 links have no anchor text/);
  assert.match(text, /og:description, og:image/);
  assert.doesNotMatch(text, /visible words/);
  assert.doesNotMatch(visibleText('<body><p>a</p><script>b</script><style>c</style></body>'), /b|c/);
});

test('check_on_page: several pages, duplicates, a dead one, bad input', async () => {
  const page = t => `<html lang="en"><head><title>${t}</title><meta name="description" content="Same description for both pages, long enough to pass."></head><body><h1>H</h1></body></html>`;
  const { fetchImpl } = site({
    'https://x.com/a': [200, page('Same title on two pages'), html],
    'https://x.com/b': [200, page('Same title on two pages'), html],
  });
  const s = createServer({ fetchImpl });
  const r = (await call(s, 'check_on_page', { urls: ['https://x.com/a', 'x.com/b', 'https://x.com/gone'] })).result;
  const d = r.structuredContent;
  assert.equal(d.pages.length, 3);
  assert.equal(d.pages[2].status, 404);
  assert.deepEqual(d.pages[2].problems, ['The page answered HTTP 404.']);
  assert.equal(d.duplicates.length, 2);
  assert.match(d.duplicates[0], /Same title "same title on two pages" on https:\/\/x\.com\/a, https:\/\/x\.com\/b/);
  assert.match(r.content[0].text, /DUPLICATE: Same meta description/);
  assert.equal((await call(s, 'check_on_page', { urls: [] })).result.isError, true);
  assert.equal((await call(s, 'check_on_page', { urls: Array(11).fill('x.com') })).result.isError, true);
  assert.match((await call(s, 'check_on_page', { urls: ['x.com', 'ftp://y'] })).result.content[0].text, /^urls\[1\] must be/);
});

test('no tool description contains angle brackets (directory pages strip them)', async () => {
  const s = createServer({ fetchImpl: async () => new Response('', { status: 404 }) });
  const { tools } = (await s.onMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result;
  for (const t of tools) assert.doesNotMatch(t.description, /[<>]/, t.name);
});
