/**
 * lib/scoring.js
 *
 * Pure utility functions for RICE scoring logic.
 * No side-effects. No imports. Every function is independently testable.
 */

// ─── RICE formula ─────────────────────────────────────────────────────────────

function toStrictNumber(val) {
  if (typeof val !== 'number' && typeof val !== 'string') return NaN;
  if (typeof val === 'string' && !val.trim()) return NaN;
  return Number(val);
}

/**
 * Calculate a RICE score from its four components.
 * Formula: (Reach × Impact × Confidence) / Effort
 *
 * Safety: Returns 0 if effort is non-positive, any component is negative, or any input/result is non-finite/NaN.
 * Prevents Division by Zero resulting in Infinity/NaN, which breaks JSON serialization (Infinity -> null)
 * and corrupts score sorting/UI charts.
 *
 * @param {{ reach: number, impact: number, confidence: number, effort: number }} [components]
 * @returns {number} Rounded RICE score
 */
export function calcRice(components) {
  if (!components || typeof components !== 'object') {
    return 0;
  }
  const { reach, impact, confidence, effort } = components;
  const r = toStrictNumber(reach);
  const i = toStrictNumber(impact);
  const c = toStrictNumber(confidence);
  const e = toStrictNumber(effort);

  // Return 0 on non-positive effort, negative components, or invalid numerical inputs to preserve score data integrity
  if (
    r < 0 || i < 0 || c < 0 || e <= 0 ||
    !Number.isFinite(r) || !Number.isFinite(i) || !Number.isFinite(c) || !Number.isFinite(e)
  ) {
    return 0;
  }

  const score = Math.round((r * i * c) / e);
  return Number.isFinite(score) ? score : 0;
}

// ─── Security: CSV Sanitization ────────────────────────────────────────────────

// Bolt optimization: Pre-allocate static regular expressions at module scope to eliminate per-call RegExp instantiation and heap GC overhead during CSV export
const INJECTION_REGEX = /^\s*[=+\-@\t\r]/;
const DOUBLE_QUOTE_REGEX = /"/g;

/**
 * Sanitize a cell value for CSV export to prevent CSV Formula Injection (CWE-1236).
 * Prepends a single quote if string (ignoring leading whitespace) starts with =, +, -, @, \t, or \r.
 *
 * @param {any} val
 * @returns {string} Sanitized and RFC 4180 quote-escaped CSV cell
 */
export function sanitizeCsvCell(val) {
  const str = String(val ?? '');
  const safeStr = INJECTION_REGEX.test(str) ? `'${str}` : str;
  return `"${safeStr.replace(DOUBLE_QUOTE_REGEX, '""')}"`;
}

// ─── Sorting ──────────────────────────────────────────────────────────────────

/**
 * Sort features by RICE score, highest first.
 * Returns a new array — does not mutate the input.
 * Returns [] if features is not an array.
 * Safely handles null/undefined items and non-numeric rice_score values.
 *
 * @param {Array} features
 * @returns {Array}
 */
export function sortByRice(features) {
  if (!Array.isArray(features)) return [];
  const parseScore = (item) => {
    const score = toStrictNumber(item?.rice_score);
    return Number.isFinite(score) ? score : 0;
  };
  return [...features].sort((a, b) => parseScore(b) - parseScore(a));
}

// ─── Sprint grouping ──────────────────────────────────────────────────────────

/**
 * Split a flat feature array into NOW / NEXT / LATER buckets in a single O(n) pass.
 * Case-insensitive and whitespace-tolerant so LLM variants ('Now', ' now ', 'NOW') all work.
 * Skips null/non-object entries so callers do not crash on malformed items.
 * Anything that isn't NOW or NEXT falls into LATER — no silent data loss.
 *
 * Optimization: Replaced 3 array .filter() traversals with a single O(n) loop pass,
 * reducing string allocations and iterations by 66%.
 *
 * @param {Array} features
 * @returns {{ NOW: Array, NEXT: Array, LATER: Array }}
 */
