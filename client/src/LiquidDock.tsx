import { useLayoutEffect, useRef, type ReactNode } from "react";
import "./liquid-dock.css";

type Entry<T extends string> = { value:T; label:string; icon:ReactNode };
type Props<T extends string> = { items:Entry<T>[]; value:T; onValueChange:(value:T)=>void };

export function LiquidDock<T extends string>({ items, value, onValueChange }:Props<T>) {
  const rail=useRef<HTMLDivElement>(null);
  const canvas=useRef<HTMLCanvasElement>(null);
  const optics=useRef<ReturnType<typeof mountOptics> | null>(null);
  useLayoutEffect(() => {
    if (!rail.current || !canvas.current) return;
    const fx=mountOptics(rail.current,canvas.current);
    optics.current=fx;
    return () => { fx?.dispose(); optics.current=null; };
  },[]);
  useLayoutEffect(() => { optics.current?.move(items.findIndex(item=>item.value===value)); },[items,value]);
  return (
    <div className="yl-live-dock" ref={rail}>
      <canvas ref={canvas} className="yl-dock-optics" aria-hidden="true" />
      {items.map(item=>(
        <button key={item.value} type="button" className="yl-dock-button"
          aria-current={item.value===value?"page":undefined}
          onClick={()=>onValueChange(item.value)}>
          <span className="yl-dock-icon" aria-hidden="true">{item.icon}</span>
          <span className="vt-tab-label">{item.label}</span>
        </button>
      ))}
    </div>
  );
}

/* Adapted from the MIT Dinggao Floating Dock (Vane, 2026); license below.
   The sampled scene is the local Dock rail, never the surrounding app.
   Text and controls stay in the DOM so glass can't bend labels or steal taps. */
const vertex=`#version 300 es
void main(){ gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.); }`;
const fragment=`#version 300 es
precision highp float;
uniform vec2 extent;
uniform float center, stretch, dark;
out vec4 color;
float capsule(vec2 p, vec2 halfSize) {
  float r=min(halfSize.x,halfSize.y);
  return length(vec2(max(abs(p.x)-(halfSize.x-r),0.),p.y))-r;
}
float rail(vec2 p){
  float edge=capsule(p-extent*.5,extent*.5-vec2(1.));
  return smoothstep(-6.,0.,edge)*.78;
}
void main(){
  vec2 px=gl_FragCoord.xy;
  vec2 p=px-vec2(center,extent.y*.5);
  vec2 halfSize=vec2(extent.x*.107*(1.+.22*stretch),extent.y*.405*(1.-.07*stretch));
  float r=min(halfSize.x,halfSize.y), d=capsule(p,halfSize);
  float coverage=1.-smoothstep(-1.,1.,d);
  if(coverage<.001){color=vec4(0.);return;}
  vec2 dP=vec2(p.x-clamp(p.x,-(halfSize.x-r),halfSize.x-r),p.y);
  vec2 normal=length(dP)>.0001?normalize(dP):vec2(0.,1.);
  float edge=clamp(1.+d/(r*.74),0.,1.);
  vec2 shift=-normal*pow(edge,2.05)*r*.66-p*.115;
  vec3 refracted=vec3(rail(px+shift*1.12),rail(px+shift),rail(px+shift*.88));
  float beam=pow(edge,3.3), spec=pow(max(0.,dot(normal,vec2(-.62,.78))),1.5)*beam;
  float cool=pow(max(0.,dot(normal,vec2(.62,-.78))),1.9)*beam;
  vec3 floorTint=mix(vec3(.91,.955,.988),vec3(.13,.19,.26),dark);
  vec3 glass=floorTint-refracted*mix(.11,.055,dark)
    +vec3(spec)*mix(.23,.50,dark)+vec3(.17,.44,.69)*cool*.25;
  color=vec4(clamp(glass,0.,1.),coverage*(mix(.57,.73,dark)+.17*beam));
}`;

