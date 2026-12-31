const utf8 = new TextEncoder()
export async function fingerprint(input: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-384', utf8.encode(input)))
  return btoa(String.fromCharCode(...bytes))
}

// In-memory constructors and schema validation create the same data in a
// different property order. Do not invalidate a sealed segment on reopen.
// Preserve insertion order for records a brush can enumerate by alias.
const ordered = new Set(['parameters', 'uses', 'inputs', 'cards', 'parts', 'points', 'art'])
export function cacheDescription(data: unknown) {
  return JSON.stringify(data, (key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value) || ordered.has(key)) return value
    const obj: Record<string, unknown> = Object.create(null)
    for (const name of Object.keys(value).sort()) obj[name] = value[name]
    return obj
  })
}
