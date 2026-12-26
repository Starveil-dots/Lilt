// Files picked or dropped into the renderer never need a local path.
export async function readProjectFile(file: Blob) {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer())
  if (head[0] !== 0x1f || head[1] !== 0x8b) return file.text()
  try {
    return await new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).text()
  } catch {
    throw Error('压缩工程损坏或未完整写入')
  }
}
export async function projectBlob(text: string, compressed: boolean) {
  const body = new Blob([text], { type: 'application/json' })
  return compressed ? new Response(body.stream().pipeThrough(new CompressionStream('gzip'))).blob() : body
}
