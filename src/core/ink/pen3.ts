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
  for(const name of ["isPointInPath","isPointInStroke","createConicGradient","createPattern","fillText","strokeText","measureText","drawImage","getImageData","putImageData","createImageData","reset"]){
    c[name]=()=>{throw Error("程序画笔不支持 "+name+(/Text$/.test(name)?"；文字请用 program.glyphs 和 c.text":""))}
  }
`
