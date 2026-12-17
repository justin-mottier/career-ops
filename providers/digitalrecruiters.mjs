// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

// Digital Recruiters provider — the career sites French employers run on
// Digital Recruiters (digitalrecruiters.com), served on a branded domain such
// as jobs.exail.com. Target list: `tracked_companies:` (one entry per employer).
//
// The career site's own listing calls a public, no-auth JSON endpoint on a
// FIXED vendor host, keyed by the branded domain name:
//
//   POST https://api.digitalrecruiters.com/public/v1/careers-site/job-ads
//        ?domainName=jobs.exail.com&limit=100&page=1&locale=fr_FR
//   Content-Type: application/json
//   {"filters":{}}
//   → {"count":140,"items":[{"id":"4682419-56717029","job_ad_id":4682419,
//        "title":"…","contract":"CDD","location":"Couëron","job":"…",
//        "url":"4682419-responsable-transformation-hf-44220-coueron",
//        "career_domain":"jobs.exail.com","is_external":false, …}],
//      "filters":…,"viewport":…}
//
// `page` is 1-based; `limit` up to 100 per page here (200 also answered for a
// 140-posting tenant; 100 keeps pages small). An unknown domainName answers 400
// with a validation error. The public posting page is
// https://{career_domain}/{lang}/annonce/{url}. The list payload carries no
// date and no description, so neither is set (zero extra requests).
//
// No detect(): the branded domain has no vendor pattern to match, so a tenant
// is always wired explicitly:
//
//   - name: Exail
//     careers_url: https://jobs.exail.com
//     provider: digitalrecruiters
//     digitalrecruiters:
//       locale: fr_FR            # API locale (default fr_FR)
//       lang: fr                 # posting-page path prefix (default: locale's language)
//       excludeContracts: [Stage, Alternance]   # optional, matched on `contract`
//
// SSRF: every request goes to the literal API host above; the branded domain
// only travels as the `domainName` query value, after a strict hostname check.
// Posting URLs are built from a hostname that passes the same check.
// Redirects are never followed (`redirect: 'error'`).

const API_URL = 'https://api.digitalrecruiters.com/public/v1/careers-site/job-ads';
const PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 20; // 2,000 postings
const MAX_PAGES_CAP = 100;
const PAGE_DELAY_MS = 150;

// A bare DNS hostname: labels of [a-z0-9-], dot-separated, at least one dot.
const HOSTNAME_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** @param {unknown} host @returns {boolean} */
export function isValidHostname(host) {
  return typeof host === 'string' && HOSTNAME_RE.test(host);
}

/**
 * Resolve the tenant from a portals.yml entry. Only the hostname of
 * `careers_url` (or `api`) is used; its path, query and port are discarded.
 * @param {import('./_types.js').PortalEntry} entry
 * @returns {{domain: string, locale: string, lang: string, excludeContracts: string[]} | null}
 */
export function resolveConfig(entry) {
  const raw = entry?.careers_url || entry?.api || '';
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  const domain = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!isValidHostname(domain)) return null;
  const block = entry && typeof entry.digitalrecruiters === 'object' && entry.digitalrecruiters ? entry.digitalrecruiters : {};
  const locale = typeof block.locale === 'string' && /^[a-z]{2}(_[A-Z]{2})?$/.test(block.locale) ? block.locale : 'fr_FR';
  const lang = typeof block.lang === 'string' && /^[a-z]{2}$/.test(block.lang) ? block.lang : locale.slice(0, 2);
  const excludeContracts = Array.isArray(block.excludeContracts)
    ? block.excludeContracts.filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim().toLowerCase())
    : [];
  return { domain, locale, lang, excludeContracts };
}

/** @param {unknown} s @returns {string} */
function cleanText(s) {
  return decodeEntities(String(s ?? '').replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag))).replace(/\s+/g, ' ').trim();
}

/**
 * Map one job-ads response to {total, rows}. Throws on an envelope that is not
 * the documented shape, so a silent API change surfaces instead of reading as
 * an empty board. A malformed item is skipped, never thrown.
 * @param {any} json
 * @param {{domain: string, lang: string, excludeContracts: string[]}} cfg
 */