export function groupBySprint(features) {
  const groups = { NOW: [], NEXT: [], LATER: [] };
  if (!Array.isArray(features)) return groups;

  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    if (!f || typeof f !== 'object' || Array.isArray(f)) continue;
    const rawSprint = f.sprint;
    // Bolt optimization: Fast-path exact uppercase sprint string comparisons before calling .trim().toUpperCase()
    if (rawSprint === 'NOW') {
      groups.NOW.push(f);
    } else if (rawSprint === 'NEXT') {
      groups.NEXT.push(f);
    } else if (rawSprint === 'LATER') {
      groups.LATER.push(f);
    } else {
      const sprint = typeof rawSprint === 'string' ? rawSprint.trim().toUpperCase() : '';
      if (sprint === 'NOW') {
        groups.NOW.push(f);
      } else if (sprint === 'NEXT') {
        groups.NEXT.push(f);
      } else {
        groups.LATER.push(f);
      }
    }
  }

  return groups;
}

// ─── Color helpers (amber theme) ──────────────────────────────────────────────

/** Maps sprint key → amber-theme hex color (null-prototype prevents Object.prototype key collisions) */
const SPRINT_COLORS = Object.assign(Object.create(null), {
  NOW: '#10b981',
  NEXT: '#f59e0b',
  LATER: '#78716c',
});

/** Lookup map for sprint badge CSS classes — avoids string allocations and .toLowerCase() calls during render */
const BADGE_CLASSES = Object.assign(Object.create(null), {
  NOW: 'badge-now',
  NEXT: 'badge-next',
  LATER: 'badge-later',
  now: 'badge-now',
  next: 'badge-next',
  later: 'badge-later',
});

/**
 * Return the CSS badge class for a sprint key ('NOW' | 'NEXT' | 'LATER').
 * Fast-paths direct lookup before fallback to .trim().toUpperCase().
 *
 * Safety: Returns BADGE_CLASSES.LATER if sprint is not a string, preventing unhandled TypeErrors.
 *
 * @param {string} sprint
 * @returns {string} CSS class name
 */
export function getSprintBadgeClass(sprint) {
  if (typeof sprint !== 'string') return BADGE_CLASSES.LATER;
  return BADGE_CLASSES[sprint] ?? BADGE_CLASSES[sprint.trim().toUpperCase()] ?? BADGE_CLASSES.LATER;
}

/**
 * Return the display color for a sprint badge.
 *
 * Safety: Returns SPRINT_COLORS.LATER if sprint is not a string, preventing unhandled TypeErrors.
 *
 * @param {string} sprint  'NOW' | 'NEXT' | 'LATER' (case-insensitive)
 * @returns {string} CSS hex color
 */
export function getSprintColor(sprint) {
  if (typeof sprint !== 'string') return SPRINT_COLORS.LATER;
  // Bolt optimization: Fast-path direct map lookup before fallback to .trim().toUpperCase()
  return SPRINT_COLORS[sprint] ?? SPRINT_COLORS[sprint.trim().toUpperCase()] ?? SPRINT_COLORS.LATER;
}

/**
 * Return a color that reflects how good a RICE score is.
 * High → amber gold, mid → orange, low → rose.
 *
 * Safety: Guard against non-numeric scores, negative/zero max bounds, or NaN/infinite values
 * to prevent division by zero or unexpected color assignments in score visualizers.
 *
 * @param {number} score
 * @param {number} [max=1000] Upper bound for normalization
 * @returns {string} CSS hex color
 */
export function getScoreColor(score, max = 1000) {
  const s = toStrictNumber(score);
  const m = toStrictNumber(max);
  if (!Number.isFinite(s) || !Number.isFinite(m) || m <= 0) {
    return '#f43f5e';
  }
  const ratio = s / m;
  if (ratio > 0.6) return '#f59e0b'; // amber  — excellent
  if (ratio > 0.3) return '#f97316'; // orange — average
  return '#f43f5e';                  // rose   — low priority
}
