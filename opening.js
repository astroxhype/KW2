// Measure words in place so the browser keeps control of line breaking,
// kerning, and the baseline of the italic phrase in the introduction.
function paintLabel(ctx, label) {
  const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const style = getComputedStyle(node.parentElement);
    ctx.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(' ');
    const metrics = ctx.measureText('Mg');
    const baseline = Number.isFinite(metrics.fontBoundingBoxAscent)
      ? (metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2
      : parseFloat(style.fontSize) * .36;
    for (const match of node.data.matchAll(/\S+/g)) {
      const word = match[0];
      range.setStart(node, match.index);
      range.setEnd(node, match.index + word.length);
      const rect = range.getBoundingClientRect();
      ctx.save();
      ctx.translate(rect.left, rect.top + rect.height / 2);
      ctx.scale(rect.width / ctx.measureText(word).width, 1);
      ctx.fillText(word, 0, baseline);
      ctx.restore();
    }
  }
}

window.kenFilaments = (() => {
  const vertex = `#version 300 es
    layout(location=0) in vec4 samplePoint;
    uniform vec2 viewport;
    uniform vec2 canvasOrigin;
    uniform float scale;
    uniform float time;
    uniform float msPerPixel;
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

      float heat = smoothstep(-205., 28., life);
      float fade = smoothstep(-520., -320., life) * (1. - smoothstep(35., 295., life));
      float flash = exp(-abs(life) * .014);
      halo = step(.929, fract(seed * 18.1));
      float size = mix(1. + grain * 1.1, 1.42, heat) + .58 * flash;
      gl_PointSize = scale * mix(size, 14. + 9. * flash, halo);
      float flow=.5+.5*sin(dest.x*.023-dest.y*.034-time*.006+drift*1.65);
      vec3 vapor=mix(entryA,entryB,flow);
      vec3 core=mix(entryEye,vec3(1.),.46);
      vec3 pigment=mix(vapor,core,heat*(1.-halo)*.84);
      if(grain>.97) pigment=core*1.21;
      float strength = mix(.28 + .36 * grain, .39, heat) + .34 * flash;
      light = pigment * fade * strength * samplePoint.z * mix(1., .105, halo);
      gl_Position = vec4(((pos-canvasOrigin) / viewport * 2. - 1.) * vec2(1., -1.), 0., 1.);
    }`;
  const fragment = `#version 300 es
    precision mediump float;
    in vec3 light;
    in float halo;
    out vec4 color;
    void main() {
      vec2 p = gl_PointCoord * 2. - 1.;
      float r = dot(p, p);
      float intensity = mix(1. - smoothstep(.08, 1., r), exp(-r * 5.), halo);
      color = vec4(light * intensity, max(light.r,max(light.g,light.b)) * intensity);
    }`;
  let activeRun;

  function sampleText(labels, area) {
    const mask = document.createElement('canvas');
    const density = 1.1;
    mask.width = Math.ceil(area.width * density);
    mask.height = Math.ceil(area.height * density);
    const ctx = mask.getContext('2d', {willReadFrequently: true});
    ctx.scale(density, density);
    ctx.translate(-area.left, -area.top);
    labels.forEach(label => paintLabel(ctx, label));
    const pixels = ctx.getImageData(0, 0, mask.width, mask.height).data;
    const points = [];
    for (let y = 0; y < mask.height; y++) {
      for (let x = 0; x < mask.width; x++) {
        const alpha = pixels[4 * (y * mask.width + x) + 3];
        if (alpha < 54) continue;
        points.push(area.left+(x + .5) / density, area.top+(y + .5) / density, alpha / 255, Math.random());
      }
    }
    return new Float32Array(points);
  }

  function makeFilaments(gl, points, width, height, offset, msPerPixel, left, top) {
    const program = createShaderProgram(gl, vertex, fragment);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.uniform2f(gl.getUniformLocation(program, 'viewport'), width, height);
    gl.uniform2f(gl.getUniformLocation(program, 'canvasOrigin'),left,top);
    const palette=window.kenPalette||[[197,238,255],[38,147,255],[201,54,255]];
    ['entryEye','entryA','entryB'].forEach((key,i)=>gl.uniform3fv(gl.getUniformLocation(program,key),palette[i].map(c=>c/255)));
    const pixelScale = gl.getUniformLocation(program, 'scale');
    gl.uniform1f(gl.getUniformLocation(program, 'msPerPixel'), msPerPixel);
    const clock = gl.getUniformLocation(program, 'time');
    return (elapsed, opening, mode, speed, firstLetter) => {
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(pixelScale, gl.drawingBufferWidth / width);
      const time = opening ?
        elapsed-firstLetter+offset*msPerPixel :
        mode === 'out' ? -elapsed*speed+offset*msPerPixel :
          elapsed*speed-firstLetter+offset*msPerPixel;
      gl.uniform1f(clock,time);
      gl.drawArrays(gl.POINTS, 0, points.length / 4);
    };
  }

  function run({
    labels = [],
    mode = 'in',
    duration = 1100,
    opening = false,
    startTime = performance.now(),
    firstLetter = 1010,
    msPerPixel = 1.48,
    origin = null
  } = {}) {
    if (activeRun) activeRun.cancel();
    const elements = Array.from(labels).filter(label => {
      const rect = label.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    if (!elements.length || matchMedia('(prefers-reduced-motion: reduce)').matches && !opening) {
      return {cancel() {}, promise: Promise.resolve(false)};
    }

    // Keep the reveal clock in page coordinates but rasterize only the text
    // and the area its sparks can reach, including the rightward drift.
    const boxes=elements.map(label=>label.getBoundingClientRect());
    const left=Math.max(0,Math.floor(Math.min(...boxes.map(b=>b.left)))-86);
    const top=Math.max(0,Math.floor(Math.min(...boxes.map(b=>b.top)))-138);
    const width=Math.max(1,Math.min(document.documentElement.clientWidth,Math.ceil(Math.max(...boxes.map(b=>b.right)))+194)-left);
    const height=Math.max(1,Math.min(innerHeight,Math.ceil(Math.max(...boxes.map(b=>b.bottom)))+138)-top);
    const area = {left,top,width,height};
    const originRect = origin?.getBoundingClientRect();
    const offset = opening || mode === 'in' ?
      (originRect ? originRect.left+originRect.top : 0) :
      elements.reduce((sum,label) => {
        const rect = label.getBoundingClientRect();
        return sum+rect.left+rect.top;
      },0)/elements.length;
    const speed = opening ? 1 : mode === 'out' ? 1.4 : 1.7;
    const pointRate = opening ? msPerPixel : mode === 'out' ? .15 : .204;
    const base = opening ? firstLetter : 460;
    const canvas = document.createElement('canvas');
    canvas.className = 'filaments';
    canvas.setAttribute('aria-hidden','true');
    Object.assign(canvas.style,{
      left:left+'px',top:top+'px',width:`${width}px`,height:`${height}px`
    });
    const gl = canvas.getContext('webgl2',{antialias:false,depth:false});
    if (!gl) return {cancel() {}, promise: Promise.resolve(false)};
    const points = sampleText(elements,area);
    if (!points.length) {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return {cancel() {}, promise: Promise.resolve(false)};
    }
    const draw = makeFilaments(gl,points,width,height,offset,pointRate,left,top);
    let frame;
    let finished = false;
    let resolveRun;
    const promise = new Promise(resolve => { resolveRun = resolve; });
    const handle = {
      promise,
      cancel() {
        if (finished) return;
        finished = true;
        cancelAnimationFrame(frame);
        canvas.remove();
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        if (activeRun === handle) activeRun = null;
        resolveRun(false);
      }
    };
    activeRun = handle;

    {
      const scale = Math.min(opening ? 1.2 : 2,devicePixelRatio || 1);
      canvas.width = Math.round(width*scale);
      canvas.height = Math.round(height*scale);
      gl.viewport(0,0,canvas.width,canvas.height);
      document.body.append(canvas);
    }
    if (opening) draw(0,true,mode,speed,base);
    function animate(now) {
      if (finished) return;
      const elapsed = now-startTime;
      if (elapsed >= duration) {
        handle.cancel();
        return;
      }
      if (!opening || elapsed >= 1880) draw(elapsed,opening,mode,speed,base);
      frame = requestAnimationFrame(animate);
    }
    frame = requestAnimationFrame(animate);
    return handle;
  }

  return {run};
})();

(async () => {
  if (window.openingPreview) return;
  const root = document.documentElement;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  if (!reduced.matches && !window.scrollY && !document.hidden) {
    // Let the first mascot paint and font layout finish before starting the CSS clock.
    await Promise.race([document.fonts.ready,new Promise(done=>setTimeout(done,450))]);
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
  }
  root.classList.remove('opening');
  if (reduced.matches || window.scrollY) {
    window.dispatchEvent(new Event('openingend'));
    return;
  }

  const main = document.querySelector('main');
  const allLabels = main.querySelectorAll(
    '.name, #sound-label, .intro p, #surprise span, section h2, .email a'
  );
  const labels = Array.from(allLabels).filter(label => {
    const rect = label.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 &&
      rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
  });
  labels.forEach(label => label.classList.add('ink'));
  const curtain=document.createElement('style');
  curtain.textContent='main,.light,#rig,#gravity{visibility:hidden!important}';
  document.head.append(curtain);

  let start = performance.now();
  window.dispatchEvent(new CustomEvent('ken-start',{detail:start}));
  const firstLetter = 2370;
  const initialWidth = innerWidth;
  const initialHeight = innerHeight;
  let run;
  let timer = setTimeout(()=>{
    start=performance.now();
    root.classList.add('arriving');
    curtain.remove();
    timer=setTimeout(finish,3890);
    beginText();
  },3000);
  window.addEventListener('pointerdown',finish);
  window.addEventListener('keydown',finish);
  window.addEventListener('resize',onResize);
  window.addEventListener('pagehide',finish);
  document.addEventListener('visibilitychange',onVisibility);
  reduced.addEventListener('change',finish);

  function onVisibility() {
    if (document.hidden) finish();
  }

  function onResize() {
    if (innerWidth !== initialWidth || innerHeight !== initialHeight) finish();
  }

  function finish() {
    clearTimeout(timer);
    curtain.remove();
    run?.cancel();
    root.classList.remove('arriving');
    labels.forEach(label => {
      label.classList.remove('ink');
      label.style.removeProperty('--sweep');
      label.style.removeProperty('--start');
    });
    window.removeEventListener('pointerdown',finish);
    window.removeEventListener('keydown',finish);
    window.removeEventListener('resize',onResize);
    window.removeEventListener('pagehide',finish);
    document.removeEventListener('visibilitychange',onVisibility);
    reduced.removeEventListener('change',finish);
    window.dispatchEvent(new Event('openingend'));
  }

  function prepare() {
    if (!root.classList.contains('arriving')) return;
    if (performance.now()-start > firstLetter) return;
    const origin = main.querySelector('header');
    const originRect = origin.getBoundingClientRect();
    const bounds = Array.from(labels,label => label.getBoundingClientRect());
    labels.forEach((label,index) => {
      const box = bounds[index];
      const sweep = 1.48*(box.width+box.height);
      const distance = box.left-originRect.left+box.top-originRect.top;
      label.style.setProperty('--sweep',2*sweep+'ms');
      label.style.setProperty('--start',firstLetter+1.48*distance-sweep/2+'ms');
    });
    run = window.kenFilaments.run({
      labels,mode:'in',duration:3890,opening:true,startTime:start,
      firstLetter,msPerPixel:1.48,origin
    });
  }

  function beginText(){try { prepare(); } catch(error) {
    console.warn('Using the text mask alone.',error); }
  }
})();
