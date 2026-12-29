// The Anthropic schemas have to satisfy rules the API enforces but TypeScript
// can't see — a `nullable` or a missing `additionalProperties` is a 400 at the
// till, not a compile error. These walk the schemas and assert the rules, so
// editing the contract later can't quietly reintroduce a Gemini-ism.
import { describe, expect, it } from 'vitest'
import { ANTHROPIC_RESPONSE_SCHEMA, RESPONSE_SCHEMA } from './contract'
import { ANTHROPIC_ASSIGN_SCHEMA, assignPrompt } from './assignContract'

type Node = Record<string, unknown>

/** Every object/array node in a schema, including the root. */
function walk(node: unknown, path = '$', out: [string, Node][] = []): [string, Node][] {
  if (!node || typeof node !== 'object') return out
  const n = node as Node
  if (typeof n.type === 'string' || Array.isArray(n.type)) out.push([path, n])
  for (const [k, v] of Object.entries(n)) {
    if (k === 'properties' && v && typeof v === 'object') {
      for (const [pk, pv] of Object.entries(v as Node)) walk(pv, `${path}.${pk}`, out)
    } else if (k === 'items') {
      walk(v, `${path}[]`, out)
    }
  }
  return out
}

const SCHEMAS: [string, unknown][] = [
  ['extraction', ANTHROPIC_RESPONSE_SCHEMA],
  ['assignment', ANTHROPIC_ASSIGN_SCHEMA],
]

describe.each(SCHEMAS)('%s schema (Anthropic JSON Schema rules)', (_name, schema) => {
  const nodes = walk(schema)
  const objects = nodes.filter(([, n]) => n.type === 'object')

  it('has object nodes to check', () => {
    expect(objects.length).toBeGreaterThan(0)
  })

  it('never uses `nullable` — an OpenAPI keyword the API rejects with a 400', () => {
    for (const [path, n] of nodes) {
      expect(n, `${path} carries nullable`).not.toHaveProperty('nullable')
    }
  })

  it('expresses optional values as a type list containing "null"', () => {
    // the shape that replaces `nullable`, e.g. merchant on a bill with no header
    const merchant = walk(ANTHROPIC_RESPONSE_SCHEMA).find(([p]) => p === '$.merchant')?.[1]
    expect(merchant?.type).toEqual(['string', 'null'])
  })

  it('sets additionalProperties:false on every object', () => {
    for (const [path, n] of objects) {
      expect(n.additionalProperties, `${path}`).toBe(false)
    }
  })

  it('lists every property in `required` — a value the bill lacks allows null rather than going missing', () => {
    for (const [path, n] of objects) {
      const props = Object.keys((n.properties ?? {}) as Node).sort()
      const required = [...((n.required ?? []) as string[])].sort()
      expect(required, `${path}`).toEqual(props)
    }
  })

  it('uses lowercase JSON Schema types, not Gemini\'s uppercase dialect', () => {
    for (const [path, n] of nodes) {
      const types = Array.isArray(n.type) ? n.type : [n.type]
      for (const t of types) {
        expect(String(t), `${path}`).toBe(String(t).toLowerCase())
      }
    }
  })
})

describe('the two dialects stay in step', () => {
  it('extracts the same top-level fields as the Gemini schema', () => {
    const gemini = Object.keys(RESPONSE_SCHEMA.properties).sort()
    const anthropic = Object.keys(ANTHROPIC_RESPONSE_SCHEMA.properties).sort()
    expect(anthropic).toEqual(gemini)
  })

  it('describes items with the same per-line fields', () => {
    const gemini = Object.keys(RESPONSE_SCHEMA.properties.items.items.properties).sort()
    const anthropic = Object.keys(ANTHROPIC_RESPONSE_SCHEMA.properties.items.items.properties).sort()
    expect(anthropic).toEqual(gemini)
  })

  it('offers the same charge kinds, so a bill reads identically on either provider', () => {
    expect([...ANTHROPIC_RESPONSE_SCHEMA.properties.charges.items.properties.kind.enum]).toEqual([
      ...RESPONSE_SCHEMA.properties.charges.items.properties.kind.enum,
    ])
  })
})

describe('assignPrompt', () => {
  const people = [{ id: 'p1', name: 'Ann' }]
  const items = [{ id: 'i1', name: 'Naan', qty: 2, current_shares: {} }]

  it('carries the message and the context both providers need', () => {
    const prompt = assignPrompt('Ann had the naan', people, items)
    expect(prompt).toContain('Ann had the naan')
    expect(prompt).toContain('"p1"')
    expect(prompt).toContain('"i1"')
  })
})
