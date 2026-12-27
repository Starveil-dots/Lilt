import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { readTurn, jobStatus, runJob, WorkError, wakeReads, markDesktop, busyError } from '../src/remote-work'

test('busy reads have bounded FIFO, cancellation, timeout and exact document/revision checks', async () => {
  const state = { documentId: 'a', revision: 5, busy: false }
  const who = () => state
  const work = (id: string) =>
    runJob(id, 1, undefined, undefined, async () => {
      await pause(10)
      return id
    })
  let release!: () => void
  const hold = runJob(
    'check',
    10,
    undefined,
    undefined,
    async () =>
      new Promise<void>((r) => {
        release = r
      }),
  )
  const first = jobStatus()
  assert(first.busy && first.taskId)
  const err = (code: string) => (e: unknown) => e instanceof WorkError && e.details.code === code
  assert.throws(() => readTurn(who, {}, 0, undefined, () => work('never')), err('LILT_BUSY'))
  const completed: string[] = []
  const enqueue = (id: string) => readTurn(who, {}, 5, undefined, () => work(id)).then((v) => completed.push(v))
  const a = enqueue('a')
  let cancel!: () => void
  const left = readTurn(
    who,
    {},
    5,
    (fn) => {
      cancel = fn
    },
    () => work('gone'),
  )
  cancel()
  await assert.rejects(left, /断开/)
  await assert.rejects(
    readTurn(who, {}, 0.02, undefined, () => work('late')),
    err('LILT_WAIT_TIMEOUT'),
  )
  const b = enqueue('b')
  assert.equal(jobStatus().queuedReads, 2)
  assert.equal(jobStatus().taskId, first.taskId)
  release()
  await hold
  await Promise.all([a, b])
  assert.deepEqual(completed, ['a', 'b'])
  state.busy = true
  const old = enqueue('stale')
  state.revision++
  const changed = enqueue('staleDoc')
  state.documentId = 'b'
  state.busy = false
  wakeReads()
  await Promise.all([assert.rejects(old, err('LILT_STALE')), assert.rejects(changed, err('LILT_STALE'))])
  assert.equal(jobStatus().queuedReads, 0)
  assert.deepEqual(completed, ['a', 'b'])
})

test('desktop occupancy has a stable status ID and cannot be cancelled by a reader', () => {
  markDesktop('desktop-render')
  try {
    const status = jobStatus(true)
    assert(status.taskId)
    assert(!status.cancellable)
    assert.equal(busyError('editor', true).details.taskId, status.taskId)
    assert.equal(busyError('editor', true).details.canQueue, true)
    assert.equal(busyError().details.canQueue, false)
  } finally {
    markDesktop()
  }
})
