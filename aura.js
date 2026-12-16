(() => {
  const bloom = document.querySelector('#bloom');
  if (!bloom) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  function makeCanvas() {
    const node = document.createElement('canvas');
    node.id = 'aura';
    node.setAttribute('aria-hidden','true');
    bloom.insertBefore(node,bloom.firstChild);
    return node;
  }
  let canvas = makeCanvas();

  const uniforms = new Float32Array(12);
  const state = {
    energy:.32,
    target:.32,
    pointer:[.55,.58],
    color:[.55,.8,1],
    count:620,
    frame:0,
    last:0,
    slow:0,
    running:false
  };

  function readColor() {
    const value = getComputedStyle(document.documentElement).getPropertyValue('--accent');
    const match = value.match(/[\d.]+/g);
    if (match && match.length >= 3) {
      for (let i=0;i<3;i++) state.color[i] = Math.min(1,parseFloat(match[i])/255+.08);
    }
  }

  function notePointer(event) {
    const rect = bloom.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    state.pointer[0] = (event.clientX-rect.left)/rect.width;
    state.pointer[1] = (event.clientY-rect.top)/rect.height;
    state.target = Math.max(state.target,.58);
  }
  window.addEventListener('pointermove',notePointer,{passive:true});
  bloom.addEventListener('pointerdown',event => {
    notePointer(event);
    state.target = 1;
  },{passive:true});
  bloom.addEventListener('click',() => { state.target = 1; },{passive:true});

  function fillUniforms(time,resolution) {
    state.energy += (state.target-state.energy)*.075;
    state.target += (.32-state.target)*.018;
    uniforms[0] = time;
    uniforms[1] = state.energy;
    uniforms[2] = resolution[0]/Math.max(1,resolution[1]);
    uniforms[3] = state.count;
    uniforms[4] = state.pointer[0];
    uniforms[5] = state.pointer[1];
    uniforms[8] = state.color[0];
    uniforms[9] = state.color[1];
    uniforms[10] = state.color[2];
  }

  const particleLogic = `
    float hash(float n) { return fract(sin(n)*43758.5453123); }
    void particle(float id,float time,float energy,float aspect,vec2 pointer,
        out vec2 pos,out vec2 tangent,out float size,out float fade,out float seed) {
      float a=hash(id*1.731+2.11);
      float b=hash(id*2.317+7.19);
      float c=hash(id*3.719+11.37);
      float d=hash(id*4.173+17.83);
      float lane=fract(a+time*(.018+.052*b));
      float radius=mix(.11,.57,pow(lane,.68));
      float direction=d*2.-1.;
      float theta=a*6.2831853+time*(.09+.24*c)*direction+radius*1.65*direction;
      theta += .23*sin(time*.47+id*.071)+.08*sin(time*1.31+id*.173);
      vec2 center=vec2(.55,.58);
      pos=center+vec2(cos(theta)*radius/aspect,sin(theta)*radius*.76);
      vec2 flow=vec2(
        sin(pos.y*19.+time*1.53+id*.11),
        cos(pos.x*17.-time*1.21+id*.13));
      pos += flow*vec2(.012/aspect,.011)*(1.+energy*.7);
      vec2 pull=pointer-pos;
      pos += pull*(energy*.085*exp(-dot(pull,pull)*16.));
      tangent=normalize(vec2(-sin(theta),cos(theta))*direction+vec2(cos(theta),sin(theta))*.42+flow*.18);
      fade=smoothstep(.015,.16,lane)*(1.-smoothstep(.78,1.,lane));
      float mist=step(.78,d);
      size=mix(.002,.0082,pow(hash(id*5.97+3.),1.9))*(1.+energy*.72)*(1.2-radius*.65);
      size*=mix(1.,5.8,mist);
      fade*=mix(1.,.22,mist);
      seed=d;
    }`;

  async function initWebGPU(node) {
    if (!navigator.gpu) throw Error('WebGPU unavailable');
    const adapter = await navigator.gpu.requestAdapter({powerPreference:'high-performance'});
    if (!adapter) throw Error('WebGPU adapter unavailable');
    const device = await adapter.requestDevice();
    const context = node.getContext('webgpu');
    if (!context) throw Error('WebGPU canvas unavailable');
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({device,format,alphaMode:'premultiplied'});
    const shader = device.createShaderModule({code:`
struct Uniforms {
  time:f32,
  energy:f32,
  aspect:f32,
  count:f32,
  pointer:vec2f,
  color:vec3f,
  pad:f32
};
@group(0) @binding(0) var<uniform> uniforms:Uniforms;
struct Out {
  @builtin(position) position:vec4f,
  @location(0) q:vec2f,
  @location(1) tint:vec3f,
  @location(2) alpha:f32
};
fn hash(n:f32)->f32 { return fract(sin(n)*43758.5453123); }
@vertex fn vs(@builtin(vertex_index) vertexIndex:u32,@builtin(instance_index) instanceIndex:u32)->Out {
  let id=f32(instanceIndex);
  let vi=f32(vertexIndex);
  let corner=vec2f(f32((vertexIndex<<1u)&2u),f32(vertexIndex&2u))-1.0;
  let a=hash(id*1.731+2.11);
  let b=hash(id*2.317+7.19);
  let c=hash(id*3.719+11.37);
  let d=hash(id*4.173+17.83);
  let lane=fract(a+uniforms.time*(0.018+0.052*b));
  let radius=mix(0.11,0.57,pow(lane,0.68));
  let direction=d*2.0-1.0;
  var theta=a*6.2831853+uniforms.time*(0.09+0.24*c)*direction+radius*1.65*direction;
  theta += 0.23*sin(uniforms.time*0.47+id*0.071)+0.08*sin(uniforms.time*1.31+id*0.173);
  var pos=vec2f(0.55,0.58)+vec2f(cos(theta)*radius/uniforms.aspect,sin(theta)*radius*0.76);
  let flow=vec2f(sin(pos.y*19.0+uniforms.time*1.53+id*0.11),cos(pos.x*17.0-uniforms.time*1.21+id*0.13));
  pos += flow*vec2f(0.012/uniforms.aspect,0.011)*(1.0+uniforms.energy*0.7);
  let pull=uniforms.pointer-pos;
  pos += pull*(uniforms.energy*0.085*exp(-dot(pull,pull)*16.0));
  let tangent=normalize(vec2f(-sin(theta),cos(theta))*direction+vec2f(cos(theta),sin(theta))*0.42+flow*0.18);
  var fade=smoothstep(0.015,0.16,lane)*(1.0-smoothstep(0.78,1.0,lane));
  let mist=step(0.78,d);
  var size=mix(0.002,0.0082,pow(hash(id*5.97+3.0),1.9))*(1.0+uniforms.energy*0.72)*(1.2-radius*0.65);
  size *= mix(1.0,5.8,mist);
  fade *= mix(1.0,0.22,mist);
  let tangentScreen=vec2f(tangent.x/uniforms.aspect,tangent.y);
  let normal=vec2f(-tangentScreen.y,tangentScreen.x);
  pos += tangentScreen*corner.x*size*2.05+normal*corner.y*size*0.62;
  var result:Out;
  result.position=vec4f(pos*2.0-1.0,0.0,1.0);
  result.q=corner;
  result.tint=mix(uniforms.color,vec3f(1.0),0.08+0.16*c);
  result.alpha=fade*(0.10+0.30*b)*(0.50+0.58*uniforms.energy);
  return result;
}
@fragment fn fs(input:Out)->@location(0) vec4f {
  let glow=exp(-dot(input.q,input.q)*2.2);
  return vec4f(input.tint*input.alpha*glow,input.alpha*glow);
}`});
    const pipeline = device.createRenderPipeline({
      layout:'auto',
      vertex:{module:shader,entryPoint:'vs'},
      fragment:{module:shader,entryPoint:'fs',targets:[{format,blend:{
        color:{srcFactor:'one',dstFactor:'one',operation:'add'},
        alpha:{srcFactor:'one',dstFactor:'one',operation:'add'}}}]},
      primitive:{topology:'triangle-strip'}
    });
    const buffer = device.createBuffer({size:48,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    const bind = device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer}}]});
    return {
      name:'webgpu',
      resize(width,height) {
        const scale = Math.min(2,devicePixelRatio || 1);
        node.width = Math.max(2,Math.round(width*scale));
        node.height = Math.max(2,Math.round(height*scale));
      },
      render(time) {
        fillUniforms(time,[node.width,node.height]);
        device.queue.writeBuffer(buffer,0,uniforms);
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({colorAttachments:[{
          view:context.getCurrentTexture().createView(),
          clearValue:{r:0,g:0,b:0,a:0},loadOp:'clear',storeOp:'store'}]});
        pass.setPipeline(pipeline);
        pass.setBindGroup(0,bind);
        pass.draw(4,state.count,0,0);
        pass.end();
        device.queue.submit([encoder.finish()]);
      }
    };
  }

  function initWebGL(node) {
    const gl = node.getContext('webgl2',{alpha:true,premultipliedAlpha:true,antialias:false,powerPreference:'high-performance'});
    if (!gl) throw Error('WebGL2 aura unavailable');
    const vertex = `#version 300 es
      precision highp float;
      uniform float time,energy,aspect,count;
      uniform vec2 pointer;
      uniform vec3 lightColor;
      out vec2 q;
      out vec3 tint;
      out float alpha;
      ${particleLogic}
      void main() {
        float id=float(gl_InstanceID);
        vec2 corner=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2))-1.;
        vec2 pos,tangent;
        float size,fade,seed;
        particle(id,time,energy,aspect,pointer,pos,tangent,size,fade,seed);
        vec2 tangentScreen=vec2(tangent.x/aspect,tangent.y);
        vec2 normal=vec2(-tangentScreen.y,tangentScreen.x);
        pos += tangentScreen*corner.x*size*2.05+normal*corner.y*size*.62;
        q=corner;
        tint=mix(lightColor,vec3(1.),.08+.16*hash(id*3.719+11.37));
        alpha=fade*(.10+.30*hash(id*2.317+7.19))*(.50+.58*energy);
        gl_Position=vec4(pos*2.-1.,0.,1.);
      }`;
    const fragment = `#version 300 es
      precision highp float;
      in vec2 q;
      in vec3 tint;
      in float alpha;
      out vec4 color;
      void main() {
        float glow=exp(-dot(q,q)*2.2);
        color=vec4(tint*alpha*glow,alpha*glow);
      }`;
    const program = createShaderProgram(gl,vertex,fragment);
    const location = {};
    for (const key of ['time','energy','aspect','count','pointer','lightColor']) location[key] = gl.getUniformLocation(program,key);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE,gl.ONE);
    return {
      name:'webgl2',
      resize(width,height) {
        const scale = Math.min(2,devicePixelRatio || 1);
        node.width = Math.max(2,Math.round(width*scale));
        node.height = Math.max(2,Math.round(height*scale));
        gl.viewport(0,0,node.width,node.height);
      },
      render(time) {
        fillUniforms(time,[node.width,node.height]);
        gl.useProgram(program);
        gl.uniform1f(location.time,uniforms[0]);
        gl.uniform1f(location.energy,uniforms[1]);
        gl.uniform1f(location.aspect,uniforms[2]);
        gl.uniform1f(location.count,uniforms[3]);
        gl.uniform2f(location.pointer,uniforms[4],uniforms[5]);
        gl.uniform3f(location.lightColor,uniforms[8],uniforms[9],uniforms[10]);
        gl.clearColor(0,0,0,0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindVertexArray(vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,state.count);
      }
    };
  }

  let renderer = null;
  let rendererName = 'none';
  let frame = 0;
  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  async function boot() {
    try {
      renderer = await initWebGPU(canvas);
    } catch (error) {
      canvas.remove();
      canvas = makeCanvas();
      try {
        renderer = initWebGL(canvas);
      } catch (fallbackError) {
        canvas.remove();
        return;
      }
    }
    rendererName = renderer.name;
    const resize = () => {
      const rect = bloom.getBoundingClientRect();
      renderer.resize(rect.width,rect.height);
    };
    new ResizeObserver(resize).observe(bloom);
    resize();
    state.running = true;
    schedule();
  }

  function draw(now) {
    frame = 0;
    if (!renderer) return;
    if (document.hidden || reduce.matches) {
      state.running = false;
      canvas.style.opacity = '0';
      return;
    }
    canvas.style.opacity = '';
    readColor();
    const time = now/1000;
    const started = performance.now();
    renderer.render(time);
    const cost = performance.now()-started;
    state.slow = cost > 8 ? state.slow+1 : Math.max(0,state.slow-1);
    if (state.slow > 35 && state.count > 320) {
      state.count = Math.max(320,Math.floor(state.count*.72));
      state.slow = 0;
    }
    schedule();
  }

  reduce.addEventListener('change',() => {
    if (!reduce.matches && renderer && !state.running) {
      state.running = true;
      schedule();
    }
  });
  document.addEventListener('visibilitychange',() => {
    if (!document.hidden && renderer && !reduce.matches) schedule();
  });
  boot();
})();
