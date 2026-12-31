import variant from '@jitl/quickjs-singlefile-browser-release-sync'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'
import { painter } from './canvas-script'
import { pen3 } from './pen3'
import { penSource } from '../../../generated/pen'
export const packetLimit = 8 * 1024 * 1024
export const stepLimit = 16000
const size = (bytes: number) => (bytes / 1048576).toFixed(2) + ' MiB'

// Compute section attribution only near the ceiling. A stencil shared by
// several sections is charged once, at its first occurrence in this packet.
export function breakdown(json: string, total: number) {
  const { shapes, added, extra = [], base = 0 } = JSON.parse(json)
  const sections = new Map<string, number>(),
    seen = new Set<number>()
  let repeated = 0
  for (const shape of shapes) {
    const name = String(shape.section || '未分段')
    let bytes = JSON.stringify(shape).length + 1
    if (typeof shape === 'number' || shape.stamp !== undefined) bytes += 12 * 8
    const ref = shape.d
    if (typeof ref === 'number' && ref >= 0) {
      const d = ref >= 4096 ? extra[ref - 4096] : added[ref - base]
      if (d) {
        if (seen.has(ref)) repeated += d.length
        else bytes += d.length + 3
        seen.add(ref)
      }
    }
    sections.set(name, bytes + (sections.get(name) ?? 0))
  }
  const top = [...sections]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([k, n]) => '「' + k.slice(0, 24) + '」约 ' + Math.round((n / total) * 100) + '%')
  return '共 ' + size(total) + '，上限 8 MiB；' + top.join('，') + '；重复路径已省 ' + size(repeated)
}
function assembleBrush(code: string, modules: string, fixed: string) {
  const data = JSON.parse(fixed)
  const names: string[] = data.override ?? []
  if (names.some((k) => !/^[$_\p{ID_Start}][$_\p{ID_Continue}]*$/u.test(k))) throw Error('模块替换名称无效')
  let body = painter
  let author = 'null'
  if (data.api === 3) {
    const set = names.length ? 'this(' + names.join(',') + ');' : ''
    const bind = names.length ? '.bind(function(){[' + names.join(',') + ']=arguments})' : ''
    // The module and layer closures are siblings of the brush implementation.
    // No internal identifier (including the three old argument names) leaks in.
    body =
      body.slice(0, body.indexOf('  const build=')) +
      '  const build=()=>author(c,Path2D,once);\n' +
      body.slice(body.indexOf('  // Keep ordinary calls'))
    author =
      'function(c,Path2D,once){\nLIBRARIES\n;return function(){\nSOURCE\n;' +
      set +
      'if(typeof draw!=="function")throw Error("请定义 function draw(c, frame, p) { … }");return draw(...arguments)\n}' +
      bind +
      '\n}'
  }
  const text = body
    .replace('AUTHOR', () => author)
    .replace('PEN_FEATURES', () => (data.api === 3 ? pen3.replace('PEN_SVG', () => penSource) : ''))
  const modulesAt = text.slice(0, text.indexOf('LIBRARIES')).split('\n').length
  const codeAt = text.slice(0, text.indexOf('SOURCE')).split('\n').length + modules.split('\n').length - 1
  const source = text.replace(/\b(?:SOURCE|LIBRARIES|FIXED)\b/g, (k) =>
    k === 'SOURCE' ? code : k === 'LIBRARIES' ? modules : JSON.stringify(fixed),
  )
  return {
    source,
    modulesAt,
    codeAt,
    moduleLines: data.moduleLines as { name: string; from: number }[] | undefined,
  }
}

export type VectorPacket = {
  json: string
  ms?: number
  bytes?: number
  steps?: number
  warning?: string
  tape?: Float64Array<ArrayBuffer>
}

