/**
 * Routing decision for Uptrends Http / Https / HttpCustom monitors.
 *
 * Uptrends' HTTP family covers three intents in one shape: pure URL
 * reachability, shallow API checks with headers / body / auth, and
 * HttpCustom pattern-matching checks that assert on response content.
 *
 * Checkly has two different primitives:
 *
 *   - UrlMonitor: pure URL reachability. GET only. Status code + SSL.
 *                 No headers, no body, no content assertions. Cheaper
 *                 and lighter — the right primitive when the Uptrends
 *                 monitor is only checking "is this URL up?".
 *
 *   - ApiCheck:   full request + response handling. Needed whenever the
 *                 source monitor uses anything UrlMonitor cannot carry.
 *
 * This file is the single source of truth for which construct a given
 * normalized monitor maps to. Anything UrlMonitor cannot express
 * (method ≠ GET, custom headers, request body, basic auth, HttpCustom
 * match patterns) forces ApiCheck.
 */

import type { NormalizedMonitor, UptrendsMonitor } from './types.ts';

/**
 * HttpCustom pattern-match configuration is Uptrends' answer to a
 * "shouldcontain" style content assertion. Its exact shape varies across
 * accounts (MatchPatterns, PatternMatches, DnsTestValue, etc.), so we
 * inspect a small set of raw-payload keys defensively and treat ANY
 * non-empty value as a content assertion that forces ApiCheck.
 */
const PATTERN_FIELDS = [
  'MatchPatterns',
  'PatternMatches',
  'PatternToMatch',
  'ExpectedPatterns',
  'AssertionPatterns',
] as const;

function hasAnyMatchPattern(raw: UptrendsMonitor): boolean {
  for (const key of PATTERN_FIELDS) {
    const value = raw[key] as unknown;
    if (Array.isArray(value) && value.length > 0) return true;
    if (typeof value === 'string' && value.trim().length > 0) return true;
  }
  return false;
}

function hasBasicAuth(raw: UptrendsMonitor): boolean {
  const user = (raw.UserName ?? '').trim();
  const authType = (raw.AuthenticationType ?? '').toString().trim();
  // Any non-empty UserName implies auth, as does an explicit AuthenticationType
  // other than "None" — Uptrends sometimes carries the type without a filled
  // username on inherited templates.
  if (user.length > 0) return true;
  if (authType && authType.toLowerCase() !== 'none') return true;
  return false;
}

export function shouldBeUrlMonitor(monitor: NormalizedMonitor): boolean {
  // Only Http / Https / HttpCustom are candidates; other types never land here.
  if (monitor.type !== 'Http' && monitor.type !== 'Https' && monitor.type !== 'HttpCustom') {
    return false;
  }

  const raw = monitor.raw;

  // UrlMonitor is GET-only. An explicit non-GET method forces ApiCheck;
  // a missing method is treated as GET (Uptrends' default).
  const method = (raw.HttpMethod ?? 'GET').toString().toUpperCase().trim();
  if (method && method !== 'GET') return false;

  // UrlMonitor has no headers field.
  if (Array.isArray(raw.RequestHeaders) && raw.RequestHeaders.length > 0) return false;

  // UrlMonitor has no body field.
  if (typeof raw.RequestBody === 'string' && raw.RequestBody.length > 0) return false;

  // UrlMonitor has no basicAuth field.
  if (hasBasicAuth(raw)) return false;

  // HttpCustom response-content assertions are ApiCheck territory.
  if (hasAnyMatchPattern(raw)) return false;

  return true;
}
