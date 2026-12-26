// Only surface completed JSON operation objects from the public answer. Keep
// the complete message for final schema validation before anything is committed.
function operationReader(emit) {
  let text = '',
    pos = 0,
    depth = 0,
    quoted = false,
    escaped = false
  let word = 0,
    isOps = false,
    array = false,
    start = -1
  return (delta) => {
    text += delta
    const ops = []
    for (; pos < text.length; pos++) {
      const ch = text[pos]
      if (quoted) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === '"') {
          quoted = false
          if (depth === 1) isOps = text.slice(word, pos) === 'operations'
        }
      } else if (ch === '"') {
        quoted = true
        word = pos + 1
      } else if (ch === '{' || ch === '[') {
        if (ch === '[' && depth === 1 && isOps) array = true
        if (array && depth === 2 && ch === '{') start = pos
        isOps = false
        depth++
      } else if (ch === ']' || ch === '}') {
        depth--
        if (array && depth === 2 && start >= 0 && ch === '}') {
          ops.push(JSON.parse(text.slice(start, pos + 1)))
          start = -1
        }
        if (depth === 1) array = false
      }
    }
    if (ops.length) emit(ops)
    return text
  }
}

async function readStream(body, emit) {
  const decode = new TextDecoder()
  const accept = operationReader(emit)
  let pending = '',
    text = '',
    finished = false
  const event = (block) => {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
    if (!data.trim()) return
    if (data.trim() === '[DONE]') {
      finished = true
      return
    }
    const frame = JSON.parse(data)
    if (frame.error) throw Error('模型中断了流式绘制')
    const choice = frame.choices?.[0]
    const delta = choice?.delta?.content
    if (typeof delta === 'string') text = accept(delta)
    if (choice?.finish_reason && choice.finish_reason !== 'stop')
      throw Error('画稿没有完整生成，请缩小本次修改范围后重试')
    if (choice?.finish_reason === 'stop') finished = true
  }
  for await (const bytes of body) {
    pending += decode.decode(bytes, { stream: true })
    const blocks = pending.split(/\r?\n\r?\n/)
    pending = blocks.pop()
    for (const block of blocks) event(block)
    if (finished) break
  }
  if (!finished) event(pending + decode.decode())
  if (!finished || !text.trim()) throw Error('模型返回的画稿不完整，已保留原工程')
  return text
}
module.exports = { readStream, operationReader }
