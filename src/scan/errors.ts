// The failure vocabulary every scan engine speaks. Lives apart from any one
// provider because the router switches on it to decide what happens next:
// which failures fall silently to on-device OCR, which are worth asking about,
// and which must never clear the user's key.
export type ScanErrorReason =
  | 'flood' // our own shared-tier limiter — retry after a countdown
  | 'quota' // the key or tier is out of requests for now
  | 'auth' // the key itself is wrong, expired or revoked
  | 'cors' // §11 — a VALID key an org policy forbids using from a browser
  | 'network'
  | 'parse'
  | 'cancelled'

export class ScanError extends Error {
  constructor(
    public reason: ScanErrorReason,
    public retryAfter?: number,
    detail?: string,
  ) {
    super(detail ? `${reason}: ${detail}` : reason)
  }
}

/** Reasons that are a standing decision, not a blip — worth asking before the slower on-device scan. */
export function worthAsking(reason: ScanErrorReason): reason is 'quota' | 'auth' | 'cors' {
  return reason === 'quota' || reason === 'auth' || reason === 'cors'
}
