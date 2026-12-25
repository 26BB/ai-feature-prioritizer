import { OpenAI } from 'openai';
import { buildRicePrompt } from './prompts.js';
import { calcRice } from './scoring.js';

// Bolt optimization: Pre-allocate static sets & provider lists at module scope to eliminate per-request array allocations and enable O(1) set lookups
const HIGH_IMPACT_CATEGORIES = new Set(['AI/ML', 'Growth', 'Security']);
const VALID_SPRINTS = new Set(['NOW', 'NEXT', 'LATER']);
const SERVER_PROVIDERS = ['nvidia', 'gemini', 'groq', 'openai'];

// Security: Redact API keys and key patterns in log messages to prevent sensitive credential leakage in log streams (CWE-532)
const API_KEY_PATTERNS = /(?:sk-|gsk_|nvapi-|AIzaSy)[a-zA-Z0-9_\-=]{8,}/gi;

export function sanitizeLogMsg(msg, secretKey) {
  let str = typeof msg === 'object' && msg !== null
    ? (msg.stack || msg.message || String(msg))
    : String(msg || '');

  if (secretKey && typeof secretKey === 'string' && secretKey.length >= 6) {
    str = str.replaceAll(secretKey, '[REDACTED_KEY]');
  }

  for (let i = 0; i < SERVER_PROVIDERS.length; i++) {
    const key = PROVIDER_CONFIGS[SERVER_PROVIDERS[i]]?.envKey;
    if (key && typeof key === 'string' && key.length >= 6 && key !== 'dummy_key_for_build_phase') {
      str = str.replaceAll(key, '[REDACTED_KEY]');
    }
  }

  return str.replace(API_KEY_PATTERNS, '[REDACTED_KEY]');
}

// Security & Performance: Bounded cache prevents heap memory exhaustion DoS (CWE-400) from BYOK key accumulation
const MAX_CLIENT_CACHE_SIZE = 30;
const clientCache = new Map();

function getOpenAiClient(baseURL, apiKey) {
  const cacheKey = `${baseURL}:${apiKey}`;
  let client = clientCache.get(cacheKey);
  if (!client) {
    if (clientCache.size >= MAX_CLIENT_CACHE_SIZE) {
      const oldestKey = clientCache.keys().next().value;
      if (oldestKey) clientCache.delete(oldestKey);
    }
    client = new OpenAI({ baseURL, apiKey, timeout: 15000, maxRetries: 1 });
    clientCache.set(cacheKey, client);
  }
  return client;
}

/**
 * Parse an LLM score value strictly, rejecting null/undefined/booleans/objects/blank strings
 * so they fall back to the default instead of coercing to 0 or 1.
 */
function toBoundedScore(val, min, max, fallback) {
  if (typeof val !== 'number' && typeof val !== 'string') return fallback;
  if (typeof val === 'string' && !val.trim()) return fallback;
  const num = Number(val);
  return Number.isFinite(num) ? Math.max(min, Math.min(max, num)) : fallback;
}

// Provider endpoints configuration
const PROVIDER_CONFIGS = {
  nvidia: {
    baseURL: process.env.NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1',
    model: process.env.NVIDIA_MODEL || 'meta/llama-3.3-70b-instruct',
    envKey: process.env.NVIDIA_API_KEY,
  },
  gemini: {
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    model: 'gemini-1.5-flash',
    envKey: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY,
  },
  groq: {
    baseURL: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
    envKey: process.env.GROQ_API_KEY,
  },
  openai: {
    baseURL: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    envKey: process.env.OPENAI_API_KEY,
  },
};

/**
 * Deterministic fallback scoring engine when AI providers are rate-limited or unavailable
 */
export function calculateFallbackRice(features) {
  const items = Array.isArray(features) ? features : [];
  return items.map((f) => {
    const item = f && typeof f === 'object' ? f : {};
    const category = typeof item.category === 'string' ? item.category : 'Other';
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : 'Untitled Feature';
    const description = typeof item.description === 'string' ? item.description : '';

    // Bolt optimization: O(1) Set lookup using pre-allocated module set
    const isHighImpactCategory = HIGH_IMPACT_CATEGORIES.has(category);
    const reach = isHighImpactCategory ? 8 : 6;
    const impact = isHighImpactCategory ? 8 : 5;
    const confidence = 80;
    const effort = description.length > 100 ? 5 : 3;

    // Data Integrity & Consistency: Compute RICE score using centralized calcRice utility to prevent formula drift
    const rice_score = calcRice({ reach, impact, confidence, effort });

    let sprint = 'NEXT';
    if (rice_score > 500 && effort <= 5) sprint = 'NOW';
    else if (rice_score < 200 || effort > 7) sprint = 'LATER';

    return {
      name,
      reach,
      impact,
      confidence,
      effort,
      rice_score,
      sprint,
      reasoning: `Score computed via Fallback Engine for "${name}". High baseline estimated for ${category} with ${confidence}% confidence.`,
      risks: ['AI Rate Limit Fallback Enabled', 'Standard Heuristic Estimation'],
      category,
    };
  }).sort((a, b) => b.rice_score - a.rice_score);
}

/**
 * Helper to call an OpenAI-compatible endpoint
 */
