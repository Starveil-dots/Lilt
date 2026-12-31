import type { Pass } from './post'
const vs = `#version 300 es
void main() {
 vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 gl_Position=vec4(p*2.-1.,0.,1.);
}`
const fs = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D picture;
uniform sampler2D original;
uniform highp isampler2D shifts;
uniform ivec2 dimensions;
uniform bool finalPass;
uniform int op,steps;
uniform ivec2 delta;
uniform vec2 centre;
uniform mat3 inverseQuad;
uniform float intensity,threshold;
out vec4 color;
vec4 pixel(ivec2 p) {
 if(p.x<0 || p.y<0 || p.x>=dimensions.x || p.y>=dimensions.y)return vec4(0.);
 return texelFetch(picture,p,0);
}
void main(){
 ivec2 p=ivec2(gl_FragCoord.xy);
 if(finalPass)p.y=dimensions.y-1-p.y;
 if(op==7){
  vec3 pos=inverseQuad*vec3(vec2(p)+.5,1.);
  color=texture(picture,pos.xy/pos.z);
 }else if(op==0){
  vec4 r=pixel(p-delta),g=pixel(p),b=pixel(p+delta);
  color=vec4(r.r,g.g,b.b,max(max(r.a,g.a),b.a));
 }else if(op==1){
  color=pixel(p-ivec2(texelFetch(shifts,ivec2(0,p.y),0).r,0));
 }else if(op==2){
  vec2 origin=vec2(p)+.5;
  vec2 d=(centre-origin)*intensity/float(steps-1);
  vec4 s=texelFetch(picture,p,0);
  for(int i=1;i<steps;i++)s+=texture(picture,(origin+d*float(i))/vec2(dimensions));
  color=s/float(steps);
 }else{
  vec4 sum=vec4(0.);
  for(int i=-steps;i<=steps;i++){
   vec4 s=pixel(p+delta*i);
   if(op==3){
     float lum=max(s.r,max(s.g,s.b));
     s*=s.a<=0.?0.:(threshold>=1.?step(s.a-.000001,lum):max(0.,(lum/s.a-threshold)/(1.-threshold)));
   }
   sum+=s;
  }
  color=sum/float(2*steps+1);
  if(op==6)color=clamp(texelFetch(original,p,0)+intensity*color,0.,1.);
 }
}`

function build() {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('webgl2', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: true,
    failIfMajorPerformanceCaveat: true,
  })
  if (!context || !context.getExtension('EXT_color_buffer_float')) return
  const gl = context
  const program = gl.createProgram()!
  for (const [kind, text] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const s = gl.createShader(kind)!
    gl.shaderSource(s, text)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error('特效着色器：' + gl.getShaderInfoLog(s))
    gl.attachShader(program, s)
    gl.deleteShader(s)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw Error('特效管线：' + gl.getProgramInfoLog(program))
  gl.useProgram(program)
  gl.disable(gl.DITHER)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
  const loc = (name: string) => gl.getUniformLocation(program, name)
  const size = loc('dimensions'),
    direct = loc('finalPass'),
    op = loc('op'),
    steps = loc('steps'),
    delta = loc('delta'),
    centre = loc('centre'),
    intensity = loc('intensity'),
    threshold = loc('threshold')
  gl.uniform1i(loc('picture'), 0)
  gl.uniform1i(loc('original'), 1)
  gl.uniform1i(loc('shifts'), 2)
  const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE)
  const textures: WebGLTexture[] = [],
    sizes: number[] = []
  const bind = (slot: number, index: number, linear = true) => {
    gl.activeTexture(gl.TEXTURE0 + slot)
    if (!textures[index]) {
      textures[index] = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, textures[index])
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, linear ? gl.LINEAR : gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    } else gl.bindTexture(gl.TEXTURE_2D, textures[index])
  }
  const fb = gl.createFramebuffer()
  function shrink() {
    for (const t of textures) gl.deleteTexture(t)
    textures.length = sizes.length = 0
    canvas.width = canvas.height = 1
  }
  function render(
    c: CanvasRenderingContext2D,
    actions: Pass[],
    sheet?: { source: HTMLCanvasElement; matrix: number[] },
  ) {
    const { width: w, height: h } = c.canvas
    if (
      w > limit ||
      h > limit ||
      (sheet && Math.max(sheet.source.width, sheet.source.height) > limit) ||
      gl.isContextLost() ||
      actions.some((f) => f.type === 'glow' && f.radius > 128)
    )
      return false
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    if (gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h) return false
    gl.viewport(0, 0, w, h)
    gl.uniform2i(size, w, h)
    bind(0, 0)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, sheet?.source ?? c.canvas)
    bind(2, 5, false)
    if (sizes[5] !== h) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32I, 1, h, 0, gl.RED_INTEGER, gl.INT, null)
      sizes[5] = h
    }
    let current = 0
    const pass = (mode: number, src: number, out: number, raw = 0) => {
      if (!out) gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      else {
        bind(0, out)
        if (sizes[out] !== w * 65536 + h) {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null)
          sizes[out] = w * 65536 + h
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, textures[out], 0)
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
          throw Error('无法创建特效缓冲')
      }
      bind(0, src)
      bind(1, raw)
      gl.uniform1i(direct, out === 0 ? 1 : 0)
      gl.uniform1i(op, mode)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    if (sheet) {
      gl.uniformMatrix3fv(loc('inverseQuad'), false, sheet.matrix)
      pass(7, 0, 0)
    }
    for (let i = 0; i < actions.length; i++) {
      const fx = actions[i]
      const out = i === actions.length - 1 ? 0 : current === 1 ? 2 : 1
      switch (fx.type) {
        case 'split':
          gl.uniform2i(delta, fx.dx, fx.dy)
          pass(0, current, out)
          break
        case 'tear':
          bind(2, 5, false)
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, h, gl.RED_INTEGER, gl.INT, fx.shifts)
          pass(1, current, out)
          break
        case 'zoom':
          gl.uniform2f(centre, fx.x, fx.y)
          gl.uniform1f(intensity, fx.strength)
          gl.uniform1i(steps, fx.samples)
          pass(2, current, out)
          break
        case 'glow':
          gl.uniform1f(intensity, fx.strength)
          gl.uniform1f(threshold, fx.threshold)
          gl.uniform1i(steps, fx.radius)
          gl.uniform2i(delta, 1, 0)
          pass(3, current, 3)
          pass(4, 3, 4)
          gl.uniform2i(delta, 0, 1)
          pass(5, 4, 3)
          pass(6, 3, out, current)
          break
      }
      current = out
    }
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) return false
    c.save()
    c.resetTransform()
    c.globalAlpha = 1
    c.globalCompositeOperation = sheet ? 'source-over' : 'copy'
    c.drawImage(canvas, 0, 0)
    c.restore()
    return true
  }
  return { render, shrink, gl }
}
let pipe: ReturnType<typeof build>
let unavailable = false
export function releaseGPU() {
  pipe?.shrink()
}
export function accelerate(
  c: CanvasRenderingContext2D,
  passes: Pass[],
  sheet?: { source: HTMLCanvasElement; matrix: number[] },
) {
  if (unavailable) return false
  try {
    if (!pipe || pipe.gl.isContextLost()) pipe = build()
    if (!pipe) {
      unavailable = true
      return false
    }
    return pipe.render(c, passes, sheet)
  } catch (e) {
    console.warn('特效改用 CPU：', e)
    unavailable = true
    pipe?.shrink()
    return false
  }
}
