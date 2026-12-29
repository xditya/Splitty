// PLAN.md §11 (BYOK), §7.5 (per-device charge-mode defaults), §10.1 (VPA in localStorage only).
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { ChargeKind, SplitMode } from '../lib/types'

/** Which AI the user brought their own key for. */
export type Provider = 'gemini' | 'anthropic'

// The Gemini slot keeps its original name so nobody who already pasted a key
// gets silently logged out by this file growing a second provider.
const KEY_LS: Record<Provider, string> = {
  gemini: 'splitty:gemini-key',
  anthropic: 'splitty:anthropic-key',
}

/** §11 — "Remember on this device" → localStorage vs sessionStorage. */
export function getKey(provider: Provider): string | null {
  const k = KEY_LS[provider]
  return localStorage.getItem(k) ?? sessionStorage.getItem(k)
}
export function setKey(provider: Provider, key: string, remember: boolean) {
  clearKey(provider)
  ;(remember ? localStorage : sessionStorage).setItem(KEY_LS[provider], key)
}
export function clearKey(provider: Provider) {
  localStorage.removeItem(KEY_LS[provider])
  sessionStorage.removeItem(KEY_LS[provider])
}

/**
 * The key the next AI call will use, with the provider it belongs to — null
 * when BYOK is off, which drops the caller to the shared tier. Only the
 * SELECTED provider counts: picking Anthropic and leaving it blank means the
 * shared tier, not a silent fall back to a Gemini key the user didn't choose.
 */
export function activeKey(): { provider: Provider; key: string } | null {
  const provider = useSettings.getState().provider
  const key = getKey(provider)
  return key ? { provider, key } : null
}

/** The model id for whichever provider is selected. */
export function activeModel(): string {
  const s = useSettings.getState()
  return s.provider === 'anthropic' ? s.anthropicModel : s.geminiModel
}

interface SettingsState {
  provider: Provider
  geminiModel: string
  anthropicModel: string
  /** Per provider, from the key's own model list; [] = use the fallback constants. */
  availableModels: Partial<Record<Provider, string[]>>
  alwaysOnDevice: boolean // §14 — the toggle that makes the privacy copy true
  payerVpa: string
  payerName: string
  chargeModeDefaults: Partial<Record<ChargeKind, SplitMode>>
  tesseractBannerDismissed: boolean
  installPromptSeen: boolean // the one-time post-flow install nudge
  setProvider: (p: Provider) => void
  setModel: (provider: Provider, m: string) => void
  setAvailableModels: (provider: Provider, ids: string[]) => void
  setAlwaysOnDevice: (v: boolean) => void
  setPayerVpa: (v: string) => void
  setPayerName: (v: string) => void
  rememberChargeMode: (kind: ChargeKind, mode: SplitMode) => void
  dismissTesseractBanner: () => void
  markInstallPromptSeen: () => void
}

// Fallback list only — Settings fetches the key's real model list (ListModels)
// so retired IDs (e.g. the 2.5 family, closed to new users) can't brick scans.
// 3.6-flash is the default: measured ~2.6s for extraction, while 3.5-flash-lite
// was observed hanging >60s on 2026-07-31 (even on trivial prompts).
export const MODELS = [
  { id: 'gemini-3.6-flash', label: 'Flash 3.6 (fast + accurate)' },
  { id: 'gemini-3.5-flash-lite', label: 'Flash-Lite 3.5 (most free quota)' },
]

/**
 * v1: retire persisted 2.5-family ids (closed to new users, 404s)
 * v2: move everyone off 3.5-flash-lite — it was the old default and was
 *     hanging server-side; users can still reselect it in Settings
 * v3: BYOK grew a second provider, so the single `model` and the single
 *     `availableModels` list became per-provider
 *
 * Exported so the upgrade path is testable: everyone who has ever pasted a
 * Gemini key has a v2 record on disk, and losing their model choice (or their
 * key) to a bad migration would be the worst possible way to ship this.
 */
export function migrateSettings(persisted: unknown, version: number): SettingsState {
  const s = persisted as Partial<SettingsState> & {
    model?: string
    availableModels?: string[] | Partial<Record<Provider, string[]>>
  }
  if (version < 3) {
    const legacy = s.model
    s.geminiModel =
      legacy && !/^gemini-2\.5|^gemini-3\.5-flash-lite$/.test(legacy) ? legacy : MODELS[0].id
    s.availableModels = Array.isArray(s.availableModels)
      ? { gemini: s.availableModels }
      : (s.availableModels ?? {})
    s.anthropicModel ??= 'claude-opus-5-6'
    s.provider ??= 'gemini'
    delete s.model
  }
  return s as SettingsState
}

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      provider: 'gemini',
      geminiModel: MODELS[0].id,
      anthropicModel: 'claude-opus-5-6',
      availableModels: {},
      alwaysOnDevice: false,
      payerVpa: '',
      payerName: '',
      chargeModeDefaults: {},
      tesseractBannerDismissed: false,
      installPromptSeen: false,
      setProvider: (provider) => set({ provider }),
      setModel: (provider, m) =>
        set(provider === 'anthropic' ? { anthropicModel: m } : { geminiModel: m }),
      setAvailableModels: (provider, ids) =>
        set((s) => ({ availableModels: { ...s.availableModels, [provider]: ids } })),
      setAlwaysOnDevice: (alwaysOnDevice) => set({ alwaysOnDevice }),
      setPayerVpa: (payerVpa) => set({ payerVpa }),
      setPayerName: (payerName) => set({ payerName }),
      rememberChargeMode: (kind, mode) =>
        set((s) => ({ chargeModeDefaults: { ...s.chargeModeDefaults, [kind]: mode } })),
      dismissTesseractBanner: () => set({ tesseractBannerDismissed: true }),
      markInstallPromptSeen: () => set({ installPromptSeen: true }),
    }),
    {
      name: 'splitty:settings',
      version: 3,
      migrate: migrateSettings,
    },
  ),
)
