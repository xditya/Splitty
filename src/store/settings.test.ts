// Everyone who has ever pasted a Gemini key has a v2 record on disk. Losing
// their model choice — or worse, their provider — to a bad migration would be
// the worst possible way to ship a second provider.
import { describe, expect, it } from 'vitest'
import { migrateSettings, MODELS } from './settings'

describe('migrateSettings v2 → v3', () => {
  it('moves the single `model` onto the Gemini slot', () => {
    const next = migrateSettings({ model: 'gemini-3.6-flash', payerVpa: 'ann@okbank' }, 2)
    expect(next.geminiModel).toBe('gemini-3.6-flash')
    expect(next).not.toHaveProperty('model')
  })

  it('keeps everything unrelated to the provider split', () => {
    const next = migrateSettings(
      { model: 'gemini-3.6-flash', payerVpa: 'ann@okbank', alwaysOnDevice: true },
      2,
    )
    expect(next.payerVpa).toBe('ann@okbank')
    expect(next.alwaysOnDevice).toBe(true)
  })

  it('still retires the model ids v1 and v2 were written to retire', () => {
    expect(migrateSettings({ model: 'gemini-2.5-flash' }, 2).geminiModel).toBe(MODELS[0].id)
    expect(migrateSettings({ model: 'gemini-3.5-flash-lite' }, 2).geminiModel).toBe(MODELS[0].id)
  })

  it('reshapes the flat model list into the per-provider map', () => {
    const next = migrateSettings({ availableModels: ['gemini-3.6-flash', 'gemini-x'] }, 2)
    expect(next.availableModels).toEqual({ gemini: ['gemini-3.6-flash', 'gemini-x'] })
  })

  it('defaults an upgrading user to Gemini — nobody is switched to a provider they have no key for', () => {
    const next = migrateSettings({ model: 'gemini-3.6-flash' }, 2)
    expect(next.provider).toBe('gemini')
    expect(next.anthropicModel).toBe('claude-opus-5-6')
  })

  it('survives a record with nothing in it', () => {
    const next = migrateSettings({}, 2)
    expect(next.geminiModel).toBe(MODELS[0].id)
    expect(next.provider).toBe('gemini')
    expect(next.availableModels).toEqual({})
  })

  it('leaves a v3 record alone', () => {
    const v3 = {
      provider: 'anthropic' as const,
      geminiModel: 'gemini-3.6-flash',
      anthropicModel: 'claude-haiku-5-5',
      availableModels: { anthropic: ['claude-haiku-5-5'] },
    }
    const next = migrateSettings(v3, 3)
    expect(next.provider).toBe('anthropic')
    expect(next.anthropicModel).toBe('claude-haiku-5-5')
    expect(next.availableModels).toEqual({ anthropic: ['claude-haiku-5-5'] })
  })
})
