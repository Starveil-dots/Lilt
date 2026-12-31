// This is the drawing API *inside* QuickJS. No renderer functions or host
// objects are handed to a program. Output is a declarative vector list.
export const painter = String.raw`
"use strict";
((author) => {
  const fixed=JSON.parse(FIXED), {fps,width,height,art,seed,score,cards}=fixed;
  const modern=fixed.api===3;
  let registerGlyph;
  let state=seed>>>0, now,frame=0,params={},beat,slot,section="";
  // Keep the wire dictionary local to this VM. Paths reconstructed each
  // frame (including those from c.art) share text just like a reused Path2D.
  const sent=new Map();
  let sentSize=0,added=[],extra=[],local=new Map(),clipSets=[],knownPaths=new WeakMap();
  const reference=p=>{
    const d=pathstr(p);
    if(typeof d!=="string")throw Error("路径应为字符串或 Path2D");
    if(!now||!d.length)return d;
    // A Path2D can be reused for fill/stroke and by many instances. A
    // matching object alone is not enough: lineTo can still change its d.
    const object=typeof p==="object";
    const known=object&&knownPaths.get(p);
    if(known && known.d===d)return known.id;
    const prev=sent.get(d);
    if(prev!==undefined){
      if(object)knownPaths.set(p,{id:prev,d});
      return prev;
    }
    const seen=local.get(d);
    if(seen!==undefined)return seen;
    if(modern&&(!/^[Mm]/.test(d)||/[^MmAaCcHhLlQqSsTtVvZz0-9Ee+.,\s-]/.test(d)))throw Error("路径无效："+d.slice(0,120));
    // Persist useful stencils. A separate packet-only dictionary prevents
    // overflow or a prior frame from causing duplicate inline payloads.
    if(d.length<128||sentSize+d.length>2097152||sent.size>=4096){
      const id=4096+extra.length;local.set(d,id);extra.push(d);return id
    }
    const id=sent.size;
    if(object)knownPaths.set(p,{id,d});
    sent.set(d,id);sentSize+=d.length;added.push(d);
    return id;
  };
  const rand=()=>{state=(Math.imul(1664525,state)+1013904223)>>>0;return state/4294967296};
  const memo=new Map();
  function once(key,make){
    if(typeof key!=="string"||typeof make!=="function")throw Error("once 需要名字和工厂函数")
    if(memo.has(key))return memo.get(key)
    const prior=state
    try{
      state=(seed^0xa53196e7)>>>0
      for(let i=0;i<key.length;i++)state=(Math.imul(state,33)^key.charCodeAt(i))>>>0
      const value=make()
      if(value&&typeof value.then==="function")throw Error("once 需要同步计算")
      memo.set(key,value)
      return value
    }finally{state=prior}
  }
  Math.random=rand;
  globalThis.Date=undefined;
  globalThis.performance=undefined;
  globalThis.crypto=undefined;
  let shapes=[],points=Object.create(null),stack=[],stats={};
  const identity=[1,0,0,1,0,0];
  const mul=(m,g,h,i,j,k,l)=>[
    m[0]*g+m[2]*h,m[1]*g+m[3]*h,m[0]*i+m[2]*j,m[1]*i+m[3]*j,
    m[0]*k+m[2]*l+m[4],m[1]*k+m[3]*l+m[5]
  ];
  const xy=(m,x,y)=>[m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]];
  const pack=(d,m)=>({d,m});
  const num=a=>{if(!Number.isFinite(a))throw Error("坐标不是有限数字");return a};
  const coord=modern?v=>Math.round(num(v)*1000)/1000:num;
  const names={white:"#ffffff",black:"#000000",red:"#ff0000",green:"#008000",blue:"#0000ff",transparent:"#00000000"};
  const rgb=(c,style,key)=>{
    if(typeof c!=="string")throw Error("填色需要十六进制色值");
    // The receiver already checks all hexadecimal pigments before use.
    if(c[0]==="#"){if(modern&&!/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(c))throw Error("无效颜色："+c);return c}
    if(Object.hasOwn(names,c))return names[c];
    const m=/^rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+(?:e[-+]?\d+)?))?\s*\)$/i.exec(c);
    if(!m)throw Error("颜色请使用 #RRGGBB 或 rgba()："+c);
    if(m[4]!==undefined){
      const alpha=Math.min(1,num(+m[4]));
      if(alpha!==1)style[key]=alpha*(style[key]??1);
    }
    return "#"+m.slice(1,4).map(x=>Math.min(255,Math.max(0,Math.round(+x))).toString(16).padStart(2,"0")).join("");
  };
  const pathstr=p=>p instanceof Path2D?p.d:p;
  class Path2D{
    constructor(d=""){this.d=pathstr(d)}
    moveTo(x,y){this.d+="M"+coord(x)+" "+coord(y)}
    lineTo(x,y){this.d+=(this.d?"L":"M")+coord(x)+" "+coord(y)}
    quadraticCurveTo(x,y,u,v){this.d+="Q"+coord(x)+" "+coord(y)+" "+coord(u)+" "+coord(v)}
    bezierCurveTo(x,y,u,v,a,b){this.d+="C"+coord(x)+" "+coord(y)+" "+coord(u)+" "+coord(v)+" "+coord(a)+" "+coord(b)}
    closePath(){if(this.d)this.d+="Z"}
    rect(x,y,w,h){this.moveTo(x,y);this.lineTo(x+w,y);this.lineTo(x+w,y+h);this.lineTo(x,y+h);this.closePath()}
    roundRect(x,y,w,h,r=0){
      r=Math.min(Math.abs(w/2),Math.abs(h/2),Math.max(0,Array.isArray(r)?r[0]:r));
      this.moveTo(x+r,y);this.lineTo(x+w-r,y);this.quadraticCurveTo(x+w,y,x+w,y+r);
      this.lineTo(x+w,y+h-r);this.quadraticCurveTo(x+w,y+h,x+w-r,y+h);
      this.lineTo(x+r,y+h);this.quadraticCurveTo(x,y+h,x,y+h-r);this.lineTo(x,y+r);
      this.quadraticCurveTo(x,y,x+r,y);this.closePath()
    }
    arc(x,y,r,a,b,ccw=false){this.ellipse(x,y,r,r,0,a,b,ccw)}
    ellipse(x,y,rx,ry,rot,a,b,ccw=false){
      if(rx<0||ry<0)throw Error("半径不可为负");
      const TAU=2*Math.PI,cos=Math.cos(rot),sin=Math.sin(rot);
      let delta=num(b-a);
      const cycles=Math.round(delta/TAU)
      if(modern && cycles!==0 && Math.abs(delta-cycles*TAU)<1e-6)delta=ccw?-TAU:TAU
      else if(!ccw){delta=delta>=TAU?TAU:delta<0?(delta%TAU+TAU)%TAU:delta}
      else{delta=delta<=-TAU?-TAU:delta>0?(delta%TAU-TAU)%TAU:delta}
      const at=t=>[x+rx*Math.cos(t)*cos-ry*Math.sin(t)*sin,y+rx*Math.cos(t)*sin+ry*Math.sin(t)*cos];
      this.lineTo(...at(a));
      const count=Math.ceil(Math.abs(delta)/(modern?Math.PI/2:Math.PI));
      for(let i=1;i<=count;i++)this.d+="A"+coord(rx)+" "+coord(ry)+" "+coord(rot*180/Math.PI)+" 0 "+(delta>0?1:0)+" "+at(a+delta*i/count).map(coord).join(" ");
    }
  }
  const empty=()=>({fillStyle:"#000",strokeStyle:"#000",globalAlpha:1,globalCompositeOperation:"source-over",lineWidth:1,miterLimit:modern?10:undefined,lineDashOffset:modern?0:undefined,lineCap:"round",lineJoin:"round",m:identity,clips:[]});
  let s=empty(),path=new Path2D();
  const gradient=(kind,from,to)=>({kind,from,to,stops:[],addColorStop(t,color){
    const stop=[num(t)];stop[1]=rgb(color,stop,2);this.stops.push(stop)
  }});
  // Temporary pen strokes change every frame. Send their coordinates as
  // doubles instead of formatting thousands of decimals in the interpreter.
  // User-owned Path2D, clipping and mixed arc paths keep their SVG semantics.
  let tape=new Float64Array(16384);
  let used=0,ops=[],written=0,address;
  function fresh(){path=new Path2D();ops=[];written=0}
  function current(){
    for(let i=0;i<ops.length;){
      const op=ops[i++];
      if(op===4){path.d+="Z";continue}
      path.d+="MLQC"[op]+ops[i++]+" "+ops[i++];
      if(op>1)path.d+=" "+ops[i++]+" "+ops[i++];
      if(op===3)path.d+=" "+ops[i++]+" "+ops[i++];
    }
    ops=[];written=0;
    return path;
  }
  function reserveTape(end){
    if(end<=tape.length)return;
    if(end>1048576)throw Error("画笔传输超过 8 MiB");
    let size=tape.length;
    while(size<end)size*=2;
    const next=new Float64Array(size);
    next.set(tape.subarray(0,used));tape=next
  }
  function strokeData(){
    const n=ops.length;
    if(!n||path.d||used+1+n>tape.length)return reference(current());
    if(written===n)return address;
    // One immutable snapshot per fill/stroke, even if drawing continues.
    address=-used-1;written=n;
    tape[used++]=n;tape.set(ops,used);used+=n;
    return address;
  }
  function cuts(){
    if(s.clips.length&&s.cut===undefined){
      s.cut=clipSets.length;
      clipSets.push(s.clips.map(k=>({...k,d:reference(k.d)})));
    }
    return s.cut
  }
  function emit(d,props){
    if(!d||s.globalAlpha<=0)return;
    const wire=d===path?strokeData():reference(d);
    if(wire==="")return;
    if(shapes.length>=30000)throw Error("单帧图形过多，请拆分程序图层");
    cuts()
    // emit owns its style object. Copy user-provided styles at the API edge.
    const shape=props;
    shape.d=wire;shape.m=s.m===identity?0:s.m;
    const alpha=Math.min(1,s.globalAlpha*(props.alpha??1));
    if(alpha!==1||props.alpha!==undefined)shape.alpha=alpha;
    shape.cut=s.cut;shape.section=section;
    if(s.globalCompositeOperation==="destination-out")shape.erase=true;
    if(shape.erase)delete shape.blend;
    else if(s.globalCompositeOperation!=="source-over")shape.blend=s.globalCompositeOperation;
    if(shape.fill&&typeof shape.fill==="object"){shape.gradient=shape.fill;delete shape.fill}
    else if(shape.fill)shape.fill=rgb(shape.fill,shape,"fillAlpha");
    if(modern&&shape.stroke&&typeof shape.stroke==="object"){
      shape.strokeGradient=shape.stroke;shape.stroke=shape.strokeGradient.stops?.[0]?.[1]
    }else if(shape.stroke)shape.stroke=rgb(shape.stroke,shape,"strokeAlpha");
    if(modern){
      if(shape.stroke && !(Number.isFinite(shape.width)&&shape.width>0))throw Error("描边宽度无效："+shape.width)
      for(const g of [shape.gradient,shape.strokeGradient])
        if(g&&(!Array.isArray(g.stops)||g.stops.length<2))throw Error("渐变至少需要两个色标")
      registerGlyph?.(d)
    }
    shapes.push(shape);
  }
  const styleKeys=new Set(["d","fill","stroke","width","alpha","fillAlpha","strokeAlpha","erase","blend","rule","cap","join","gradient","clip","clips","matrix"]);
  function paintPath(d,style){
    if(!fixed.api){emit(d,{...style});return}
    for(const k of Object.keys(style))if(!styleKeys.has(k)&&!(modern&&["miterLimit","dash","dashOffset","strokeGradient"].includes(k)))throw Error("c.path 不认识字段："+k);
    if(style.stroke&&style.width===undefined)style={...style,width:1}
    if(style.rule!==undefined&&style.rule!=="nonzero"&&style.rule!=="evenodd")throw Error("c.path 填充规则无效")
    const transform=m=>{
      if(!Array.isArray(m)||m.length!==6)throw Error("c.path 变换矩阵应有六个数")
      c.transform(...m)
    }
    if(!style.clips&&!style.matrix){emit(d,{...style});return}
    if(style.clips&&!Array.isArray(style.clips))throw Error("c.path 的 clips 应为裁切数组");
    c.save();
    try{
      for(const clip of style.clips||[]){
        for(const k of Object.keys(clip))if(!["d","rule","matrix"].includes(k))throw Error("c.path clips 不认识字段："+k);
        if(!clip.d||(clip.rule&&clip.rule!=="evenodd"&&clip.rule!=="nonzero"))throw Error("c.path 裁切路径或填充规则无效")
        const basis=s.m;
        if(clip.matrix)transform(clip.matrix);
        c.clip(clip.d,clip.rule);
        s.m=basis;
      }
      if(style.matrix)transform(style.matrix);
      const {clips,matrix,...ink}=style;
      emit(d,ink);
    }finally{c.restore()}
  }
  const c={
    width,height,fps,get frame(){return frame},get time(){return frame/fps},get beat(){return beat},get slot(){return slot},
    canvas:{width,height},random:rand,score,cards,drawings:art,
    get camera(){return Object.freeze({...now.camera})},
    mouth(name){return Object.hasOwn(now.mouths??{},name)?now.mouths[name]:0},
    basis(name){
      if(!String(name))throw Error("变换需要名称")
      ;(stats.$axes??=Object.create(null))[String(name)]=s.m.slice()
      points[String(name)]=xy(s.m,0,0)
    },
    guide(name,path){
      this.basis(name)
      const data=Array.isArray(path)?path.map(p=>[num(p[0]),num(p[1])]):pathstr(path)
      if(typeof data!=="string"&&!Array.isArray(data))throw Error("曲线需要 SVG、Path2D 或坐标数组")
      ;(stats.$guides??=Object.create(null))[String(name)]=data
    },
    transformOf(key){
      const m=now.axes?.[key]
      if(!Array.isArray(m))throw Error("没有变换输入："+key)
      const apply=(x,y)=>{const v=xy(m,num(x),num(y));return Object.assign(v,{x:v[0],y:v[1]})}
      return Object.freeze({a:m[0],b:m[1],c:m[2],d:m[3],e:m[4],f:m[5],apply,matrix:Object.freeze(m.slice())})
    },
    curve(key){return this.cord(key)},
    since(n){
      if(!score)throw Error("c.since 需要逐拍表");
      const pos=num(n)-score.s0/score.division;
      const i=Math.max(0,Math.min(score.beats.length-2,Math.floor(pos)));
      const sec=score.beats[i]+(pos-i)*(score.beats[i+1]-score.beats[i]);
      return Math.floor(frame-(sec*fps+score.offset)+1e-6)
    },
    cord(key){
      const data=now.cords?.[key]
      if(!Array.isArray(data))throw Error("没有连线输入："+key+"；请先设置 cords 或 inputs")
      const xy=(x,y)=>Object.assign([x,y],{x,y})
      const parts=data.map(seg=>seg.map(v=>xy(...v))),edges=[]
      let length=0
      for(const seg of parts)for(let j=1;j<seg.length;j++){
        const a=seg[j-1],b=seg[j],d=Math.hypot(b.x-a.x,b.y-a.y)
        if(d>1e-9){edges.push({a,b,d,s:length});length+=d}
      }
      function sample(u,tangent){
        const x=Math.max(0,Math.min(1,num(u)))*length
        if(!edges.length)return tangent?xy(0,0):parts[0][0]
        let lo=0,hi=edges.length
        while(hi-lo>1){const k=(lo+hi)>>1;if(edges[k].s<=x)lo=k;else hi=k}
        const {a,b,d,s}=edges[lo],dx=(b.x-a.x)/d,dy=(b.y-a.y)/d
        return tangent?xy(dx,dy):xy(a.x+dx*(x-s),a.y+dy*(x-s))
      }
      return {points:parts.flat(),parts,length,at:u=>sample(u,false),tangent:u=>sample(u,true)}
    },
    getTransform(){const m=s.m;return {a:m[0],b:m[1],c:m[2],d:m[3],e:m[4],f:m[5]}},
    section(key=""){const before=section;section=String(key);return before},
    part(key,fn){const before=section;section=String(key);try{return fn()}finally{section=before}},
    anchor(key,point){
       const id=point===undefined?key:key+"."+point;
       const a=now.anchors[id];if(!Array.isArray(a))throw Error("没有接点输入："+id);
       return Object.assign(a.slice(),{x:a[0],y:a[1]})
    },
    mark(name,value){stats[String(name)]=value},
    letter(char,x,y,w,h,stroke){
      const q=[[x,y],[x+w,y],[x,y+h],[x+w,y+h]].map(p=>xy(s.m,num(p[0]),num(p[1])))
      const xs=q.map(p=>p[0]),ys=q.map(p=>p[1])
      ;(stats.letters??=[]).push({char:String(char),min:[Math.min(...xs),Math.min(...ys)],max:[Math.max(...xs),Math.max(...ys)],stroke})
    },
    save(){stack.push({
      fillStyle:s.fillStyle,strokeStyle:s.strokeStyle,lineWidth:s.lineWidth,lineJoin:s.lineJoin,lineCap:s.lineCap,
      globalCompositeOperation:s.globalCompositeOperation,globalAlpha:s.globalAlpha,m:s.m,clips:s.clips,cut:s.cut,
      dash:s.dash,lineDashOffset:s.lineDashOffset,miterLimit:s.miterLimit
    })},restore(){if(stack.length)s=stack.pop()},
    transform(g,h,i,j,k,l){s.m=mul(s.m,num(g),num(h),num(i),num(j),num(k),num(l))},
    setTransform(...m){s.m=m.map(num)},resetTransform(){s.m=identity},
    translate(x,y){this.transform(1,0,0,1,x,y)},scale(x,y=x){this.transform(x,0,0,y,0,0)},
    rotate(rad){const a=Math.cos(rad),b=Math.sin(rad);this.transform(a,b,-b,a,0,0)},
    beginPath:fresh,
    moveTo(x,y){ops.push(0,num(x),num(y))},lineTo(x,y){ops.push(ops.length||path.d?1:0,num(x),num(y))},
    quadraticCurveTo(x,y,u,v){ops.push(2,num(x),num(y),num(u),num(v))},
    bezierCurveTo(x,y,u,v,a,b){ops.push(3,num(x),num(y),num(u),num(v),num(a),num(b))},
    closePath(){if(ops.length||path.d)ops.push(4)},
    clip(p=path,rule="nonzero"){if(p==="evenodd"||p==="nonzero"){rule=p;p=path} s.clips=[...s.clips,{...pack(pathstr(p===path?current():p),s.m),rule}];s.cut=undefined},
    fill(p=path,rule="nonzero"){if(p==="evenodd"||p==="nonzero"){rule=p;p=path}emit(p,rule==="evenodd"?{fill:s.fillStyle,rule}:{fill:s.fillStyle})},
    stroke(p=path){emit(p,s.lineCap==="round"&&s.lineJoin==="round"?{stroke:s.strokeStyle,width:s.lineWidth}:{stroke:s.strokeStyle,width:s.lineWidth,cap:s.lineCap,join:s.lineJoin})},
    fillRect(...a){const p=new Path2D();p.rect(...a);this.fill(p)},
    strokeRect(...a){const p=new Path2D();p.rect(...a);this.stroke(p)},
    clearRect(...a){const p=new Path2D();p.rect(...a);emit(p,{fill:"#000",erase:true})},
    createLinearGradient(x,y,u,v){return gradient("linear",[x,y],[u,v])},
    createRadialGradient(x,y,r,u,v,z){if(x!==u||y!==v||r!==0)throw Error("径向渐变请使用同心圆，起始半径为 0");return gradient("radial",[x,y],[x+z,y])},
    path(d,fill,stroke,width=1){if(typeof fill==="object"&&fill)paintPath(d,fill);else emit(d,{fill,stroke,width})},
    circle(x,y,r,fill,stroke,width=1){const p=new Path2D();p.arc(x,y,r,0,Math.PI*2);p.closePath();emit(p,{fill,stroke,width})},
    line(a,b,color,width=1){this.path("M"+a.join(" ")+"L"+b.join(" "),undefined,color,width)},
    point(name,x,y){points[name]=xy(s.m,num(x),num(y))},
    art(name,x=0,y=0,scale=1,angle=0,part){
      const item=art[name];if(!item)throw Error("未指定引用的画稿："+name);
      c.save();c.translate(x,y);c.rotate(angle);c.scale(scale);
      const paths=part?item.parts?.[part]:item.paths
      if(!paths)throw Error("找不到画稿分件："+part)
      for(const shape of paths){
         c.save();
         for(const clip of shape.clips||[]){
            const basis=s.m
            if(clip.matrix)c.transform(...clip.matrix)
            c.clip(new Path2D(clip.d),clip.rule||"nonzero")
            s.m=basis
         }
         if(shape.matrix)c.transform(...shape.matrix)
         emit(shape.d,{...shape});
         c.restore()
      }
      c.restore()
    }
  };
  for(const k of ["rect","roundRect","arc","ellipse"])c[k]=(...args)=>current()[k](...args);
  for(const k of ["fillStyle","strokeStyle","globalAlpha","lineWidth","lineCap","lineJoin","lineDashOffset","miterLimit"])Object.defineProperty(c,k,{get:()=>s[k],set:v=>{
    if(modern){
      if(k==="globalAlpha"&&(!Number.isFinite(v)||v<0||v>1))return;
      if(k==="lineCap"&&!["butt","round","square"].includes(v))return;
      if(k==="lineJoin"&&!["bevel","round","miter"].includes(v))return;
      if(k==="miterLimit"&&(!Number.isFinite(v)||v<=0))return;
      if(k==="lineDashOffset"&&!Number.isFinite(v))return;
      if(k==="lineWidth"&&(!Number.isFinite(v)||v<=0))throw Error("lineWidth 应大于零："+v);
    }
    s[k]=v
  }});
  Object.defineProperty(c,"globalCompositeOperation",{
    get:()=>s.globalCompositeOperation,
    set(v){
      if(v!=="source-over"&&v!=="destination-out"&&v!=="multiply"&&v!=="screen"&&v!=="lighter")throw Error("程序画笔不支持 globalCompositeOperation="+v+"；可用 source-over 叠画、multiply 正片叠底、screen 滤色、lighter 相加或 destination-out 本层挖洞");
      s.globalCompositeOperation=v;
    }
  });
  PEN_FEATURES
  const build=()=>{
    LIBRARIES
    ;return function(brush,f,values){
       SOURCE
       ;if(typeof draw!=="function")throw Error("请定义 function draw(c, frame, p) { … }");
       return draw(brush,f,values);
    }
  };
  // Keep ordinary calls and style setters on the direct lookup path.
  // Only a miss needs the diagnostic and the actual property name.
  Object.setPrototypeOf(c,new Proxy(Object.create(Object.prototype),{
    get(target,key,receiver){
      if(modern&&typeof key==="string"&&key!=="then"&&key!=="toJSON"&&!(key in target))throw Error("程序画笔不支持 "+key)
      return Reflect.get(target,key,receiver)
    },
    set(_target,key){throw Error("程序画笔没有属性："+String(key))}
  }));
  Object.preventExtensions(c);
  const retained=fixed.sequence?build():null;
  return function(sample){
    now=JSON.parse(sample);frame=now.frame;params=now.params;slot=now.slot;beat=now.beat;state=seed>>>0;
    shapes=[];points=Object.create(null);stack=[];section="";stats={};s=empty();fresh();used=0;
    added=[];extra=[];local.clear();clipSets=[];
    const result=(retained||build())(c,frame,Object.freeze(params));
    if(result&&typeof result.then==="function")throw Error("draw 必须同步完成");
    const json=JSON.stringify({shapes,points,stats,clipSets,added,extra,base:sent.size-added.length});
    return used?[json,tape.buffer,used]:json;
  };
})(AUTHOR)
`
