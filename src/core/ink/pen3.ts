// Only linked into api 3. No author code runs in the brush's lexical
// environment. Pen coordinates follow the CTM at construction; a supplied
// Path2D remains in its own coordinate system until it is painted.
export const pen3 = String.raw`
  PEN_SVG
  function affine(o={}) {
    const a=Array.isArray(o)?o:[o.a??o.m11??1,o.b??o.m12??0,o.c??o.m21??0,o.d??o.m22??1,o.e??o.m41??0,o.f??o.m42??0]
    if(a.length!==6)throw Error("变换应为六个数或二维矩阵");
    return a.map(num)
  }
  function inv([a,b,c,d,x,y]){
    const det=a*d-b*c
    if(!det)return null
    return [d/det,-b/det,-c/det,a/det,(c*y-d*x)/det,(b*x-a*y)/det]
  }
  function mapped(d,m) {
    if(!d)return "";
    const q=penSVG(d)
    if(q.err)throw Error("路径无效："+q.err)
    return q.abs().matrix(m).round(3).toString()
  }
  Path2D.prototype.addPath=function(other,transform){
    if(!(other instanceof Path2D))throw Error("addPath 请传入 Path2D")
    const d=other.d
    if(d)this.d+=transform||d[0]==='m'?mapped(d,affine(transform)):d
  }
  function cursor(d){
    let x=0,y=0,X=0,Y=0
    const p=penSVG(d).abs()
    if(p.err)throw Error(p.err)
    for(const a of p.segments){
      const k=a[0]
      if(k==='Z'){x=X;y=Y}
      else if(k==='H')x=a[1]
      else if(k==='V')y=a[1]
      else{x=a[a.length-2];y=a[a.length-1];if(k==='M'){X=x;Y=y}}
    }
    return [x,y]
  }
  Path2D.prototype.arcTo=function(x,y,u,v,r){
    if(num(r)<0)throw Error("arcTo 半径不可为负")
    if(!this.d){this.moveTo(x,y);return}
    const [a,b]=cursor(this.d)
    let dx=a-x,dy=b-y,ex=num(u)-x,ey=num(v)-y
    const l=Math.hypot(dx,dy),h=Math.hypot(ex,ey)
    if(!r||!l||!h||Math.abs(dx*ey-dy*ex)<1e-12*l*h){this.lineTo(x,y);return}
    dx/=l;dy/=l;ex/=h;ey/=h
    const cross=dx*ey-dy*ex, dot=Math.max(-1,Math.min(1,dx*ex+dy*ey))
    const t=r*(1+dot)/Math.abs(cross)
    this.lineTo(x+t*dx,y+t*dy)
    this.d+="A"+coord(r)+" "+coord(r)+" 0 0 "+(cross<0?1:0)+" "+coord(x+t*ex)+" "+coord(y+t*ey)
  }
  Path2D.prototype.roundRect=function(x,y,w,h,r=0){
    const radii=Array.isArray(r)?r:[r]
    if(!radii.length||radii.length>4)throw Error("roundRect 需要 1–4 个半径")
    const q=radii.map(v=>{
      const pair=typeof v==="number"?[v,v]:[v.x??0,v.y??0]
      if(pair.some(t=>num(t)<0))throw Error("roundRect 半径不可为负")
      return pair
    })
    const A=q[0],B=q[1]||A,C=q[2]||A,D=q[3]||B
    const ratio=(side,total)=>total?Math.abs(side)/total:1
    const k=Math.min(1,ratio(w,A[0]+B[0]),ratio(w,D[0]+C[0]),ratio(h,A[1]+D[1]),ratio(h,B[1]+C[1]))
    const dx=w<0?-k:k,dy=h<0?-k:k, sweep=w*h<0?0:1
    const corner=(a,X,Y)=>{
      if(!a[0]||!a[1])this.lineTo(X,Y)
      else this.d+="A"+coord(k*a[0])+" "+coord(k*a[1])+" 0 0 "+sweep+" "+coord(X)+" "+coord(Y)
    }
    this.moveTo(x+dx*A[0],y);this.lineTo(x+w-dx*B[0],y);corner(B,x+w,y+dy*B[1])
    this.lineTo(x+w,y+h-dy*C[1]);corner(C,x+w-dx*C[0],y+h)
    this.lineTo(x+dx*D[0],y+h);corner(D,x,y+h-dy*D[1])
    this.lineTo(x,y+dy*A[1]);corner(A,x+dx*A[0],y)
    this.closePath(); this.moveTo(x,y)
  }
  c.setTransform=(...args)=>{s.m=affine(args.length===1?args[0]:args)}
  let basis=identity
  function inBrushSpace(){
    if(!path.d||basis===s.m)return path
    const back=inv(s.m)
    return new Path2D(back?mapped(path.d,mul(back,...basis)):"")
  }
  for (const name of ["moveTo","lineTo","quadraticCurveTo","bezierCurveTo","arc","ellipse","arcTo","rect","roundRect","closePath"]){
    c[name]=(...args)=>{
      if(name==="rect"&&args.length>4)throw Error("c.rect 不收颜色，请用 fillRect；建路径只传 x,y,w,h")
      if(basis!==s.m){path=inBrushSpace();basis=s.m}
      path[name](...args)
    }
  }
  for(const name of ["clip","fill","stroke"]){
    const paint=c[name]
    c[name]=(p,rule)=>{
      if(p==="evenodd"||p==="nonzero"){rule=p;p=undefined}
      return paint.call(c,p===undefined?inBrushSpace():p,rule)
    }
  }
  c.setLineDash=seq=>{
    const pattern=Array.from(seq,num)
    if(pattern.some(n=>n<0))throw Error("虚线间隔不可为负")
    s.dash=pattern.length%2?[...pattern,...pattern]:pattern
  }
  c.getLineDash=()=>[...(s.dash||[])]
  c.stroke=(p)=>{
    const style={stroke:s.strokeStyle,width:s.lineWidth,cap:s.lineCap,join:s.lineJoin}
    if(s.lineJoin==="miter"&&s.miterLimit!==10)style.miterLimit=s.miterLimit
    if(s.dash?.some(v=>v)){style.dash=s.dash;if(s.lineDashOffset)style.dashOffset=s.lineDashOffset}
    emit(p===undefined?inBrushSpace():p,style)
  }
  const oldGet=c.getTransform
  const dom=([a,b,c,d,e,f])=>({a,b,c,d,e,f,inverse(){const v=inv([a,b,c,d,e,f]);if(!v)throw Error("矩阵不可逆");return dom(v)}})
  c.getTransform=()=>dom(affine(oldGet()))
  const bank=new Map((fixed.glyphs||[]).map(g=>[g.char,g]))
  const letterPath=new Map()
  function glyph(ch){
    const g=bank.get(ch)
    if(!g)throw Error("字库缺字「"+ch+"」，请在 program.glyphs.text 里声明")
    return g
  }
  c.glyph=(ch,detail=false)=>{
    const g=glyph(ch)
    if(g.path)letterPath.set(g.path,g)
    return detail?{...g,bounds:g.bounds.slice()}:g.path
  }
  function measure(g){
    const [x,y,r,b]=g.bounds
    if(r>x&&b>y)c.letter(g.char,x,y,r-x,b-y,shapes.length)
  }
  registerGlyph=(p)=>{const g=letterPath.get(pathstr(p));if(g)measure(g)}
  c.text=(text,x,y,size=64,color=s.fillStyle,tracking=0)=>{
    if(num(size)<=0)throw Error("文字字号应大于 0")
    const k=size/1000
    let advance=0
    for(const ch of String(text)){
      const g=glyph(ch)
      if(g.path){
        c.save();c.translate(num(x)+advance,num(y));c.scale(k)
        // Only an emitted path owns a stroke index. Invisible text must
        // not claim the next drawing as its glyph.
        letterPath.set(g.path,g)
        emit(g.path,{fill:color})
        c.restore()
      }
      advance+=g.advance*k+num(tracking)
    }
    return advance-(text?tracking:0)
  }
  // The VM sends only a binding index and primitive values. Keep commands in
  // the path stream for exact painter order, even across clips and parts.
  const sheetNames=new Map((fixed.imageNames||[]).map((n,i)=>[n,i]))
  const spriteOpts=new Set(["rotation","scale","alpha","flip","tile","blend","motion"])
  const stampModes=new Map([["source-over",0],["multiply",1],["screen",2],["lighter",3],["destination-out",4]])
  const noOptions=Object.freeze({})
  c.sprite=(name,x,y,opts=noOptions)=>{
    const id=sheetNames.get(name)
    if(id===undefined)throw Error("未绑定贴图："+String(name)+"，请在 program.images 中指定")
    if(!opts||typeof opts!=="object"||Array.isArray(opts))throw Error("贴图参数需要对象")
    for(const key in opts)if(!spriteOpts.has(key))throw Error("c.sprite 不认识参数："+key)
    const {scale=1,rotation=0,alpha=1,tile,flip=false,blend=s.globalCompositeOperation,motion}=opts
    let w=scale,h=scale
    if(Array.isArray(scale)){
      if(scale.length!==2)throw Error("scale 请用倍率或 [横向,纵向]")
      w=scale[0];h=scale[1]
    }
    if(flip===true||flip==="x"||flip==="xy")w=-w
    else if(flip!==false&&flip!=="y")throw Error("flip 请用布尔值、x、y 或 xy")
    if(flip==="y"||flip==="xy")h=-h
    if(tile!==undefined&&(!Number.isSafeInteger(tile)||tile<0))throw Error("tile 从 0 起，应为整数")
    if(num(alpha)<0||alpha>1)throw Error("贴图 alpha 范围 0–1")
    const mode=stampModes.get(blend)
    if(mode===undefined)throw Error("不支持的贴图混合："+blend)
    if(motion!==undefined&&(!Array.isArray(motion)||motion.length!==2))throw Error("motion 需要 [dx,dy]")
    num(w);num(h);num(x);num(y);num(rotation)
    if(!w||!h||!alpha||!s.globalAlpha)return
    if(shapes.length>=30000)throw Error("单帧图形过多，请拆分程序图层")
    reserveTape(used+12)
    const start=used
    tape[used++]=-1;tape[used++]=id;tape[used++]=x;tape[used++]=y
    tape[used++]=w;tape[used++]=h;tape[used++]=rotation
    tape[used++]=s.globalAlpha*alpha;tape[used++]=tile??-1;tape[used++]=mode
    tape[used++]=motion?num(motion[0]):0;tape[used++]=motion?num(motion[1]):0
    const cut=cuts()
    shapes.push(s.m===identity&&!section&&cut===undefined?start:{stamp:start,m:s.m===identity?0:s.m,cut,section})
  }
  c.drawImage=()=>{throw Error("程序画笔不支持 drawImage，请用 program.images 绑定图片，再用 c.sprite 盖印")}
  for(const name of ["isPointInPath","isPointInStroke","createConicGradient","createPattern","fillText","strokeText","measureText","getImageData","putImageData","createImageData","reset"]){
    c[name]=()=>{throw Error("程序画笔不支持 "+name+(/Text$/.test(name)?"；文字请用 program.glyphs 和 c.text":""))}
  }
`