function mountOptics(rail:HTMLDivElement, canvas:HTMLCanvasElement) {
  const gl=canvas.getContext("webgl2",{alpha:true,antialias:false,premultipliedAlpha:false,powerPreference:"low-power"});
  if (!gl) return null;
  function compile(type:number,code:string){
    const shader=gl!.createShader(type);
    if(!shader) return null;
    gl!.shaderSource(shader,code);
    gl!.compileShader(shader);
    if(gl!.getShaderParameter(shader,gl!.COMPILE_STATUS))return shader;
    gl!.deleteShader(shader);
    return null;
  }
  const v=compile(gl.VERTEX_SHADER,vertex), f=compile(gl.FRAGMENT_SHADER,fragment);
  const program=v&&f?gl.createProgram():null;
  if(!program){if(v)gl.deleteShader(v);if(f)gl.deleteShader(f);return null;}
  gl.attachShader(program,v!);gl.attachShader(program,f!);gl.linkProgram(program);
  gl.deleteShader(v);gl.deleteShader(f);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS)){gl.deleteProgram(program);return null;}
  const ext=gl.getUniformLocation(program,"extent"), mid=gl.getUniformLocation(program,"center");
  const speed=gl.getUniformLocation(program,"stretch"), shade=gl.getUniformLocation(program,"dark");
  const motion=matchMedia("(prefers-reduced-motion: reduce)");
  let pos=0, from=0, to=0, start=0, frame=0, active=-1, ready=false, disposed=false, lost=false;
  const theme=rail.closest("[data-theme]");
  const draw=(now:number)=>{
    frame=0;
    if(disposed||lost) return;
    const t=motion.matches?1:Math.min(1,Math.max(0,(now-start)/340));
    const smooth=t*t*t*(t*(t*6-15)+10);
    pos=from+(to-from)*(smooth+Math.sin(t*Math.PI)*Math.sin(t*Math.PI*2)*.055*(1-t));
    const stretch=Math.min(1,Math.abs(to-from)*4)*30*t*t*(1-t)*(1-t)/1.875;
    gl.viewport(0,0,canvas.width,canvas.height);gl.useProgram(program);
    gl.uniform2f(ext,canvas.width,canvas.height);gl.uniform1f(mid,pos*canvas.width);
    gl.uniform1f(speed,stretch);
    gl.uniform1f(shade,rail.matches('[data-theme="dark"] *,[data-theme="night"] *')?1:0);
    gl.drawArrays(gl.TRIANGLES,0,3);
    rail.dataset.optics="on";
    if(t<1) frame=requestAnimationFrame(draw);
  };
  function resize(){
    if(disposed||lost) return;
    const scale=Math.min(devicePixelRatio||1,2);
    canvas.width=Math.max(2,Math.round(rail.clientWidth*scale));
    canvas.height=Math.max(2,Math.round(rail.clientHeight*scale));
    if(ready) move(active,true);
  }
  function move(index:number, snap=false){
    if(index<0 || disposed || lost || (ready&&active===index&&!snap)) return;
    const btn=rail.querySelectorAll("button")[index];
    if(!btn||!rail.clientWidth) return;
    active=index;
    const next=(btn.offsetLeft+btn.offsetWidth/2)/rail.clientWidth;
    from=!ready||snap||motion.matches?next:pos;
    to=next; start=performance.now()-(from===to?340:0); ready=true;
    cancelAnimationFrame(frame);
    draw(performance.now());
  }
  const contextLost=()=>{ lost=true;cancelAnimationFrame(frame);delete rail.dataset.optics; };
  canvas.addEventListener("webglcontextlost",contextLost);
  const observer=new ResizeObserver(resize);observer.observe(rail);
  const themeObserver=new MutationObserver(()=>move(active,true));
  if(theme) themeObserver.observe(theme,{attributes:true,attributeFilter:["data-theme"]});
  resize();
  return {move,dispose(){disposed=true;cancelAnimationFrame(frame);observer.disconnect();themeObserver.disconnect();
    canvas.removeEventListener("webglcontextlost",contextLost);delete rail.dataset.optics;gl.deleteProgram(program);}};
}

/*
MIT License

Copyright (c) 2026 Vane (Dinggao · dinggao.design)

Scope Notice:
This MIT License applies strictly to the 12 free open-source UI and motion
components included in this repository. All Pro components (108+ and weekly
additions) hosted on https://dinggao.design are commercial works and are NOT
covered by this MIT License.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