async function callOpenAiCompatible({ baseURL, apiKey, model, prompt }) {
  // Bolt optimization: Reuse cached client instance to preserve HTTP agent / socket connection pools
  const client = getOpenAiClient(baseURL, apiKey);

  const completion = await client.chat.completions.create({
    model,
    messages: [
      {
        role: 'system',
        content: 'You are a senior AI Product Manager specializing in RICE prioritization frameworks. Always respond with valid JSON array only, no markdown formatting.',
      },
      {
        role: 'user',
        content: prompt,
      },
    ],
    temperature: 0.3,
    max_tokens: 2048,
  });

  const rawContent = completion.choices[0]?.message?.content?.trim();
  if (!rawContent) throw new Error('Empty response from model');

  // Strip optional markdown code fences and try full JSON parse before falling back to array slicing
  const cleanedContent = rawContent
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  let parsed;
  try {
    parsed = JSON.parse(cleanedContent);
  } catch {
    const startIndex = cleanedContent.indexOf('[');
    const endIndex = cleanedContent.lastIndexOf(']');
    if (startIndex === -1 || endIndex <= startIndex) {
      throw new Error('LLM response does not contain a valid JSON array');
    }
    parsed = JSON.parse(cleanedContent.substring(startIndex, endIndex + 1));
  }

  // Security: Extract array if LLM wraps array inside an object (e.g. { features: [...] })
  const scored = Array.isArray(parsed) ? parsed : (parsed?.features || parsed?.data || parsed?.items);

  if (
    !Array.isArray(scored) ||
    scored.length === 0 ||
    !scored.every((item) => item && typeof item === 'object' && !Array.isArray(item))
  ) {
    throw new Error('LLM response structure is not a valid non-empty array of objects');
  }

  // Security & Data Integrity: Map, sanitize, and bound fields from untrusted LLM responses (CWE-400 / CWE-20)
  const MAX_LLM_FEATURES = 10;
  const sanitized = scored.slice(0, MAX_LLM_FEATURES).map((f) => {
    const item = f && typeof f === 'object' ? f : {};
    // Security: Clamp LLM numerical outputs to valid RICE ranges to prevent out-of-bounds values or DoS via tiny effort division
    const reach = toBoundedScore(item.reach, 1, 10, 5);
    const impact = toBoundedScore(item.impact, 1, 10, 5);
    const confidence = toBoundedScore(item.confidence, 10, 100, 80);
    const effort = toBoundedScore(item.effort, 1, 10, 3);
    // Security & Data Integrity: Compute RICE score deterministically from sanitized components using centralized calcRice utility to prevent score spoofing or prompt injection (CWE-20)
    const rice_score = calcRice({ reach, impact, confidence, effort });

    const rawSprint = typeof item.sprint === 'string' ? item.sprint.trim() : 'LATER';
    // Bolt optimization: Fast-path exact lookup on pre-allocated module Set before calling .toUpperCase() to avoid redundant string allocations per feature
    const sprint = VALID_SPRINTS.has(rawSprint)
      ? rawSprint
      : (VALID_SPRINTS.has(rawSprint.toUpperCase()) ? rawSprint.toUpperCase() : 'LATER');

    const reasoning = typeof item.reasoning === 'string' ? item.reasoning.trim().slice(0, 1000) : '';
    const category = typeof item.category === 'string' ? item.category.trim().slice(0, 100) : 'Other';
    const risks = Array.isArray(item.risks)
      ? item.risks.map((r) => String(r).trim().slice(0, 200)).filter(Boolean).slice(0, 5)
      : [];

    return {
      name: String(item.name || 'Untitled Feature').trim().slice(0, 200),
      reach,
      impact,
      confidence,
      effort,
      rice_score,
      sprint,
      reasoning,
      risks,
      category,
    };
  });

  sanitized.sort((a, b) => b.rice_score - a.rice_score);
  return sanitized;
}

/**
 * Prioritize features using BYOK user key OR server provider fallback sequence
 */
export async function prioritizeFeatures({ features, userProvider, userApiKey }) {
  const prompt = buildRicePrompt(features);

  // 1. If User Provided BYOK Key for a specific provider (Security: skip if provider is 'auto' or invalid to prevent misrouting keys to wrong API endpoints)
  if (
    userApiKey &&
    userApiKey.trim() &&
    userProvider &&
    userProvider !== 'auto' &&
    Object.prototype.hasOwnProperty.call(PROVIDER_CONFIGS, userProvider)
  ) {
    const config = PROVIDER_CONFIGS[userProvider];
    const cleanKey = userApiKey.trim();
    try {
      const result = await callOpenAiCompatible({
        baseURL: config.baseURL,
        apiKey: cleanKey,
        model: config.model,
        prompt,
      });
      return { features: result, source: `BYOK (${userProvider.toUpperCase()})` };
    } catch (err) {
      // Security: Redact API keys from warning logs to prevent key leaks (CWE-532)
      console.warn(`BYOK (${userProvider}) failed:`, sanitizeLogMsg(err?.message ?? err, cleanKey));
      // Fall through to server providers or fallback
    }
  }

  // 2. Server Chain: Try NVIDIA -> Gemini -> Groq -> OpenAI
  for (const providerKey of SERVER_PROVIDERS) {
    const config = PROVIDER_CONFIGS[providerKey];
    const envKey = typeof config.envKey === 'string' ? config.envKey.trim() : '';
    if (envKey && envKey !== 'dummy_key_for_build_phase') {
      try {
        const result = await callOpenAiCompatible({
          baseURL: config.baseURL,
          apiKey: envKey,
          model: config.model,
          prompt,
        });
        return { features: result, source: `Server (${providerKey.toUpperCase()})` };
      } catch (err) {
        // Security: Redact server API keys from warning logs to prevent key leaks (CWE-532)
        console.warn(`Server provider (${providerKey}) failed:`, sanitizeLogMsg(err?.message ?? err, envKey));
      }
    }
  }

  // 3. Guaranteed Deterministic Fallback
  console.info('All AI providers exhausted. Using Deterministic RICE Engine.');
  const fallbackFeatures = calculateFallbackRice(features);
  return { features: fallbackFeatures, source: 'Offline Fallback Engine' };
}
