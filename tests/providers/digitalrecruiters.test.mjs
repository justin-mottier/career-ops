// tests/providers/digitalrecruiters.test.mjs — Digital Recruiters career-site job-ads API.
import { pass, fail, ROOT, captureConsoleErrors } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — digitalrecruiters (Digital Recruiters career-site job-ads API)');
try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/digitalrecruiters.mjs')).href);
  const dr = mod.default;
  const { resolveConfig, parseJobAds, buildPageUrl, isValidHostname, resolveMaxPages } = mod;

  if (dr.id === 'digitalrecruiters') pass('digitalrecruiters.id is "digitalrecruiters"');
  else fail(`digitalrecruiters.id is ${JSON.stringify(dr.id)}`);

  if (typeof dr.detect !== 'function') pass('digitalrecruiters has no detect() — branded domains are wired explicitly');
  else fail('digitalrecruiters should not define detect()');

  // resolveConfig — hostname only, defaults, config block.
  const c1 = resolveConfig({ careers_url: 'https://jobs.exail.com/fr/annonces?page=2' });
  if (c1 && c1.domain === 'jobs.exail.com' && c1.locale === 'fr_FR' && c1.lang === 'fr' && c1.excludeContracts.length === 0) pass('resolveConfig() keeps only the hostname and applies fr_FR/fr defaults');
  else fail(`resolveConfig() defaults wrong: ${JSON.stringify(c1)}`);
  const c2 = resolveConfig({ careers_url: 'https://Jobs.Example.com:8443/x', digitalrecruiters: { locale: 'en_GB', excludeContracts: ['Stage', ' Alternance ', 3] } });
  if (c2 && c2.domain === 'jobs.example.com' && c2.lang === 'en' && c2.excludeContracts.join('|') === 'stage|alternance') pass('resolveConfig() lowercases the host, drops the port, derives lang, normalizes excludeContracts');
  else fail(`resolveConfig() block wrong: ${JSON.stringify(c2)}`);
  if (resolveConfig({ careers_url: 'http://jobs.exail.com' }) === null) pass('resolveConfig() refuses a non-https careers_url');
  else fail('resolveConfig() accepted http');
  if (resolveConfig({ careers_url: 'https://127.0.0.1' }) === null && resolveConfig({ careers_url: 'not a url' }) === null) pass('resolveConfig() refuses an IP host and a malformed URL');
  else fail('resolveConfig() accepted an IP or malformed URL');
  if (resolveConfig({ careers_url: 'https://x.example.com', digitalrecruiters: { locale: 'fr_FR&evil=1' } })?.locale === 'fr_FR') pass('resolveConfig() ignores a malformed locale');
  else fail('resolveConfig() kept a malformed locale');

  if (isValidHostname('jobs.exail.com') && !isValidHostname('jobs.exail.com.') && !isValidHostname('evil.com/x') && !isValidHostname('localhost')) pass('isValidHostname() accepts a dotted DNS name only');
  else fail('isValidHostname() wrong');

  // buildPageUrl — fixed vendor host, domain only as a query value.
  const u = new URL(buildPageUrl({ domain: 'jobs.exail.com', locale: 'fr_FR' }, 2));
  if (u.origin === 'https://api.digitalrecruiters.com' && u.pathname === '/public/v1/careers-site/job-ads' && u.searchParams.get('domainName') === 'jobs.exail.com' && u.searchParams.get('page') === '2' && u.searchParams.get('limit') === '100') pass('buildPageUrl() targets the fixed API host with domainName/page/limit/locale');
  else fail(`buildPageUrl() wrong: ${u.href}`);

  // parseJobAds — real items captured from jobs.exail.com (2026-11-17), plus edge cases.
  const cfg = { domain: 'jobs.exail.com', lang: 'fr', excludeContracts: ['stage'] };
  const real = {
    count: 140,
    items: [
      { id: '4691059-56704563', job_ad_id: 4691059, title: 'Ingénieur Système - Spatial - H/F', contract: 'CDI', location: 'Saint-Germain-en-Laye', job: 'Ingénierie', url: '4691059-ingenieur-systeme-spatial-hf-78100-saint-germain-en-laye', career_domain: 'jobs.exail.com', is_external: false, is_aggregated: false, careers_site_url: null },
      { id: '4694157-56717525', job_ad_id: 4694157, title: 'Contrôleur de gestion H/F', contract: 'CDI', location: 'La Garde', job: 'Finance', url: '4694157-controleur-de-gestion-hf-83130-la-garde', career_domain: 'jobs.exail.com', is_external: false, is_aggregated: false, careers_site_url: null },
      { id: '4605681-1', title: 'Development of a Log Analysis Application for an Embedded Electronic System', contract: 'Stage', location: 'Mouscron', url: '4605681-development-of-a-log-analysis-application-for-an-embedded-electronic-system-7700-mouscron', career_domain: 'jobs.exail.com' },
      { id: '9-9', title: 'R&amp;D <b>Engineer</b>', contract: 'CDI', location: 'Mouscron', url: '9-rd-engineer-7700-mouscron', career_domain: 'evil.com/redirect' },
      { id: '8-8', title: '', url: 'no-title' },
      { id: '7-7', title: 'No slug' },
      null,
    ],
  };
  const { total, rows, excluded } = parseJobAds(real, cfg);
  if (total === 140 && rows.length === 3 && excluded === 1) pass('parseJobAds() reads count, skips malformed items, excludes configured contracts');
  else fail(`parseJobAds() wrong: total=${total} rows=${rows.length} excluded=${excluded}`);
  if (rows[0]?.url === 'https://jobs.exail.com/fr/annonce/4691059-ingenieur-systeme-spatial-hf-78100-saint-germain-en-laye' && rows[0].location === 'Saint-Germain-en-Laye') pass('parseJobAds() builds https://{domain}/{lang}/annonce/{slug}');
  else fail(`parseJobAds() url wrong: ${JSON.stringify(rows[0])}`);
  if (rows[2]?.title === 'R&D Engineer' && rows[2].url.startsWith('https://jobs.exail.com/')) pass('parseJobAds() decodes entities, strips tags, falls back to the tenant host for an invalid career_domain');
  else fail(`parseJobAds() cleanup/fallback wrong: ${JSON.stringify(rows[2])}`);

  for (const bad of [{}, { items: null }, { items: {} }, '', 3, null]) {
    let threw = false;
    try { parseJobAds(bad, cfg); } catch { threw = true; }
    if (!threw) { fail(`parseJobAds() accepted a bad envelope: ${JSON.stringify(bad)}`); break; }
  }
  pass('parseJobAds() throws on an envelope without an items array');
  if (parseJobAds({ count: 0, items: [] }, cfg).rows.length === 0) pass('parseJobAds() returns [] for an empty board');
  else fail('parseJobAds() empty board wrong');

  if (resolveMaxPages({}) === 20 && resolveMaxPages({ max_pages: 3 }) === 3 && resolveMaxPages({ max_pages: 10_000 }) === 100) pass('resolveMaxPages() defaults to 20, honours and caps max_pages');
  else fail('resolveMaxPages() wrong');

  // fetch — POSTs to the API, paginates until count, dedups, never follows redirects.
  const mk = (n) => ({ id: `${n}-1`, title: `Job ${n}`, contract: 'CDI', location: 'Mouscron', url: `${n}-job-${n}-7700-mouscron`, career_domain: 'jobs.example.com' });
  const pages = [
    { count: 150, items: Array.from({ length: 100 }, (_, i) => mk(i + 1)) },
    { count: 150, items: [mk(100), ...Array.from({ length: 49 }, (_, i) => mk(i + 101))] },
  ];
  let calls = 0;
  const seenOpts = [];
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      seenOpts.push({ url, opts });
      const p = Number(new URL(url).searchParams.get('page'));
      if (p !== calls + 1) throw new Error('bad page number');
      return pages[calls++] ?? { count: 150, items: [] };
    },
  };
  const jobs = await dr.fetch({ name: 'ExampleCo', careers_url: 'https://jobs.example.com' }, ctx);
  if (jobs.length === 149 && calls === 2 && new Set(jobs.map((j) => j.url)).size === 149) pass('fetch() paginates by page until count and dedups across pages');
  else fail(`fetch() returned ${jobs.length} jobs after ${calls} calls`);
  const o = seenOpts[0]?.opts;
  if (o && o.method === 'POST' && o.redirect === 'error' && JSON.parse(o.body).filters && new URL(seenOpts[0].url).hostname === 'api.digitalrecruiters.com') pass('fetch() POSTs {filters:{}} to the fixed API host with redirect: error');
  else fail(`fetch() request wrong: ${JSON.stringify(seenOpts[0])}`);
  if (jobs[0]?.company === 'ExampleCo' && jobs[0].language === 'fr' && jobs[0].location === 'Mouscron') pass('fetch() sets company, location and language');
  else fail(`fetch() job shape wrong: ${JSON.stringify(jobs[0])}`);

  // ctx.maxPages (verify-portals probe) stops after one page.
  let probeCalls = 0;
  await dr.fetch({ name: 'ExampleCo', careers_url: 'https://jobs.example.com' }, { maxPages: 1, sleep: async () => {}, fetchJson: async () => { probeCalls++; return pages[0]; } });
  if (probeCalls === 1) pass('fetch() honours ctx.maxPages for liveness probes');
  else fail(`fetch() probe made ${probeCalls} calls`);

  // A first-page failure surfaces; a later-page failure keeps what was collected.
  let threw = false;
  try { await dr.fetch({ name: 'X', careers_url: 'https://jobs.example.com' }, { sleep: async () => {}, fetchJson: async () => { const e = new Error('HTTP 400'); /** @type {any} */ (e).status = 400; throw e; } }); } catch { threw = true; }
  if (threw) pass('fetch() rethrows a first-page failure');
  else fail('fetch() swallowed a first-page failure');
  let n = 0;
  const { result: partial } = await captureConsoleErrors(() => dr.fetch({ name: 'X', careers_url: 'https://jobs.example.com' }, { sleep: async () => {}, fetchJson: async () => { if (n++ === 0) return pages[0]; const e = new Error('HTTP 400'); /** @type {any} */ (e).status = 400; throw e; } }));
  if (Array.isArray(partial) && partial.length === 100 && /** @type {any} */ (partial).digitalrecruitersTruncated === true) pass('fetch() keeps earlier pages and flags truncation on a later-page failure');
  else fail(`fetch() partial wrong: ${partial?.length}`);

  // Unresolvable entry fails before any request.
  let reqs = 0;
  let threw2 = false;
  try { await dr.fetch({ name: 'X', careers_url: 'http://jobs.example.com' }, { sleep: async () => {}, fetchJson: async () => { reqs++; return {}; } }); } catch { threw2 = true; }
  if (threw2 && reqs === 0) pass('fetch() refuses an unresolvable entry before any network call');
  else fail(`fetch() unresolvable entry: threw=${threw2} reqs=${reqs}`);
} catch (err) {
  fail(`digitalrecruiters provider test crashed: ${err?.stack || err}`);
}
