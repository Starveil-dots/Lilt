const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')

// Split by detector rather than time: a flash or an unclosed red transition
// can span any number of frames, and neither lane may lose that history.
if (!isMainThread) {
  const { modulePath, width, height, fps, block } = workerData
  const api = require(modulePath)
  const lane = block ? api.flashMonitor(width, height, fps) : api.windowFlash(width, height, fps)
  const bytes = 4 * width * height
  parentPort.on('message', (batch) => {
    if (!batch) return parentPort.postMessage(lane.summary())
    const { data, count, at } = batch
    const pairs = new Uint32Array(count * 2)
    for (let i = 0; i < count; i++) {
      const view = new Uint8ClampedArray(data, i * bytes, bytes)
      // Only the block monitor retains the preceding scan. Detach the
      // last one from its slot before handing that slot back to FFmpeg.
      const v = lane.push(block && i === count - 1 ? view.slice() : view, at + i)
      pairs[2 * i] = block ? v.peak : v.light.rate
      pairs[2 * i + 1] = block ? v.red : v.red.rate
    }
    parentPort.postMessage(pairs, [pairs.buffer])
  })
}

function detector(workerData) {
  const worker = new Worker(__filename, { workerData })
  let complete, failed
  const fail = (e) => {
    failed = e
    complete?.({ error: e })
    complete = undefined
  }
  worker.on('error', fail)
  worker.on('exit', (code) => fail(Error('成片检查进程已退出：' + code)))
  worker.on('message', (data) => {
    complete?.({ data })
    complete = undefined
  })
  return {
    send(value) {
      return new Promise((resolve) => {
        if (failed) return resolve({ error: failed })
        complete = resolve
        worker.postMessage(value)
      })
    },
    close: () => worker.terminate(),
  }
}

async function runBoth(lanes, batch) {
  const results = await Promise.all(lanes.map((l) => l.send(batch)))
  for (const result of results) if (result.error) throw result.error
  return results.map((r) => r.data)
}

// Double buffering keeps only one batch in flight, so an abort never has
// to drain minutes of queued work and total pixel memory stays below 4 MiB.
function parallelScan(modulePath, width, height, fps) {
  const api = require(modulePath)
  const lanes = []
  const capacity = 8,
    bytes = width * height * 4
  const buffers = [0, 1].map(() => new SharedArrayBuffer(capacity * bytes))
  const samples = []
  let count = 0,
    slot = 0,
    start = 0,
    pending
  try {
    for (const block of [true, false]) lanes.push(detector({ modulePath, width, height, fps, block }))
  } catch (e) {
    for (const lane of lanes) void lane.close()
    throw e
  }
  async function drain() {
    if (!pending) return
    const { at, done } = pending
    const pair = await done
    if (pair instanceof Error) throw pair
    const [block, window] = pair
    for (let i = 0; i < block.length; i += 2)
      samples.push({
        at: at + i / 2,
        cross: false,
        legacy: block[i],
        red: block[i + 1],
        net: window[i],
        netRed: window[i + 1],
      })
    pending = undefined
  }
  async function send() {
    await drain()
    const message = { at: start, data: buffers[slot], count }
    pending = { at: start, done: runBoth(lanes, message).catch((e) => e) }
    slot = 1 - slot
    count = 0
  }
  return {
    buffer: () => new Uint8ClampedArray(buffers[slot], count * bytes, bytes),
    commit(at) {
      if (!count) start = at
      if (++count === capacity) return send()
    },
    async report() {
      if (count) await send()
      await drain()
      const [block, window] = await runBoth(lanes, null)
      return api.flashReport(width, height, fps, samples, api.mergePeaks(block, window))
    },
    close: () => Promise.all(lanes.map((l) => l.close())),
  }
}
module.exports = { parallelScan }
