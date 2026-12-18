const stackPanel=document.querySelector(".stack");stackPanel&&matchMedia("(min-width: 760px) and (min-height: 820px)").matches&&(stackPanel.open=!0);function paintLabel(d,E){const u=document.createTreeWalker(E,NodeFilter.SHOW_TEXT),A=document.createRange();for(;u.nextNode();){const m=u.currentNode,f=getComputedStyle(m.parentElement);d.font=[f.fontStyle,f.fontWeight,f.fontSize,f.fontFamily].join(" ");const e=d.measureText("Mg"),a=Number.isFinite(e.fontBoundingBoxAscent)?(e.fontBoundingBoxAscent-e.fontBoundingBoxDescent)/2:parseFloat(f.fontSize)*.36;for(const s of m.data.matchAll(/\S+/g)){const t=s[0];A.setStart(m,s.index),A.setEnd(m,s.index+t.length);const c=A.getBoundingClientRect();d.save(),d.translate(c.left,c.top+c.height/2),d.scale(c.width/d.measureText(t).width,1),d.fillText(t,0,a),d.restore()}}}window.kenFilaments=(()=>{const q=matchMedia("(max-width: 700px), (pointer: coarse)").matches,d=`#version 300 es
    layout(location=0) in vec4 samplePoint;
    uniform vec2 viewport;
    uniform vec2 canvasOrigin;
    uniform float scale;
    uniform float time;
    uniform float msPerPixel, identity;
    uniform vec3 entryA,entryB,entryEye;
    out vec3 light;
    out float halo;

    void main() {
      vec2 dest = samplePoint.xy;
      float seed = samplePoint.w;
      float age = time - (dest.x + dest.y) * msPerPixel;
      float drift = fract(seed * 73.2);
      float life = age + 78. * (drift - .5);
      if (life < -520. || life > 330.) {
        gl_Position = vec4(2., 2., 0., 1.);
        gl_PointSize = 1.;
        return;
      }

      float flight = 1. - smoothstep(-485., -18., life);
      float lane = floor(seed * 2.);
      float band = floor((dest.y + 4.) / 48.);
      vec2 pos = dest;
      pos.x += flight * (72. + 30. * cos(lane * 3.7 + band + flight * 5.));
      float curl = pos.x * .031 + band * 1.9 + lane * 2.1 - time * .004;
      float wave = sin(curl) + .35 * sin(1.7 * curl + lane + time * .006);
      float thread = band * 48. + 20. + 17. * wave + 8. * (lane - .5);
      pos.y = mix(pos.y, thread, smoothstep(.02, .38, flight));
      float grain = fract(seed * 439.);
      float spin = seed * 96. + flight * 5.;
      pos += vec2(cos(spin), sin(spin)) * flight * (1.7 + 52. * pow(grain, 5.));

      if(identity==11.){
        float swirl=dest.x*.013+band*2.2+flight*5.6;
        pos=dest+flight*vec2(84.+36.*cos(swirl),42.*sin(swirl)+grain*11.);
        pos+=flight*flight*vec2(19.*sin(spin),28.*cos(spin));
      }else if(identity==12.){
        float cut=floor(flight*10.+.5)*.1;
        pos=dest+vec2(1.,-.57)*cut*(52.+86.*grain);
        pos.y+=cut*(drift-.5)*6.;
      }
      float heat = smoothstep(-205., 28., life);
      float fade = smoothstep(-520., -320., life) * (1. - smoothstep(35., 295., life));
      float flash = exp(-abs(life) * .014);
      halo = step(.929, fract(seed * 18.1));
      float size = mix(1. + grain * 1.1, 1.42, heat) + .58 * flash;
      if(identity==12.)halo=0.;
      gl_PointSize = scale * mix(size, 14. + 9. * flash, halo);
      float flow=.5+.5*sin(dest.x*.023-dest.y*.034-time*.006+drift*1.65);
      vec3 vapor=mix(entryA,entryB,flow);
      vec3 core=mix(entryEye,vec3(1.),.46);
      vec3 pigment=mix(vapor,core,heat*(1.-halo)*.84);
      if(identity==12.)pigment=mix(entryA,entryB,step(.72,grain));
      if(grain>.97) pigment=core*1.21;
      float strength = mix(.28 + .36 * grain, .39, heat) + .34 * flash;
      light = pigment * fade * strength * samplePoint.z * mix(1., .105, halo);
      gl_Position = vec4(((pos-canvasOrigin) / viewport * 2. - 1.) * vec2(1., -1.), 0., 1.);
    }`,E=`#version 300 es
    precision mediump float;
    in vec3 light;
    in float halo;
    out vec4 color;
    void main() {
      vec2 p = gl_PointCoord * 2. - 1.;
      float r = dot(p, p);
      float intensity = mix(1. - smoothstep(.08, 1., r), exp(-r * 5.), halo);
      color = vec4(light * intensity, max(light.r,max(light.g,light.b)) * intensity);
    }`;let u;function A(e,a){const s=document.createElement("canvas"),t=q ? .55 : 1.1;s.width=Math.ceil(a.width*t),s.height=Math.ceil(a.height*t);const c=s.getContext("2d",{willReadFrequently:!0});c.scale(t,t),c.translate(-a.left,-a.top),e.forEach(i=>paintLabel(c,i));const p=c.getImageData(0,0,s.width,s.height).data,x=[];for(let i=0;i<s.height;i++)for(let r=0;r<s.width;r++){const n=p[4*(i*s.width+r)+3];n<54||x.push(a.left+(r+.5)/t,a.top+(i+.5)/t,n/255,Math.random())}return new Float32Array(x)}function m(e,a,s,t,c,p,x,i){const r=createShaderProgram(e,d,E);e.bindBuffer(e.ARRAY_BUFFER,e.createBuffer()),e.bufferData(e.ARRAY_BUFFER,a,e.STATIC_DRAW),e.enableVertexAttribArray(0),e.vertexAttribPointer(0,4,e.FLOAT,!1,0,0),e.enable(e.BLEND),e.blendFunc(e.ONE,e.ONE),e.uniform2f(e.getUniformLocation(r,"viewport"),s,t),e.uniform2f(e.getUniformLocation(r,"canvasOrigin"),x,i);const n=window.kenPalette||[[197,238,255],[38,147,255],[201,54,255]];["entryEye","entryA","entryB"].forEach((h,g)=>e.uniform3fv(e.getUniformLocation(r,h),n[g].map(v=>v/255)));const l=e.getUniformLocation(r,"identity"),L=e.getUniformLocation(r,"scale");e.uniform1f(e.getUniformLocation(r,"msPerPixel"),p);const w=e.getUniformLocation(r,"time");return(h,g,v,P,B)=>{e.clear(e.COLOR_BUFFER_BIT),e.uniform1f(l,g&&window.kenOpening||0),e.uniform1f(L,e.drawingBufferWidth/s);const F=g?h-B+c*p:v==="out"?-h*P+c*p:h*P-B+c*p;e.uniform1f(w,F),e.drawArrays(e.POINTS,0,a.length/4)}}function f({labels:e=[],mode:a="in",duration:s=1100,opening:t=!1,startTime:c=performance.now(),firstLetter:p=1010,msPerPixel:x=1.48,origin:i=null}={}){u&&u.cancel();const r=Array.from(e).filter(o=>{const b=o.getBoundingClientRect();return b.width>0&&b.height>0});if(!r.length||matchMedia("(prefers-reduced-motion: reduce)").matches&&!t)return{cancel(){},promise:Promise.resolve(!1)};const n=r.map(o=>o.getBoundingClientRect()),l=Math.max(0,Math.floor(Math.min(...n.map(o=>o.left)))-86),L=Math.max(0,Math.floor(Math.min(...n.map(o=>o.top)))-138),w=Math.max(1,Math.min(document.documentElement.clientWidth,Math.ceil(Math.max(...n.map(o=>o.right)))+194)-l),h=Math.max(1,Math.min(innerHeight,Math.ceil(Math.max(...n.map(o=>o.bottom)))+138)-L),g={left:l,top:L,width:w,height:h},v=i?.getBoundingClientRect(),P=t||a==="in"?v?v.left+v.top:0:r.reduce((o,b)=>{const U=b.getBoundingClientRect();return o+U.left+U.top},0)/r.length,B=t?1:a==="out"?1.4:1.7,F=t?x:a==="out"?.15:.204,C=t?p:460,y=document.createElement("canvas");y.className="filaments",y.setAttribute("aria-hidden","true"),Object.assign(y.style,{left:l+"px",top:L+"px",width:`${w}px`,height:`${h}px`});const R=y.getContext("webgl2",{antialias:!1,depth:!1});if(!R)return{cancel(){},promise:Promise.resolve(!1)};const T=A(r,g);if(!T.length)return R.getExtension("WEBGL_lose_context")?.loseContext(),{cancel(){},promise:Promise.resolve(!1)};const _=m(R,T,w,h,P,F,l,L);let k,S=!1,O,z=0;const M={promise:new Promise(o=>{O=o}),syncStart(o){c=o},cancel(){S||(S=!0,cancelAnimationFrame(k),y.remove(),R.getExtension("WEBGL_lose_context")?.loseContext(),u===M&&(u=null),O(!1))}};u=M;{const o=Math.min(t ? (q ? .8 : 1.2) : 2,devicePixelRatio||1);y.width=Math.round(w*o),y.height=Math.round(h*o),R.viewport(0,0,y.width,y.height),document.body.append(y)}t&&_(0,!0,a,B,C);function W(o){if(S)return;const b=o-c;if(b>=s){M.cancel();return}(!t||b>=5300)&&o-z>=14&&(z=o,_(b,t,a,B,C)),k=requestAnimationFrame(W)}return k=requestAnimationFrame(W),M}return{run:f}})(),(async()=>{if(window.openingPreview)return;const d=document.documentElement,E=matchMedia("(prefers-reduced-motion: reduce)");if(!E.matches&&!window.scrollY&&!document.hidden&&(await Promise.race([document.fonts.ready,new Promise(n=>setTimeout(n,450))]),await new Promise(n=>requestAnimationFrame(()=>requestAnimationFrame(n)))),E.matches||window.scrollY||document.hidden){d.classList.remove("opening"),window.dispatchEvent(new Event("openingend"));return}const u=document.querySelector("main"),A=u.querySelectorAll(".name, #sound-label, .intro p, #surprise span, .stack summary, .stack dt, .stack dd, section h2, .email a"),m=Array.from(A).filter(n=>{const l=n.getBoundingClientRect();return l.width>0&&l.height>0&&l.bottom>0&&l.top<innerHeight&&l.right>0&&l.left<innerWidth});m.forEach(n=>n.classList.add("ink")),window.dispatchEvent(new Event("ken-prepare"));let f=performance.now();const e=5850,a=innerWidth,s=innerHeight;let t;try{r()}catch(n){console.warn("Using the text mask alone.",n)}f=performance.now(),t?.syncStart?.(f),d.classList.remove("opening"),d.classList.add("arriving"),window.dispatchEvent(new CustomEvent("ken-start",{detail:f}));const c=setTimeout(i,7700);window.addEventListener("pointerdown",i),window.addEventListener("keydown",i),window.addEventListener("resize",x),window.addEventListener("pagehide",i),document.addEventListener("visibilitychange",p),E.addEventListener("change",i);function p(){document.hidden&&i()}function x(){(innerWidth!==a||innerHeight!==s)&&i()}function i(){clearTimeout(c),t?.cancel(),d.classList.remove("arriving"),m.forEach(n=>{n.classList.remove("ink"),n.style.removeProperty("--sweep"),n.style.removeProperty("--start")}),window.removeEventListener("pointerdown",i),window.removeEventListener("keydown",i),window.removeEventListener("resize",x),window.removeEventListener("pagehide",i),document.removeEventListener("visibilitychange",p),E.removeEventListener("change",i),window.dispatchEvent(new Event("openingend"))}function r(){if(performance.now()-f>e)return;const n=u.querySelector("header"),l=n.getBoundingClientRect(),L=Array.from(m,w=>w.getBoundingClientRect());m.forEach((w,h)=>{const g=L[h],v=1.48*(g.width+g.height),P=g.left-l.left+g.top-l.top;w.style.setProperty("--sweep",2*v+"ms"),w.style.setProperty("--start",e+1.48*P-v/2+"ms")}),t=window.kenFilaments.run({labels:m,mode:"in",duration:7700,opening:!0,startTime:f,firstLetter:e,msPerPixel:1.48,origin:n})}})();