import type { Project, Point } from '../model'
import type { CheckException } from './schema'
import { clipID } from '../production/data'

type RecordAt = {
  frame: number
  end?: number
  layer?: string
  kind: string
  where?: Point
  amount?: number
  fingerprint?: string
}
const scans = new WeakMap<Project, Map<string, { from: number; to: number; records: RecordAt[] }>>()
export function applies(e: Pick<CheckException, 'max' | 'region'>, where?: Point, amount?: number) {
  if (e.max !== undefined && (amount === undefined || amount > e.max)) return false
  if (!e.region) return true
  const [x, y, w, h] = e.region
  return !!where && where.x >= x && where.x < x + w && where.y >= y && where.y < y + h
}
export function rememberScan(p: Project, film: boolean, from: number, to: number, records: RecordAt[]) {
  const recent = scans.get(p) ?? new Map()
  recent.set(film ? '@film' : clipID(p), { from, to, records })
  scans.set(p, recent)
}
// Persist the identities seen in the inspected range, not frame-local
// coordinates: a moving corner stays the same corner.
export function baseline(p: Project, rule: Omit<CheckException, 'seen'>) {
  const scan = scans.get(p)?.get(rule.clip)
  if (!scan || scan.from > rule.from || scan.to < rule.to) return
  const matches = scan.records.filter(
    (v) =>
      v.kind === rule.kind &&
      (v.end ?? v.frame) >= rule.from &&
      v.frame < rule.to &&
      (!rule.layers.length || (!!v.layer && rule.layers.includes(v.layer))) &&
      applies(rule, v.where, v.amount),
  )
  return [...new Set(matches.flatMap((v) => (v.fingerprint ? [v.fingerprint] : [])))]
}
