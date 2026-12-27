import { type Field, type Matrix, point, inverse, vector, influence } from './motion'
import { canvas } from './images'
import { floatContext, isFloat, readPixels } from './precision'

// Each patch is evaluated about its centre. Keeping large world coordinates out
// of the fragment shader preserves subpixel motion at high magnification.
function patch(fields: Field[], m: Matrix, w: number, h: number) {
  const inv = inverse(m),
    centre = point(inv, w / 2, h / 2),
    data: number[] = []
  let left = 0,
    right = 0,
    top = 0,
    bottom = 0,
    anchorMin = 1,
    anchorMax = 1
  for (const f of fields) {
    const a = f.a * inv[0] + f.c * inv[1],
      b = f.b * inv[0] + f.d * inv[1]
    const c = f.a * inv[2] + f.c * inv[3],
      d = f.b * inv[2] + f.d * inv[3]
    const x = centre.x - f.x,
      y = centre.y - f.y
    const u = f.a * x + f.c * y,
      v = f.b * x + f.d * y
    const ex = (Math.abs(a) * w + Math.abs(c) * h) / 2,
      ey = (Math.abs(b) * w + Math.abs(d) * h) / 2
    const min = influence((Math.abs(u) + ex) ** 2 + (Math.abs(v) + ey) ** 2)
    const max = influence(Math.max(0, Math.abs(u) - ex) ** 2 + Math.max(0, Math.abs(v) - ey) ** 2)
    if (max <= 0) continue
    const move = vector(m, f.dx, f.dy)
    data.push(a, b, c, d, u, v, move.x, move.y)
    if (f.fixed) {
      anchorMin *= 1 - max
      anchorMax *= 1 - min
    } else {
      left += Math.min(move.x * min, move.x * max)
      right += Math.max(move.x * min, move.x * max)
      top += Math.min(move.y * min, move.y * max)
      bottom += Math.max(move.y * min, move.y * max)
    }
  }
  const sx = Math.floor(-Math.max(right * anchorMax, right * anchorMin)) - 2
  const sy = Math.floor(-Math.max(bottom * anchorMax, bottom * anchorMin)) - 2
  const sw = w - sx + Math.ceil(-Math.min(left * anchorMax, left * anchorMin)) + 2
  const sh = h - sy + Math.ceil(-Math.min(top * anchorMax, top * anchorMin)) + 2
  return { sx, sy, sw, sh, w, h, data }
}
type Patch = ReturnType<typeof patch>
const vertex = `#version 300 es
void main(){
  vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));
  gl_Position=vec4(p*2.-1.,0.,1.);
}`
const fragment = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D picture, pins;
uniform vec2 size, origin, textureSizePx;
uniform int count;
out vec4 frag;
void main(){
  vec2 pos=vec2(gl_FragCoord.x,size.y-gl_FragCoord.y);
  vec2 local=pos-size*.5;
  vec2 delta=vec2(0.);
  float strength=1.;
  for(int i=0;i<count;++i){
    vec4 m=texelFetch(pins,ivec2(0,i),0);
    vec4 pin=texelFetch(pins,ivec2(1,i),0);
    vec2 d=mat2(m.xy,m.zw)*local+pin.xy;
    float k=max(0.,1.-dot(d,d));
    k=k*k*(3.-2.*k);
    if(pin.z==0.&&pin.w==0.)strength*=1.-k;
    else delta+=pin.zw*k;
  }
  frag=texture(picture,(pos-origin-delta*strength)/textureSizePx);
}`
function gpu() {
  const out = canvas(1, 1)
  const gl = out.getContext('webgl2', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: true,
  })
  if (!gl) return
  const program = gl.createProgram()!
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, src)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn(gl.getShaderInfoLog(shader))
      return
    }
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn(gl.getProgramInfoLog(program))
    return
  }
  gl.useProgram(program)
  const loc = (key: string) => gl.getUniformLocation(program, key)
  const size = loc('size'),
    origin = loc('origin'),
    texSize = loc('textureSizePx'),
    count = loc('count')
  gl.uniform1i(loc('picture'), 0)
  gl.uniform1i(loc('pins'), 1)
  for (const i of [0, 1]) {
    gl.activeTexture(gl.TEXTURE0 + i)
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  }
  const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE)
  return (src: HTMLCanvasElement, q: Patch, pixel: boolean) => {
    const n = q.data.length / 8
    if (gl.isContextLost() || n > limit) return null
    sizeCanvas(out, q.w, q.h)
    gl.viewport(0, 0, q.w, q.h)
    gl.activeTexture(gl.TEXTURE0)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, pixel ? gl.NEAREST : gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, pixel ? gl.NEAREST : gl.LINEAR)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src)
    gl.activeTexture(gl.TEXTURE1)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 2, n, 0, gl.RGBA, gl.FLOAT, new Float32Array(q.data))
    gl.uniform2f(size, q.w, q.h)
    gl.uniform2f(origin, q.sx, q.sy)
    gl.uniform2f(texSize, src.width, src.height)
    gl.uniform1i(count, n)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return out
  }
}

function software(src: HTMLCanvasElement, q: Patch, pixel: boolean, high: boolean) {
  const { w, h, sx, sy, data } = q
  const format: ImageDataSettings = high ? { pixelFormat: 'rgba-float16' } : {}
  const buf = readPixels(src.getContext('2d')!, 0, 0, src.width, src.height, high)
  const out = canvas(w, h),
    c = high ? floatContext(out) : out.getContext('2d')!,
    im = c.createImageData(w, h, format),
    dest = im.data
  for (let i = 0; i < w * h; i++) {
    const x = i % w,
      y = Math.floor(i / w),
      u = x + 0.5 - w * 0.5,
      v = y + 0.5 - h * 0.5
    let dx = 0,
      dy = 0,
      k = 1
    for (let j = 0; j < data.length; j += 8) {
      const a = data[j] * u + data[j + 2] * v + data[j + 4],
        b = data[j + 1] * u + data[j + 3] * v + data[j + 5],
        f = influence(a * a + b * b)
      if (data[j + 6] === 0 && data[j + 7] === 0) k *= 1 - f
      else {
        dx += f * data[j + 6]
        dy += f * data[j + 7]
      }
    }
    const px = x - k * dx - sx,
      py = y - k * dy - sy
    if (pixel) {
      const off = (Math.round(py) * src.width + Math.round(px)) * 4
      for (let ch = 0; ch < 4; ch++) dest[4 * i + ch] = buf[off + ch]
    } else {
      const ix = Math.floor(px),
        iy = Math.floor(py),
        fx = px - ix,
        fy = py - iy
      const a = (iy * src.width + ix) * 4,
        b = a + 4,
        e = a + src.width * 4,
        d = e + 4
      const wa = buf[a + 3] * (1 - fx) * (1 - fy),
        wb = buf[b + 3] * fx * (1 - fy),
        we = buf[e + 3] * fy * (1 - fx),
        wd = buf[d + 3] * fx * fy
      const alpha = wa + wb + we + wd
      dest[4 * i + 3] = alpha
      if (alpha > 0)
        for (let ch = 0; ch < 3; ch++)
          dest[4 * i + ch] = (wa * buf[a + ch] + wb * buf[b + ch] + we * buf[e + ch] + wd * buf[d + ch]) / alpha
    }
  }
  c.putImageData(im, 0, 0)
  return out
}
export function sizeCanvas(c: HTMLCanvasElement, w: number, h: number) {
  if (c.width !== w) c.width = w
  if (c.height !== h) c.height = h
}
type Painter = (c: CanvasRenderingContext2D, m: Matrix) => void
let standardBuffer: HTMLCanvasElement, precisionBuffer: HTMLCanvasElement
let nesting = 0
const nestedBuffers: HTMLCanvasElement[] = []
let shader: ReturnType<typeof gpu>
let initialized = false
let softwareOnly = false
export const cpuRaster = () => softwareOnly
export function rasterMode(cpu: boolean) {
  if (cpu === softwareOnly) return
  softwareOnly = cpu
  standardBuffer = canvas(1, 1)
}

// Warp only visible tiles. The envelope of each influence ellipse determines
// the exact guard region to draw across tile boundaries.
export function composite(
  c: CanvasRenderingContext2D,
  m: Matrix,
  fields: Field[],
  pixel: boolean,
  paint: Painter,
) {
  const high = isFloat(c)
  // A deformed panel can itself contain moving, translucent layers.
  const helper = nesting
    ? (nestedBuffers[2 * nesting + Number(high)] ??= canvas(1, 1))
    : high
      ? (precisionBuffer ??= canvas(1, 1))
      : (standardBuffer ??= canvas(1, 1))
  function draw(x: number, y: number, w: number, h: number) {
    const mat: Matrix = [m[0], m[1], m[2], m[3], m[4] - x, m[5] - y]
    const p = patch(fields, mat, w, h)
    if ((p.sw > 3584 || p.sh > 3584 || w > 2048 || h > 2048) && (w > 1 || h > 1)) {
      if (w >= h) {
        const half = Math.floor(w / 2)
        draw(x, y, half, h)
        draw(x + half, y, w - half, h)
      } else {
        const half = Math.floor(h / 2)
        draw(x, y, w, half)
        draw(x, y + half, w, h - half)
      }
      return
    }
    if (!p.data.length) {
      p.sx = 0
      p.sy = 0
      p.sw = w
      p.sh = h
    }
    if (p.sw > 8192 || p.sh > 8192) throw Error('局部变形幅度过大，请扩大控制范围')
    const sw = Math.ceil(p.sw / 64) * 64,
      sh = Math.ceil(p.sh / 64) * 64
    sizeCanvas(helper, sw, sh)
    const buffer = high ? floatContext(helper) : helper.getContext('2d', { willReadFrequently: softwareOnly })!
    buffer.resetTransform()
    buffer.clearRect(0, 0, sw, sh)
    mat[4] -= p.sx
    mat[5] -= p.sy
    nesting++
    try {
      paint(buffer, mat)
    } finally {
      nesting--
    }
    let source = helper
    if (p.data.length) {
      if (!initialized && !high && !softwareOnly) {
        shader = gpu()
        initialized = true
      }
      // WebGL's default drawing buffer is 8-bit. Preserve the float16 values
      // in high-depth exports by evaluating the same inverse field on the CPU.
      source = (!high && !softwareOnly && shader?.(helper, p, pixel)) || software(helper, p, pixel, high)
    }
    c.drawImage(source, 0, 0, w, h, x, y, w, h)
  }
  draw(0, 0, c.canvas.width, c.canvas.height)
}
