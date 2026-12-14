/**
 * Shared conversion primitives used across the Uptrends → Checkly generators.
 *
 * Mirrors the datadog migrator's src/shared/utils.ts. Kept intentionally
 * small for now — add helpers here as generators grow, never inline them
 * in a numbered step script.
 */

const VALID_FREQUENCIES = [1, 2, 5, 10, 15, 30, 60, 120, 360, 720, 1440];

/**
 * Map an Uptrends CheckInterval (minutes) to a Checkly Frequency constant.
 * Uptrends intervals come in 1, 5, 10, 15, 30, 60 ... granularity; non-matching
 * values are rounded UP to the next supported frequency so we never widen the
 * observation window relative to the source.
 */
export function convertFrequency(minutes: number | undefined): string {
  if (!minutes || minutes <= 0) return 'EVERY_10M';
  const snapped = VALID_FREQUENCIES.find(f => f >= minutes) ?? 1440;
  return frequencyToConstName(snapped);
}

function frequencyToConstName(minutes: number): string {
  switch (minutes) {
    case 1: return 'EVERY_1M';
    case 2: return 'EVERY_2M';
    case 5: return 'EVERY_5M';
    case 10: return 'EVERY_10M';
    case 15: return 'EVERY_15M';
    case 30: return 'EVERY_30M';
    case 60: return 'EVERY_1H';
    case 120: return 'EVERY_2H';
    case 360: return 'EVERY_6H';
    case 720: return 'EVERY_12H';
    case 1440: return 'EVERY_24H';
    default: return 'EVERY_10M';
  }
}

/**
 * Derive a URL-safe, uniqueness-guaranteed Checkly logical id from the
 * monitor's name + Uptrends GUID. Suffix is the last 12 chars of the GUID
 * so two same-name monitors never collapse to one id.
 */
export function uniqueLogicalId(prefix: string, name: string, guid: string): string {
  const base = sanitizeSlug(name);
  const suffix = guid.replace(/-/g, '').slice(-12).toLowerCase();
  return `${prefix}-${base}-${suffix}`;
}

/**
 * Filename for a generated .check.ts. Same rule as the logical id, but
 * keeps the GUID suffix for traceability and conflict avoidance.
 */
export function sanitizeFilename(name: string, guid: string): string {
  const base = sanitizeSlug(name);
  const suffix = guid.replace(/-/g, '').slice(-12).toLowerCase();
  return `${base}-${suffix}`;
}

export function sanitizeSlug(s: string): string {
  const lower = s.toLowerCase();
  const stripped = lower
    .normalize('NFKD')
    .replace(/[^a-z0-9\s\-_]/g, '')
    .replace(/[\s\-_]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return stripped || 'unnamed-monitor';
}

/**
 * Escape a string for interpolation inside a double-quoted TypeScript literal
 * emitted by a generator. Mirrors the Datadog migrator's `escapeString`.
 */
export function escapeString(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');
}

/**
 * Serialize an array of strings as a TypeScript array literal.
 */
export function tsStringArray(values: string[]): string {
  return `[${values.map(v => `"${escapeString(v)}"`).join(', ')}]`;
}