// QuickJS lives inside WebAssembly, without module loading, host objects or
// host callbacks. One compiled function per active layer. Count interpreter
// interrupts rather than elapsed milliseconds, including on slow machines.
export async function startMachine() {
  const engine = await newQuickJSWASMModuleFromVariant(variant)
  return (code: string, modules: string, fixed: string) => {
    const context = engine.newContext()
    const rt = context.runtime
    rt.setMemoryLimit(96 * 1024 * 1024)
    // Let QuickJS throw and unwind before the host's WebAssembly stack
    // overflows. A host RangeError can otherwise leave a live runtime.
    rt.setMaxStackSize(256 * 1024)
    let steps = 0
    const limit = stepLimit
    rt.setInterruptHandler(() => ++steps > limit)
    const { source, modulesAt, codeAt, moduleLines } = assembleBrush(code, modules, fixed)
    const codeEnd = codeAt + code.split('\n').length
    const diagnostic = (e: unknown) => {
      const issue = e as Error
      if (/stack overflow|maximum call stack size|too much recursion/i.test(issue.message))
        return Error('递归过深，请减少调用层数或改用循环')
      if (steps > limit || /interrupted/i.test(issue.message))
        return Error('绘制步数超限：已用 ' + steps + ' 个计步单位，上限 ' + limit + '，请检查循环')
      if (/out of memory|memory allocation/i.test(issue.message)) {
        let used = ''
        try {
          used = '，当前 ' + size(rt.computeMemoryUsage().consume((h) => context.dump(h)).memory_used_size)
        } catch {}
        return Error('程序层沙箱内存不足' + used + '，上限 96 MiB')
      }
      const stack = String(issue.stack ?? '')
      for (const m of stack.matchAll(/Lilt\.draw\.js:(\d+)(?::(\d+))?/g)) {
        const line = Number(m[1]),
          column = m[2] ? '第 ' + m[2] + ' 列' : ''
        if (line >= codeAt && line < codeEnd)
          return Error('代码第 ' + (line - codeAt + 1) + ' 行' + column + '：' + issue.message)
        if (modules && line >= modulesAt && line < codeAt - 1) {
          const n = line - modulesAt
          const part = moduleLines?.findLast((q) => n >= q.from)
          return Error(
            (part ? '模块 ' + part.name : '公用代码') +
              ' 第 ' +
              (n - (part?.from ?? 0) + 1) +
              ' 行' +
              column +
              '：' +
              issue.message,
          )
        }
      }
      return e
    }
    const compile = () => {
      try {
        return context.unwrapResult(context.evalCode(source, 'Lilt.draw.js', { type: 'global' }))
      } catch (e) {
        const issue = diagnostic(e)
        context.dispose()
        throw issue
      }
    }
    const draw = compile()
    return {
      // Keep the already serialized vector packet intact for the preview
      // worker. The receiving renderer parses and validates it exactly once.
      packet(input: string): VectorPacket {
        steps = 0
        const start = performance.now()
        const arg = context.newString(input)
        try {
          const result = context.unwrapResult(context.callFunction(draw, context.undefined, arg))
          try {
            const binary = context.typeof(result) === 'object'
            const count = binary ? context.getProp(result, 2).consume((v) => context.getNumber(v)) : 0
            if (!Number.isSafeInteger(count) || count < 0 || count > packetLimit / 8)
              throw Error('画笔坐标数量无效')
            const json = binary
              ? context.getProp(result, 0).consume((v) => context.getString(v))
              : context.getString(result)
            const bytesSent =
              (/[^\x00-\x7f]/.test(json) ? new TextEncoder().encode(json).byteLength : json.length) + count * 8
            if (bytesSent > packetLimit) throw Error('单帧绘制结果超过 8 MiB：' + breakdown(json, bytesSent))
            const meta = {
              json,
              bytes: bytesSent,
              steps,
              ms: performance.now() - start,
              warning: bytesSent >= packetLimit * 0.8 ? breakdown(json, bytesSent) : undefined,
            }
            if (!count) return meta
            // Never expose the WASM heap or retain a view across calls.
            const bytes = context
              .getProp(result, 1)
              .consume((v) => context.getArrayBuffer(v).consume((buffer) => buffer.value.slice(0, count * 8)))
            if (bytes.byteLength !== count * 8) throw Error('画笔坐标不完整')
            return { ...meta, tape: new Float64Array(bytes.buffer) }
          } finally {
            result.dispose()
          }
        } catch (e) {
          throw diagnostic(e)
        } finally {
          arg.dispose()
        }
      },
      memory() {
        return Number(rt.computeMemoryUsage().consume((h) => context.dump(h)).memory_used_size)
      },
      close() {
        draw.dispose()
        context.dispose()
      },
    }
  }
}
