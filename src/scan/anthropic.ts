// PLAN.md §4.3 tier 1 / §11 — the Anthropic BYOK client. Same privacy story as
// the Gemini path: the key lives in this browser, the photo goes straight from
// the device to Anthropic, and nothing touches our servers.
//
// The SDK is loaded with a dynamic import on purpose. It is ~105 KB gzipped —
// more than half of everything else the app ships — and only the handful of
// people who bring an Anthropic key ever need it, so it stays out of the main
// bundle and loads on the first scan that actually uses it.
import { ANTHROPIC_RESPONSE_SCHEMA, PROMPT, type RawExtraction } from './contract'
import { ANTHROPIC_ASSIGN_SCHEMA, type RawAssign } from './assignContract'
import { ScanError } from './errors'
import { rawToScanResult } from './gemini'
import type { ScanResult } from '../lib/types'

/** A scan that hasn't answered in this long is effectively dead. */
const SCAN_TIMEOUT_MS = 40_000

// Receipt extraction is mechanical: the answer is on the paper, there is
// nothing to reason about. Thinking can't be switched off on the current
// models, so the lever is effort — and its default is `medium`, which spends
// seconds the person standing at the till does not have.
const EFFORT = 'low'

/**
 * Fallback list. validateAnthropicKey replaces it with what the key can
 * actually reach, so a model retired after this ships can't brick scanning.
 * Opus is the default because it is the most capable; the cheaper tiers are
 * one tap away in Settings for anyone who would rather pay less per bill.
 */
export const ANTHROPIC_MODELS = [
  { id: 'claude-opus-5-6', label: 'Opus 5.6 (most capable)' },
  { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6 (balanced)' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5 (cheapest)' },
]

type AnthropicClient = import('@anthropic-ai/sdk').default

async function client(key: string): Promise<AnthropicClient> {
  const { default: Anthropic } = await import('@anthropic-ai/sdk')
  // dangerouslyAllowBrowser sends `anthropic-dangerous-direct-browser-access`,
  // without which the API refuses any request carrying an Origin header. The
  // name warns about shipping YOUR key in a page; here the key is the user's
  // own, typed on their device, which is the case it exists for.
  return new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, timeout: SCAN_TIMEOUT_MS })
}

/**
 * Some organizations (legacy zero-data-retention, HIPAA readiness) forbid
 * browser-origin requests outright. That comes back as a 401 with a valid key,
 * so it must never be mistaken for a bad one — §11 auto-clears on auth
 * failures, and clearing a working key here would be a maddening bug.
 */
function isCorsBlock(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e)
  return /CORS requests are not allowed for this Organization/i.test(msg)
}

/** Map an SDK error onto the router's vocabulary. */
async function toScanError(e: unknown): Promise<ScanError> {
  const { default: Anthropic } = await import('@anthropic-ai/sdk')
  const detail = e instanceof Error ? e.message.slice(0, 200) : undefined
  if (e instanceof Anthropic.AuthenticationError) {
    return isCorsBlock(e)
      ? new ScanError('cors', undefined, detail)
      : new ScanError('auth', undefined, detail)
  }
  if (e instanceof Anthropic.PermissionDeniedError) return new ScanError('auth', undefined, detail)
  if (e instanceof Anthropic.RateLimitError) return new ScanError('quota', undefined, detail)
  if (e instanceof Anthropic.APIConnectionTimeoutError) {
    return new ScanError('network', undefined, `no answer after ${SCAN_TIMEOUT_MS / 1000}s`)
  }
  // 400 with a credit balance message is a billing wall, not a broken key —
  // same practical meaning to the user as being out of quota.
  if (e instanceof Anthropic.BadRequestError && /credit balance|billing/i.test(detail ?? '')) {
    return new ScanError('quota', undefined, detail)
  }
  return new ScanError('network', undefined, detail)
}

/** Pull the JSON out of a structured-output response, or say why there isn't any. */
function readStructured<T>(msg: {
  content: { type: string; text?: string }[]
  stop_reason?: string | null
  stop_details?: { explanation?: string | null } | null
}): T {
  // Both of these are HTTP 200 with no usable payload, so they only surface if
  // we check: the model declined, or it never produced schema-valid output.
  if (msg.stop_reason === 'refusal') {
    throw new ScanError('parse', undefined, msg.stop_details?.explanation ?? 'the model declined this image')
  }
  if (msg.stop_reason === 'schema_enforcement_failed') {
    throw new ScanError('parse', undefined, "the model's answer didn't match the expected shape")
  }
  const text = msg.content
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
  if (!text) throw new ScanError('parse', undefined, `empty response (stop: ${msg.stop_reason ?? 'none'})`)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new ScanError('parse', undefined, 'bad JSON')
  }
}

/** Tier 1 — browser → Anthropic directly. */
export async function scanWithAnthropicKey(
  base64Jpeg: string,
  key: string,
  model: string,
): Promise<ScanResult> {
  let msg
  try {
    const c = await client(key)
    msg = await c.messages.create({
      model,
      max_tokens: 16_000,
      output_config: {
        effort: EFFORT,
        format: { type: 'json_schema', schema: ANTHROPIC_RESPONSE_SCHEMA },
      },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: base64Jpeg } },
            { type: 'text', text: PROMPT },
          ],
        },
      ],
    })
  } catch (e) {
    console.error('[splitty] Anthropic scan failed:', e)
    throw await toScanError(e)
  }
  return rawToScanResult(readStructured<RawExtraction>(msg), 'anthropic-user')
}

/** Chat-to-assignment on the user's own Anthropic key. */
export async function assignWithAnthropicKey(
  prompt: string,
  key: string,
  model: string,
): Promise<RawAssign> {
  let msg
  try {
    const c = await client(key)
    msg = await c.messages.create({
      model,
      max_tokens: 16_000,
      output_config: {
        effort: EFFORT,
        format: { type: 'json_schema', schema: ANTHROPIC_ASSIGN_SCHEMA },
      },
      messages: [{ role: 'user', content: prompt }],
    })
  } catch (e) {
    const mapped = await toScanError(e)
    // AssignChat speaks in plain sentences, not ScanError reasons.
    throw new Error(mapped.reason === 'cors' ? 'cors' : mapped.message)
  }
  return readStructured<RawAssign>(msg)
}

/**
 * §11 — validate on paste. Listing models costs zero tokens, proves the key
 * reaches the API from THIS browser (so an org CORS block shows up here rather
 * than mid-scan), and returns what the key can actually use.
 */
export async function validateAnthropicKey(
  key: string,
): Promise<{ ok: boolean; models: string[]; reason?: 'cors' }> {
  try {
    const c = await client(key)
    const page = await c.models.list({ limit: 100 })
    const models = page.data
      .map((m) => m.id)
      .filter((id) => /^claude-/.test(id))
      // newest families first, matching how the Gemini list is ordered
      .sort((a, b) => b.localeCompare(a))
    return { ok: true, models }
  } catch (e) {
    return isCorsBlock(e) ? { ok: false, models: [], reason: 'cors' } : { ok: false, models: [] }
  }
}
