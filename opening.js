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

  const TARGET_PARTICLES = 140000;

  // Replicate glyph samples into many simulated particles. Layout per particle:
  // pos.xy, vel.xy, dest.xy, seed, alpha (8 floats, 32 bytes).
  function expandPoints(points, targetCount) {
    const sampleCount = points.length / 4;
    if (!sampleCount) return new Float32Array(0);
    const copies = Math.max(1, Math.min(8, Math.round(targetCount / sampleCount)));
    const out = new Float32Array(sampleCount * copies * 8);
    let w = 0;
    for (let i = 0; i < sampleCount; i++) {
      const x = points[i*4], y = points[i*4+1], alpha = points[i*4+2], seed = points[i*4+3];
      for (let c = 0; c < copies; c++) {
        const a = Math.random() * Math.PI * 2;
        const r = 18 + Math.random() * 80;
        out[w++] = x + Math.cos(a) * r + 20 + Math.random() * 40;
        out[w++] = y + Math.sin(a) * r * .72;
        out[w++] = 0; out[w++] = 0;
        out[w++] = x; out[w++] = y;
        out[w++] = (seed + c * .6180339) % 1;
        out[w++] = alpha;
      }
    }
    return out;
  }

  function paletteRGB() {
    const palette = window.kenPalette || [[197,238,255],[38,147,255],[201,54,255]];
    return palette.map(c => c.map(v => v / 255));
  }

  // Shared color/appearance logic, expressed in both WGSL and GLSL below.
  // life stages: drift (noise) -> snap (spring) -> settled, keyed off the
  // same per-particle staggered clock as the original filament sweep.

  function wgslShaders(palette) {
    const [eye, a, b] = palette.map(c => `vec3f(${c[0].toFixed(4)},${c[1].toFixed(4)},${c[2].toFixed(4)})`);
    const compute = `
struct Particle {
  pos : vec2f,
  vel : vec2f,
  dest : vec2f,
  seed : f32,
  alpha : f32,
};
struct Params {
  time : f32,
  dt : f32,
  msPerPixel : f32,
  count : u32,
};
@group(0) @binding(0) var<storage, read_write> parts : array<Particle>;
@group(0) @binding(1) var<uniform> params : Params;

@compute @workgroup_size(64)
fn simMain(@builtin(global_invocation_id) gid : vec3u) {
  let i = gid.x;
  if (i >= params.count) { return; }
  var p = parts[i];
  let drift = fract(p.seed * 73.2);
  let age = params.time - (p.dest.x + p.dest.y) * params.msPerPixel;
  let life = age + 78.0 * (drift - 0.5);
  let act = smoothstep(-560.0, -300.0, life);
  let toDest = p.dest - p.pos;
  var force = toDest * (140.0 * act + 3.0 * (1.0 - act));
  force -= p.vel * (16.0 * act + 0.35);
  let t = params.time * 0.001;
  let turb = (1.0 - act) * 90.0 + 3.5;
  let nx = sin(p.pos.y * 0.021 + t * 0.9 + p.seed * 31.0)
         + 0.5 * sin(p.pos.y * 0.043 - t * 0.7 + p.seed * 57.0);
  let ny = sin(p.pos.x * 0.019 - t * 0.8 + p.seed * 43.0)
         + 0.5 * sin(p.pos.x * 0.037 + t * 0.6 + p.seed * 71.0);
  force += vec2f(nx, ny) * turb;
  p.vel += force * params.dt;
  p.pos += p.vel * params.dt;
  parts[i] = p;
}`;
    const render = `
struct Particle {
  pos : vec2f,
  vel : vec2f,
  dest : vec2f,
  seed : f32,
  alpha : f32,
};
struct RParams {
  viewport : vec2f,
  canvasOrigin : vec2f,
  scale : f32,
  time : f32,
  msPerPixel : f32,
  pad : f32,
};
@group(0) @binding(0) var<storage, read> parts : array<Particle>;
@group(0) @binding(1) var<uniform> rp : RParams;

struct VSOut {
  @builtin(position) position : vec4f,
  @location(0) uv : vec2f,
  @location(1) light : vec3f,
  @location(2) halo : f32,
};

@vertex
fn vsMain(@builtin(vertex_index) vi : u32, @builtin(instance_index) ii : u32) -> VSOut {
  var out : VSOut;
  let p = parts[ii];
  var corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0)
  );
  let corner = corners[vi];
  let dest = p.dest;
  let seed = p.seed;
  let time = rp.time;
  let drift = fract(seed * 73.2);
  let age = time - (dest.x + dest.y) * rp.msPerPixel;
  let life = age + 78.0 * (drift - 0.5);
  let grain = fract(seed * 439.0);
  let heat = smoothstep(-205.0, 28.0, life);
  let fade = smoothstep(-1450.0, -1050.0, life) * (1.0 - smoothstep(35.0, 295.0, life));
  let flash = exp(-abs(life) * 0.014);
  let halo = step(0.929, fract(seed * 18.1));
  var size = mix(1.0 + grain * 1.1, 1.42, heat) + 0.58 * flash;
  size = mix(size, 14.0 + 9.0 * flash, halo);
  let flow = 0.5 + 0.5 * sin(dest.x * 0.023 - dest.y * 0.034 - time * 0.006 + drift * 1.65);
  let vapor = mix(${a}, ${b}, flow);
  let core = mix(${eye}, vec3f(1.0, 1.0, 1.0), 0.46);
  var pigment = mix(vapor, core, heat * (1.0 - halo) * 0.84);
  if (grain > 0.97) { pigment = core * 1.21; }
  let strength = mix(0.28 + 0.36 * grain, 0.39, heat) + 0.34 * flash;
  var light = pigment * fade * strength * p.alpha * mix(1.0, 0.105, halo);
  if (life < -1500.0 || life > 330.0) { light = vec3f(0.0, 0.0, 0.0); }
  out.light = light;
  out.halo = halo;
  out.uv = corner;
  let half = size * rp.scale * 0.5;
  let pos = vec2f(
    (p.pos.x - rp.canvasOrigin.x) * rp.scale,
    (p.pos.y - rp.canvasOrigin.y) * rp.scale
  ) + corner * half;
  let clip = (pos / (rp.viewport * rp.scale) * 2.0 - 1.0) * vec2f(1.0, -1.0);
  out.position = vec4f(clip, 0.0, 1.0);
  return out;
}

@fragment
fn fsMain(in : VSOut) -> @location(0) vec4f {
  let r = dot(in.uv, in.uv);
  if (r > 1.0) { discard; }
  let intensity = mix(1.0 - smoothstep(0.08, 1.0, r), exp(-r * 5.0), in.halo);
  let c = in.light * intensity;
  return vec4f(c, max(c.r, max(c.g, c.b)) * intensity);
}`;
    return {compute, render};
  }

  async function initWebGPU(canvas, particles, width, height, msPerPixel, left, top) {
    if (!navigator.gpu) return null;
    let device;
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) return null;
      device = await adapter.requestDevice();
    } catch (error) { return null; }
    try {
      const context = canvas.getContext('webgpu');
      if (!context) { device.destroy(); return null; }
      const format = navigator.gpu.getPreferredCanvasFormat();
      context.configure({device, format, alphaMode: 'premultiplied'});
      const count = particles.length / 8;
      const {compute, render} = wgslShaders(paletteRGB());
      const simModule = device.createShaderModule({code: compute});
      const renderModule = device.createShaderModule({code: render});
      const simBuffer = device.createBuffer({
        size: particles.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
      });
      device.queue.writeBuffer(simBuffer, 0, particles);
      const paramsBuffer = device.createBuffer({size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
      const rparamsBuffer = device.createBuffer({size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
      const simPipe = device.createComputePipeline({
        layout: 'auto',
        compute: {module: simModule, entryPoint: 'simMain'}
      });
      const renderPipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: {module: renderModule, entryPoint: 'vsMain'},
        fragment: {module: renderModule, entryPoint: 'fsMain', targets: [{
          format,
          blend: {
            color: {srcFactor: 'one', dstFactor: 'one', operation: 'add'},
            alpha: {srcFactor: 'one', dstFactor: 'one', operation: 'add'}
          }
        }]},
        primitive: {topology: 'triangle-list'}
      });
      const simBind = device.createBindGroup({
        layout: simPipe.getBindGroupLayout(0),
        entries: [
          {binding: 0, resource: {buffer: simBuffer}},
          {binding: 1, resource: {buffer: paramsBuffer}}
        ]
      });
      const renderBind = device.createBindGroup({
        layout: renderPipe.getBindGroupLayout(0),
        entries: [
          {binding: 0, resource: {buffer: simBuffer}},
          {binding: 1, resource: {buffer: rparamsBuffer}}
        ]
      });
      let destroyed = false;
      device.lost.then(() => { destroyed = true; });
      return {
        backend: 'webgpu',
        render(time, dt) {
          if (destroyed) return;
          device.queue.writeBuffer(paramsBuffer, 0, new Float32Array([time, dt, msPerPixel, 0]));
          device.queue.writeBuffer(paramsBuffer, 12, new Uint32Array([count]));
          device.queue.writeBuffer(rparamsBuffer, 0, new Float32Array([
            width, height, left, top,
            canvas.width / width, time, msPerPixel, 0
          ]));
          const encoder = device.createCommandEncoder();
          const simPass = encoder.beginComputePass();
          simPass.setPipeline(simPipe);
          simPass.setBindGroup(0, simBind);
          simPass.dispatchWorkgroups(Math.ceil(count / 64));
          simPass.end();
          const view = context.getCurrentTexture().createView();
          const renderPass = encoder.beginRenderPass({
            colorAttachments: [{
              view,
              loadOp: 'clear',
              clearValue: {r: 0, g: 0, b: 0, a: 0},
              storeOp: 'store'
            }]
          });
          renderPass.setPipeline(renderPipe);
          renderPass.setBindGroup(0, renderBind);
          renderPass.draw(6, count);
          renderPass.end();
          device.queue.submit([encoder.finish()]);
        },
        destroy() {
          if (destroyed) return;
          destroyed = true;
          simBuffer.destroy();
          paramsBuffer.destroy();
          rparamsBuffer.destroy();
          device.destroy();
        }
      };
    } catch (error) {
      console.warn('WebGPU filament path failed, falling back.', error);
      device.destroy();
      return null;
    }
  }

  const tfVertex = `#version 300 es
    precision highp float;
    layout(location=0) in vec4 pv;
    layout(location=1) in vec4 meta;
    uniform float time;
    uniform float dt;
    uniform float msPerPixel;
    out vec4 pvOut;
    void main() {
      vec2 pos = pv.xy;
      vec2 vel = pv.zw;
      vec2 dest = meta.xy;
      float seed = meta.z;
      float drift = fract(seed * 73.2);
      float age = time - (dest.x + dest.y) * msPerPixel;
      float life = age + 78. * (drift - .5);
      float act = smoothstep(-560., -300., life);
      vec2 toDest = dest - pos;
      vec2 force = toDest * (140. * act + 3. * (1. - act));
      force -= vel * (16. * act + .35);
      float t = time * .001;
      float turb = (1. - act) * 90. + 3.5;
      float nx = sin(pos.y * .021 + t * .9 + seed * 31.)
               + .5 * sin(pos.y * .043 - t * .7 + seed * 57.);
      float ny = sin(pos.x * .019 - t * .8 + seed * 43.)
               + .5 * sin(pos.x * .037 + t * .6 + seed * 71.);
      force += vec2(nx, ny) * turb;
      vel += force * dt;
      pos += vel * dt;
      pvOut = vec4(pos, vel);
    }`;

  const tfRenderVertex = `#version 300 es
    precision highp float;
    layout(location=0) in vec4 pv;
    layout(location=1) in vec4 meta;
    uniform vec2 viewport;
    uniform vec2 canvasOrigin;
    uniform float scale;
    uniform float time;
    uniform float msPerPixel;
    uniform vec3 entryA, entryB, entryEye;
    out vec3 light;
    out float halo;
    void main() {
      vec2 pos = pv.xy;
      vec2 dest = meta.xy;
      float seed = meta.z;
      float drift = fract(seed * 73.2);
      float age = time - (dest.x + dest.y) * msPerPixel;
      float life = age + 78. * (drift - .5);
      float grain = fract(seed * 439.);
      float heat = smoothstep(-205., 28., life);
      float fade = smoothstep(-1450., -1050., life) * (1. - smoothstep(35., 295., life));
      float flash = exp(-abs(life) * .014);
      halo = step(.929, fract(seed * 18.1));
      float size = mix(1. + grain * 1.1, 1.42, heat) + .58 * flash;
      gl_PointSize = scale * mix(size, 14. + 9. * flash, halo);
      float flow = .5 + .5 * sin(dest.x * .023 - dest.y * .034 - time * .006 + drift * 1.65);
      vec3 vapor = mix(entryA, entryB, flow);
      vec3 core = mix(entryEye, vec3(1.), .46);
      vec3 pigment = mix(vapor, core, heat * (1. - halo) * .84);
      if (grain > .97) pigment = core * 1.21;
      float strength = mix(.28 + .36 * grain, .39, heat) + .34 * flash;
      light = pigment * fade * strength * meta.w * mix(1., .105, halo);
      if (life < -1500. || life > 330.) light = vec3(0.);
      gl_Position = vec4(((pos - canvasOrigin) / viewport * 2. - 1.) * vec2(1., -1.), 0., 1.);
    }`;

  const tfRenderFragment = `#version 300 es
    precision mediump float;
    in vec3 light;
    in float halo;
    out vec4 color;
    void main() {
      vec2 p = gl_PointCoord * 2. - 1.;
      float r = dot(p, p);
      float intensity = mix(1. - smoothstep(.08, 1., r), exp(-r * 5.), halo);
      color = vec4(light * intensity, max(light.r, max(light.g, light.b)) * intensity);
    }`;

  function initTransformFeedback(canvas, particles, width, height, msPerPixel, left, top) {
    const gl = canvas.getContext('webgl2', {antialias: false, depth: false});
    if (!gl) return null;
    try {
      const count = particles.length / 8;
      const pvData = new Float32Array(count * 4);
      const metaData = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) {
        pvData[i*4] = particles[i*8];
        pvData[i*4+1] = particles[i*8+1];
        pvData[i*4+2] = particles[i*8+2];
        pvData[i*4+3] = particles[i*8+3];
        metaData[i*4] = particles[i*8+4];
        metaData[i*4+1] = particles[i*8+5];
        metaData[i*4+2] = particles[i*8+6];
        metaData[i*4+3] = particles[i*8+7];
      }
      const simProgram = gl.createProgram();
      const simShader = gl.createShader(gl.VERTEX_SHADER);
      gl.shaderSource(simShader, tfVertex);
      gl.compileShader(simShader);
      if (!gl.getShaderParameter(simShader, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(simShader));
      }
      const simFrag = gl.createShader(gl.FRAGMENT_SHADER);
      gl.shaderSource(simFrag, '#version 300 es\nprecision mediump float;\nout vec4 color;\nvoid main(){color=vec4(0.);}');
      gl.compileShader(simFrag);
      gl.attachShader(simProgram, simShader);
      gl.attachShader(simProgram, simFrag);
      gl.transformFeedbackVaryings(simProgram, ['pvOut'], gl.SEPARATE_ATTRIBS);
      gl.linkProgram(simProgram);
      if (!gl.getProgramParameter(simProgram, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(simProgram));
      }
      const drawProgram = createShaderProgram(gl, tfRenderVertex, tfRenderFragment);

      const pvBuffers = [gl.createBuffer(), gl.createBuffer()];
      for (const buf of pvBuffers) {
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, pvData, gl.DYNAMIC_COPY);
      }
      const metaBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, metaBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, metaData, gl.STATIC_DRAW);

      function makeVAO(pvBuffer) {
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, pvBuffer);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, metaBuffer);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
        gl.bindVertexArray(null);
        return vao;
      }
      const vaos = [makeVAO(pvBuffers[0]), makeVAO(pvBuffers[1])];
      const tf = gl.createTransformFeedback();

      const uTime = gl.getUniformLocation(simProgram, 'time');
      const uDt = gl.getUniformLocation(simProgram, 'dt');
      const uRate = gl.getUniformLocation(simProgram, 'msPerPixel');
      const dViewport = gl.getUniformLocation(drawProgram, 'viewport');
      const dOrigin = gl.getUniformLocation(drawProgram, 'canvasOrigin');
      const dScale = gl.getUniformLocation(drawProgram, 'scale');
      const dTime = gl.getUniformLocation(drawProgram, 'time');
      const dRate = gl.getUniformLocation(drawProgram, 'msPerPixel');

      gl.useProgram(drawProgram);
      gl.uniform2f(dViewport, width, height);
      gl.uniform2f(dOrigin, left, top);
      gl.uniform1f(dRate, msPerPixel);
      const palette = paletteRGB();
      ['entryEye', 'entryA', 'entryB'].forEach((key, i) =>
        gl.uniform3fv(gl.getUniformLocation(drawProgram, key), palette[i]));
      gl.useProgram(simProgram);
      gl.uniform1f(uRate, msPerPixel);

      gl.disable(gl.BLEND);
      let src = 0;
      return {
        backend: 'transform-feedback',
        render(time, dt) {
          gl.useProgram(simProgram);
          gl.uniform1f(uTime, time);
          gl.uniform1f(uDt, dt);
          gl.enable(gl.RASTERIZER_DISCARD);
          gl.bindVertexArray(vaos[src]);
          gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tf);
          gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, pvBuffers[1 - src]);
          gl.beginTransformFeedback(gl.POINTS);
          gl.drawArrays(gl.POINTS, 0, count);
          gl.endTransformFeedback();
          gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
          gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
          gl.disable(gl.RASTERIZER_DISCARD);
          src = 1 - src;

          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE);
          gl.useProgram(drawProgram);
          gl.uniform1f(dScale, gl.drawingBufferWidth / width);
          gl.uniform1f(dTime, time);
          gl.bindVertexArray(vaos[src]);
          gl.drawArrays(gl.POINTS, 0, count);
          gl.bindVertexArray(null);
          gl.disable(gl.BLEND);
        },
        destroy() {
          gl.getExtension('WEBGL_lose_context')?.loseContext();
        }
      };
    } catch (error) {
      console.warn('Transform-feedback filament path failed, falling back.', error);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return null;
    }
  }

  const legacyVertex = `#version 300 es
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
      float fade = smoothstep(-1450., -1050., life) * (1. - smoothstep(35., 295., life));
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
  const legacyFragment = `#version 300 es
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

  function initLegacy(canvas, points, width, height, msPerPixel, left, top) {
    const gl = canvas.getContext('webgl2', {antialias: false, depth: false});
    if (!gl) return null;
    const program = createShaderProgram(gl, legacyVertex, legacyFragment);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.uniform2f(gl.getUniformLocation(program, 'viewport'), width, height);
    gl.uniform2f(gl.getUniformLocation(program, 'canvasOrigin'), left, top);
    const palette = paletteRGB();
    ['entryEye','entryA','entryB'].forEach((key, i) =>
      gl.uniform3fv(gl.getUniformLocation(program, key), palette[i]));
    gl.uniform1f(gl.getUniformLocation(program, 'msPerPixel'), msPerPixel);
    const pixelScale = gl.getUniformLocation(program, 'scale');
    const clock = gl.getUniformLocation(program, 'time');
    return {
      backend: 'analytic',
      render(time) {
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.uniform1f(pixelScale, gl.drawingBufferWidth / width);
        gl.uniform1f(clock, time);
        gl.drawArrays(gl.POINTS, 0, points.length / 4);
      },
      destroy() {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    };
  }

  async function initBackend(canvas, samples, width, height, msPerPixel, left, top) {
    const particles = expandPoints(samples, TARGET_PARTICLES);
    if (particles.length) {
      const gpu = await initWebGPU(canvas, particles, width, height, msPerPixel, left, top);
      if (gpu) return gpu;
      // A failed WebGPU attempt may have locked the canvas context type;
      // swap in a fresh element before trying the GL backends.
      const fresh = canvas.cloneNode();
      canvas.replaceWith(fresh);
      const tf = initTransformFeedback(fresh, particles, width, height, msPerPixel, left, top);
      if (tf) {
        tf.element = fresh;
        return tf;
      }
      const again = fresh.cloneNode();
      fresh.replaceWith(again);
      const legacy = initLegacy(again, samples, width, height, msPerPixel, left, top);
      if (legacy) legacy.element = again;
      return legacy;
    }
    return initLegacy(canvas, samples, width, height, msPerPixel, left, top);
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
    const boxes = elements.map(label => label.getBoundingClientRect());
    const left = Math.max(0, Math.floor(Math.min(...boxes.map(b => b.left))) - 86);
    const top = Math.max(0, Math.floor(Math.min(...boxes.map(b => b.top))) - 138);
    const width = Math.max(1, Math.min(document.documentElement.clientWidth, Math.ceil(Math.max(...boxes.map(b => b.right))) + 194) - left);
    const height = Math.max(1, Math.min(innerHeight, Math.ceil(Math.max(...boxes.map(b => b.bottom))) + 138) - top);
    const area = {left, top, width, height};
    const originRect = origin?.getBoundingClientRect();
    const offset = opening || mode === 'in' ?
      (originRect ? originRect.left + originRect.top : 0) :
      elements.reduce((sum, label) => {
        const rect = label.getBoundingClientRect();
        return sum + rect.left + rect.top;
      }, 0) / elements.length;
    const speed = opening ? 1 : mode === 'out' ? 1.4 : 1.7;
    const pointRate = opening ? msPerPixel : mode === 'out' ? .15 : .204;
    const base = opening ? firstLetter : 460;
    const canvas = document.createElement('canvas');
    canvas.className = 'filaments';
    canvas.setAttribute('aria-hidden', 'true');
    Object.assign(canvas.style, {
      left: left + 'px', top: top + 'px', width: `${width}px`, height: `${height}px`
    });
    const samples = sampleText(elements, area);
    if (!samples.length) {
      return {cancel() {}, promise: Promise.resolve(false)};
    }

    {
      const scale = Math.min(opening ? 1.2 : 2, devicePixelRatio || 1);
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      document.body.append(canvas);
    }

    let frame;
    let finished = false;
    let resolveRun;
    let backend = null;
    let lastNow = 0;
    let liveCanvas = canvas;
    const promise = new Promise(resolve => { resolveRun = resolve; });
    const handle = {
      promise,
      cancel() {
        if (finished) return;
        finished = true;
        cancelAnimationFrame(frame);
        backend?.destroy();
        liveCanvas.remove();
        if (activeRun === handle) activeRun = null;
        resolveRun(false);
      }
    };
    activeRun = handle;

    initBackend(canvas, samples, width, height, pointRate, left, top).then(result => {
      if (!result) {
        handle.cancel();
        return;
      }
      if (finished) {
        result.destroy();
        result.element?.remove();
        return;
      }
      if (result.element) liveCanvas = result.element;
      backend = result;
      window.kenFilamentsBackend = result.backend;
    }).catch(error => {
      console.warn('Filament backend failed.', error);
      handle.cancel();
    });

    function draw(elapsed, dt) {
      if (!backend) return;
      const time = opening ?
        elapsed - firstLetter + offset * pointRate :
        mode === 'out' ? -elapsed * speed + offset * pointRate :
          elapsed * speed - firstLetter + offset * pointRate;
      backend.render(time, dt);
    }

    function animate(now) {
      if (finished) return;
      const elapsed = now - startTime;
      if (elapsed >= duration) {
        handle.cancel();
        return;
      }
      const dt = Math.min(.05, Math.max(.001, lastNow ? (now - lastNow) / 1000 : .016));
      lastNow = now;
      if (backend) draw(elapsed, dt);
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
    '.name, #sound-label, .intro p, section h2, .email a'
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