export function parseJobAds(json, cfg) {
  const items = json && Array.isArray(json.items) ? json.items : null;
  if (!items) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json;
    throw new Error(`digitalrecruiters: unexpected response shape (expected {items: []}, got ${got || 'empty object'})`);
  }
  const total = typeof json.count === 'number' ? json.count : null;
  const rows = [];
  let excluded = 0;
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const title = cleanText(item.title);
    const slug = typeof item.url === 'string' ? item.url.trim() : '';
    const id = item.id != null ? String(item.id) : slug;
    if (!title || !slug || !id) continue;
    const contract = cleanText(item.contract);
    if (contract && cfg.excludeContracts.includes(contract.toLowerCase())) {
      excluded++;
      continue;
    }
    const host = typeof item.career_domain === 'string' && isValidHostname(item.career_domain.toLowerCase())
      ? item.career_domain.toLowerCase()
      : cfg.domain;
    const encodedSlug = safeEncodeURIComponent(slug);
    if (encodedSlug === null) continue;
    rows.push({
      id,
      title,
      url: `https://${host}/${cfg.lang}/annonce/${encodedSlug}`,
      location: cleanText(item.location),
      contract,
    });
  }
  return { total, rows, excluded };
}

/** Resolve the page cap: a positive integer `max_pages` on the entry, capped. */
export function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/** @param {{domain: string, locale: string}} cfg @param {number} page */
export function buildPageUrl(cfg, page) {
  const q = new URLSearchParams({ domainName: cfg.domain, limit: String(PAGE_SIZE), page: String(page), locale: cfg.locale });
  return `${API_URL}?${q.toString()}`;
}

/** @type {Provider} */
export default {
  id: 'digitalrecruiters',

  async fetch(entry, ctx) {
    const cfg = resolveConfig(entry);
    if (!cfg) throw new Error(`digitalrecruiters: cannot resolve an https careers domain for ${entry?.name}`);

    const maxPages = resolveMaxPages(entry);
    const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const pagesToFetch = Math.min(maxPages, ctxCap);

    /** @type {import('./_types.js').Job[]} */
    const jobs = [];
    const seen = new Set();
    let total = null;
    let stopReason = 'complete';
    let page = 1;
    for (; page <= pagesToFetch; page++) {
      if (page > 1) await sleep(PAGE_DELAY_MS, ctx);
      let json;
      try {
        json = await fetchJsonWithRetry(ctx, buildPageUrl(cfg, page), {
          method: 'POST',
          redirect: 'error',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ filters: {} }),
        });
      } catch (err) {
        // First page failing means the tenant is broken (unknown domain,
        // blocked, endpoint moved): surface it rather than report "0 jobs".
        if (page === 1) throw err;
        console.error(`⚠️  digitalrecruiters: ${entry.name} truncated at page ${page} (${jobs.length}${total !== null ? ` of ${total}` : ''} jobs): ${err.message}`);
        stopReason = 'fetch-error';
        break;
      }
      const { total: pageTotal, rows } = parseJobAds(json, cfg);
      if (total === null) total = pageTotal;
      if (rows.length === 0 && (json.items?.length ?? 0) === 0) break;

      let fresh = 0;
      for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        fresh++;
        jobs.push({ title: row.title, url: row.url, company: entry.name, location: row.location, language: cfg.lang });
      }
      // Count raw items, not kept rows: an excluded-contract page still advances.
      const rawCount = json.items.length;
      if (fresh === 0 && rawCount > 0 && rows.length > 0) break; // server ignored `page`
      if (total !== null && page * PAGE_SIZE >= total) break;
      if (rawCount < PAGE_SIZE) break;
    }
    if (stopReason === 'complete' && page > pagesToFetch && pagesToFetch === maxPages) stopReason = 'cap';
    if (stopReason === 'cap') {
      console.error(`⚠️  digitalrecruiters: ${entry.name} truncated at max_pages=${maxPages} (${jobs.length}${total !== null ? ` of ${total}` : ''} jobs) — raise max_pages on this entry for more`);
    }
    if (stopReason === 'cap' || stopReason === 'fetch-error') /** @type {any} */ (jobs).digitalrecruitersTruncated = true;
    return jobs;
  },
};
