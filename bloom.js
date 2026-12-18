function createShaderProgram(gl, vertex, fragment) {
  const program = gl.createProgram();
  const shaders = [];
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    shaders.push(shader);
  }
  gl.linkProgram(program);
  const linked = gl.getProgramParameter(program, gl.LINK_STATUS);
  const diagnostics = linked ? [] : [
    ...shaders.map((shader, index) => {
      const log = gl.getShaderInfoLog(shader);
      return log ? (index === 0 ? 'Vertex shader: ' : 'Fragment shader: ') + log : '';
    }),
    gl.getProgramInfoLog(program)
  ].filter(Boolean);
  for (const shader of shaders) {
    gl.detachShader(program, shader);
    gl.deleteShader(shader);
  }
  if (!linked) {
    gl.deleteProgram(program);
    throw Error(diagnostics.join('\n') || 'WebGL program failed to link');
  }
  gl.useProgram(program);
  return program;
}

(() => {
  const bloom = document.querySelector('#bloom');
  const canvas = bloom.firstElementChild;
  const flightElement = document.querySelector('#flight');
  let gl;
  let software;
  let softwareCanvas;
  const faceState = {
    tilt: new Float32Array(3),
    offset: new Float32Array(2),
    gaze: new Float32Array(2),
    lids: new Float32Array([1,1]),
    hud: new Float32Array(2),
    charge: 0,
    focus: 0,
    scan: 9,
    power: 1,
    fx: new Float32Array(4)
  };
  const flight = {
    active: false,
    phase: 0,
    toFace: true,
    reached: false,
    iconStartScale: 1,
    elapsed: 0,
    ejectElapsed: 0,
    duration: 0,
    accumulator: 0,
    position: new Float64Array(2),
    velocity: new Float64Array(2),
    origin: new Float64Array(2),
    launchVelocity: new Float64Array(2),
    target: new Float64Array(2),
    quaternion: new Float64Array([0,0,0,1]),
    angularVelocity: new Float64Array(3),
    depth: 0,
    depthStart: 0,
    scale: 0,
    scaleStart: 0,
    scaleTarget: 1,
    sourceScale: 0,
    hinge: 1.25,
    hingeVelocity: 0,
    visor: 0,
    visorStart: 0,
    alpha: 1,
    alphaStart: 1,
  };
  const flightEject = 1;
  const flightTravel = 2;
  const headSpring = {offset: 0, offsetVelocity: 0, tiltX: 0, tiltXVelocity: 0,
    tiltY: 0, tiltYVelocity: 0, tiltZ: 0, tiltZVelocity: 0};
  const seatSpring = {lift: 0, liftVelocity: 0, roll: 0, rollVelocity: 0};
  const faceAnchor = new Float64Array(2);
  const iconAnchor = new Float64Array(2);
  const faceQuaternion = new Float64Array(4);
  const quaternionX = new Float64Array(4);
  const quaternionY = new Float64Array(4);
  const quaternionZ = new Float64Array(4);
  const quaternionTemp = new Float64Array(4);
  const iconQuaternion = new Float64Array([0,0,0,1]);
  let facePixelsPerUnit = 1;
  let focalLength = 1;
  let shadeAgeOffset = 0;
  let takeoffPreludeAt = -Infinity;
  let takeoffFlicked = false;
  let impactEventSent = false;
  let visorEventSent = false;
  let lockEventSent = false;
  let catchScale = 1;
  let catchVelocity = 0;
  let catchActive = false;
  let physicsActive = false;
  let iconScale = 1;
  let impactImpulsePending = false;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const modes = [
    {name:'Amber',rgb:[255,104,27]},
    {name:'Spectrum'}, {name:'Turbine'}, {name:'Pursuit'}, {name:'Reactor'},
    {name:'Ice',rgb:[84,188,255]}, {name:'Lime',rgb:[188,249,48]},
    {name:'Crimson',rgb:[255,52,36]}, {name:'Titanium',rgb:[220,231,255]},
    {name:'Glass',rgb:[188,214,255]},
    ...["Aurora","Interceptor","Ultraviolet","Solar flare","Liquid spectrum","Neon eclipse","Electric storm","Blood moon","Adaptive RGB","Circadian","Venetian blinds","Camera flash","Light absorption"].map(name=>({name,studio:true}))
  ];
  let modeIndex = 0;
  let doze = 0;
  let spillGlow = 0;
  const eyeSpill = document.querySelector('#eye-spill');
  const soundButton = document.querySelector('#sound');
  let lightingTime = 0;
  let impactTime = -Infinity;
  const styleMemo=new WeakMap();
  function setStyle(node,property,value){
    let cache=styleMemo.get(node);
    if(!cache){cache=Object.create(null);styleMemo.set(node,cache)}
    if(cache[property]!==value){cache[property]=value;node.style.setProperty(property,value)}
  }
  const ambient = document.querySelector('.light');
  // Eight independently addressed ridges, then the central eye and HUD lamp.
  // RGB controls the reflected light, W drives the recessed light strips.
  const lamps = new Float32Array(9*4);
  const ring = lamps.subarray(0,32);
  const center = lamps.subarray(32,35);
  const drive = new Float32Array(3);
  const axes = Array.from({length:8},(_,i) => [Math.cos(i*Math.PI/4),Math.sin(i*Math.PI/4)]);
  const collars = new Float32Array(8*2);
  const joints = new Float32Array(8*4);
  const jointVel = new Float32Array(8*2);
  const jointFlinch = new Float32Array(8);
  let rotationVelocityX = 0, rotationVelocityY = 0;
  let beamBoost = 1, amberMix = 0;
  let glassK = 0;
  const pigmentShifted = new Float32Array(3);
  const neckMatrix = new Float32Array([1,0,0,0,1,0,0,0,1]);
  const neckState = {pitch:0,yaw:0,vp:0,vy:0};
  const collarVelocity = new Float32Array(8);
  const actuators = new Float32Array(8*4);
  const travel = new Float32Array(8);
  const speeds = new Float32Array(8);
  let gripAt = -Infinity;
  let releasedAt = -Infinity;
  let gripDuration = 0;
  let latches = 0;
  const holdThreshold = 300;
  const spectrum = [
    [255,38,73], [255,107,22], [255,211,40], [98,255,48],
    [12,255,160], [10,214,255], [64,106,255], [167,55,255], [255,32,169]
  ];
  for (let i=0; i<9; i++) lamps.set([1,104/255,27/255,0],i*4);
  let lastTap = -Infinity;
  const weatherNow = new Float32Array(4);
  const weatherTarget = {condense:0,frost:0,heat:0,wind:0};
  let gustClock = 0;
  let lastFog = -Infinity;
  (async () => {
    try {
      let lat,lon;
      try {
        const pos = await new Promise((resolve,reject) => {
          if (!navigator.geolocation) { reject(); return; }
          navigator.geolocation.getCurrentPosition(resolve,reject,{timeout:5000,maximumAge:36e5});
          setTimeout(reject,6000);
        });
        lat = pos.coords.latitude; lon = pos.coords.longitude;
      } catch {
        const ip = await (await fetch('https://ipapi.co/json/')).json();
        lat = ip.latitude; lon = ip.longitude;
      }
      if (lat == null || lon == null) return;
      const res = await (await fetch('https://api.open-meteo.com/v1/forecast?latitude='+lat+'&longitude='+lon+'&current=temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m')).json();
      const c = res.current;
      if (!c) return;
      weatherTarget.condense = Math.min(1,(c.precipitation>0?.55:0)+Math.max(0,(c.relative_humidity_2m-62)/52)+((c.weather_code===45||c.weather_code===48)?.45:0));
      weatherTarget.frost = Math.min(1,Math.max(0,(2.5-c.temperature_2m)/9));
      weatherTarget.heat = Math.min(1,Math.max(0,(c.temperature_2m-24)/10));
      weatherTarget.wind = Math.min(1,c.wind_speed_10m/45);
    } catch {}
  })();
  window.kenMode = i => { modeIndex = i%modes.length; lightingTime = 0; };
  window.kenWeather = (condense,frost,heat,wind) => {
    weatherTarget.condense = condense;
    weatherTarget.frost = frost;
    weatherTarget.heat = heat;
    weatherTarget.wind = wind;
  };
  const envShared = {beam:null};
  // Volumetric-style fog: domain-warped fractal noise in a WebGL fragment
  // shader with forward-scattering, so the fog visibly glows around the
  // mascot's lights instead of reading as flat smoke.
  let fogLight = null;
  {
    const cv = document.querySelector('#fogbank');
    if (cv && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const gl2 = cv.getContext('webgl',{alpha:true,premultipliedAlpha:false,antialias:false});
      if (gl2) {
        const vs = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
        const fs = `precision mediump float;
          uniform vec2 res;uniform float time;uniform float fogAmt;uniform float windK;
          uniform vec2 lightUv;uniform vec3 lightCol;uniform float lightI;
          float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
          float noise(vec2 p){
            vec2 i=floor(p),f=fract(p);
            f=f*f*(3.-2.*f);
            return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);
          }
          float fbm(vec2 p){
            float v=0.,a=.5;
            for(int i=0;i<5;i++){v+=a*noise(p);p=p*2.03+vec2(19.7,7.3);a*=.52;}
            return v;
          }
          void main(){
            vec2 uv=gl_FragCoord.xy/res;
            float aspect=res.x/res.y;
            vec2 wind=vec2(time*(.014+windK*.1),time*.004);
            vec2 q=vec2(fbm(uv*vec2(2.4*aspect,2.4)+wind),fbm(uv*vec2(2.4*aspect,2.4)+vec2(5.2,1.3)+wind*.7));
            float d=fbm(uv*vec2(2.9*aspect,2.9)+q*.95+wind*.5);
            float vertical=mix(1.,.12,uv.y*uv.y);
            float density=smoothstep(.28,.92,d)*vertical*fogAmt;
            vec2 lp=vec2(lightUv.x*aspect,lightUv.y);
            vec2 ap=vec2(uv.x*aspect,uv.y);
            float dist=length(ap-lp);
            float scatter=lightI/(.35+dist*dist*7.);
            float forward=pow(max(0.,1.-dist*.8),2.);
            vec3 col=vec3(.62,.7,.8)*density;
            col+=lightCol*density*scatter*forward*1.9;
            float edge=smoothstep(0.,.14,uv.y);
            gl_FragColor=vec4(col,density*.66*edge);
          }`;
        const compile=(type,src)=>{const sh=gl2.createShader(type);gl2.shaderSource(sh,src);gl2.compileShader(sh);return sh;};
        const prog=gl2.createProgram();
        gl2.attachShader(prog,compile(gl2.VERTEX_SHADER,vs));
        gl2.attachShader(prog,compile(gl2.FRAGMENT_SHADER,fs));
        gl2.linkProgram(prog);
        if (gl2.getProgramParameter(prog,gl2.LINK_STATUS)) {
          gl2.useProgram(prog);
          const buf=gl2.createBuffer();
          gl2.bindBuffer(gl2.ARRAY_BUFFER,buf);
          gl2.bufferData(gl2.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl2.STATIC_DRAW);
          const loc=gl2.getAttribLocation(prog,'p');
          gl2.enableVertexAttribArray(loc);
          gl2.vertexAttribPointer(loc,2,gl2.FLOAT,false,0,0);
          gl2.enable(gl2.BLEND);
          gl2.blendFunc(gl2.SRC_ALPHA,gl2.ONE_MINUS_SRC_ALPHA);
          const u={};
          for (const k of ['res','time','fogAmt','windK','lightUv','lightCol','lightI']) u[k]=gl2.getUniformLocation(prog,k);
          const fit=()=>{const dpr=Math.min(devicePixelRatio||1,1.5);cv.width=cv.clientWidth*dpr;cv.height=cv.clientHeight*dpr;gl2.viewport(0,0,cv.width,cv.height);};
          fit();
          addEventListener('resize',fit);
          fogLight = {u,gl:gl2,cv};
          const frame = now => {
            requestAnimationFrame(frame);
            if (!cv.width) return;
            const fogAmt = Math.min(1,weatherNow[0]*.75+weatherNow[1]*.3);
            if (fogAmt<.02) { gl2.clearColor(0,0,0,0); gl2.clear(gl2.COLOR_BUFFER_BIT); return; }
            gl2.uniform2f(u.res,cv.width,cv.height);
            gl2.uniform1f(u.time,now/1000);
            gl2.uniform1f(u.fogAmt,fogAmt);
            gl2.uniform1f(u.windK,weatherNow[3]);
            let lx=.78,ly=.22,li=0,lc=[.7,.8,1.];
            if (envShared.beam && cv.height) {
              const r=cv.getBoundingClientRect();
              lx=(envShared.beam.x-r.left)/r.width;
              ly=1-(envShared.beam.y-r.top)/r.height;
              lc=[center[0],center[1],center[2]];
              li=faceState.power||0;
            }
            gl2.uniform2f(u.lightUv,lx,ly);
            gl2.uniform3f(u.lightCol,lc[0],lc[1],lc[2]);
            gl2.uniform1f(u.lightI,Math.min(1,.25+li*.9));
            gl2.drawArrays(gl2.TRIANGLES,0,3);
          };
          requestAnimationFrame(frame);
        }
      }
    }
  }

  // Weather environment layer: rain, snow, fog banks and heat motes drift
  // across the empty lower half of the page on a lightweight 2D canvas.
  {
    const cv = document.querySelector('#skyline');
    if (cv && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const cx = cv.getContext('2d');
      let W = 0, H = 0;
      const resize = () => {
        const dpr = Math.min(devicePixelRatio || 1, 2);
        W = cv.clientWidth; H = cv.clientHeight;
        cv.width = W*dpr; cv.height = H*dpr;
        cx.setTransform(dpr,0,0,dpr,0,0);
      };
      resize();
      addEventListener('resize', resize);
      const flakes = [], motes = [], banks = [];
      // Lightning: midpoint-displacement bolts with branches, flicker and a
      // scene-wide flash. Stored as a live bolt with a short lifetime.
      let bolt = null, boltAt = -Infinity, nextBolt = 4000+Math.random()*5000;
      const flashEl = document.createElement('div');
      flashEl.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2;opacity:0;background:radial-gradient(ellipse at 50% 0%,#cfe4ffcc,#8fb4e866 45%,transparent 75%)';
      document.body.append(flashEl);
      const makeBolt = (x0) => {
        const pts = [];
        const gen = (x1,y1,x2,y2,disp,depth) => {
          if (depth<=0) { pts.push([x2,y2]); return; }
          const mx = (x1+x2)/2+(Math.random()-.5)*disp;
          const my = (y1+y2)/2;
          gen(x1,y1,mx,my,disp*.55,depth-1);
          gen(mx,my,x2,y2,disp*.55,depth-1);
        };
        gen(x0,-10,x0+(Math.random()-.5)*120,H*.62,90,7);
        const branches = [];
        const nb = 1+Math.floor(Math.random()*3);
        for (let b=0;b<nb;b++) {
          const idx = 20+Math.floor(Math.random()*(pts.length-40));
          const [bx,by] = pts[Math.max(0,Math.min(pts.length-1,idx))];
          const bp = [];
          const gen2 = (x1,y1,x2,y2,disp,depth) => {
            if (depth<=0) { bp.push([x2,y2]); return; }
            const mx = (x1+x2)/2+(Math.random()-.5)*disp;
            const my = (y1+y2)/2;
            gen2(x1,y1,mx,my,disp*.55,depth-1);
            gen2(mx,my,x2,y2,disp*.55,depth-1);
          };
          gen2(bx,by,bx+(Math.random()<.5?-1:1)*(60+Math.random()*90),by+90+Math.random()*120,50,5);
          branches.push(bp);
        }
        return {pts,branches};
      };
      window.kenStrike = () => {
        boltAt = performance.now();
        bolt = makeBolt(W*(.2+Math.random()*.6));
      };
      const bloomEl = document.querySelector('#bloom');
      const setBeam = v => { envShared.beam = v; };
      const measure = () => {
        if (!bloomEl) return;
        const r = bloomEl.getBoundingClientRect();
        const skylineTop = innerHeight - H;
        setBeam({x:r.left+r.width*.5,y:r.top+r.height*.38-skylineTop,rx:r.width*.85,ry:r.height*.9});
        if (r.width<4) return;
      };
      setTimeout(measure, 800);
      addEventListener('resize', measure);
      setInterval(measure, 900);
      for (let i=0;i<4;i++) banks.push({x:Math.random(),y:.45+Math.random()*.5,r:.22+Math.random()*.2,v:.006+Math.random()*.012,phase:Math.random()*7});
      let last = performance.now();
      const loop = now => {
        requestAnimationFrame(loop);
        const dt = Math.min(60,now-last)/1000;
        last = now;
        if (!W) return;
        const cond = weatherNow[0], frost = weatherNow[1], heat = weatherNow[2], wind = weatherNow[3];
        cx.clearRect(0,0,W,H);
        // fog banks: broad soft masses sliding horizontally with the wind
        const foggy = Math.max(cond*.55,frost*.3);
        if (foggy>.04) {
          for (const b of banks) {
            b.x += dt*b.v*(.25+wind*2.4);
            if (b.x-b.r>1.15) b.x = -b.r*1.1;
            const wob = Math.sin(now*.0004+b.phase)*.04;
            const gx = b.x*W, gy = (b.y+wob)*H, gr = b.r*W*.5;
            const g = cx.createRadialGradient(gx,gy,0,gx,gy,gr);
            const a = foggy*.16;
            g.addColorStop(0,'rgba(180,205,228,'+a+')');
            g.addColorStop(1,'rgba(180,205,228,0)');
            cx.fillStyle = g;
            cx.fillRect(0,0,W,H);
          }
        }
        // lightning: strikes when the storm is strong, flash lights the scene
        const storminess = Math.min(1,cond*.55+wind*.7);
        if (now-boltAt>nextBolt) {
          if (storminess>.55 && !document.hidden) {
            boltAt = now;
            nextBolt = 2600+Math.random()*8000/storminess;
            bolt = makeBolt(W*(.15+Math.random()*.7));
          } else {
            boltAt = now;
            nextBolt = 2500;
          }
        }
        const boltAge = now-boltAt;
        if (bolt && boltAge<420) {
          // flicker: bright strokes pulsing over the bolt's short life
          const flick = (boltAge<90 || (boltAge>140 && boltAge<220) || boltAge>280&&boltAge<330) ? 1 : .18;
          const fade = 1-boltAge/420;
          cx.save();
          cx.globalCompositeOperation = 'lighter';
          cx.lineJoin = 'round';
          for (const [w,a] of [[9,.16],[4,.45],[2,1]]) {
            cx.strokeStyle = 'rgba(214,231,255,'+(a*flick*fade)+')';
            cx.lineWidth = w;
            cx.beginPath();
            cx.moveTo(bolt.pts[0][0],bolt.pts[0][1]);
            for (const [px,py] of bolt.pts) cx.lineTo(px,py);
            cx.stroke();
            for (const bp of bolt.branches) {
              cx.beginPath();
              cx.moveTo(bp[0][0],bp[0][1]);
              for (const [px,py] of bp) cx.lineTo(px,py);
              cx.stroke();
            }
          }
          cx.restore();
          flashEl.style.opacity = (.68*flick*fade).toFixed(3);
        } else if (flashEl.style.opacity!=='0') {
          flashEl.style.opacity = '0';
          bolt = null;
        }

        // snow flurries
        if (frost>.2) {
          const want = Math.floor(frost*150);
          while (flakes.length<want) flakes.push({x:Math.random()*W,y:Math.random()*H-H,v:32+Math.random()*45,r:.8+Math.random()*1.7,ph:Math.random()*7});
          while (flakes.length>want) flakes.pop();
          cx.fillStyle = 'rgba(225,238,252,.7)';
          for (const f of flakes) {
            f.y += f.v*dt;
            f.x += (Math.sin(now*.001+f.ph)*14+wind*70)*dt;
            if (f.y>H+8) { f.y = -8; f.x = Math.random()*W; }
            cx.beginPath();
            cx.arc(f.x,f.y,f.r,0,6.283);
            cx.fill();
          }
        } else flakes.length = 0;
        // hot weather: rising dust and pollen motes
        if (heat>.25) {
          const want = Math.floor(heat*90);
          while (motes.length<want) motes.push({x:Math.random()*W,y:H*Math.random(),v:11+Math.random()*22,ph:Math.random()*7,r:.7+Math.random()*1.4});
          while (motes.length>want) motes.pop();
          cx.fillStyle = 'rgba(255,208,140,.4)';
          for (const m of motes) {
            m.y -= m.v*dt;
            m.x += Math.sin(now*.0008+m.ph)*18*dt + wind*55*dt;
            if (m.y<-8) { m.y = H+8; m.x = Math.random()*W; }
            cx.beginPath();
            cx.arc(m.x,m.y,m.r,0,6.283);
            cx.fill();
          }
        } else motes.length = 0;
      };
      requestAnimationFrame(loop);
    }
  }

  {
    const presets = {rain:[.85,0,.1,.35],storm:[1,0,.15,.8],snow:[.5,.9,0,.3],freezing:[.2,1,0,.15],hot:[.1,0,1,.2],humid:[.8,0,.6,.1],windy:[.05,0,.3,.9]};
    const pick = new URLSearchParams(location.search).get('weather');
    if (pick && presets[pick]) {
      window.kenWeather(...presets[pick]);
      weatherNow.set(presets[pick]);
    }
  }
  const pointer = {x: 0, y: 0, time: -Infinity};
  const pose = {
    x: 0, y: 0, eyeX: 0, eyeY: 0, press: 0, yaw: 0, pitch: 0,
    openingLeft: 1, openingRight: 1
  };
  const plannerElements = document.querySelectorAll('.name, a');
  const reactionElements = document.querySelectorAll('#sound, a, #copy, #discord');
  let targetX = 0;
  let targetY = 0;
  let fixationX = 0;
  let fixationY = 0;
  let microX = 0;
  let microY = 0;
  let nextFixationAt = 0;
  let nextMicroAt = 0;
  let blinkAt = 0;
  let blinkType = 0;
  let forcedBlinkAt = -Infinity;
  let expressionType = 0;
  let expressionAt = 0;
  let expressionEnd = 0;
  let expressionSide = 0;
  let nextExpressionAt = Infinity;
  let autoEmotesAfter = Infinity;
  window.addEventListener('openingend',()=>{
    autoEmotesAfter=performance.now()+20000;
    nextExpressionAt=elapsed+20+Math.random()*6;
    idleDone=true;
    stareAt=Infinity;
  },{once:true});
  let lastInput = performance.now();
  let lastPointerX = 0;
  let lastPointerY = 0;
  let lastPointerTime = -Infinity;
  let flickAt = -Infinity;
  let scrollAt = -Infinity;
  let scrollKick = 0;
  let scrollY = window.scrollY;
  let hoverTarget = null;
  let focusTarget = null;
  let touchTargetX = 0;
  let touchTargetY = 0;
  let touchGlanceUntil = -Infinity;
  let wakeAt = -Infinity;
  let held = false;
  let dragPointer = null;
  let grabX = 0;
  let grabY = 0;
  let dragged = false;
  let dragYaw = 0;
  let dragPitch = 0;
  let dragYawVelocity = 0;
  let dragPitchVelocity = 0;
  let lastDragYaw = 0;
  let lastDragPitch = 0;
  let dragMotionAt = 0;
  let turns = 0;
  let frame = null;
  let shadesOn = false;
  let shadesAt = -Infinity;
  let shadeLift = 0;
  let shadeRoll = 0;
  let shadeAlpha = 0;
  let shadeGlint = 9;
  let shadeStartLift = .42;
  let shadeStartRoll = .22;
  let shadeStartAlpha = 0;
  let shadeHinge = 1.25;
  let shadeVisor = 0;
  let shadeHudX = 1;
  let shadeHudY = 0;
  let shadeStartHinge = 1.25;
  let shadeStartVisor = 0;
  let shadeDip = 0;
  let shadeNarrow = 0;
  let lastPoseX = 0;
  let lastFastGlintAt = -Infinity;
  let nextHudPingAt = -Infinity;
  let hudPingAt = -Infinity;
  let hudIdle = false;

  function ramp(time, start, end) {
    const progress = Math.max(0, Math.min(1, (time-start)/(end-start)));
    return progress * progress * (3 - 2*progress);
  }

  // Independent attack, hold and release times let the eyes close quickly
  // and reopen slowly, with a moment of stillness between movements.
  function beat(time, start, peak, release, end) {
    return ramp(time,start,peak) * (1-ramp(time,release,end));
  }

  function setLamp(index, rgb, gain, strip, blend) {
    const offset = index*4;
    for (let i=0; i<3; i++) {
      lamps[offset+i] += (rgb[i]*gain/255-lamps[offset+i])*blend;
    }
    lamps[offset+3] += (strip-lamps[offset+3])*blend;
  }

  const colorSample = [0,0,0];
  function fadeColor(from,to,mix) {
    for (let i=0; i<3; i++) colorSample[i] = Math.sqrt(from[i]**2*(1-mix)+to[i]**2*mix);
    return colorSample;
  }

  function spectrumAt(turn) {
    const step = (turn-Math.floor(turn))*spectrum.length;
    const index = Math.floor(step);
    return fadeColor(spectrum[index],spectrum[(index+1)%spectrum.length],ramp(step,index,index+1));
  }

  function lampColor(index) {
    const i = index*4;
    return 'rgb('+Math.round(lamps[i]*255)+','+Math.round(lamps[i+1]*255)+','+
      Math.round(lamps[i+2]*255)+')';
  }

  // Chamber space uses the half-height as its unit so bubbles stay round.
  const coolant=new Float32Array(32), bubbles=new Float32Array(8*6*3);
  function bell(x,width){return Math.exp(-x*x/(width*width));}
  const tanks=axes.map(()=>({angle:null,velocity:0,phase:0,energy:0,last:0}));
  const droplets=Array.from({length:48},(_,i)=>({x:0,y:0,r:0,delay:0,fresh:true,seed:(i*.618034)%1}));
  const clampFluid=(n,limit)=>Math.max(-limit,Math.min(limit,n));
  // The opening and the text reveal share a clock. A skipped opening goes
  // straight to the interactive pose without queuing a late boot sequence.
  // Lock, close, reopen, left/right stagger, highlight intensity and travel direction.
  const cues=[
    [1.30,2.14,2.42,.17,6,1],[1.60,2.27,2.50,0,9,.48],
    [1.12,2.04,2.39,-.18,4,-.78],[.91,1.82,2.23,.23,2,1.5],
    [1.69,2.34,2.57,0,8,-.32],[1.21,2.08,2.45,-.24,5,1.8],
    [1.48,2.16,2.36,.12,7,-2.3],[1.06,1.94,2.40,0,4,.65],
    [.86,2.12,2.32,-.21,10,-1.35],[1.36,1.91,2.53,.19,3,.88],
    [1.03,2.19,2.43,0,6,-1.12]
  ];
  function scoreTime(t){
    if(t<=.29||t>=3.29)return t;
    const [a,b,c]=cues[openingID];
    if(t<a)return .29+1.05*(t-.29)/(a-.29);
    if(t<b)return 1.34+.87*(t-a)/(b-a);
    if(t<c)return 2.21+.17*(t-b)/(c-b);
    return 2.38+.91*(t-c)/(3.29-c);
  }
  let eyeTime=4;
  let bootStart=-Infinity, bootAge=4, bootEyes=1, thermal=0, ventAt=-Infinity;
  const tankState=new Float32Array(32), lampMemory=new Float32Array(36);
  let shellReveal=1, hero=null;
  function clearEyeWindow(){
    for(const key of ['width','height','marginLeft','marginTop','transformOrigin'])canvas.style[key]='';
  }
  function dockInstantly(){
    clearEyeWindow();
    cameraDistance=3.6;hideAlloy();
    bootStart=-Infinity;bootAge=4;bootEyes=shellReveal=1;modelScale=.83;
    if(!hero)return;
    hero.motion?.cancel();
    hero=null;
    bloom.classList.remove('on-stage');
    canvas.style.transform='';
    if(softwareCanvas)softwareCanvas.style.transform='';
    if(paint){
      if(canvas.hidden)software.resize();else resizeBuffer();
      restart();
    }
  }
  function flyHome(t) {
    if(!hero)return;
    if(hero.macro && t>=.36){
      hero.macro=false;
      clearEyeWindow();
      if(paint){if(canvas.hidden)software.resize();else resizeBuffer();}
    }
    const surface=canvas.hidden ? softwareCanvas : canvas;
    const close=1-ramp(t,.31,1.93)+.058*beat(eyeTime,.35,1.9,2.24,3.28);
    cameraDistance=3.6-1.48*close;
    modelScale=.71+.12*ramp(t,1.2,2.92);
    if(t<.36){
      surface.style.transform=homeTransform(t,close);
      return;
    }
    if(hero.motion && hero.motion.effect?.target!==surface){
      hero.motion.cancel();
      hero.motion=null;
    }
    if(!hero.motion && surface.animate){
      const frames=Array.from({length:313},(_,i)=>{
        const at=.36+i/120;
        return {transform:homeTransform(at,1-ramp(at,.31,1.93))};
      });
      hero.motion=surface.animate(frames,{duration:2600,fill:'both',easing:'linear'});
      // rAF and document.timeline share a time origin. Do not defer the flight
      // to the first compositor tick after the reveal has finished drawing.
      if(document.timeline?.currentTime!=null)hero.motion.startTime=bootStart+3360;
      else hero.motion.currentTime=Math.max(0,(t-.36)*1000);
      surface.style.transform='';
    }
    if(!hero.motion)surface.style.transform=homeTransform(t,close);
  }
  function homeTransform(t,close){
    const u=Math.max(0,Math.min(1,(t-1.06)/1.9));
    const glide=u*u*(3-2*u);
    const x=hero.x*(1-glide);
    const y=hero.y*(1-glide)-hero.lift*2.2*glide*(1-glide);
    const grow=ramp(t,1.2,2.92);
    const scale=(1+(hero.scale-1)*(1-glide))*(1+1.33*close)*
      (.71+.12*glide)/(.71+.12*grow);
    return 'translate3d('+x+'px,'+y+'px,0) scale('+scale+')';
  }
  window.addEventListener('ken-start',event=>{
    if(reduce.matches || held)return;
    bloom.classList.add('on-stage');
    pickOpening();
    bootStart=event.detail;
    const box=bloom.getBoundingClientRect(),side=box.width;
    // Full square surface starts at (14%,6%) inside the corner button.
    const eyeLine=.5-.112*.71/(2*(1-frontSurfaceZ(.173,.112)/cameraDistance));
    hero={eyeLine,macro:true,x:innerWidth/2-box.left-.64*side,
      y:innerHeight/2-box.top-.06*box.height-eyeLine*side,
      lift:Math.min(68,innerHeight*.092),scale:Math.min(1.35,500/side,innerWidth*.94/side,innerHeight*.91/side)};
    bloom.style.setProperty('--eye-line',eyeLine*100+'%');
    if(paint){if(canvas.hidden)software.resize();else resizeBuffer();}
    flyHome(0);
    restart();
  });
  window.addEventListener('openingend',()=>{if(!entryTheme && reduce.matches && modeIndex===0)pickOpening();dockInstantly();});
  // One shared clock for the sleeve stroke, louver opening and conductor pulses.
  const mechanics = new Float32Array(4);
  const flareEyes = new Float32Array(8);
  const motorAngles = new Float32Array(8);
  function updateMechanics(now,dt) {
    const rest = nap ? (now-nap.start)/1000 : 0;
    const diagnostic = beat(bootAge,.87,1.19,1.99,2.57);
    const cooling = Math.max(thermal,held ? .88 : 0,diagnostic,
      beat(now-Math.max(lastTap,impactTime),0,125,300,840));
    const target = ramp(cooling,.32,.87)*(1-doze);
    mechanics[0] += (target-mechanics[0])*(1-Math.exp(-dt/(target>mechanics[0]?105:560)));
    mechanics[1] = diagnostic;
    mechanics[2] = nap ? ramp(rest,0,1.8) : 0;
    mechanics[3] = bootAge<2.57 ? ramp(bootAge,.9,2.56) : (elapsed*.48)%1;
    if (reduce.matches) mechanics.fill(0);
    for (let i=0;i<2;i++) {
      const sign = i ? 1 : -1;
      const x = sign*.173+.068*faceState.gaze[0];
      const y = .112+.053*faceState.gaze[1];
      const z = opticalDepth;
      const r = rotation;
      const scale = .5*modelScale/(1-(r[2]*x+r[5]*y+r[8]*z)/cameraDistance);
      const k = 4*i;
      flareEyes[k] = .5*(1+faceState.offset[0])+scale*(r[0]*x+r[3]*y+r[6]*z);
      flareEyes[k+1] = .5*(1+faceState.offset[1])+scale*(r[1]*x+r[4]*y+r[7]*z);
      const alignment = bell(r[2]-sign*.145,.19)*bell(r[5]+.11,.29);
      const visible = ramp(r[8],.71,.94)*ramp(1-shutter[i],.33,.93)*(1-.82*shadeVisor);
      flareEyes[k+2] = reduce.matches ? 0 : alignment*visible*Math.min(1.3,faceState.power);
      flareEyes[k+3] = sign*r[2]*.06;
    }
  }
  function updateSystems(now,dt){
    if(reduce.matches || held) bootStart=-Infinity;
    eyeTime=Math.max(0,(now-bootStart)/1000);
    bootAge=Math.min(4,Math.min(eyeTime,.29)+Math.max(0,eyeTime-3.29));
    bootEyes=ramp(bootAge,.045,.29);
    shellReveal=ramp(bootAge,.41,1.87);
    if(hero && bootAge>=3) dockInstantly();
    else { eyeTime=scoreTime(eyeTime); flyHome(bootAge); }
    if(reduce.matches){thermal=0;return;}
    // Mechanical work, taps and sustained interaction soak heat into the
    // shell. It builds on a fast curve and dissipates on a much slower one.
    weatherNow[0]+=(weatherTarget.condense-weatherNow[0])*(1-Math.exp(-dt/20000));
    weatherNow[1]+=(weatherTarget.frost-weatherNow[1])*(1-Math.exp(-dt/20000));
    weatherNow[2]+=(weatherTarget.heat-weatherNow[2])*(1-Math.exp(-dt/20000));
    weatherNow[3]+=(weatherTarget.wind-weatherNow[3])*(1-Math.exp(-dt/20000));
    const exertion=Math.min(1,mechanics[0]*.48+(held?.5:0)+
      beat(now-Math.max(lastTap,impactTime),0,125,300,840)*.6+
      (now-lastInput<2600?.14:0)+beat(bootAge,.87,1.19,1.99,2.57)*.3+weatherNow[2]*.22);
    thermal+=(exertion-thermal)*(1-Math.exp(-dt/(exertion>thermal?2600:8000)));
    if(thermal>.4 && now-ventAt>7500 && !hero){
      ventAt=now;
      // Release wisps from the two highest visible joints. Once detached
      // they drift upwards independently of the head's next movement.
      const order=axes.map(([x,y],i)=>({i,height:rotation[1]*x+rotation[4]*y}))
        .sort((a,b)=>b.height-a.height);
      const rect=bloom.getBoundingClientRect();
      for(const {i} of order.slice(0,2)){
        const pos=[0,0];
        projectMascotPoint(pos,axes[i][0]*.77,axes[i][1]*.77,.12);
        for(let j=0;j<(weatherNow[1]>.35?5:3);j++){
          const fog=document.createElement('i');
          fog.className='cooling-mist';
          fog.setAttribute('aria-hidden','true');
          fog.style.left=(pos[0]-rect.left)+'px';
          fog.style.top=(pos[1]-rect.top)+'px';
          fog.style.setProperty('--drift',(j-1+axes[i][0])*.045*rect.width+'px');
          fog.style.animationDelay=j*.105+'s';
          bloom.append(fog);
          setTimeout(()=>fog.remove(),1750);
        }
      }
    }
    if(weatherNow[0]>.3 && !hero && now-lastFog>Math.max(900,2600-1900*weatherNow[0])){
      lastFog=now;
      const rect=bloom.getBoundingClientRect();
      const fog=document.createElement('i');
      fog.className='cooling-mist ambient';
      fog.setAttribute('aria-hidden','true');
      fog.style.left=(rect.width*(.2+Math.random()*.6))+'px';
      fog.style.top=(rect.height*(.35+Math.random()*.5))+'px';
      fog.style.setProperty('--drift',(Math.random()-.5)*rect.width*.3+'px');
      bloom.append(fog);
      setTimeout(()=>fog.remove(),1750);
    }
    if(weatherNow[3]>.05 && !hero){
      gustClock-=dt;
      if(gustClock<=0){
        gustClock=1500+Math.random()*4200/(weatherNow[3]+.1);
        headSpring.offsetVelocity+=(Math.random()-.5)*weatherNow[3]*.42;
        headSpring.tiltXVelocity+=(Math.random()-.5)*weatherNow[3]*.34;
        headSpring.tiltZVelocity+=(Math.random()-.5)*weatherNow[3]*.26;
      }
    }
  }
  function startupPose(){
    if(bootAge>=3) return;
    const t=bootAge,release=ramp(t,1.94,2.94);
    const lean=beat(t,1.9,2.33,2.38,2.89);
    const settle=beat(t,2.53,2.78,2.8,3);
    for(let j=0;j<3;j++)faceState.tilt[j]*=release;
    const orbit=beat(t,.34,.94,1.03,1.72)*(openingID%2?-1:1);
    faceState.tilt[0]+=.16*orbit-.27*lean;
    faceState.tilt[2]-=.064*orbit;
    faceState.tilt[1]+=.17*beat(t,.76,1.24,1.32,1.81)+.17*lean-.08*settle;
    faceState.tilt[2]+=.33*lean-.075*settle;
    for(let j=0;j<2;j++){
      faceState.gaze[j]*=release;
      if(j===1)faceState.gaze[j]-=.32*beat(t,.68,1.18,1.26,1.76);
      faceState.offset[j]*=ramp(t,2.17,2.91);
      faceState.lids[j]=bootEyes*(1-.34*beat(t,.92,1.31,1.42,1.82)+(faceState.lids[j]-1)*release);
    }
    faceState.offset[1]-=.028*settle;
    if(eyeTime<3.29){
      const e=eyeTime;
      const turn=beat(e,.48,1.13,1.29,1.98)-.77*beat(e,1.42,1.95,2.11,2.87);
      const s=beat(e,.36,1.14,1.35,2.16), lock=beat(e,2.35,2.68,2.74,3.28);
      const arc=beat(e,.31,.84,1.75,2.2), theta=(e-.4)*3.68;
      const pulse=beat(e,.45,.76,.8,1.06)+beat(e,1.1,1.37,1.43,1.94);
      let x=turn,y=0,z=-.26*turn;
      switch(openingID){
        case 0: y=.45*Math.sin(theta)*arc;break;
        case 1: x=0;y=1.18*s-.55*lock;z=0;break;
        case 2: x=-turn;y=.8*arc*Math.cos(theta);z=.83*turn;break;
        case 3: x=beat(e,.39,.66,1.2,1.48)-beat(e,1.28,1.51,1.86,2.14);z=.52*x;y=-lock;break;
        case 4: x=.22*s;y=-1.23*s;z=-.55*s;break;
        case 5: x=-.85*turn;y=.6*pulse;z=1.23*turn;break;
        case 6: x=arc*Math.cos(theta);y=arc*Math.sin(theta);z=1.25*y;break;
        case 7: x=0;y=.76*pulse;z=beat(e,.5,.91,1.1,1.47)-beat(e,1.22,1.57,1.79,2.08);break;
        case 8: x=beat(e,.52,.72,.83,1.04)-beat(e,1.08,1.29,1.62,1.86);z=-x;y=-pulse;break;
        case 9: x=-s+.55*lock;y=.85*arc*Math.sin(theta*.65);z=.54*s;break;
        case 10: x=.33*turn;y=-pulse+lock;z=.35*turn;break;
      }
      faceState.tilt[0]+=.18*x;
      faceState.tilt[2]+=.14*z;
      faceState.tilt[1]+=.125*y+.095*beat(e,1.99,2.34,2.44,3.04);
      faceState.gaze[0]=.48*x;
      faceState.gaze[1]=-.35*y;
      const stagger=cues[openingID][3];
      for(let j=0;j<2;j++){
        const delay=Math.max(0,(j?1:-1)*stagger);
        const lag=(openingID===3||openingID===5||openingID===9)?delay*.52:0;
        faceState.lids[j]=ramp(e,.055+delay,.38+delay)*(1-beat(e,2.05-lag,2.21-lag,2.38+lag,2.62+lag));
      }
    }
    faceState.charge*=release;
    faceState.focus*=release;
    faceState.charge+=.52*beat(eyeTime,2.38,2.65,2.71,3.26);
    faceState.focus+=.63*beat(eyeTime,.75,1.13,1.65,2.12);
    faceState.power=bootEyes*(1.18+(faceState.power-1.18)*ramp(t,.54,1.31));
  }
  const moodColors={knock:[1,.07,.032],copy:[.12,1,.47],sleep:[.63,.48,1]};
  // Each opening shares the docking clock. The sweep, eye tint and firing order vary.
  const openings=[
    ['Prism', [142,225,255],[38,147,255],[201,54,255],[2,1,0,7,6,5,4,3]],
    ['Solar corona',[255,214,129],[255,56,8],[255,207,48],[2,3,1,4,0,5,7,6]],
    ['Aurora',[134,255,222],[7,255,174],[128,68,255],[4,5,6,7,0,1,2,3]],
    ['Crimson split',[255,56,65],[255,8,36],[241,38,116],[4,0,3,1,5,7,2,6]],
    ['Glacier',[193,247,255],[25,112,255],[106,252,255],[2,6,1,5,3,7,0,4]],
    ['Ultraviolet',[221,181,255],[91,42,255],[255,46,214],[6,5,7,4,0,3,1,2]],
    ['Vortex',[173,255,255],[0,252,227],[91,38,255],[3,7,2,6,1,5,0,4]],
    ['Black diamond',[236,247,255],[64,131,255],[221,253,255],[1,3,5,7,2,0,6,4]],
    ['Voltage',[255,173,246],[255,12,99],[179,64,255],[2,1,3,0,4,7,5,6]],
    ['Gilded eclipse',[255,235,169],[255,132,15],[255,244,156],[0,7,1,6,2,5,3,4]],
    ['Pulse',[167,255,222],[13,255,124],[0,204,255],[4,3,5,2,6,1,7,0]]
  ];
  let openingID=0,entryTheme=null;
  const openingColors=new Float32Array(6);
  function pickOpening(){
    const key='ken-blackout-v2';
    let deck=[],last=-1;
    try{
      const saved=JSON.parse(localStorage.getItem(key));
      if(saved && Array.isArray(saved.deck) && new Set(saved.deck).size===saved.deck.length &&
         saved.deck.every(i=>Number.isInteger(i)&&i>=0&&i<openings.length)){
        deck=saved.deck;last=saved.last;
      }
    }catch{}
    if(!deck.length){
      deck=openings.map((_,i)=>i);
      for(let i=deck.length-1;i>0;i--){
        const j=Math.floor(Math.random()*(i+1));
        [deck[i],deck[j]]=[deck[j],deck[i]];
      }
      // Showcase the five new reveals first on the first cycle only.
      if(last===-1)deck=deck.filter(i=>i>=6).concat(deck.filter(i=>i<6));
      if(deck[0]===last)[deck[0],deck[1]]=[deck[1],deck[0]];
    }
    openingID=deck.shift();
    try{localStorage.setItem(key,JSON.stringify({last:openingID,deck}))}catch{}
    const style=openings[openingID];
    entryTheme=style;
    window.kenPalette=style.slice(1,4);
    const root=document.documentElement;
    for(const [key,i] of [['--entry-eye',1],['--entry-a',2],['--entry-b',3],['--accent',2]])
      setStyle(root,key,'rgb('+style[i].join(',')+')');
    bloom.setAttribute('aria-label',style[0]+' lighting. Tap to change RGB mode, hold to extend or drag to rotate.');
    for(let c=0;c<6;c++)openingColors[c]=style[2+Math.floor(c/3)][c%3]/255;
  }
  function openingGap(x,y,nx){
    let band=x-.32*y;
    switch(openingID){
      case 1:band=2*Math.hypot(x,y-.09)-1.05;break;
      case 2:band=-x+.16*Math.sin(8*y+5*shellReveal);break;
      case 3:band=1.95*Math.abs(x+.12*y)-1.05;break;
      case 4:band=-y+.14*Math.abs(x);break;
      case 5:band=y+.19*Math.cos(6*x-4*shellReveal);break;
      case 6:{
        const r=Math.hypot(x,y);
        band=1.86*r-.97+.54*Math.sin(2*Math.atan2(y,x+.0001)+10*r-6*shellReveal)*Math.sin(Math.min(1,r)*Math.PI);
        break;
      }
      case 7:band=1.39*(Math.abs(x)+Math.abs(y))-.98;break;
      case 8:{
        const q=y+.18*shellReveal;
        const bolt=.18*y+.102*Math.sin(13*q)+.043*Math.sin(41*q)+.021*Math.cos(95*q);
        const fork=.35*Math.max(0,.18-y);
        band=1.6*Math.min(Math.abs(x-bolt),Math.abs(x-bolt+fork+.045*Math.sin(28*q)))-.69;
        break;
      }
      case 9:band=1.52*Math.hypot(x-.58,y+.08)-1.24;break;
      case 10:{
        const q=x+.28-.55*shellReveal;
        band=y-.28*bell(q+.06,.054)+.23*bell(q-.035,.052)-.087*bell(q-.15,.068)-.075*Math.sin(8*q);
        break;
      }
    }
    return band+.11*nx+1.51-3.02*shellReveal;
  }

  function finishLighting(now){
    // Store the unmodified palette so an animation never overwrites the
    // selected RGB mode or compounds its brightness on successive frames.
    lampMemory.set(lamps);
    const mood=doze>.01 ? 'sleep' : act?.name;
    const tone=moodColors[mood];
    const amount=!tone ? 0 : mood==='sleep' ? doze :
      beat((now-act.start)/1000,0,.16,acts[mood]-.35,acts[mood]);
    for(let i=0;i<9;i++){
      const k=4*i,order=(10-i)%8;
      const phase=(elapsed*.73+2-order*.028)%1;
      const pulse=reduce.matches?0:bell(phase-.27,.055)+.58*bell(phase-.46,.071);
      const fill=ramp(bootAge,.72+.066*order,1.15+.066*order);
      const style=openings[openingID],slot=i===8?0:style[4].indexOf(i);
      const ignition=1.18+.074*slot;
      const enable=i===8 ? bootEyes : ramp(bootAge,ignition,ignition+.22);
      // Keep the intro transient so the user's lighting preset survives docking.
      if(hero && bootAge<2.94){
        const hue=.54+order/8+.41*ramp(bootAge,1.28,2.59);
        const rgb=i===8?style[1]:openingID===0?spectrumAt(hue):
          fadeColor(style[2],style[3],.5+.5*Math.cos(slot*.86-bootAge*3.4));
        const fade=1-ramp(bootAge,2.02+.044*order,2.94);
        setLamp(i,rgb,i===8?1:1+.37*bell(bootAge-ignition-.23,.09),1,fade);
      }
      const sleep=1-doze*(i===8 ? .7 : .87);
      const age = bootAge-ignition;
      const strike = i===8 ? 1 : 1+(.15*Math.sin(age*79)+.09*Math.cos(age*113))*beat(age,0,.08,.22,.44);
      const strength=enable*sleep*(.95+.14*pulse)*strike;
      for(let c=0;c<3;c++){
        if(tone) lamps[k+c]+=(tone[c]-lamps[k+c])*amount;
        lamps[k+c]*=strength;
      }
      lamps[k+3]=Math.max(lamps[k+3],bootAge<3?beat(bootAge,1.04,1.43,2.3,2.96):0)*enable*sleep;
      if(i===8) continue;
      tankState[k]=fill+.24*fuel[i];
      tankState[k+1]=pulse;
      tankState[k+2]=thermal;
      tankState[k+3]=strength;
    }
  }

  function updateCoolant(dt) {
    const step=reduce.matches?0:Math.min(.065,dt*.001);
    const awake=reduce.matches?0:1-doze;
    for(let i=0;i<8;i++){
      const tank=tanks[i], [x,y]=axes[i],k=4*i;
      // Project world up onto the two local axes of the telescoping sleeve.
      const gravity=.65*gesture.roll+Math.atan2(rotation[1]*x+rotation[4]*y,rotation[4]*x-rotation[1]*y);
      if(tank.angle===null || reduce.matches) tank.angle=gravity;
      const delta=gravity-tank.angle;
      const lag=Math.atan2(Math.sin(delta),Math.cos(delta));
      const impulse=clampFluid(speeds[i]-tank.last,1.2);
      tank.last=speeds[i];
      tank.velocity+=impulse*.95*awake;
      for(let n=0;n<4;n++){
        const h=step*.25;
        tank.velocity+=(Math.atan2(Math.sin(gravity-tank.angle),Math.cos(gravity-tank.angle))*107-10*tank.velocity)*h;
        tank.angle+=h*tank.velocity;
      }
      tank.energy=Math.min(1,tank.energy*Math.exp(-step*3.4)+Math.abs(impulse)*.24+Math.abs(lag)*step*2);
      tank.phase+=step*awake*(2.15+tank.energy*4);
      const ux=Math.cos(tank.angle),uy=Math.sin(tank.angle);
      coolant[k]=ux;coolant[k+1]=uy;coolant[k+2]=tank.phase+i*1.7;
      coolant[k+3]=awake*(.075+.22*tank.energy);
      const height=.06+.31*(1-travel[i]/.17)-2.65*(1-tankState[k]);
      const first=i*6;
      for(let j=first;j<first+6;j++){
        const b=droplets[j];
        if(b.r<=0){
          b.delay-=step*awake;
          if(b.delay>0)continue;
          const dist=b.fresh ? .12+.59*((j*7.31)%1) : .78, offset=(b.seed-.5)*1.7; b.fresh=false;
          b.r=.053+.085*b.seed;
          b.x=clampFluid(-ux*dist-uy*offset,1.44);
          b.y=clampFluid(-uy*dist+ux*offset,.76);
          b.seed=(b.seed+.381966)%1;
        }
        const speed=step*awake*(.2+b.r*2.6)*(1+thermal*1.85);
        const drift=.27*Math.sin(tank.phase+j*3);
        b.x=clampFluid(b.x+speed*(ux-uy*drift),1.63-b.r);
        b.y=clampFluid(b.y+speed*(uy+ux*drift),.9-b.r);
        for(let m=first;m<j;m++){
          const other=droplets[m];
          if(other.r && Math.hypot(other.x-b.x,other.y-b.y)<.82*(other.r+b.r)){
            other.r=Math.min(.18,Math.cbrt(other.r**3+b.r**3));
            b.r=0;b.delay=.23+.51*b.seed;break;
          }
        }
        if(b.x*ux+b.y*uy>height-.03){b.r=0;b.delay=.12+.62*b.seed;}
      }
      for(let j=first;j<first+6;j++){
        const b=droplets[j];
        bubbles[j*3]=b.x;bubbles[j*3+1]=b.y;bubbles[j*3+2]=b.r;
      }
    }
  }

  const rig=document.querySelector('#rig');
  const eclipse=new Float32Array(4);
  const storm=new Float32Array(4), discharge=new Float32Array(8);
  const studio=new Float32Array(4), optics=new Float32Array(4);
  const aim={x:0,y:0,speed:0,dir:0,last:-Infinity};
  let previousEcho=0;
  let lastMode=-1,sceneStart=0,dayColor=[162,187,255],dayMinute=-1;
  function followLight(e,now){
    if(reduce.matches||!Number.isFinite(e.clientX))return;
    const dx=e.clientX-lastPointerX,dy=lastPointerY-e.clientY,dt=now-lastPointerTime;
    if(dt>0&&dt<160&&Math.hypot(dx,dy)>1){
      aim.speed=Math.min(1,Math.hypot(dx,dy)/(1.45*dt));
      aim.dir=Math.atan2(dy,dx);aim.last=now;
    }
    aim.x=e.clientX/innerWidth*1.8-.9;aim.y=.86-e.clientY/innerHeight*1.72;
  }
  function timeColor(){
    const d=new Date(),minute=d.getHours()*60+d.getMinutes();
    if(minute!==dayMinute){
      const colors=[[116,54,240],[83,135,255],[153,225,255],[255,115,40],[116,54,240]];
      const h=minute/360,j=Math.floor(h);
      dayColor=Array.from(fadeColor(colors[j],colors[j+1],ramp(h-j,0,1)));dayMinute=minute;
    }
    return dayColor;
  }
  function studioFrame(mode,now,dt){
    if(lastMode!==modeIndex){
      lastMode=modeIndex;sceneStart=now;
      bloom.setAttribute('aria-label',mode.name+' lighting. Tap to cycle, hold to extend, or drag to rotate.');
    }
    const still=reduce.matches,t=still?0:(now-sceneStart)*.001;
    const awake=hero?0:1-doze;
    const ease=1-Math.exp(-dt/108);
    studio[0]+=(aim.x-studio[0])*ease;studio[1]+=(aim.y-studio[1])*ease;
    studio[2]=awake*(still?0:1-ramp(now-lastPointerTime,1500,3800));
    studio[3]=(still?0:awake)*(mode.name==='Venetian blinds'?1:0);
    optics[0]=mode.name==='Camera flash'&&!still?awake*bell(t%7.6-1.12,.165):0;
    optics[1]=mode.name==='Light absorption'&&!still?awake*beat(t%5,.4,1.95,2.33,3.58):0;
    optics[2]=mode.name==='Solar flare'?awake:0;
    optics[3]=mode.name==='Ultraviolet'?awake:0;
    // The corona, chamber illumination and specular highlight share a light axis.
    if(mode.name==='Neon eclipse'&&!hero&&!nap&&!rainbow&&!gesture.secret){
      const angle=2.33+.89*Math.sin(.67*t)-.23*Math.sin(1.34*t);
      eclipse[0]=Math.cos(angle);eclipse[1]=Math.sin(angle);
      eclipse[2]=still?.48:.12+.82*bell(t%6.4-2.34,.68)+.39*bell(t%6.4-4.97,.97);
      eclipse[3]=awake*(still?1:ramp(t,0,.64));
    }else if(eclipse[0]||eclipse[1])eclipse.fill(0);
    // One travelling front feeds the glass, the collars and the reflected light.
    if(mode.name==='Electric storm' && !hero && !nap && !rainbow&&!gesture.secret){
      const p=t%4.8;
      const angle=2.8-1.19*t+.38*Math.sin(1.9*t);
      const ion=still?.44:.16+.77*bell(p-1.08,.42)+.58*bell(p-2.08,.29)+.8*bell(p-3.54,.52);
      storm[0]=Math.cos(angle);storm[1]=Math.sin(angle);storm[2]=t%4096;storm[3]=ion*awake;
      for(let i=0;i<8;i++){
        const dot=axes[i][0]*storm[0]+axes[i][1]*storm[1];
        discharge[i]=awake*(.09+(.3+.75*ion)*Math.pow(.5+.5*dot,5)+.45*ion*Math.pow(.5-.5*dot,8));
      }
    }else if(storm[3]||discharge[0]){storm.fill(0);discharge.fill(0)}
    return t;
  }
  function customLights(name,t,now,blend){
    const speed=reduce.matches?0:aim.speed*Math.exp(-Math.max(0,now-aim.last)/480);
    const daylight=name==='Circadian'?timeColor():null;
    for(let i=0;i<=8;i++){
      const eye=i===8,a=i*Math.PI/4,phase=t*.88+a;
      let rgb=[170,211,255],gain=1,strip=.65;
      switch(name){
        case 'Aurora':
          rgb=fadeColor([13,255,171],[154,55,255],.5+.5*Math.sin(phase+.65*Math.cos(1.6*t-a)));
          rgb[2]=Math.max(rgb[2],235*bell(Math.sin(phase),.52));break;
        case 'Interceptor':{
          const right=Math.cos(a)>.01||i===2;
          rgb=eye?[193,212,255]:right?[26,88,255]:[255,17,46];
          gain=eye?1:.66+.34*Math.sin(t*3.4)*(right?1:-1);strip=gain;break;
        }
        case 'Ultraviolet':rgb=eye?[187,131,255]:[109,18,255];strip=1;break;
        case 'Solar flare':{
          const burst=bell((t+i*.49)%3.7-1.6,.26);
          rgb=[255,104+114*burst,12+76*burst];gain=1+.35*burst;strip=.52+.48*burst;break;
        }
        case 'Liquid spectrum':rgb=spectrumAt(i/8-t*.127+.078*Math.sin(phase));strip=1;break;
        case 'Neon eclipse':{
          const alignment=eye?1:axes[i][0]*eclipse[0]+axes[i][1]*eclipse[1];
          const key=ramp(alignment,-.38,.97),flare=eclipse[2];
          rgb=eye?fadeColor([176,137,255],[194,239,255],flare):
            fadeColor([113,22,246],[20,161,255],key*key);
          gain=eye?.95:.26+key*(.55+.45*flare);
          strip=eye?.16:.13+.73*key;
          break;
        }
        case 'Electric storm':{
          const energy=eye?storm[3]:Math.min(1,discharge[i]);
          rgb=eye?fadeColor([103,148,255],[190,248,255],energy):
            fadeColor([83,31,233],[7,197,255],.5+.5*Math.sin(a-t*.93));
          gain=eye?1:.42+.73*energy;strip=eye?.37+.45*energy:.21+.78*energy;
          break;
        }
        case 'Blood moon':rgb=eye?[255,12,25]:[222,4,21];gain=eye?1:.69+.23*Math.cos(t*1.94);break;
        case 'Adaptive RGB':rgb=spectrumAt(.51+.17*aim.x+.13*aim.y+speed*(.19+aim.dir/6.28)+i*.035);strip=.22+.78*speed;break;
        case 'Circadian':rgb=daylight;break;
        case 'Venetian blinds':rgb=[255,164,87];break;
        case 'Camera flash':rgb=fadeColor([95,148,231],[251,253,255],optics[0]);break;
        case 'Light absorption':rgb=[109,69,255];gain=.8+.56*optics[1];strip=.31+.68*optics[1];break;
      }
      setLamp(i,rgb,gain,strip,blend);
    }
  }
  function environment(name,t,now){
    const strength=hero?ramp(bootAge,2.54,3):(1-.88*doze)*(1-optics[1]);
    const echo=reduce.matches||nap||hero?0:Math.max(beat(now-lastTap,0,140,220,920),held?.68:0);
    if(echo || previousEcho){
      setStyle(mainPage,'--echo',echo.toFixed(3));
      previousEcho=echo;
    }
    setStyle(rig,'opacity',strength.toFixed(3));
    setStyle(ambient,'opacity',eclipse[3]>0?'.22':String(1-optics[1]));
    setStyle(rig,'--pool',lampColor(5));
    setStyle(rig,'--edge',lampColor(1));
    if(rig.classList.contains('eclipsed')!==(eclipse[3]>0))rig.classList.toggle('eclipsed',eclipse[3]>0);
    if(eclipse[3]>0){
      setStyle(rig,'--orbit',-Math.atan2(eclipse[1],eclipse[0])+'rad');
      setStyle(rig,'--corona',(.62+.36*eclipse[2])*eclipse[3]);
      setStyle(rig,'--diameter',1+.036*eclipse[2]);

    }
    setStyle(rig,'--drift',reduce.matches?'0deg':(faceState.tilt[2]*56).toFixed(2)+'deg');

  }
  function updateLighting(now,dt) {
    const studioTime=studioFrame(modes[modeIndex],now,dt);
    lamps.set(lampMemory);
    const mode = modes[modeIndex];
    const still = reduce.matches;
    const blend = still ? 1 : 1-Math.exp(-dt/95);
    // Speed up as the head is wound sideways and when the visor seats.
    const kick = still ? 0 : 1-ramp(now-impactTime,0,830);
    const boost = held ? ramp(now-gripAt,holdThreshold,960) : 0;
    if (!still) lightingTime += dt*.001*(1+Math.abs(pose.yaw)*.9+kick*1.35+boost*1.9);
    const t = still ? 0 : lightingTime;
    let wave = -1;
    if(rainbow) {
      for(let i=0;i<9;i++) setLamp(i,spectrumAt(t*.55+i/8),1,.81+.19*Math.cos(i*2+t*11),blend);
    } else if(mode.studio){
      customLights(mode.name,studioTime,now,blend);
    } else if(entryTheme && modeIndex===0){
      for(let i=0;i<8;i++){
        const phase=.5+.5*Math.cos((i-2)*Math.PI/4);
        const rgb=openingID===0?spectrumAt(.54+i/8):fadeColor(entryTheme[2],entryTheme[3],phase);
        setLamp(i,rgb,.95,.64,blend);
      }
      setLamp(8,entryTheme[1],1,.45,blend);
    } else if (mode.rgb) {
      for (let i=0; i<9; i++) setLamp(i,mode.rgb,1,0,blend);
    } else if (mode.name === 'Spectrum') {
      const rgb = spectrumAt(.51+t/11);
      for (let i=0; i<9; i++) setLamp(i,rgb,1,.79+.18*Math.sin(t*2.6),blend);
    } else if (mode.name === 'Turbine') {
      const turn = .76+t/5.6;
      for (let i=0; i<8; i++) setLamp(i,spectrumAt(turn+i/8),1,1,blend);
      setLamp(8,spectrumAt(turn),1,1,blend);
    } else if (mode.name === 'Pursuit') {
      const angle = t*1.85+.55;
      for (let i=0; i<9; i++) {
        const phase = angle-i*Math.PI/4;
        const side = Math.cos(phase);
        const tail = .5+.5*Math.sin(phase*2);
        const intensity = .12+.73*side**6+.24*tail;
        const rgb = fadeColor(spectrum[0],spectrum[5],ramp(side,-.32,.32));
        setLamp(i,rgb,i===8 ? 1 : .25+.75*intensity,intensity,blend);
      }
    } else {
      const cycle = t/2.3;
      const phase = cycle%1;
      const hue = .82+Math.floor(cycle)*.39;
      const charge = beat(phase,0,.32,.47,.84);
      wave = still ? .82 : 1.55*ramp(phase,.26,.96);
      setLamp(8,spectrumAt(hue),.65+.35*charge,1,blend);
      const rgb = spectrumAt(hue-.39*(1-ramp(wave,.57,.98)));
      const discharge = beat(wave,.48,.91,1.08,1.55);
      for (let i=0; i<8; i++) setLamp(i,rgb,.48+.52*discharge,.16+.84*discharge,blend);
    }
    if(act?.name==='equalizer'){
      for(let i=0;i<8;i++){
        const level=reactionArms[i];
        lamps[4*i+3]=Math.max(lamps[4*i+3],level);
      }
      lamps[35]=Math.max(lamps[35],.82*beat(now-act.start,0,170,1950,2420));
    }
    // A tap or visor impact propagates from the eyes to the outer casing.
    const age = now-Math.max(lastTap,impactTime);
    if (!still && age<650 && !mode.rgb) wave = age/480;
    specialLights(now);
    finishLighting(now);
    sleepLights(now);
    wakeLights(now);
    drive[0] = lamps[35];
    drive[1] = wave;
    drive[2] = kick;
    {
      environment(mode.name,studioTime,now);
      setStyle(document.documentElement,'--accent',entryTheme&&modeIndex===0&&!rainbow?'rgb('+entryTheme[2].join(',')+')':bootAge<1 || doze>.2 ? 'rgb('+[32,33,34].map(k=>Math.round(255*lampMemory[k])).join(',')+')' : lampColor(8));
      setStyle(ambient,'--left',mode.rgb && !rainbow && !(entryTheme&&modeIndex===0) ? 'transparent' : lampColor(4));
      setStyle(ambient,'--top',mode.rgb && !rainbow && !(entryTheme&&modeIndex===0) ? 'transparent' : lampColor(2));
    }
  }

  function updateActuators(now,dt) {
    if (reduce.matches) {
      collars.fill(0);
      collarVelocity.fill(0);
      travel.fill(0);
      speeds.fill(0);
      actuators.fill(0);
      latches = 0;
      return;
    }
    const mode = modes[modeIndex].name;
    const holdAge = held ? now-gripAt : gripDuration;
    const turn = pose.yaw*.55+pose.pitch*.35;
    const tapAge = now-lastTap;
    const impactAge = now-impactTime;
    // Substep even during a slow frame. The eight masses have independent
    // dampers and rebound off both ends of their 0.17-unit slides.
    const steps = Math.ceil(dt/8);
    const h = steps ? dt/(1000*steps) : 0;
    let nextLatches = latches;
    for (let i=0; i<8; i++) {
      const [x,y] = axes[i];
      const order = (i+6)%8;
      const slot = i*4;
      const extension = ramp(holdAge,holdThreshold+order*48,540+order*48);
      const release = held ? 0 : ramp(now-releasedAt,(7-order)*43,110+(7-order)*43);
      const hold = gesture.press>=0 ? 0 : extension*(1-release);
      const tap = beat(tapAge,order*46,110+order*46,188+order*46,440+order*46);
      const recoil = beat(impactAge,0,85,150,435);
      const load = Math.max(0,pose.yaw*x+pose.pitch*y)*.055;
      let idle = 0;
      if(mode==='Neon eclipse'&&eclipse[3])idle=eclipse[3]*(.028+.052*ramp(x*eclipse[0]+y*eclipse[1],-.1,1));
      if (mode==='Electric storm' && storm[3]) idle=.055+.102*discharge[i];
      if (mode==='Turbine') idle = .05*(.5+.5*Math.cos(lightingTime*3+i*Math.PI/4));
      if (mode==='Pursuit') idle = .077*lamps[slot+3]**2;
      if (mode==='Reactor') idle = .1*beat(drive[1],.45,.93,1.15,1.55);
      if(act) idle=Math.max(idle,.167*reactionArms[i]);
      // All eight slides hit their stops together before the glide.
      const stretch=beat(bootAge,1.16,1.49,1.98,2.72);
      const breathing = .006*(1+Math.sin(elapsed*1.64-i*.19));
      const extensionPose = idle+breathing;
      const testStroke = .063*beat(bootAge,1+order*.072,1.16+order*.072,1.24+order*.072,1.51+order*.072);
      const park = nap?.name==='shutdown' ? 1-ramp((now-nap.start)/1000,.28+order*.105,.69+order*.105) : 1;
      const target = hero ? .085*stretch+testStroke : Math.min(.17,.169*napArms[i]+.165*stretch+
        (1-doze)*(extensionPose+load)+.155*hold+.132*tap+.16*recoil+armBoost(i,now))*park;
      const stiffness = hero ? 520 : 520+42*Math.cos(i*2.4);
      const damping = hero ? 24 : 24+2.1*Math.sin(i*2.4);
      let v = speeds[i], p = travel[i];
      let sleeve = collars[i*2], speed = collarVelocity[i];
      for (let step=0; step<steps; step++) {
        v += ((target-p)*stiffness-v*damping)*h;
        p += v*h;
        if (p<0 || p>.17) {
          p = Math.max(0,Math.min(.17,p));
          v *= -.22;
        }
        // The lighter sleeve follows the tip on its own spring. At either
        // end of the travel it tucks under the lip of the shell.
        speed += ((p*.49-sleeve)*890-speed*29)*h;
        sleeve += speed*h;
        if (sleeve<0 || sleeve>p) {
          sleeve = Math.max(0,Math.min(p,sleeve));
          speed = 0;
        }
      }
      travel[i] = p;
      speeds[i] = v;
      if (hold>.65 && p>.135) nextLatches |= 1<<i;
      if (hold<.1 && p<.12) nextLatches &= ~(1<<i);
      collars[i*2] = sleeve;
      motorAngles[i] += dt*.001*(1-doze)*(.46+.82*mechanics[0]+.71*Math.abs(v));
      collars[i*2+1] = motorAngles[i]+i*Math.PI/4+turn+p*16;
      collarVelocity[i] = speed;
      // Skeletal joints: extension splays the pod outward on its socket,
      // sleep droops it, taps and impacts knock it. Inertia makes the heavy
      // shell lag the chassis, so pods swing after sharp head movement.
      const wake = 1-doze;
      const splay = .34*(p/.17)*wake;
      const droop = .22*doze;
      const flinch = jointFlinch[i];
      jointFlinch[i] *= Math.exp(-dt*.004);
      const jTarget = splay+droop-flinch*.5;
      let jv = jointVel[i*2], ja = joints[i*4];
      for (let step=0; step<steps; step++) {
        jv += ((jTarget-ja)*260-jv*13)*h;
        ja += jv*h;
      }
      jointVel[i*2] = jv;
      joints[i*4] = ja*(.6+.4*Math.cos(i*2.4));
      // Out-of-plane hinge: pods pitch under acceleration and nod with the
      // head's rotation velocity, like counterweighted masses.
      const hingeTarget = clampFluid((rotationVelocityY*x-rotationVelocityX*y)*.4,-.3)+jointFlinch[i]*.3*Math.sin(i*2.4);
      let hv = jointVel[i*2+1], ha = joints[i*4+1];
      for (let step=0; step<steps; step++) {
        hv += ((hingeTarget-ha)*180-hv*11)*h;
        ha += hv*h;
      }
      jointVel[i*2+1] = hv;
      joints[i*4+1] = ha;
      actuators[slot] = x*p;
      actuators[slot+1] = y*p;
      const chase = .5+.5*Math.cos(collars[i*2+1]);
      actuators[slot+2] = Math.min(1,.35*hold+.52*hold*chase+.4*Math.abs(v)+recoil+.6*tap);
      actuators[slot+3] = p/.17;
    }
    // Coalesce simultaneous spring crossings into a single sound.
    if (latches!==nextLatches) {
      latches = nextLatches;
      bloom.dispatchEvent(new CustomEvent('latch',{detail:latches}));
    }
  }

  function updateShades(now, still) {
    shadeDip = 0;
    shadeNarrow = 0;
    shadeGlint = 9;
    if (flight.active) {
      shadeLift = 0;
      shadeRoll = 0;
      shadeAlpha = 0;
      shadeHinge = 1.25;
      shadeVisor = 0;
      shadeHudX = 1;
      shadeHudY = 0;
      return;
    }
    if (shadesAt === -Infinity) {
      shadeLift = 0;
      shadeRoll = 0;
      shadeAlpha = 0;
      shadeHinge = 1.25;
      shadeVisor = 0;
      shadeHudX = 1;
      shadeHudY = 0;
      return;
    }
    if (still) {
      shadeLift = 0;
      shadeRoll = 0;
      shadeAlpha = shadesOn ? 1 : 0;
      shadeHinge = shadesOn ? 0 : 1.25;
      shadeVisor = shadesOn ? 1 : 0;
      shadeHudX = 1;
      shadeHudY = 0;
      return;
    }
    const age = Math.max(0,(now-shadesAt)/1000)+shadeAgeOffset;
    if (shadesOn) {
      if (!still && !impactEventSent && age >= .42) {
        impactEventSent = true;
        dispatchShades('impact');
      }
      if (!still && !visorEventSent && age >= .62) {
        visorEventSent = true;
        dispatchShades('visor');
      }
      if (!still && !lockEventSent && age >= .95) {
        lockEventSent = true;
        dispatchShades('lock');
      }
      const progress = Math.min(1,age/.42);
      const eased = 1+2.3*Math.pow(progress-1,3)+1.3*Math.pow(progress-1,2);
      shadeLift = shadeStartLift*(1-eased);
      shadeRoll = shadeStartRoll*(1-eased);
      shadeAlpha = shadeStartAlpha+(1-shadeStartAlpha)*ramp(age,0,.2);
      if (age < .35) {
        shadeHinge = shadeStartHinge+(1.25-shadeStartHinge)*ramp(age,0,.35);
      } else {
        const fold = ramp(age,.35,.6);
        shadeHinge = 1.25*(1-fold)-.08*Math.sin(Math.PI*fold);
      }
      const slide = ramp(age,.58,.88);
      const bounce = .03*beat(age,.86,.89,.91,.98);
      shadeVisor = shadeStartVisor+(1-shadeStartVisor)*(slide+bounce);
      shadeDip = beat(age,.83,.87,.9,1.12);
      shadeNarrow = beat(age,.84,.93,1.38,1.5);
      if (age >= .84 && age <= 1.45) shadeGlint = -.77+1.54*(age-.84)/.61;
      shadeHudX = ramp(age,.82,1.56);
      const firstFlash = beat(age,.95,.99,1.01,1.06);
      const secondFlash = beat(age,1.15,1.19,1.21,1.27);
      shadeHudY = Math.max(firstFlash,secondFlash)*(1-ramp(age,1.28,1.6));
    } else if (age < .75) {
      if (!still && !visorEventSent && age >= .22) {
        visorEventSent = true;
        dispatchShades('visor');
      }
      shadeVisor = shadeStartVisor*(1-ramp(age,0,.22));
      shadeHinge = shadeStartHinge+(1.25-shadeStartHinge)*ramp(age,.18,.4);
      shadeLift = shadeStartLift+(.45-shadeStartLift)*ramp(age,.35,.75);
      shadeRoll = shadeStartRoll+(-.18-shadeStartRoll)*ramp(age,.35,.75);
      shadeAlpha = shadeStartAlpha*(1-ramp(age,.55,.75));
      shadeHudX = 1;
      shadeHudY = 0;
    } else {
      shadeLift = 0;
      shadeRoll = 0;
      shadeAlpha = 0;
      shadeHinge = 1.25;
      shadeVisor = 0;
      shadeHudX = 1;
      shadeHudY = 0;
      shadesAt = -Infinity;
    }
  }

  function unitX(x) {
    return Math.tanh((x/innerWidth-.73)*2.7);
  }

  function unitY(y) {
    return Math.tanh((.76-y/innerHeight)*2.2);
  }

  function mapPointer(x, y, now) {
    pointer.x = unitX(x);
    pointer.y = unitY(y);
    pointer.time = now;
  }

  function mapElement(element, now) {
    const rect = element.getBoundingClientRect();
    pointer.x = unitX(rect.left+rect.width/2);
    pointer.y = unitY(rect.top+rect.height/2);
    pointer.time = now;
  }

  // Reactions share the head pose, spring targets and facial display.
  const acts={knock:1.55,happy:1.85,dizzy:3.2,sneeze:2.48,shy:3.15,
    nightmare:2.95,bored:2.62,copy:1.72,equalizer:2.42,
    return:1.78,escape:3.24,disco:6.4};
  const reactionArms=new Float32Array(8), expressionLED=new Float32Array(4);
  const palms=new Float32Array(6);
  let act=null, idleDone=false, stareAt=Infinity;
  let idleBag=[], lastIdle='', beforeKnock=0, lastKnock=-Infinity, knockX=0, knockY=0;
  let strokeX=0,strokeY=0,strokeAt=-Infinity,strokeSign=0,strokeTurns=0,strokeDistance=0;
  let spinDistance=0,spinAt=-Infinity,travelX=0,travelY=0;
  let rainbow=false,shake=0,escapeShift=0,previousShift=0;
  const mainPage=document.querySelector('main');
  // Sample a cubic plume on Ken's existing frame clock. No independent timers.
  const vapor=bloom.querySelector('.dream');
  const drifters=vapor.querySelectorAll('.drifter');
  const facets=vapor.querySelectorAll('.glint');
  let emitting=false, vaporStart=0, vaporStop=-Infinity;
  function dreamTrail(now,active){
    if(active!==emitting){
      emitting=active;
      if(active){
        vaporStart=now;
        const tint=sleepTints[nap.name]||[1,.48,.17];
        const rgb=(gain,lift)=>'rgb('+tint.map(c=>Math.round(255*(gain*c+lift))).join(',')+')';
        vapor.style.color=rgb(.88,.12);
        vapor.style.setProperty('--frost',rgb(.46,.54));
        vapor.style.setProperty('--depth',rgb(.36,.025));
        vapor.classList.add('emitting');vapor.style.visibility='visible';
      }else vaporStop=now;
    }
    if(!active && vaporStop===-Infinity)return;
    const wake=active?0:ramp(now-vaporStop,0,360);
    if(wake===1 || reduce.matches){
      vapor.classList.remove('emitting');vapor.style.visibility='hidden';vaporStop=-Infinity;return;
    }
    const t=(now-vaporStart)*.001;
    vapor.style.opacity=(1-wake)*ramp(t,0,.34);
    for(let j=0;j<drifters.length;j++){
      const age=t-j*1.34;
      const u=Math.max(0,age%4.02)/4.02,v=1-u;
      const phase=j*2.094+t*1.55;
      const drift=Math.sin(Math.PI*u);
      const x=146*v**3+228*v*v*u+351*v*u*u+36*u**3+5*drift*Math.sin(phase);
      const y=149*v**3+405*v*v*u+198*v*u*u+33*u**3-12*wake;
      const roll=-13+11*Math.sin(phase*.81)+6*Math.cos(6*u);
      const scale=(.38+.81*u+.045*Math.sin(phase))*(1-.28*wake);
      const node=drifters[j],shine=facets[j];
      node.setAttribute('opacity',beat(u,0,.16,.76,1));
      node.setAttribute('transform','translate('+x+' '+y+') rotate('+roll+') scale('+scale+')');
      shine.setAttribute('transform','translate('+(-13+29*ramp(u,.31,.7))+' -13) scale('+(1.35*bell(u-.58,.1))+')');
    }
  }

  function react(name,now=performance.now()){
    if(!acts[name] || reduce.matches || flight.active || document.hidden) return;
    act={name,start:now,side:Math.random()<.5?-1:1};
    if(name==='disco') triggerSweep(now);
    restart();
  }
  function chooseAntic(){
    if(Math.random()<.01) return 'escape';
    if(!idleBag.length) idleBag=['bored','sneeze'];
    let index=Math.floor(Math.random()*idleBag.length);
    if(idleBag[index]===lastIdle && idleBag.length>1) index=(index+1)%idleBag.length;
    lastIdle=idleBag.splice(index,1)[0];
    return lastIdle;
  }
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){stareAt=Infinity;return;}
    const now=performance.now();
    noteInput(now);
    react('return',now);
  });
  bloom.addEventListener('ken-copied',()=>react('copy'));
  soundButton.addEventListener('click',()=>queueMicrotask(()=>{
    if(soundButton.getAttribute('aria-pressed')==='true') react('equalizer');
  }));
  let codeIndex=0,codeAt=0;
  document.addEventListener('keydown',e=>{
    if(e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.target.isContentEditable ||
       e.target.closest?.('input,textarea,select')) return;
    const now=performance.now(), key=e.key.toLowerCase();
    if(now-codeAt>1600) codeIndex=0;
    codeAt=now;
    codeIndex=key==='disco'[codeIndex]?codeIndex+1:Number(key==='d');
    if(codeIndex===5){codeIndex=0;react('disco',now);}
  });
  bloom.addEventListener('pointerenter',e=>{
    if(e.pointerType==='mouse') stareAt=performance.now();
  });
  bloom.addEventListener('pointerleave',()=>{stareAt=Infinity;strokeTurns=strokeDistance=0;});
  bloom.addEventListener('pointermove',e=>{
    if(!e.isPrimary || reduce.matches) return;
    const now=performance.now(),dx=e.clientX-strokeX,dy=e.clientY-strokeY;
    const width=bloom.clientWidth;
    if(now-strokeAt>290){strokeTurns=strokeDistance=strokeSign=0;}
    else if(Math.abs(dx)>1 && Math.abs(dx)>Math.abs(dy)*.75){
      if(strokeSign && Math.sign(dx)!==strokeSign) strokeTurns++;
      strokeSign=Math.sign(dx);
      strokeDistance+=Math.abs(dx);
      if(strokeTurns>=3 && strokeDistance>width*.31 && strokeDistance<width*1.6){
        if(act?.name!=='happy') react('happy',now);
        strokeTurns=strokeDistance=0;stareAt=now;
      }
    }
    strokeX=e.clientX;strokeY=e.clientY;strokeAt=now;
    if(held && e.pointerId===dragPointer){
      if(now-spinAt>420) spinDistance=0;
      spinDistance+=Math.hypot(e.clientX-travelX,e.clientY-travelY);
      travelX=e.clientX;travelY=e.clientY;spinAt=now;
    }
  });
  function tapReaction(e){
    const now=performance.now();
    const twice=e.detail && now-lastKnock<350 && Math.hypot(e.clientX-knockX,e.clientY-knockY)<28;
    lastKnock=twice?-Infinity:now;knockX=e.clientX;knockY=e.clientY;
    if(twice && !reduce.matches) {
      modeIndex=beforeKnock;
      bloom.setAttribute('aria-label',modes[modeIndex].name+' lighting. Tap to change RGB mode, hold to open the chrome tips, or drag to rotate.');
      react('knock',now);
    } else beforeKnock=modeIndex;
    return twice && !reduce.matches;
  }
  // One shuffled deck per ten naps. Remember the remaining cards across visits.
  const sleepStyles=['shutdown','nod','hibernate','nightmare','shades','float','service','mutter','battery','guard'];
  let sleepShade=1;
  let sleepDeck=[],lastStyle='',nap=null,waking=null;
  const napArms=new Float32Array(8);
  try {
    const saved=JSON.parse(localStorage.getItem('ken-naps-v1'));
    if(saved && sleepStyles.includes(saved.last) && Array.isArray(saved.deck) &&
       saved.deck.every(name=>sleepStyles.includes(name) && name!==saved.last) &&
       new Set(saved.deck).size===saved.deck.length){
      sleepDeck=saved.deck;lastStyle=saved.last;
    }
  } catch {}
  function dealNap(){
    if(!sleepDeck.length){
      sleepDeck=sleepStyles.slice();
      for(let i=sleepDeck.length-1;i>0;i--){
        const j=Math.floor(Math.random()*(i+1));
        [sleepDeck[i],sleepDeck[j]]=[sleepDeck[j],sleepDeck[i]];
      }
      if(sleepDeck[0]===lastStyle) [sleepDeck[0],sleepDeck[1]]=[sleepDeck[1],sleepDeck[0]];
    }
    lastStyle=sleepDeck.shift();
    try {localStorage.setItem('ken-naps-v1',JSON.stringify({last:lastStyle,deck:sleepDeck}));}catch{}
    return lastStyle;
  }
  const wakeQueue=['flex','overdrive','predator','stretch','heartbeat','wings'];
  let wakeIndex=0;
  try{const i=Number(localStorage.getItem('ken-wake-index'));if(Number.isInteger(i)&&i>=0&&i<6)wakeIndex=i}catch{}
  function nextWake(){
    const style=wakeQueue[wakeIndex];
    wakeIndex=(wakeIndex+1)%wakeQueue.length;
    try{localStorage.setItem('ken-wake-index',String(wakeIndex))}catch{}
    return style;
  }
  const pulsePair=t=>.69*bell(t-.34,.105)+bell(t-.91,.15);
  function wakePose(now){
    if(!waking)return;
    const t=(now-waking.at)*.001,f=faceState,r=napArms;
    const rise=beat(t,.06,.61,.98,1.96);
    const flex=beat(t,.14,.84,1.14,2.08);
    const shock=beat(t,.49,.63,.72,1.36);
    const wing=beat(t,.19,.69,1.12,1.99);
    switch(waking.style){
      case 'flex':
        f.tilt[1]-=.36*flex;
        f.tilt[2]+=.23*rise*Math.sin(4*t);
        f.offset[1]+=.056*flex;
        for(let i=0;i<8;i++){
          const delay=.13*Math.abs(i-2);
          r[i]=Math.max(r[i],(i===1||i===3?1:.52)*beat(t-delay,0,.52,.91,1.44));
        }
        break;
      case 'overdrive':
        f.offset[1]+=.13*shock-.048*beat(t,0,.34,.44,.64);
        f.power+=.52*shock;
        for(let i=0;i<8;i++)r[i]=Math.max(r[i],shock);
        break;
      case 'predator':{
        const glare=beat(t,.07,.24,.72,1.49);
        f.tilt[1]-=.21*glare;f.tilt[0]*=1-.85*glare;
        f.gaze[0]*=1-glare;f.gaze[1]*=1-glare;
        f.focus+=glare*(.92-f.focus);
        for(let i=0;i<2;i++)f.lids[i]+=(.47-f.lids[i])*glare;
        f.power+=glare*(1.32-f.power);
        break;
      }
      case 'stretch':
        for(let i=0;i<8;i++){
          const delay=((i+6)%8)*.081;
          r[i]=Math.max(r[i],beat(t,delay,.46+delay*1.3,1.31+delay*.5,1.77+delay*.53));
        }
        f.tilt[1]-=.31*flex;f.tilt[2]+=.19*flex*Math.sin(3.3*t);
        break;
      case 'heartbeat':{
        const hit=pulsePair(t);
        f.offset[1]+=.067*hit;f.power+=.33*hit;
        for(let i=0;i<8;i++)r[i]=Math.max(r[i],.79*pulsePair(t-.043*((10-i)%8)));
        break;
      }
      case 'wings':
        f.offset[1]+=.11*wing;f.tilt[1]-=.24*wing;f.tilt[2]*=1-.9*wing;
        f.tilt[0]*=1-.86*wing;
        for(const i of [1,3,0,4])r[i]=Math.max(r[i],i%2?wing:.64*wing);
        break;
    }
  }
  function wakeLights(now){
    if(!waking)return;
    const t=(now-waking.at)*.001;
    if(waking.style==='predator'){
      setLamp(8,[255,5,21],1,1,beat(t,.03,.16,.68,1.36));return;
    }
    for(let i=0;i<9;i++){
      const k=i*4;
      let amount=0;
      switch(waking.style){
        case 'heartbeat':amount=pulsePair(t-(i===8?0:.043*((10-i)%8)));break;
        case 'overdrive':amount=.63*beat(t,0,.44,.53,.86)+.66*bell(t-.62,.13);break;
        case 'wings':amount=(i===1||i===3?1:.39)*beat(t,.21,.62,1.05,1.87);break;
        default:return;
      }
      if(i<8){tankState[k]+=.16*amount;tankState[k+1]+=amount}
      setLamp(i,waking.style==='wings'?[119,213,255]:[255,147,62],1.3,1,Math.min(1,amount));
    }
  }
  const wakeFx=document.querySelector('#wakeFx'),halo=wakeFx.querySelector('circle');
  const feathers=wakeFx.querySelectorAll('.pinion'),anchor=[0,0];
  let lastFx='';
  function drawWake(now){
    const style=waking?.style;
    const fx=style==='wings'||style==='overdrive'?style:'';
    if(fx!==lastFx){
      wakeFx.setAttribute('data-effect',fx);lastFx=fx;
    }
    if(!fx)return;
    const t=(now-waking.at)*.001;
    if(fx==='overdrive'){
      projectMascotPoint(anchor,0,0,0);
      const u=ramp(t,.5,1.39);
      halo.setAttribute('cx',anchor[0]);halo.setAttribute('cy',anchor[1]);
      halo.setAttribute('r',facePixelsPerUnit*(.66+1.23*u));
      halo.setAttribute('opacity',.8*beat(t,.51,.64,.68,1.34));
      halo.setAttribute('stroke-width',3-2*u);
      return;
    }
    for(let i=0;i<2;i++){
      const side=i?1:-1,d=(.9+travel[i?1:3])*.7071;
      projectMascotPoint(anchor,side*d,d,.1);
      const x=anchor[0],y=anchor[1],size=facePixelsPerUnit;
      const span=Math.max(0,Math.min(size*.89,(side>0?innerWidth-x:x)-6));
      const u=ramp(t,.22,.86),fade=ramp(t,1.05,1.91);
      const group=feathers[i];
      group.setAttribute('transform','translate('+x+' '+y+') scale('+side*span*.01+' '+size*.01+')');
      group.setAttribute('opacity',beat(t,.22,.55,1.15,1.96));
      group.setAttribute('stroke-dashoffset',1-u-fade);
      group.querySelector('.embers').setAttribute('transform','translate('+(fade*9)+' '+(-28*fade)+')');
      group.querySelector('.embers').setAttribute('opacity',beat(t,.63,1.02,1.37,1.91));
    }
  }
  function beginWake(now){
    if(!nap)return;
    if(act?.name==='nightmare')act=null;
    waking={...nap,at:now,style:nextWake()};
    nap=null;

  }
  const napDelay=30000;
  let napsTaken=0;
  function sleepPlan(now,idle){
    napArms.fill(0);
    if(reduce.matches || flight.active || bootAge<3){
      nap=waking=null;return;
    }
    if(waking && (now-waking.at>2150 || act || (held && dragged)))waking=null;
    if(idle<napDelay || held){
      if(nap)beginWake(now);
      return;
    }
    if(!nap && !act && napsTaken<2){
      napsTaken++;
      nap={name:dealNap(),start:now,side:Math.random()<.5?-1:1,alarm:now+3200+Math.random()*2400};
    }
    if(nap?.name==='nightmare' && now>=nap.alarm && !act){
      react('nightmare',now);
      nap.alarm=now+34000+Math.random()*20000;
    }
  }
  function sleepPose(now){
    const n=nap||waking;
    if(!n)return;
    const t=Math.max(0,((waking?waking.at:now)-n.start)/1000);
    const w=waking?Math.max(0,(now-waking.at)/1000):0;
    const fade=1-ramp(w,0,.55),wake=beat(w,0,.24,.31,1.12);
    const enter=ramp(t,0,.88)*fade;
    const {sin,cos,PI}=Math;
    const f=faceState,p=f.tilt,l=f.lids,g=f.gaze,o=f.offset,r=napArms;
    const side=n.side,eye=side>0?1:0;
    const open=(a,power)=>{l[0]=l[1]=a;f.power=power;};
    switch(n.name){
      case 'shutdown':{
        const close=ramp(t,.32,1.74);
        if(!waking)open(1-.88*close,1-.44*close);
        expressionLED[0]=5;
        expressionLED[2]=close*fade;
        for(let i=0;i<8;i++){
          const j=(10-i)%8;
          r[i]=.72*beat(t,0,.32,.4+j*.16,.68+j*.16)*fade+
            .53*beat(w,j*.067,j*.067+.2,j*.067+.32,j*.067+.63);
        }
        p[1]+=.13*enter-.23*wake;
        break;
      }
      case 'nod':{
        const first=beat(t,.08,.73,.79,1.03),second=beat(t,1.19,1.96,2.04,2.31);
        const nod=first+second,catchUp=beat(t,.85,1.05,1.09,1.39)+beat(t,2.11,2.33,2.38,2.71);
        const sink=ramp(t,2.61,3.69);
        p[1]+=fade*(.36*nod-.42*catchUp-.18*doze+.33*sink)-.4*wake;
        o[1]+=fade*(.047*catchUp-.046*nod)+wake*.065;
        if(!waking)open(1-.9*nod-.97*sink,.95-.49*nod-.65*sink);
        break;
      }
      case 'hibernate':
        p[1]+=.12*enter;o[1]-=.038*enter;break;
      case 'nightmare':
        if(act?.name==='nightmare'){
          const j=(now-act.start)/1000;
          for(let i=0;i<8;i++) r[i]=Math.max(r[i],beat(j,.64,.9,1.25,1.84)*Math.max(0,sin(17*j+2.5*i)));
        }
        p[0]+=side*.33*enter*doze+.32*wake*sin(9*w);
        r[2]=Math.max(r[2],wake);break;
      case 'shades':{
        const wear=ramp(t,0,.89)*(1-ramp(w,0,.57));
        shadeAlpha=ramp(wear,0,.33);shadeLift=(1-wear)*.41;
        shadeRoll=side*(1-wear)*.25;shadeHinge=1.25*(1-ramp(wear,.23,.86));
        shadeVisor=ramp(wear,.42,1);
        if(t>.65 && t<1.33 && !waking)shadeGlint=-.77+1.54*ramp(t,.65,1.33);
        p[0]+=(side*.55-p[0])*ramp(t,.81,1.92)*fade;
        p[2]-=.26*side*wake;break;
      }
      case 'float':
        o[1]+=enter*(.116-.075*cos(t*1.62))-.047*wake;
        o[0]+=.061*enter*sin(t*.89);
        p[2]+=.28*enter*sin(t*1.12)+.13*wake*sin(10*w);
        p[0]+=.19*enter*cos(t*.83);break;
      case 'service':
        for(let i=0;i<8;i++){
          const scan=cos(i*PI/4+t*1.7-PI/2);
          r[i]=.81*enter*Math.max(0,scan)**5+.44*wake;
        }
        p[1]-=.14*wake;break;
      case 'mutter':{
        const q=(t+3.6)%7.2;
        const grump=beat(q,4.65,4.99,5.78,6.27)*enter;
        l[eye]+=(.54-l[eye])*grump;f.power+=.64*grump;
        g[0]=side*.73*grump;
        r[side>0?0:4]=grump*(.61+.38*sin(16*q));
        p[2]+=side*(.19*grump+.28*wake);
        p[0]+=.2*sin(12*w)*wake;break;
      }
      case 'battery':{
        const icon=beat(t,0,.25,2.24,2.79)*fade;
        if(icon>0){
          expressionLED[0]=4;expressionLED[1]=icon;expressionLED[2]=t;
          open(.98*icon,icon*(.72+.23*cos(5*t)));
        }else if(!waking)f.power=0;
        if(waking){f.power*=ramp(w,0,.36);r[1]=r[3]=wake*.8;}
        o[1]-=.048*ramp(t,2,2.84)*fade;p[1]-=.26*wake;break;
      }
      case 'guard':{
        const q=(t+5.8)%8,scan=beat(q,6,6.55,7.44,7.95);
        l[eye]+=(.21+.37*scan-l[eye])*enter;
        f.power+=(.68+.26*scan-f.power)*enter;
        g[0]+=side*(.96-1.92*ramp(q,6.31,7.55))*enter*scan;
        p[0]+=side*.31*scan*enter;p[2]-=side*.13*enter;
        if(waking)l[1-eye]*=ramp(w,.07,.42);
        break;
      }
    }
  }
  const sleepTints={hibernate:[.19,.49,1],service:[.12,.91,1],guard:[1,.47,.105],
    battery:[1,.13,.04],shutdown:[1,.36,.08],shades:[.58,.48,1]};
  function sleepLights(now){
    if(!nap)return;
    const {name,start}=nap,t=(now-start)/1000;
    const alarm=act?.name==='nightmare'?beat((now-act.start)/1000,0,.12,.53,1.12):0;
    const blend=ramp(t,0,.48);
    for(let i=0;i<9;i++){
      const k=4*i,j=(10-i)%8,centerEye=i===8;
      let intensity=0,strip=0,tint=sleepTints[name];
      switch(name){
        case 'shutdown':intensity=centerEye ? .7:1-ramp(t,.4+j*.16,.69+j*.16);break;
        case 'nod':tint=sleepTints.guard;intensity=1-.88*ramp(t,2.62,3.6);break;
        case 'hibernate':{
          const q=(t+4-j*.045)%4;
          const pulse=bell(q-.62,.18)+.55*bell(q-1.07,.19);
          intensity=.038+.56*pulse;strip=.58*pulse;break;
        }
        case 'nightmare':if(!alarm)continue;tint=[1,.045,.016];intensity=1;break;
        case 'service':
          strip=Math.max(0,Math.cos(i*Math.PI/4+t*1.7-Math.PI/2))**5;
          intensity=.12+.88*strip;break;
        case 'battery':intensity=(1-ramp(t,1.85,2.82))*(centerEye?1:.28);break;
        case 'mutter':tint=sleepTints.guard;intensity=centerEye ? .8:.15;break;
        case 'guard':intensity=centerEye ? .96:.15;break;
        case 'shades':intensity=centerEye ? .45:.23;break;
        default:continue;
      }
      const mix=name==='nightmare'?alarm:blend;
      for(let c=0;c<3;c++) lamps[k+c]+=(tint[c]*intensity-lamps[k+c])*mix;
      lamps[k+3]+=(strip-lamps[k+3])*mix;
    }
  }

  function planAct(now,idle){
    reactionArms.fill(0);expressionLED.fill(0);palms.fill(0);
    rainbow=false;escapeShift=0;shake=0;
    if(reduce.matches || flight.active){act=null;stareAt=Infinity;return;}
    if(act && now-act.start>=acts[act.name]*1000) act=null;
    if(now<autoEmotesAfter){stareAt=Infinity;return;}
    if(!held && !act && now-stareAt>=5000 && idle<9000){
      stareAt=Infinity;idleDone=true;react('shy',now);
    }
    if(!act && !held && !idleDone && idle>=4600 && idle<5200 && stareAt===Infinity){
      idleDone=true;react(chooseAntic(),now);
    }

  }
  function performAct(now){
    if(!act) return;
    const {name,start,side}=act,t=Math.max(0,(now-start)/1000),duration=acts[name];
    const f=faceState,r=reactionArms,p=f.tilt,o=f.offset,g=f.gaze,l=f.lids;
    const env=beat(t,0,.23,duration-.36,duration),sin=Math.sin,cos=Math.cos;
    const close=x=>{l[0]*=1-x;l[1]*=1-x;};
    const look=(x,y,a=env)=>{g[0]+=(x-g[0])*a;g[1]+=(y-g[1])*a;};
    const icon=(kind,amount=env)=>{expressionLED[0]=kind;expressionLED[1]=amount;expressionLED[2]=t;};
    // Expression 02: narrow both lids and cant the entire eye housing.
    if(name==='happy'){
      expressionLED[2]=-env;
      close(.42*env);
      look(0,0);
      f.charge+=(.63-f.charge)*env;
      f.focus*=1-env;
    }
    switch(name){
      case 'knock': {
        const recoil=beat(t,0,.1,.12,.43);
        p[0]+=.46*sin(14*t)*env*Math.exp(-t*.94);p[1]-=.26*recoil;
        p[2]-=.21*env;close(.61*env);look(0,.35);r[0]=r[4]=env*.72;
        break;
      }
      case 'happy':
        p[2]+=.2*sin(t*5)*env;p[1]-=.17*env;o[1]+=.042*env;
        r[1]=r[3]=env*(.6+.32*sin(11*t));break;
      case 'dizzy':
        icon(2);p[2]+=.46*sin(t*6)*env;p[1]+=.17*cos(t*6)*env;
        o[0]+=.06*env*cos(t*6);o[1]+=.046*env*sin(t*6);
        for(let i=0;i<8;i++) r[i]=env*(.35+.35*cos(i*.785-t*6));break;
      case 'sneeze': {
        const inhale=beat(t,0,1.26,1.34,1.53),burst=beat(t,1.34,1.52,1.58,1.99);
        p[1]+=-.53*inhale+.68*burst;p[2]+=.06*inhale*sin(31*t);
        o[1]+=.092*inhale-.14*burst;close(Math.max(inhale*.72,burst));r.fill(burst);
        shake=burst*sin((t-1.35)*63)*2.3;break;
      }
      case 'shy': {
        p[0]*=1-env;p[1]*=1-env;p[2]+=.11*env*sin(4*t);
        for(let j=0;j<2;j++){
          const sign=j?1:-1,a=beat(t,.1*j,.63+.1*j,2.24+.16*j,2.94+.12*j);
          const peek=j?beat(t,1.24,1.5,1.89,2.18):0;
          const pull=a-.27*peek;
          palms[3*j]=-sign*.43*pull;palms[3*j+1]=-.49*pull;
          palms[3*j+2]=(faceAnchorZ+.105)*a+.25*sin(Math.PI*a);
          l[j]*=1-.92*a+.9*peek;
        }
        break;
      }
      case 'nightmare': {
        const startle=beat(t,0,.14,.21,.68),scan=beat(t,.12,.36,1.89,2.68);
        r.fill(startle);o[1]+=.135*startle;p[1]-=.44*startle;
        p[0]+=.43*scan*sin(5*t);look(sin(5*t),.5,scan);
        l[0]=l[1]=Math.max(l[0],env*1.2);f.power+=env*(1-f.power);break;
      }

      case 'bored':
        close(.39*env);look(-.87,-.6);p[2]-=.24*env;
        r[0]=env*(.5+.5*sin(13*t));r[4]=env-r[0];o[1]-=.02*env*cos(26*t);break;
      case 'copy':
        icon(3);l[1]*=1-beat(t,.18,.32,.57,.77);p[2]+=.29*env;
        o[1]+=.076*beat(t,0,.23,.28,.6);r[1]=env;break;
      case 'equalizer':
        for(let i=0;i<8;i++)r[i]=env*(.5+.5*sin(t*(9+i*.71)+i*2));
        p[2]+=.11*env*sin(8*t);o[1]+=.024*env*sin(16*t);break;
      case 'return':
        look(.24,1);p[1]-=.56*env;p[2]-=.24*env;o[1]+=.08*env;
        r[2]=.72*env;break;
      case 'escape': {
        const run=beat(t,0,1.76,2.03,2.45);
        escapeShift=-Math.min(innerWidth*.32,bloom.clientWidth*.78)*(run-.14*beat(t,2.31,2.48,2.49,2.97));
        p[2]-=run*.53;p[0]-=.42*run;o[1]+=.102*Math.abs(sin(t*8))*run;
        for(let i=0;i<8;i++)r[i]=run*(.5+.5*sin(t*15-i*2));break;
      }
      case 'disco':
        rainbow=true;p[2]+=.29*sin(6*t)*env;o[1]+=.06*env*sin(12*t);
        for(let i=0;i<8;i++)r[i]=env*(.5+.5*cos(8*t-i*Math.PI/4));break;
    }
  }

  function noteInput(now) {
    idleDone=false;
    const wasAsleep=!!nap;
    beginWake(now);
    if (!reduce.matches && wasAsleep) {

      wakeAt = now;
      pointer.time = now;
    }
    lastInput = now;
  }

  function scheduleBlink(at) {
    blinkAt = at+2.8+Math.random()*3.7;
    const choice = Math.random();
    blinkType = choice < .65 ? 0 : choice < .85 ? 1 : 2;
  }

  function chooseFixation(t) {
    const previousX = fixationX;
    const previousY = fixationY;
    const choice = Math.random();
    if (choice < .35) {
      fixationX = 0;
      fixationY = 0;
    } else if (choice < .75) {
      fixationX = -.85+Math.random()*1.7;
      fixationY = -.3+Math.random()*1.05;
    } else {
      const element = plannerElements[Math.floor(Math.random()*plannerElements.length)];
      const rect = element.getBoundingClientRect();
      fixationX = unitX(rect.left+rect.width/2);
      fixationY = unitY(rect.top+rect.height/2);
    }
    if (Math.hypot(fixationX-previousX,fixationY-previousY) > .6 && Math.random() < .4) {
      forcedBlinkAt = t;
    }
    targetX = fixationX;
    targetY = fixationY;
    microX = 0;
    microY = 0;
    nextMicroAt = t+.35+Math.random()*.55;
    nextFixationAt = t+.6+Math.random()*2.6;
  }

  function startExpression(t) {
    // Weighted draw across the full repertoire. LED-icon expressions are
    // rarer than behavioral ones so the machine language stays special.
    const roll = Math.random();
    let type;
    if (roll < .5) type = 1+Math.floor(Math.random()*4);        // squint, skeptic, scan, eye-roll
    else if (roll < .86) type = 5+Math.floor(Math.random()*6);  // behavioral set
    else type = 11+Math.floor(Math.random()*4);                 // LED icons
    expressionType = type;
    expressionAt = t;
    const durations = {1:1.2,2:1.4,3:.7,4:1.5,5:.85,6:1.1,7:1.6,8:.9,9:1.3,10:.8,11:1.4,12:1.9,13:1.7,14:1.5};
    expressionEnd = t+(durations[type]||1.2);
    expressionSide = Math.random() < .5 ? -1 : 1;
    nextExpressionAt = t+6+Math.random()*6;
  }

  // Expression 4 layers an exasperated eye-roll onto the base pose.
  window.kenExpress = type => {
    const tNow = elapsed;
    expressionType = type;
    expressionAt = tNow;
    expressionEnd = tNow+({4:1.5,5:.85,6:1.1,7:1.6,8:.9,9:1.3,10:.8,11:1.4,12:1.9,13:1.7,14:1.5}[type]||1.2);
    expressionSide = 1;
    nextExpressionAt = expressionEnd+6;
  };

  function performEyeExpression(t) {
    if (expressionType < 4 || !expressionType) return;
    const u = Math.max(0,Math.min(1,(t-expressionAt)/(expressionEnd-expressionAt)));
    const env = beat(t,expressionAt,expressionAt+.22,expressionEnd-.24,expressionEnd);
    if (!env) return;
    if (expressionType === 4) {
      const spin = u*Math.PI*4*(expressionSide < 0 ? -1 : 1);
      faceState.gaze[0] += Math.sin(spin)*.52*env;
      faceState.gaze[1] += (.32+Math.cos(spin)*.3)*env;
    }
    if (expressionType === 5) {
      // Double-take: dart away, whip back past center, settle.
      const dart = beat(u,0,.22,.34,.58)*expressionSide;
      const back = beat(u,.3,.52,.6,1)*expressionSide;
      faceState.gaze[0] += (dart*.85-back*1.15)*env;
    }
    if (expressionType === 6) {
      // Nervous tremble: rapid micro-darting in place.
      faceState.gaze[0] += Math.sin(u*43)*.09*env*Math.sin(u*7.3);
      faceState.gaze[1] += Math.sin(u*37+1.3)*.05*env;
    }
    if (expressionType === 7) {
      // Unimpressed: slow sideways look, lids heavy.
      faceState.gaze[0] += expressionSide*ramp(u,.15,.75)*.72*env;
      faceState.gaze[1] += ramp(u,.2,.6)*.18*env;
    }
    if (expressionType === 8) {
      // Wake flutter: rapid reboot blinking — handled through the lids below.
    }
    if (expressionType === 9) {
      // Focus lock: converge dead-center and hold.
      faceState.gaze[0] += (0-faceState.gaze[0])*.85*env;
      faceState.gaze[1] += (.04-faceState.gaze[1])*.85*env;
    }
    if (expressionType === 10) {
      // Side-eye dart: sharp glance, hold, hold, release.
      faceState.gaze[0] += expressionSide*ramp(u,.06,.24)*.95*env;
    }
    if (expressionType >= 11) {
      // LED icon expressions: kinds 6-9, envelope in .y, running time in .z.
      expressionLED[0] = expressionType-1;
      expressionLED[1] = env;
      expressionLED[2] = t-expressionAt;
    }
  }

  function animateFace(now, t, dt) {
    const still = reduce.matches;
    updateShades(now,still);
    shadeLift += seatSpring.lift;
    shadeRoll += seatSpring.roll;
    const idle = still ? 0 : Math.max(0,now-lastInput);
    planAct(now,idle);
    sleepPlan(now,idle);
    const asleep = !!nap && act?.name!=='nightmare';
    doze += ((asleep ? 1 : 0)-doze)*(still ? 1 : 1-Math.exp(-dt/(asleep ? 460 : 130)));
    const sleepBlend = doze;
    const shadeTarget=nap?.name==='hibernate' ? .48 : nap?.name==='battery' ? .63 : 1;
    sleepShade+=(shadeTarget-sleepShade)*(still?1:1-Math.exp(-dt/320));
    const quietFor=nap?(now-nap.start)/1000:0;
    const settleDelay=nap?.name==='nod'?3.35:nap?.name==='battery'?2.72:.58;
    dreamTrail(now,asleep && quietFor>settleDelay);
    if (asleep) {
      shadeHudY = 0;
      shadeGlint = 9;
    }
    if (!still && !asleep) {
      if (hoverTarget || focusTarget) pointer.time = now;
      if (touchGlanceUntil <= now && touchGlanceUntil !== -Infinity) {
        touchGlanceUntil = -Infinity;
        pointer.time = now-2300;
      }
      if (t >= nextFixationAt) chooseFixation(t);
      if (t >= nextMicroAt) {
        microX = (Math.random()*2-1)*.035;
        microY = (Math.random()*2-1)*.025;
        nextMicroAt = t+.35+Math.random()*.55;
      }
      if (now >= autoEmotesAfter && t >= nextExpressionAt && idle >= 2000 && !expressionType) startExpression(t);
    }
    if (blinkAt === 0) scheduleBlink(0);
    if (!still && t >= blinkAt+(blinkType === 1 ? .475 : blinkType === 2 ? .473 : .39)) {
      const previousBlink = blinkAt;
      scheduleBlink(previousBlink);
    }
    if (expressionType && t >= expressionEnd) expressionType = 0;

    const tap = still ? Infinity : (now-lastTap)/1000;
    const follow = still ? 0 : 1-ramp(now-pointer.time,1400,2300);
    const ease = still ? 1 : 1-Math.exp(-dt/120);
    pose.press += (Number(held && !still)-pose.press)*ease;
    const swivel = still ? 1 : 1-Math.exp(-dt/(held ? 48 : 215));
    pose.yaw += (dragYaw-pose.yaw)*swivel;
    pose.pitch += (dragPitch-pose.pitch)*swivel;

    // Eyes acquire the target before the shell turns to follow.
    const eyes = still ? 1 : 1-Math.exp(-dt/(57+45*follow*(1-pose.press)));
    const head = still ? 1 : 1-Math.exp(-dt/232);
    const camera = window.openingPreview?.camera;
    const plannerX = targetX+microX;
    const plannerY = targetY+microY;
    const scrollOffset = scrollKick*Math.exp(-Math.max(0,now-scrollAt)/250);
    let x = still ? 0 : camera?.x ?? (plannerX*(1-follow) + pointer.x*follow);
    let y = still ? 0 : camera?.y ?? ((plannerY+scrollOffset)*(1-follow) + pointer.y*follow);
    if (flight.active && !still && !camera) {
      const track = flight.phase === flightEject ? 1 : 1-ramp(flight.elapsed,.62*flight.duration,flight.duration);
      x += (unitX(flight.position[0])-x)*track;
      y += (unitY(flight.position[1])-y)*track;
    }
    if (!camera) {
      x += (0-x)*sleepBlend;
      y += (-.25-y)*sleepBlend;
    }
    pose.eyeX += (x-pose.eyeX)*eyes;
    pose.eyeY += (y-pose.eyeY)*eyes;
    pose.x += (pose.eyeX-pose.x)*head;
    pose.y += (pose.eyeY-pose.y)*head;
    const turnSpeed = dt > 0 ? Math.abs(pose.x-lastPoseX)/(dt/1000) : 0;
    lastPoseX = pose.x;
    const shadeAge = shadesAt === -Infinity ? 0 :
      Math.max(0,(now-shadesAt)/1000)+shadeAgeOffset;
    if (shadesOn && shadeAge >= 1.6 && !still && !asleep &&
      turnSpeed > 1.2 && t-lastFastGlintAt >= 1.5) lastFastGlintAt = t;
    if (shadesOn && shadeAge >= 1.4 && !asleep && t-lastFastGlintAt < .42) {
      shadeGlint = -.77+1.54*ramp(t,lastFastGlintAt,lastFastGlintAt+.42);
    }
    const hudEligible = shadesOn && shadeAge >= 1.6 && !still && !asleep && idle >= 2000;
    if (hudEligible) {
      if (!hudIdle) {
        hudIdle = true;
        nextHudPingAt = t+Math.max(0,8-idle/1000);
      } else if (t >= nextHudPingAt) {
        hudPingAt = t;
        nextHudPingAt = t+8+Math.random()*6;
      }
    } else if (hudIdle || !shadesOn || asleep) {
      hudIdle = false;
      nextHudPingAt = -Infinity;
      hudPingAt = -Infinity;
    }
    if (hudEligible && hudPingAt !== -Infinity && t-hudPingAt < .4) {
      shadeHudX = 1;
      shadeHudY = beat(t,hudPingAt,hudPingAt+.05,hudPingAt+.18,hudPingAt+.4);
    }

    const pulse = beat(tap,.065,.19,.24,.74);
    const narrow = Math.max(pose.press,beat(tap,0,.055,.08,.2));
    const flick = still || flickAt === -Infinity ? 0 : beat((now-flickAt)/1000,0,.04,.35,.4);
    const reaction = !still && (hoverTarget || focusTarget || touchGlanceUntil > now) ? 1 : 0;
    const expressionProgress = !still && !asleep && expressionType ?
      beat(t,expressionAt,expressionAt+.16,expressionEnd-.18,expressionEnd) : 0;
    const squint = expressionType === 1 ? expressionProgress : 0;
    const skeptic = expressionType === 2 ? expressionProgress : 0;
    const scanProgress = expressionType === 3 ? ramp(t,expressionAt,expressionEnd) : 0;
    let opening = 1+.23*pulse-.58*narrow+.12*reaction+.25*flick;
    let leftOpening = opening;
    let rightOpening = opening;
    if (squint) {
      leftOpening += (.55-leftOpening)*squint;
      rightOpening += (.55-rightOpening)*squint;
    }
    if (skeptic) {
      if (expressionSide < 0) {
        leftOpening += (.5-leftOpening)*skeptic;
        rightOpening += (1.05-rightOpening)*skeptic;
      } else {
        leftOpening += (1.05-leftOpening)*skeptic;
        rightOpening += (.5-rightOpening)*skeptic;
      }
    }
    if (expressionType === 3) {
      leftOpening += (1.1-leftOpening)*expressionProgress;
      rightOpening += (1.1-rightOpening)*expressionProgress;
    }
    if (expressionType === 7) {
      // Unimpressed: heavy lids with the trailing eye lagging the lead.
      leftOpening += (.48-leftOpening)*expressionProgress;
      rightOpening += ((expressionSide<0?.68:.42)-rightOpening)*expressionProgress;
    }
    if (expressionType === 8) {
      // Wake flutter: rapid lid stutter like a rebooting panel.
      const flut = Math.max(0,Math.sin((t-expressionAt)*37))*expressionProgress;
      leftOpening *= 1-.72*flut;
      rightOpening *= 1-.72*flut;
    }
    if (expressionType === 9) {
      // Focus lock: eyes widen slightly then hold.
      leftOpening += (1.14-leftOpening)*expressionProgress*.6;
      rightOpening += (1.14-rightOpening)*expressionProgress*.6;
    }
    leftOpening += (.035-leftOpening)*sleepBlend;
    rightOpening += (.035-rightOpening)*sleepBlend;
    pose.openingLeft += (leftOpening-pose.openingLeft)*eyes;
    pose.openingRight += (rightOpening-pose.openingRight)*eyes;
    const firstScale = blinkType === 2 ? 2.2 : blinkType === 0 ? 1.8 : 1;
    let blink = beat(t,blinkAt,blinkAt+.063*firstScale,blinkAt+.083*firstScale,blinkAt+.19*firstScale);
    let rightBlink = beat(t,blinkAt+.017*firstScale,blinkAt+.08*firstScale,blinkAt+.1*firstScale,blinkAt+.215*firstScale);
    if (blinkType === 1) {
      blink = Math.max(blink,beat(t,blinkAt+.26,blinkAt+.323,blinkAt+.343,blinkAt+.45));
      rightBlink = Math.max(rightBlink,beat(t,blinkAt+.277,blinkAt+.34,blinkAt+.36,blinkAt+.475));
    }
    if (forcedBlinkAt !== -Infinity && t-forcedBlinkAt < .215) {
      blink = Math.max(blink,beat(t,forcedBlinkAt,forcedBlinkAt+.063,forcedBlinkAt+.083,forcedBlinkAt+.19));
      rightBlink = Math.max(rightBlink,beat(t,forcedBlinkAt+.017,forcedBlinkAt+.08,forcedBlinkAt+.1,forcedBlinkAt+.215));
    } else if (forcedBlinkAt !== -Infinity) {
      forcedBlinkAt = -Infinity;
    }
    if (still) {
      leftOpening = 1;
      rightOpening = 1;
      pose.openingLeft = 1;
      pose.openingRight = 1;
      blink = 0;
      rightBlink = 0;
    }
    const shadeEyes = 1-.28*shadeNarrow;
    const leftLid = pose.openingLeft*(1-blink)*shadeEyes;
    const rightLid = pose.openingRight*(1-rightBlink)*shadeEyes;
    faceState.lids[0] = leftLid;
    faceState.lids[1] = rightLid;
    faceState.gaze[0] = pose.eyeX;
    faceState.gaze[1] = pose.eyeY;
    performEyeExpression(t);
    faceState.charge = pulse+.48*pose.press+.2*reaction+
      .25*(expressionType === 3 ? expressionProgress : 0);
    faceState.focus = squint;
    faceState.scan = !still && !asleep && expressionType === 3 ? -1.3+2.6*scanProgress : 9;
    const awakePower = still ? 1 : .96+.04*Math.sin(t*1.6);
    const sleepPower = .35+.1*Math.sin(t*1.6);
    let power = awakePower+(sleepPower-awakePower)*sleepBlend;
    if (!still && wakeAt !== -Infinity && now-wakeAt < 240) {
      const wakeAge = (now-wakeAt)/1000;
      const flicker = 1-.8*beat(wakeAge,0,.07,.07,.16);
      const wakeBlend = 1-ramp(wakeAge,.16,.24);
      power += (flicker-power)*wakeBlend;
    }
    const breathing = still ? 0 : Math.sin(t*1.64)*(1-sleepBlend);
    const mood = .11*reaction+.15*flick-.18*squint-.09*skeptic+.08*expressionProgress;
    faceState.power = power*(1+.034*breathing+mood*(1-sleepBlend));

    if (eyeSpill) {
      const lidOpen = Math.max(0,Math.min(faceState.lids[0],faceState.lids[1]));
      const spillTarget = hero || reduce.matches ? 0 :
        Math.max(0,faceState.power-.25)*lidOpen*.62*(1-.55*sleepBlend);
      spillGlow += (spillTarget-spillGlow)*(still?1:1-Math.exp(-dt/140));
      eyeSpill.style.opacity = spillGlow.toFixed(3);
      eyeSpill.classList.toggle('sleeping',doze>.4);
    }

    const settle = beat(tap,.33,.52,.55,.89);
    const roll = .15+.038*Math.sin(t*.98)+.13*pose.x+.14*pulse-.035*settle+
      -.22*pose.yaw+.06*skeptic;
    // Turn through depth first, with a small roll following the drag.
    const entrance = still || held ? 0 : 1-ramp(t,.28,1.32);
    const look = -.26+.4*pose.x+.09*Math.sin(t*1.35)-.78*entrance;
    const nod = .24+.31*pose.y+.055*Math.sin(t*1.15);
    faceState.tilt[0] = Math.max(-1.18,Math.min(1.18,look+pose.yaw+headSpring.tiltX));
    faceState.tilt[1] = Math.max(-.63,Math.min(.84,nod+pose.pitch+headSpring.tiltY));
    const attention = follow*(1-sleepBlend)*(1-pose.press);
    faceState.tilt[2] = roll+headSpring.tiltZ+.09*attention*(pose.eyeX-pose.x)+.018*breathing;
    faceState.tilt[1] += .015*breathing;
    faceState.offset[0] = -.024*pulse;
    // Leave room for the extended tips above the usual silhouette.
    faceState.offset[1] = -.0864+.017*Math.sin(t*1.7)+.058*pulse-.014*settle-
      .024*pose.press-.02*shadeDip+headSpring.offset;
    if (sleepBlend) {
      const breath = Math.sin(t*1.6);
      faceState.tilt[1] += sleepBlend*(.22+.035*breath);
      faceState.tilt[2] -= sleepBlend*.18;
      faceState.offset[1] += sleepBlend*(.018*breath-.024);
    }
    startupPose();
    performAct(now);
    sleepPose(now);
    wakePose(now);
    const apertureTarget = still ? 0 : Math.max(reaction*.86,pose.press*.72,squint*.58,faceState.focus*.82);
    faceState.fx[0] += (apertureTarget-faceState.fx[0])*(still ? 1 : 1-Math.exp(-dt/95));
    let heartbeat = 0;
    if (!still && wakeAt !== -Infinity) heartbeat = Math.max(heartbeat,pulsePair((now-wakeAt)/1000));
    if (!still && waking?.style === 'heartbeat') heartbeat = Math.max(heartbeat,pulsePair((now-waking.at)/1000));
    faceState.fx[1] = heartbeat;
    const rippleTarget = still || !liquid ? 0 : Math.max(0,Math.min(1,(wetUntil-now)/720+(held ? .45 : 0)));
    faceState.fx[2] += (rippleTarget-faceState.fx[2])*(still ? 1 : 1-Math.exp(-dt/70));
    faceState.fx[3] = vfx[0];
    if(shake || mainPage.style.translate) mainPage.style.translate=shake ? shake+'px '+(-shake*.48)+'px' : '';
    if(escapeShift || previousShift) bloom.style.translate=escapeShift ? escapeShift+'px 0' : '';
    previousShift=escapeShift;
    faceState.hud[0] = shadeHudX;
    faceState.hud[1] = shadeHudY;
    gesturePose(now,dt);
    // Adaptive beam states: scanning and focus-lock tighten into a bright
    // spot, glances brighten slightly, boot strobes while the panel warms
    // up, and deep sleep slides the pigment toward amber parking light.
    glassK += ((modes[modeIndex].name==='Glass'?1:0)-glassK)*(still?1:1-Math.exp(-dt/420));
    beamBoost = 1;
    if (expressionType === 3 || expressionType === 9) beamBoost = 1.45;
    else if (expressionType === 5 || expressionType === 10) beamBoost = 1.18;
    if (bootAge < 3.4) beamBoost *= .72+.55*Math.abs(Math.sin(bootAge*23.))*ramp(bootAge,3.1,3.4);
    beamBoost *= 1-.55*doze;
    amberMix = doze*.55;
    pigmentShifted[0] = center[0]*(1-amberMix)+1.*amberMix;
    pigmentShifted[1] = center[1]*(1-amberMix)+.58*amberMix;
    pigmentShifted[2] = center[2]*(1-amberMix)+.16*amberMix;
    updateRotation();
    drawWake(now);
  }

  // Build the surface once. Each ray from the center crosses the skin
  // exactly once, even in the creases where two petals meet.
  function blend(a, b, width) {
    const overlap = Math.max(width - Math.abs(a - b), 0);
    return Math.min(a, b) - overlap * overlap / (4 * width);
  }

  function distance(x, y, z) {
    const radial = Math.hypot(x, y);
    const angle = Math.abs(Math.atan2(y, x) / (Math.PI / 4));
    const local = Math.abs(angle - Math.round(angle)) * Math.PI / 4;
    function petal(theta) {
      const u = radial * Math.cos(theta);
      const v = radial * Math.sin(theta);
      const xEdge = Math.abs(u-.592)-.274;
      const yEdge = Math.abs(v)-.092;
      const zEdge = Math.abs(z)-.065;
      const outside = Math.hypot(Math.max(xEdge,0),Math.max(yEdge,0),Math.max(zEdge,0));
      return outside + Math.min(0,Math.max(xEdge,yEdge,zEdge)) - .124;
    }
    const center = Math.hypot(radial, z * 1.68) - .628;
    const petals = blend(petal(local), petal(Math.PI / 4 - local), .058);
    const seat = radial*Math.cos(local)-.685;
    return -blend(-blend(petals, center, .15),-seat,.042);
  }

  function frontSurfaceZ(x, y) {
    let low = 0, high = 1;
    for (let i = 0; i < 20; i++) {
      const mid = (low+high)/2;
      if (distance(x,y,mid) > 0) high = mid;
      else low = mid;
    }
    return low;
  }

  const opticalDepth = frontSurfaceZ(.173,.112);
  const faceAnchorZ = frontSurfaceZ(0,.13)+.042+.012;
  // Sample just half a petal, above the equator. Reflection across both
  // planes and eight rotations supply the rest, including the smooth normals.
  function patchVertex(lat, theta) {
    const dx = Math.cos(lat) * Math.cos(theta);
    const dy = Math.cos(lat) * Math.sin(theta);
    const dz = Math.sin(lat) * .43;
    let low = 0, high = 1.4;
    for (let k = 0; k < 20; k++) {
      const t = (low + high) / 2;
      if (distance(dx*t, dy*t, dz*t) > 0) high = t;
      else low = t;
    }
    const x = dx * low, y = dy * low, z = dz * low;
    const step = .0005;
    return {
      x, y, z,
      nx: distance(x+step,y,z) - distance(x-step,y,z),
      ny: distance(x,y+step,z) - distance(x,y-step,z),
      nz: distance(x,y,z+step) - distance(x,y,z-step)
    };
  }

  // Attach droplets to sampled points on the real shell, including its moving caps.
  let alloy=null,spray=null,sprite=null,cloud=[],quality=1,wasVisible=false;
  function sampleAlloy(vertices,parts){
    if(cloud.length)return;
    const count=vertices.length/6;
    for(let j=0;j<12000 && cloud.length<2400;j++){
      const id=Math.floor(((j*.61803398875)%1)*count),k=id*6;
      const x=vertices[k],y=vertices[k+1],z=vertices[k+2];
      if(z<-.02 || vertices[k+5]<-.18 || Math.hypot(x,y-.11)<.32)continue;
      const seed=(j*.754877666)%1,theta=Math.atan2(y,x);
      cloud.push({x,y,z,n:vertices[k+3],part:parts[id],seed,theta,
        radius:Math.hypot(x,y),mass:((j*.56984029)%1)**4});
    }
  }
  function initAlloy(){
    alloy=document.createElement('canvas');
    alloy.id='alloy';alloy.setAttribute('aria-hidden','true');
    spray=alloy.getContext('2d');
    if(!spray?.drawImage){spray=null;return}
    sprite=document.createElement('canvas');sprite.width=sprite.height=40;
    const pen=sprite.getContext('2d'),g=pen.createRadialGradient(13,9,1,20,20,19);
    for(const [stop,color] of [[0,'#fff'],[.16,'#d3eeff'],[.37,'#64778d'],[.54,'#11151c'],[.79,'#262a30'],[.94,'#b1c7dc'],[1,'#11141b00']])g.addColorStop(stop,color);
    pen.fillStyle=g;pen.beginPath();pen.arc(20,20,19,0,Math.PI*2);pen.fill();
    bloom.append(alloy);
  }
  function hideAlloy(){
    if(!wasVisible)return;
    alloy.style.display='none';wasVisible=false;
  }
  let lastIntroAlloyFrame=-Infinity;
  function renderAlloy(now,dt){
    const intro=!!hero,impact=(now-Math.max(lastTap,impactTime))*.001;
    const burst=impact>=0 && impact<1.03;
    if(reduce.matches||nap||(!intro&&!burst)||intro&&(bootAge<.36||bootAge>1.89)){
      hideAlloy();return;
    }
    if(intro && now-lastIntroAlloyFrame<30)return;
    if(intro)lastIntroAlloyFrame=now;
    if(!alloy)initAlloy();
    if(!spray)return;
    if(!wasVisible){
      alloy.width=alloy.height=Math.min(intro?640:920,Math.max(320,Math.round(bloom.clientWidth*Math.min(2,devicePixelRatio+ .4))));
      alloy.style.display='block';wasVisible=true;
    }
    const size=alloy.width,half=size*.5,r=rotation;
    alloy.style.transform=intro?homeTransform(bootAge,1-ramp(bootAge,.31,1.93)):'';
    spray.clearRect(0,0,size,size);
    if(dt>pacing.interval*1.4)quality=Math.max(.24,quality-.08);
    else if(dt<pacing.interval*1.14)quality=Math.min(1,quality+.012);
    const limit=Math.floor((intro?Math.min(120,cloud.length):burst?176:65)*quality*[1,.75,.5,.32][pacing.tier]);
    const tint=intro?openings[openingID][2]:null;
    spray.fillStyle=tint?'rgb('+tint.join(',')+')':lampColor(8);
    for(let i=0;i<limit;i++){
      const m=cloud[i],s=m.seed;
      let x=m.x,y=m.y,z=m.z,opacity,diameter;
      if(intro){
        const gap=openingGap(x,y,m.n);
        if(gap<-.15||gap>1.43)continue;
        const a=ramp(gap,-.11,.81+.56*s),rad=m.radius+a*(.28+s*.87);
        const theta=m.theta+a*(.42+.9*m.mass)*(openingID%2?-1:1);
        x=rad*Math.cos(theta);y=rad*Math.sin(theta);
        z+=a*(s*1.55-.74);
        if(m.part%3===1){
          const sector=(m.part-1)/3;
          x+=travel[sector]*axes[sector][0];y+=travel[sector]*axes[sector][1];
        }
        opacity=beat(gap,-.15,.035,.56,1.43)*ramp(bootAge,.36,.7)*(1-ramp(bootAge,1.58,1.89));
        diameter=(.0037+.016*m.mass)*(1-.59*a);
      }else{
        const t=burst?impact:(elapsed*.57+s)%1;
        const theta=m.theta+.15*t;
        const dist=.76+t*(.91+.5*s)-.38*t*t;
        x=Math.cos(theta)*dist;y=Math.sin(theta)*dist+.38*t-.32*t*t;
        z+=.72*t*(s-.5);opacity=beat(t,0,.09,.35,1)*(.36+.62*m.mass);
        diameter=.003+.006*m.mass;
      }
      const depth=r[2]*x+r[5]*y+r[8]*z;
      const scale=half*modelScale/(1-depth/cameraDistance);
      const px=half*(1+faceState.offset[0])+scale*(r[0]*x+r[3]*y+r[6]*z);
      const py=half*(1-faceState.offset[1])-scale*(r[1]*x+r[4]*y+r[7]*z);
      if(px<0||py<0||px>size||py>size)continue;
      const d=Math.max(1,diameter*scale*2);
      const border=Math.min(px,py,size-px,size-py)/size;
      spray.globalAlpha=opacity*(depth<0?.35:1)*ramp(border,0,.07);
      if(intro && i%4!==0)spray.drawImage(sprite,px-d/2,py-d/2,d,d);
      else spray.fillRect(px,py,d*.52,d*.52);
    }
  }
  function mesh(compact=false) {
    const petals = 8;
    const segments = compact?26:40;
    const slices = petals * segments;
    const rings = compact?42:64;
    const vertices = new Float32Array((rings+1) * slices * 6);
    const indices = new Uint16Array(rings * slices * 6);
    const patch = [];
    for (let row = 0; row <= rings/2; row++) {
      // Concentrate samples near the curved shoulder of the glass seat.
      const latitude = row*Math.PI/rings;
      const angle = latitude+.093*Math.sin(4*latitude);
      patch.push(Array.from({length: segments/2 + 1}, (_, i) =>
        patchVertex(angle, i * 2 * Math.PI / slices)));
    }

    for (let i = 0; i < slices; i++) {
      const petal = Math.round(i / segments);
      const angle = petal * 2 * Math.PI / petals;
      const c = Math.cos(angle), s = Math.sin(angle);
      const column = i - petal * segments;
      const side = column < 0 ? -1 : 1;
      for (let j = 0; j <= rings; j++) {
        const hemisphere = j < rings/2 ? -1 : 1;
        const v = patch[Math.abs(j - rings/2)][Math.abs(column)];
        const a = j * slices + i;
        const offset = a * 6;
        vertices[offset] = c*v.x - s*v.y*side;
        vertices[offset+1] = s*v.x + c*v.y*side;
        vertices[offset+2] = v.z * hemisphere;
        vertices[offset+3] = c*v.nx - s*v.ny*side;
        vertices[offset+4] = s*v.nx + c*v.ny*side;
        vertices[offset+5] = v.nz * hemisphere;
        if (j === rings) continue;
        const b = j * slices + (i+1) % slices;
        indices.set([a, b, a+slices, b, b+slices, a+slices], offset);
      }
    }
    return addActuators(vertices,indices,compact);
  }

  function addActuators(body,triangles,compact) {
    const vertices = Array.from(body);
    const indices = Array.from(triangles);
    const parts = new Array(body.length/6).fill(0);
    for (const [sector,[c,s]] of axes.entries()) {
      function vertex(part,x,y,z,nx,ny,nz) {
        vertices.push(c*x-s*y,s*x+c*y,z,c*nx-s*ny,s*nx+c*ny,nz);
        parts.push(1+sector*3+part);
      }
      function bridge(start,count) {
        for (let i=0; i<count; i++) {
          const a = start+i, b = start+(i+1)%count;
          indices.push(a,b,a+count,b,b+count,a+count);
        }
      }
      // Quarter circles separated by the straight flats of the armor.
      const corners = compact?4:8;
      const count = (corners+1)*4;
      let first = parts.length;
      function section(x,r,angle,part=0) {
        const start = parts.length;
        for (let q=0; q<4; q++) {
          for (let j=0; j<=corners; j++) {
            const theta = (q+j/corners)*Math.PI/2;
            const y = Math.cos(theta), z = Math.sin(theta);
            vertex(part,x,(q===0 || q===3 ? .092 : -.092)+r*y,
              (q<2 ? .065 : -.065)+r*z,Math.sin(angle),Math.cos(angle)*y,Math.cos(angle)*z);
          }
        }
        if (start>first) bridge(start-count,count);
      }
      for (let i=0; i<=4; i++) {
        const a = (i-4)*Math.PI/8;
        section(.703+.014*Math.sin(a),.110+.014*Math.cos(a),a);
      }
      for (let i=0; i<=10; i++) {
        const a = i*Math.PI/20;
        section(.866+.124*Math.sin(a),.124*Math.cos(a),a);
      }
      const end = parts.length-count;
      for (let i=1; i<count-1; i++) {
        indices.push(first,first+i+1,first+i,end,end+i,end+i+1);
      }
      // Glass coolant chamber between the arm socket and the moving chrome cap.
      first = parts.length;
      section(.65,.077,0,1);
      section(.888,.077,0,1);
      // Chamfered sliding collar on the independent sleeve spring.
      first=parts.length;
      section(.663,.079,-1.16,2);
      section(.669,.092,-.42,2);
      section(.695,.092,.42,2);
      section(.701,.079,1.16,2);
    }
    sampleAlloy(vertices,parts);
    return {vertices:new Float32Array(vertices),indices:new Uint16Array(indices),
      parts:new Uint8Array(parts)};
  }

  function shadesMesh() {
    const columns = 64;
    const rows = 18;
    const vertices = new Float32Array((columns+1)*(rows+1)*6);
    const indices = new Uint16Array(columns*rows*6);
    // Continuous curvature keeps strip lights smooth across the bridge.
    for (let row = 0; row <= rows; row++) {
      const y = -.075+.42*row/rows;
      for (let column = 0; column <= columns; column++) {
        const x = -.56+1.12*column/columns;
        const z = faceAnchorZ-.52*x*x-.49*x**4-.24*(y-.13)**2;
        const nx = 1.04*x+1.96*x**3;
        const ny = .48*(y-.13);
        const length = Math.hypot(nx,ny,1);
        const vertex = (row*(columns+1)+column)*6;
        vertices[vertex] = x;
        vertices[vertex+1] = y;
        vertices[vertex+2] = z;
        vertices[vertex+3] = nx/length;
        vertices[vertex+4] = ny/length;
        vertices[vertex+5] = 1/length;
        if (row === rows || column === columns) continue;
        const a = row*(columns+1)+column;
        const b = a+1;
        const c = a+columns+1;
        const index = (row*columns+column)*6;
        indices.set([a,b,c,b,c+1,c],index);
      }
    }
    return {vertices,indices};
  }

  function multiplyQuaternion(out, a, b) {
    const ax = a[0], ay = a[1], az = a[2], aw = a[3];
    const bx = b[0], by = b[1], bz = b[2], bw = b[3];
    out[0] = aw*bx+ax*bw+ay*bz-az*by;
    out[1] = aw*by-ax*bz+ay*bw+az*bx;
    out[2] = aw*bz+ax*by-ay*bx+az*bw;
    out[3] = aw*bw-ax*bx-ay*by-az*bz;
    const length = Math.hypot(out[0],out[1],out[2],out[3]) || 1;
    out[0] /= length;
    out[1] /= length;
    out[2] /= length;
    out[3] /= length;
  }

  function setFaceQuaternion() {
    const tilt = faceState.tilt;
    quaternionX[0] = Math.sin(-tilt[1]/2);
    quaternionX[1] = 0;
    quaternionX[2] = 0;
    quaternionX[3] = Math.cos(-tilt[1]/2);
    quaternionY[0] = 0;
    quaternionY[1] = Math.sin(tilt[0]/2);
    quaternionY[2] = 0;
    quaternionY[3] = Math.cos(tilt[0]/2);
    quaternionZ[0] = 0;
    quaternionZ[1] = 0;
    quaternionZ[2] = Math.sin(tilt[2]/2);
    quaternionZ[3] = Math.cos(tilt[2]/2);
    multiplyQuaternion(quaternionTemp,quaternionX,quaternionY);
    multiplyQuaternion(faceQuaternion,quaternionZ,quaternionTemp);
  }

  // Use the same camera for the 3D mesh, visor and its flight destination.
  const rotation = new Float32Array(9);
  let cameraDistance = 3.6;
  let modelScale = .83;
  function updateRotation() {
    const [yaw,pitch,roll] = faceState.tilt;
    const a = Math.cos(yaw), b = Math.sin(yaw);
    const c = Math.cos(pitch), d = Math.sin(pitch);
    const e = Math.cos(roll), f = Math.sin(roll);
    rotation[0] = e*a+f*d*b;
    rotation[1] = f*a-e*d*b;
    rotation[2] = -c*b;
    rotation[3] = -f*c;
    rotation[4] = e*c;
    rotation[5] = -d;
    rotation[6] = e*b-f*d*a;
    rotation[7] = f*b+e*d*a;
    rotation[8] = c*a;
    // Finite-difference rotation velocity feeds the joint hinge lag.
    rotationVelocityX += ((pitch-prevTiltX)*60-rotationVelocityX)*.3;
    rotationVelocityY += ((yaw-prevTiltY)*60-rotationVelocityY)*.3;
    prevTiltX = pitch;
    prevTiltY = yaw;
    // Spine chain: the neck counter-rotates against torso angular velocity,
    // lagging sharp motion then swinging through the settle. Small-angle
    // rotation matrix composed yaw-then-pitch.
    const targetP = clampFluid(-rotationVelocityX*.55,-.3);
    const targetY = clampFluid(-rotationVelocityY*.55,-.3);
    neckState.vp += ((targetP-neckState.pitch)*140-neckState.vp*9)/60;
    neckState.vy += ((targetY-neckState.yaw)*140-neckState.vy*9)/60;
    neckState.pitch += neckState.vp/60;
    neckState.yaw += neckState.vy/60;
    const ny = neckState.yaw, np = neckState.pitch;
    const cy = Math.cos(ny), sy = Math.sin(ny), cp = Math.cos(np), sp = Math.sin(np);
    neckMatrix[0] = cy; neckMatrix[1] = 0; neckMatrix[2] = -sy;
    neckMatrix[3] = sy*sp; neckMatrix[4] = cp; neckMatrix[5] = cy*sp;
    neckMatrix[6] = sy*cp; neckMatrix[7] = -sp; neckMatrix[8] = cy*cp;
  }
  let prevTiltX = 0, prevTiltY = 0;

  function projectMascotPoint(out,x,y,z,rect=(canvas.hidden?softwareCanvas:canvas).getBoundingClientRect(),side=bloom.getBoundingClientRect().width) {
    const r = rotation;
    const depth = r[2]*x+r[5]*y+r[8]*z;
    facePixelsPerUnit = side*.5*modelScale/(1-depth/cameraDistance);
    out[0] = rect.left+(1+faceState.offset[0])*side*.5+(r[0]*x+r[3]*y+r[6]*z)*facePixelsPerUnit;
    out[1] = rect.top+(1-faceState.offset[1])*side*.5-(r[1]*x+r[4]*y+r[7]*z)*facePixelsPerUnit;
  }

  function projectFaceAnchor(out) {
    projectMascotPoint(out,0,.13,faceAnchorZ);
    focalLength = 10000;
    setFaceQuaternion();
  }

  // A shallow wave field in shell coordinates. The eight curved edges
  // reflect waves back into the face, so successive touches interfere.
  const grid = 97;
  const gridScale = 44;
  const mid = (grid-1)/2;
  const height = new Float32Array(grid*grid);
  const velocity = new Float32Array(height.length);
  const damping = new Float32Array(height.length);
  const flow = new Uint8ClampedArray(height.length*4);
  const contact = [0,0];
  let waveTime = 0;
  flow.fill(128);
  let waveRevision = 0;
  let waveDebt = 0;
  let liquid = false;
  let wetUntil = 0;
  for (let i=0; i<height.length; i++) {
    const x = (i%grid-mid)/gridScale, y = (Math.floor(i/grid)-mid)/gridScale;
    damping[i] = .98*ramp(-distance(x,y,0),-.05,.09);
  }

  // Trace the viewing ray back into the unrotated shell. Touches outside
  // the silhouette still activate the nearest part of the central dome.
  const copyArrow=document.querySelector('#copyArrow'),
    tiltButton=document.querySelector('#gravity');
  const gesture={arm:-1,press:-1,near:0,lean:0,at:-Infinity,five:-Infinity,hit:-1,
    flash:-Infinity,steal:-Infinity,wait:Infinity,secret:false,count:0,tap:-Infinity,
    roll:0,pitch:0,x:0,y:0,level:0,swipe:0};
  const fuel=new Float32Array(8), tips=[0,0], pattern=[2,3,4,3,2];
  function closestArm(x,y,side=bloom.getBoundingClientRect().width){
    const rect=(canvas.hidden?softwareCanvas:canvas).getBoundingClientRect();
    projectMascotPoint(tips,0,.13,faceAnchorZ,rect,side);
    const unit=facePixelsPerUnit;
    const eye=Math.hypot((x-tips[0])*.62,y-tips[1])/unit;
    gesture.near=1-ramp(eye,.11,.32);
    let arm=-1,best=.44;
    if(eye>.26) for(let i=0;i<8;i++){
      const d=.81+travel[i];
      projectMascotPoint(tips,d*axes[i][0],d*axes[i][1],.08,rect,side);
      const dist=Math.hypot(x-tips[0],y-tips[1])/unit;
      if(dist<best){arm=i;best=dist}
    }
    return arm;
  }
  function sense(e,now){
    const g=gesture,x=e.clientX,y=e.clientY;
    if(x<innerWidth-bloom.clientWidth-36){g.arm=-1;g.near=0;g.wait=Infinity;return}
    const b=bloom.getBoundingClientRect();
    if(hero||e.pointerType==='touch'||x<b.left-35||y<b.top-35||
       x>b.left+b.width+35||y>b.top+b.height+35){
      g.arm=-1;g.near=0;g.wait=Infinity;return;
    }
    const a=closestArm(x,y,b.width),dt=now-lastPointerTime;
    if(held||Math.hypot(x-g.cx,y-g.cy)>18)g.steal=-Infinity;
    if(a!==g.arm||Math.hypot(x-g.x,y-g.y)>6||held){
      g.wait=now+1450;g.x=x;g.y=y;
    }
    if(dt>0&&dt<105&&e.type==='pointermove'){
      const speed=Math.hypot(x-lastPointerX,y-lastPointerY)/dt;
      if(speed>1.25)g.flash=now;
      if(!held&&a>=0&&speed>1&&now-g.five>1500&&
        Math.hypot(lastPointerX-b.left-b.width*.57,lastPointerY-b.top-b.width*.54)>
        Math.hypot(x-b.left-b.width*.57,y-b.top-b.width*.54)){
        g.five=now;g.hit=a;disturb(...axes[a],.48);
      }
    }
    g.arm=a;g.at=now;
  }
  function handshake(now){
    const g=gesture,a=g.press;
    g.secret=false;
    if(now-g.tap>1800)g.count=0;
    g.tap=now;
    g.count=a===pattern[g.count]?g.count+1:Number(a===2);
    if(g.count===pattern.length){g.secret=true;g.count=0;triggerSweep(now);return true}
    return false;
  }
  function gesturePose(now,dt){
    const g=gesture,active=!hero&&!reduce.matches&&doze<.1;
    const k=1-Math.exp(-dt/100);
    if(!active){g.steal=g.five=g.flash=-Infinity;g.wait=Infinity}
    const hover=active&&!held&&now-g.at<3500;
    g.lean+=((hover?g.near:0)-g.lean)*k;
    if(hover&&g.arm>=0&&now>=g.wait&&now-g.steal>6500){
      g.steal=now;g.wait=Infinity;g.thief=g.arm;g.cx=g.x;g.cy=g.y;
    }
    const theft=now-g.steal;
    g.swipe=beat(theft,0,420,960,1470);
    g.level=active&&held&&!dragged&&g.press>=0?ramp(now-gripAt,220,1460):0;
    for(let i=0;i<8;i++)fuel[i]=i===g.press&&g.level?g.level:fuel[i]*Math.exp(-dt/520);
    if(active){
      faceState.tilt[1]+=.19*g.lean+.14*g.pitch;
      faceState.tilt[2]+=.24*g.roll+.21*g.swipe-.1*g.lean;
      faceState.offset[1]-=.072*g.lean;
      if(g.swipe)faceState.gaze[0]+=.19*Math.sin(theft*.007)*g.swipe;
      faceState.gaze[1]+=.17*g.swipe;
    }
    if(g.swipe){
      const i=g.thief,d=.92+travel[i];
      projectMascotPoint(tips,d*axes[i][0],d*axes[i][1],.1);
      const x=g.cx+(tips[0]-g.cx)*g.swipe,y=g.cy+(tips[1]-g.cy-32)*g.swipe;
      copyArrow.style.transform='translate('+x+'px,'+y+'px) rotate('+(g.swipe*35*Math.sin(theft*.007))+'deg)';
    }
    copyArrow.style.opacity=g.swipe?'1':'0';
    const layer=canvas.hidden?softwareCanvas:canvas;
    const fx=now-g.flash<145?'drop-shadow(-3px 0 #00ecff88) drop-shadow(3px 0 #ff136988)':'';
    if(layer.style.filter!==fx)layer.style.filter=fx;
    g.magnet=hover?g.arm:-1;
  }
  function armBoost(i,now){
    const g=gesture;
    return Math.max(i===g.magnet?.073:0,i===g.hit?.17*beat(now-g.five,0,55,205,480):0,
      i===g.thief?.145*g.swipe:0,.115*fuel[i]);
  }
  function specialLights(now){
    if(hero||reduce.matches)return;
    for(let i=0;i<8;i++){
      if(gesture.secret)setLamp(i,spectrumAt((now*.00015+i/8)%1),1,.95,1);
      if(fuel[i]>.001)setLamp(i,spectrumAt((.52+i*.137+fuel[i]*.32)%1),1,1,Math.min(1,2*fuel[i]));
      if(i===gesture.hit)setLamp(i,[220,255,255],1,1,beat(now-gesture.five,0,55,145,440));
    }
  }
  if(window.DeviceOrientationEvent&&matchMedia('(pointer: coarse)').matches&&!reduce.matches){
    tiltButton.hidden=false;
    let base=null,on=false;
    function orient(e){
      if(e.gamma==null||e.beta==null)return;
      if(!base)base=[e.gamma,e.beta];
      const angle=(window.screen?.orientation?.angle||0)*Math.PI/180;
      const x=e.gamma-base[0],y=e.beta-base[1];
      gesture.roll=Math.tanh((x*Math.cos(angle)+y*Math.sin(angle))/32);
      gesture.pitch=Math.tanh((y*Math.cos(angle)-x*Math.sin(angle))/32);
    }
    function disable(){
      window.removeEventListener('deviceorientation',orient);
      gesture.roll=gesture.pitch=0;base=null;on=false;
      tiltButton.setAttribute('aria-pressed','false');tiltButton.textContent='Tilt';
    }
    tiltButton.onclick=async()=>{
      if(on)return disable();
      try{
        const D=window.DeviceOrientationEvent;
        if(D.requestPermission&&await D.requestPermission()!=='granted')throw Error();
        on=true;tiltButton.textContent='Tilt on';tiltButton.setAttribute('aria-pressed','true');
        window.addEventListener('deviceorientation',orient);
        setTimeout(()=>{if(on&&!base){disable();tiltButton.textContent='No sensor'}},2800);
      }catch{disable();tiltButton.textContent='Tilt blocked'}
    };
  }
  function locateTouch(x,y) {
    const rect = (canvas.hidden ? softwareCanvas : canvas).getBoundingClientRect();
    const half = bloom.getBoundingClientRect().width*.5;
    const u = ((x-rect.left)/half-1-faceState.offset[0])/modelScale;
    const v = (1-(y-rect.top)/half-faceState.offset[1])/modelScale;
    const r = rotation;
    let depth = 1.1;
    for (let i=0; i<32 && depth>=-1; i++) {
      const w = 1-depth/cameraDistance;
      const px = (u*r[0]+v*r[1])*w+depth*r[2];
      const py = (u*r[3]+v*r[4])*w+depth*r[5];
      const pz = (u*r[6]+v*r[7])*w+depth*r[8];
      const gap = distance(px,py,pz);
      if (gap<.005) {
        contact[0] = px;
        contact[1] = py;
        return;
      }
      depth -= gap*.5;
    }
    const limit = .5/Math.max(.5,Math.hypot(u,v));
    contact[0] = (u*r[0]+v*r[1])*limit;
    contact[1] = (u*r[3]+v*r[4])*limit;
  }

  function disturb(x,y,strength) {
    if (reduce.matches) return;
    const cx = mid+x*gridScale, cy = mid+y*gridScale;
    for (let j=Math.max(1,Math.ceil(cy-6)); j<=Math.min(grid-2,cy+6); j++) {
      for (let i=Math.max(1,Math.ceil(cx-6)); i<=Math.min(grid-2,cx+6); i++) {
        const falloff = Math.max(0,1-((i-cx)**2+(j-cy)**2)/36);
        velocity[j*grid+i] += strength*falloff**3;
      }
    }
    liquid = true;
    wetUntil = performance.now()+1650;
  }

  function updateWaves(now,dt) {
    if (!liquid) return;
    if (reduce.matches || (!held && now>wetUntil)) {
      height.fill(0);
      velocity.fill(0);
      flow.fill(128);
      waveRevision++;
      liquid = false;
      waveDebt = 0;
      return;
    }
    waveDebt += Math.min(dt,50)*.12;
    if (waveDebt<1) return;
    // Fixed 120 Hz. The wave travels just over half a cell per step,
    // below the stability limit for a two-dimensional grid.
    while (waveDebt>=1) {
      waveDebt--;
      waveTime += 1/120;
      if (held && now-gripAt>holdThreshold) {
        const phase = waveTime*10;
        const dx = Math.cos(phase)*.14, dy = Math.sin(phase)*.14;
        const x = contact[0]*.8, y = contact[1]*.8;
        const drive = .035*Math.sin(phase*2.5);
        disturb(x+dx,y+dy,drive);
        disturb(x-dx,y-dy,-drive);
      }
      for (let row=grid; row<height.length-grid; row+=grid) {
        for (let i=row+1; i<row+grid-1; i++) {
          const laplacian = height[i-1]+height[i+1]+height[i-grid]+height[i+grid]-4*height[i];
          velocity[i] = damping[i]*(velocity[i]+.27*laplacian);
        }
      }
      for (let row=grid; row<height.length-grid; row+=grid) {
        for (let i=row+1; i<row+grid-1; i++) height[i] += velocity[i];
      }
    }
    // Pack slope and wave speed for linear filtering on mobile GPUs.
    for (let row=grid; row<height.length-grid; row+=grid) {
      for (let i=row+1; i<row+grid-1; i++) {
        flow[4*i] = 128+(height[i+1]-height[i-1])*215;
        flow[4*i+1] = 128+(height[i+grid]-height[i-grid])*215;
        flow[4*i+2] = 128+velocity[i]*620;
      }
    }
    waveRevision++;
  }

  function slerpQuaternion(out, from, to, amount) {
    let bx = to[0], by = to[1], bz = to[2], bw = to[3];
    const ax = from[0], ay = from[1], az = from[2], aw = from[3];
    let dot = ax*bx+ay*by+az*bz+aw*bw;
    if (dot < 0) {
      dot = -dot;
      bx = -bx;
      by = -by;
      bz = -bz;
      bw = -bw;
    }
    let left = 1-amount, right = amount;
    if (dot < .9995) {
      const angle = Math.acos(Math.min(1,dot));
      const inverse = 1/Math.sin(angle);
      left = Math.sin((1-amount)*angle)*inverse;
      right = Math.sin(amount*angle)*inverse;
    }
    out[0] = left*ax+right*bx;
    out[1] = left*ay+right*by;
    out[2] = left*az+right*bz;
    out[3] = left*aw+right*bw;
    const length = Math.hypot(out[0],out[1],out[2],out[3]) || 1;
    out[0] /= length;
    out[1] /= length;
    out[2] /= length;
    out[3] /= length;
  }

  const vertex = `#version 300 es
    in vec3 position;
    in vec3 normal;
    in float part;
    uniform vec4 actuators[8];
    uniform vec3 palms[2];
    uniform vec2 collars[8];
    uniform vec4 joints[8];
    flat out float phase;
    flat out int material;
    flat out vec2 jointXY;
    flat out float podExt;
    out vec2 pressure;
    uniform mat3 rotation;
    uniform mat3 neckRot;
    uniform vec2 offset;
    uniform float projectionScale, cameraDepth;
    uniform float layer;
    uniform vec3 wear;
    uniform float hinge;
    uniform vec4 lamps[8];
    out vec4 lamp;
    out vec3 n;
    out vec3 local;
    mat2 rotate(float angle) {
      float c = cos(angle), s = sin(angle);
      return mat2(c,s,-s,c);
    }
    void main() {
      local = position;
      // Lamp indices follow the mesh through rotation and extension.
      int index = int(part)-1;
      material = index<0 ? 0 : 1+index%3;
      int sector = index<0 ? int(floor(atan(position.y,position.x+.000001)*1.273239545+8.5))%8 : index/3;
      lamp = lamps[sector];
      vec4 piston = actuators[sector];
      pressure = piston.zw;
      phase = collars[sector].y;
      vec3 bent = position;
      vec3 surface = normalize(normal);
      jointXY = vec2(0.);
      podExt = 0.;
      // Skeletal joints: every pod rotates around its socket pivot — a planar
      // swing about the face normal plus a hinge toward/away from the viewer.
      // The coolant chamber inherits a fraction of the swing since it bridges
      // the socket and the moving cap.
      if (layer < .5 && material > 0) {
        float secAngle = float(sector)*.785398163;
        vec2 secDir = vec2(cos(secAngle),sin(secAngle));
        vec2 tangent = vec2(-secDir.y,secDir.x);
        vec4 joint = joints[sector];
        jointXY = joint.xy;
        podExt = actuators[sector].w;
        float share = material==2 ? .45 : 1.;
        float swing = joint.x*share, hinge2 = joint.y*share;
        vec2 pivot = secDir*.62;
        vec2 rel = bent.xy-pivot;
        float cs = cos(swing), sn = sin(swing);
        bent.xy = pivot+vec2(rel.x*cs-rel.y*sn,rel.x*sn+rel.y*cs);
        surface.xy = vec2(surface.x*cs-surface.y*sn,surface.x*sn+surface.y*cs);
        // Hinge: rotation in the plane spanned by the sector direction and z.
        float rad = dot(bent.xy-pivot,secDir);
        float zoff = bent.z;
        float ch = cos(hinge2), sh = sin(hinge2);
        float rad2 = rad*ch-zoff*sh;
        bent.z = rad*sh+zoff*ch;
        bent.xy = pivot+tangent*dot(bent.xy-pivot,tangent)+secDir*rad2;
        float snr = dot(surface.xy,secDir);
        float snt = dot(surface.xy,tangent);
        float snr2 = snr*ch-surface.z*sh;
        surface.z = snr*sh+surface.z*ch;
        surface.xy = secDir*snr2+tangent*snt;
      }
      if (layer > .5) {
        // Each temple follows the travel of its adjacent chrome tip.
        pressure = actuators[position.x<0. ? 4 : 0].zw;
        float side = sign(position.x);
        float dx = abs(position.x)-.41;
        if (dx > 0.) {
          bent.x = side*(.41+dx*cos(hinge));
          bent.z -= dx*sin(hinge);
          surface.xz = rotate(side*hinge)*surface.xz;
        }
        bent.xy -= vec2(0.,.11);
        bent.xy = rotate(wear.y) * bent.xy;
        bent.xy += vec2(0.,.11+wear.x);
        surface.xy = rotate(wear.y) * surface.xy;
      } else if (material==1) {
        bent.xy += piston.xy;
        if(sector==3) bent+=palms[0];
        if(sector==1) bent+=palms[1];
      } else if (material==2 && (sector==1 || sector==3)) {
        // The telescoping link keeps its base in the socket as the hand folds in.
        float u=clamp(((abs(position.x)+abs(position.y))*.70710678-.65)/.238,0.,1.);
        bent+=palms[sector==3 ? 0 : 1]*u;
      } else if (material==3) {
        bent.xy += piston.xy*collars[sector].x/max(.0001,piston.w*.17);
      }
      // Spine chain: the head rides a neck joint pivoted low in the torso,
      // so sharp torso motion makes the head lag, overshoot and settle.
      if (layer > .5) {
        vec3 neckPivot = vec3(0.,-.34,.02);
        bent = neckPivot+neckRot*(bent-neckPivot);
        surface = neckRot*surface;
      }
      vec3 p = rotation*bent;
      n = rotation*normalize(surface);
      float w = 1.-p.z/cameraDepth;
      gl_Position = vec4(p.xy*projectionScale+offset*w,-p.z*.6,w);
    }`;

  // Trace the K in the site's signature and join it to a handwritten w.
  // Both renderers use these same strokes, in units of 1/1000 of the model.
  const signatureLines=[];
  function stroke(points){
    let [x,y]=points[0];
    for(const [cx,cy,ex,ey] of points.slice(1)){
      const x0=x,y0=y;
      for(let i=1;i<=6;i++){
        const t=i/6,v=1-t;
        const a=v*v*x0+2*v*t*cx+t*t*ex,b=v*v*y0+2*v*t*cy+t*t*ey;
        signatureLines.push([x,y,a,b]);x=a;y=b;
      }
    }
  }
  stroke([[-62,208],[-42,240,-33,237],[-29,234,-57,182],[-65,173,-59,188],[-44,217,-10,232],[9,237,-42,205]]);
  stroke([[-46,203],[-23,220,-16,200],[-8,181,14,192],[26,196,32,201]]);
  stroke([[-3,206],[5,207,14,217],[0,181,24,210],[16,182,40,212],[43,217,37,214],[39,203,62,217]]);
  const signatureGL=signatureLines.map(line=>{
    const [a,b,c,d]=line.map(n=>n.toFixed(3));
    return 'd=min(d,markLine(q,vec2('+a+','+b+'),vec2('+c+','+d+')));';
  }).join('\n');
  const fragment = `#version 300 es
    precision highp float;
    in vec3 n;
    in vec3 local;
    in vec4 lamp;
    flat in int material;
    flat in vec2 jointXY;
    flat in float podExt;
    flat in float phase;
    in vec2 pressure;
    uniform mat3 rotation;
    uniform bool liquid;
    uniform sampler2D waves;
    uniform vec3 pigment;
    uniform vec4 lamps[8];
    uniform vec3 drive;
    uniform vec2 gaze;
    uniform vec2 lids, residual;
    uniform vec3 lensMotor;
    uniform vec2 facetDrive;
    uniform vec4 expressionLED;
    uniform vec4 eyeFx;
    uniform float sleepShade;
    uniform float shellReveal;
    uniform int openingID;
    uniform vec3 edgeA,edgeB;
    uniform vec4 tankState[8];
    uniform vec4 coolant[8];
    uniform vec3 bubbles[48];
    float bell(float x,float width){return exp(-x*x/(width*width));}
    float markLine(vec2 p,vec2 a,vec2 b){
      vec2 d=b-a;
      return length(p-a-d*clamp(dot(p-a,d)/dot(d,d),0.,1.));
    }
    float sdHeart(vec2 p){
      p.x=abs(p.x);
      if(p.y+p.x>1.)return length(p-vec2(.25,.75))-.3535;
      return sqrt(min(dot(p-vec2(0.,1.),p-vec2(0.,1.)),dot(p-.5*max(p.x+p.y,0.),p-.5*max(p.x+p.y,0.))))*sign(p.x-p.y);
    }
    float markDistance(vec2 v){
      float kind=expressionLED.x;
      float tm=expressionLED.z;
      if(kind>9.5){
        if(kind<10.5){
          // Warning triangle: stroked outline, exclamation bar and dot.
          vec2 p=v*vec2(1.,1.15)+vec2(0.,.002);
          float tri=min(min(
            markLine(p,vec2(-.046,-.03),vec2(0.,.05)),
            markLine(p,vec2(0.,.05),vec2(.046,-.03))),
            markLine(p,vec2(-.046,-.03),vec2(.046,-.03)))-.0045;
          float bar=markLine(p,vec2(0.,.026),vec2(0.,-.004))-.0045;
          float dot2=length(p-vec2(0.,-.019))-.005;
          float blink=.75+.25*sin(tm*10.);
          return min(tri,min(bar,dot2))*blink;
        }
        if(kind<11.5){
          // Diagnostic readout: scrolling rows of dot-matrix blocks.
          float d=1.;
          for(int col=0;col<5;col++){
            float cx=-.048+float(col)*.024;
            float scroll=fract(tm*.5+float(col)*.31)*.09-.045;
            for(int row=0;row<3;row++){
              float ry=-.02+float(row)*.02+scroll-.045;
              float on=step(.45,fract(sin(float(col)*91.7+float(row)*47.3+floor(tm*2.+float(col))*53.1)*43758.5));
              float bx=max(abs(v.x-cx)-.007,abs(v.y-ry)-.005);
              d=min(d,bx+100.*(1.-on));
            }
          }
          return d-.001;
        }
        if(kind<12.5){
          // EQ waveform: five stroked bars bouncing at different rates.
          float d=1.;
          for(int col=0;col<5;col++){
            float cx=-.044+float(col)*.022;
            float h=.012+.017*(.5+.5*sin(tm*(5.3+float(col)*1.7)+float(col)*2.4));
            d=min(d,markLine(v,vec2(cx,-.026),vec2(cx,-.026+h))-.0045);
          }
          return d;
        }
        // Wifi arcs: concentric arcs pulsing outward from a base dot.
        float d=1.;
        vec2 c=vec2(0.,-.034);
        d=min(d,length(v-c)-.0045);
        for(int i=0;i<3;i++){
          float rr=.016+float(i)*.016;
          float pulse=.35+.65*step(fract(tm*.8-float(i)*.25),.6);
          vec2 q=v-c;
          float ang=atan(q.x,q.y+.0001);
          float arc=abs(length(q)-rr)-.0035;
          arc=max(arc,abs(ang)-1.05);
          d=min(d,arc+100.*(1.-pulse));
        }
        return d;
      }
      if(kind>5.5){
        vec2 h=vec2(v.x*2.6,-(v.y+.004)*3.1)+vec2(0.,.34);
        float scalePulse=1.+.12*sin(expressionLED.z*9.);
        return sdHeart(h/( .16*scalePulse))*.16*scalePulse-.004;
      }
      if(kind>3.5){
        float frame=abs(max(abs(v.x)-.056,abs(v.y)-.031))-.0045;
        float tip=max(abs(v.x-.065)-.006,abs(v.y)-.012);
        float bar=max(abs(v.x+.037)-.008,abs(v.y)-.019);
        return min(min(frame,tip),bar);
      }
      if(kind<2.5) {
        v.x*=.65;
        float r=length(v);
        float a=atan(v.y,v.x+.000001)+expressionLED.z*8.;
        float line=abs(fract(r*36.-a/6.2831853)-.5)*.02778;
        return max(line-.0055,r-.048);
      }
      return min(markLine(v,vec2(-.052,0.),vec2(-.014,-.028)),
                 markLine(v,vec2(-.014,-.028),vec2(.053,.032)))-.01;
    }
    uniform float charge;
    uniform float focus;
    uniform float scan;
    uniform float power;
    uniform float layer;
    uniform vec3 wear;
    uniform float glint;
    uniform float shadow;
    uniform float visor;
    uniform vec2 hud;
    uniform vec4 vfx,studio,optics,storm,eclipse,mechanics,weatherFx;
    uniform float glassK;
    out vec4 color;

    // Rectangular studio lights reflected in the clear coat.
    float panel(vec3 r, vec3 axis, vec2 size, float blur) {
      vec3 light = normalize(axis);
      vec3 tangent = normalize(cross(light, vec3(0.,1.,0.)));
      vec3 up = cross(tangent, light);
      vec2 uv = vec2(dot(r,tangent), dot(r,up));
      vec2 q = abs(uv) - size;
      float d = length(max(q,0.)) + min(max(q.x,q.y),0.);
      return (1. - smoothstep(-blur,blur,d)) * smoothstep(.25,.6,dot(light,r));
    }
    // Two recessed lenses. The lit portion slides inside the dark housing.
    float monogram(vec2 p,float px){
      vec2 q=p*1000.;
      float d=100.;
      ${signatureGL}
      return 1.-smoothstep(1.2,3.4+min(3.,px*750.),d);
    }

    vec3 lenses(vec3 metal, vec2 p, float pixel, bool showHousing, bool throughLens) {
      float side = sign(p.x);
      float opening = mix(lids.x,lids.y,smoothstep(-.038,.038,p.x));
      float travel = opening;
      float aperture = 0.;
      float heartbeat = clamp(eyeFx.y,0.,1.);
      vec2 q = vec2(abs(p.x)-.173,p.y-.112);
      q.y -= q.x*(.19+.14*charge);
      if(expressionLED.x==5.)q.y+=q.x*(.19+.14*charge)*expressionLED.z;
      q.y-=max(0.,-expressionLED.z)*(.16*q.x-.008);
      q.x -= .32*q.y;
      if (throughLens) {
        q.y -= .15*q.x;
        q.x -= .38*q.y;
      }
      vec2 cut = abs(q)-vec2(.095,.036);
      float housingD = length(max(cut,0.))+min(max(cut.x,cut.y),0.)-.018;
      float edge = 1.-smoothstep(.0,.011,abs(housingD));
      if (showHousing) {
        metal += vec3(.27,.28,.31)*edge*smoothstep(.01,.044,-q.y)*mix(.06,1.,smoothstep(.01,.75,opening));
        metal = mix(metal,vec3(.012,.014,.019),1.-smoothstep(-pixel,pixel,housingD));
      }
      vec2 slot = q - vec2(side*.029*gaze.x,.016*gaze.y)*(throughLens ? .5 : 1.);
      float coverGlint = 0.;
      float transmission = 1.;
      if (!throughLens && housingD < .006) {
        vec3 surfaceNormal = normalize(vec3(q*vec2(2.32,9.07),1.));
        vec3 viewDir = vec3(rotation[0].z*side,rotation[1].z,rotation[2].z);
        vec3 reflected = reflect(-viewDir,surfaceNormal);
        slot += .012*refract(-viewDir,surfaceNormal,1./1.49).xy;
        float fresnel = .039+.961*pow(1.-clamp(dot(viewDir,surfaceNormal),0.,1.),5.);
        float windowLight = bell(reflected.y+.26*reflected.x-.39,.085)*bell(reflected.x,.64);
        float streak = bell(reflected.x-.46*cos(vfx.y*.36),.046)*bell(reflected.y-.18,.36);
        coverGlint = fresnel*(.11+2.43*windowLight+1.76*streak);
        transmission = 1.-fresnel;
        // Secondary reflection on the inner curved glass surface.
        vec2 innerUV = q + .043*viewDir.xy;
        float ridge = innerUV.y-.032+1.24*innerUV.x*innerUV.x;
        float glimmer = bell(innerUV.x+.32*innerUV.y,.065);
        coverGlint += glimmer*(.18*bell(ridge,.0038)+.085*bell(ridge+.068,.006))*smoothstep(.0,.009,-housingD);
      }
      float rippleGlow = 0.;
      if (liquid && eyeFx.z > .001) {
        vec3 field = texture(waves,.5+p*(${gridScale}./${grid}.)).xyz-128./255.;
        slot += field.xy*eyeFx.z*vec2(.055,.038);
        rippleGlow = smoothstep(.012,.16,length(field.xy)+abs(field.z)*.55)*eyeFx.z;
      }
      // Fixed continuous light guide behind the moving cover.
      float corner = throughLens ? .005 : .021;
      vec2 halfSize = throughLens ? vec2(.083*(1.-.22*focus)+corner,.014) :
        vec2(.086*(1.-.22*focus),.031);
      halfSize.x *= (1.-.2*aperture)*(1.+.035*heartbeat);
      halfSize.y *= (1.-.34*aperture)*(1.+.065*heartbeat);
      corner *= 1.-.42*aperture;
      vec2 d = abs(slot)-halfSize+corner;
      float lens = length(max(d,0.))+min(max(d.x,d.y),0.)-corner;
      if (aperture > .001) {
        float facetWidth = max(halfSize.x+corner,.0004);
        float facetHeight = max(halfSize.y+corner,.0004);
        float facet = (abs(slot.x)/facetWidth+abs(slot.y)/facetHeight-1.02)*min(halfSize.x,halfSize.y);
        lens = mix(lens,max(lens,facet),aperture*.78);
      }
      if (throughLens) {
        float slash = abs(slot.x-.049-.46*slot.y);
        lens = max(lens,.005-slash);
      }

      float glyph=throughLens ? 0. : expressionLED.y;
      if(glyph>0.) {
        lens=mix(lens,markDistance(vec2(q.x*side,q.y)),glyph);
      }
      float energy = transmission*smoothstep(.01,.46,opening)*(.92+.65*charge);
      energy *= power*(1.+.38*heartbeat+.24*rippleGlow);

      float glow = exp(-max(lens,0.)*20.)*power*(1.+.58*heartbeat+.28*rippleGlow);
      vec3 core = mix(pigment,vec3(1.),.37-.14*drive.x+.39*charge+.15*focus);
      core = mix(core,vec3(1.),.14*heartbeat);
      float delta = (slot.x/.074 - scan*side)*6.;
      float band = exp(-delta*delta);
      vec3 ink=mix(pigment,vec3(.08,1.,.44),glyph*step(2.5,expressionLED.x)*(1.-step(3.5,expressionLED.x)));
      ink=mix(ink,vec3(1.,.24,.5),glyph*step(5.5,expressionLED.x));
      core=mix(core,ink,glyph*.83);
      float lit = 1.-smoothstep(-pixel,pixel,lens);
      float microX = smoothstep(.28,.72,.5+.5*sin(slot.x*610.+sin(slot.y*43.)*.7));
      float microY = smoothstep(.28,.72,.5+.5*sin(slot.y*760.-vfx.y*1.9));
      float matrix = mix(.42+.58*microX*microY,1.,glyph*.72);
      vec2 ledCell = floor(slot*vec2(305.,382.));
      float dead = step(.992,fract(ledCell.x*12.9898+ledCell.y*78.233));
      matrix *= 1.-.92*dead*(1.-glyph);
      matrix *= 1.-.3*smoothstep(.93,1.,sin(vfx.y*1.37)*sin(vfx.y*5.93));
      float scanTexture = .9+.1*sin(slot.y*930.-vfx.y*7.);
      float lensEdge = exp(-abs(lens)*95.);
      metal += vec3(.55,.75,1.)*lensEdge*energy*.075;
      metal += ink*glow*energy*(throughLens ? .14+.12*drive.x : .29);
      metal += core*energy*lit*matrix*scanTexture*(throughLens ? .82+.17*drive.x : 1.);
      metal += vec3(1.)*band*(throughLens ? 0. : .6)*energy*lit;
      if (!throughLens) {
        // Anamorphic flare: a horizontal streak compressed vertically,
        // blue-shifted like real cylindrical-lens bloom, running past the
        // housing edges only while the emitter is bright.
        float beamOn = energy*lit;
        float streakCore = exp(-abs(slot.y)*270.)*exp(-max(abs(slot.x)-.02,0.)*13.);
        float streakWide = exp(-abs(slot.y)*90.)*exp(-max(abs(slot.x)-.05,0.)*7.5);
        metal += vec3(.42,.6,1.)*streakCore*beamOn*.5;
        metal += vec3(.3,.45,1.)*streakWide*beamOn*.16;
        // Chromatic fringe: dispersion splits the lens boundary — red on
        // the outer edge, cyan inner, strongest at glancing brightness.
        float fringe = exp(-abs(lens-.006)*80.);
        float sideSign = sign(slot.x);
        metal += vec3(1.,.14,.1)*fringe*smoothstep(.0,.018,slot.x*sideSign)*beamOn*.34;
        metal += vec3(.1,.75,1.)*fringe*smoothstep(.0,.018,-slot.x*sideSign)*beamOn*.34;
      }
      if (eyeFx.w > -.5) {
        float progress = clamp(eyeFx.w,0.,1.);
        float envelope = smoothstep(0.,.08,progress)*(1.-smoothstep(.82,1.,progress));
        if (envelope > .001) {
          float tracerWidth = max(halfSize.x+corner,.01);
          float tracerHeight = max(halfSize.y+corner,.006);
          vec2 orbit = vec2(slot.x/tracerWidth,slot.y/tracerHeight);
          float theta = atan(orbit.y,orbit.x);
          float phase = progress*6.2831853;
          float behind = mod(side*(phase-theta),6.2831853);
          float radial = abs(length(orbit)-1.);
          float tail = exp(-behind*2.8)*exp(-radial*radial*240.);
          float head = exp(-behind*behind*30.)*exp(-radial*radial*520.);
          float tracer = envelope*(tail*.58+head*1.35)*(.45+.55*energy);
          metal += (core+vec3(.55))*tracer;
        }
      }
      // Light escaping the diffuser grazes the lower metal return.
      float outside = max(lens,0.);
      float falloff = 1./(1.+outside*outside*1050.);
      float lower = smoothstep(.012,.061,-q.y);
      float bounce = exp(-abs(housingD-.004)*128.)*(.12+.63*lower);
      float glass = exp(-abs(slot.y-.018)*260.)*lit;
      float spill = .16*falloff+.12*exp(-outside*94.)+.34*bounce;
      float reflector = bell(lens-.009,.005)*smoothstep(-.01,.034,-slot.y);
      metal += vec3(coverGlint*mix(.82,1.,shellReveal)*smoothstep(.02,.55,opening))+core*energy*.23*reflector;
      float outputGain = energy*(1.-glyph)*(throughLens ? .28 : 1.);
      metal += outputGain*(ink*spill+core*(.19*glass+.15*bounce));

      // Twin linear reflections travel along the slanted light guide.
      if(lensMotor.x>.001 && !throughLens && housingD<0. && glyph<.01 && opening>.02){
        float k=lensMotor.y;
        float u=slot.x/halfSize.x;
        float v=slot.y/halfSize.y;
        float aim=facetDrive.y*(.87-1.06*k);
        float shear=u-.095*v;
        float railWidth=max(pixel*1.1,mix(.004,.0016,k));
        float upper=bell(lens+.003,railWidth)*smoothstep(.16,.85,v);
        float lowerRail=bell(lens+.002,railWidth)*smoothstep(.15,.8,-v);
        float lead=bell(shear-aim,.36);
        float echo=bell(shear+aim,.48);
        float seam=bell(v,.065+pixel/halfSize.y)*lit;
        float sheen=bell(shear-aim,.095)*lit;
        float weight=lensMotor.x*energy*smoothstep(0.,.005,-housingD);
        vec3 silver=mix(ink,vec3(1.),.74);
        metal*=1.-.22*min(weight,1.)*lit*smoothstep(.22,.94,abs(v));
        metal+=weight*(silver*(upper*(.16+.81*lead)+lowerRail*(.12+.64*echo)+.35*sheen)
          +ink*.38*bell(lens-.003,railWidth)*lead
          +silver*seam*(.13+facetDrive.x*lensMotor.z));
      }

      // The upper flap parks completely behind the brow between closures.
      if (travel < 1. && housingD < pixel) {
        float angle = travel*1.5707963;
        // A cam carries the leading shoe along the curved socket.
        float cam=sin(angle*2.);
        float lip=.058-.116*cos(angle)+cam*(.055*q.x+.48*q.x*q.x-.002);

        float depth = q.y-lip;
        float mask = smoothstep(-pixel,pixel,depth)*(1.-smoothstep(-pixel,pixel,housingD));
        float aa=max(.00055,pixel);
        float seat=smoothstep(0.,.011,-housingD);
        float shoulder=smoothstep(.062,.096,abs(q.x));
        float crown=.49*q.x*q.x+.003*shoulder;
        // Each backing leaf stops at its own extension limit.
        float seamA=lip+.038+crown;
        float seamB=mix(.066,.021,cos(angle))+.5*crown;
        float a=q.y-seamA, b=q.y-max(seamA+.014,seamB);
        float leaf=smoothstep(-aa,aa,a)+smoothstep(-aa,aa,b);
        float join=min(abs(a),abs(b));
        float kerf=1.-smoothstep(.0006,.0016+aa,join);
        float polish=bell(min(abs(a-.0036),abs(b-.0036)),.0012+aa);
        float track=smoothstep(.086,.095,abs(q.x));
        float runner=bell(abs(q.x)-.093,.0014+aa);
        float edge=bell(depth-.003,.0016+aa);
        float gasket=bell(depth-.009,.0018+aa);
        float tiltView=side*rotation[0].z;
        float arc=depth-.022-crown+.014*sin(angle)-leaf*.034+.018*rotation[1].z;
        float reflection=bell(arc,.012)*(.46+.54*bell(q.x+.11*tiltView,.076));
        float grain=sin((depth-crown)*1140.)*(1.-smoothstep(.001,.003,aa));
        float satin=(.068+.19*reflection+.009*grain)*(1.-.14*leaf);
        vec3 steelHue=vec3(.108,.112,.119);
        vec3 plate=steelHue*(satin*(1.-.72*kerf)+.13*polish);
        plate=mix(plate,steelHue*(.026+.16*runner),track);
        plate*=.46+.54*seat;
        plate*=1.-.73*gasket;
        float glintLobe=bell(q.x-.084*cam+.16*tiltView,.029);
        plate+=steelHue*edge*(.08+.12*glintLobe);
        plate+=ink*energy*(edge*.12+.022*bell(depth-.006,.011)+.008*runner);
        metal*=1.-.71*bell(depth+.003,.007)*seat;
        metal = mix(metal,throughLens ? vec3(0.) : plate,mask);
        if (!throughLens && opening < .24) {
          float remnant = (side < 0. ? residual.x : residual.y)*(1.-smoothstep(.01,.24,opening));
          metal += ink*remnant*lower*(.064*bell(housingD+.003,.004)+.012*bell(housingD+.006,.016));
        }
      }
      return metal;
    }

    float roundBox(vec2 q, float radius) {
      vec2 rounded = q+radius;
      return length(max(rounded,vec2(0.)))+
        min(max(rounded.x,rounded.y),0.)-radius;
    }
    float shieldTop(float x) {
      return .271+.04*smoothstep(.0,.51,abs(x));
    }
    float shieldBottom(float x) {
      float ax = abs(x);
      return -.048+.43*ax*ax+.111*(1.-smoothstep(.028,.103,ax));
    }
    // The lower corner and the two white blades share the same cut.
    float shieldSide(vec2 p) {
      return max(abs(p.x)-.43-.18*p.y,abs(p.x)-.327-.84*p.y);
    }
    float shieldLensD(vec2 p) {
      return roundBox(vec2(shieldSide(p),max(shieldBottom(p.x)-p.y,p.y-shieldTop(p.x))),.018);
    }
    float shieldTempleD(vec2 p, float extension) {
      float ax = abs(p.x);
      float side = shieldSide(p);
      float cut = .035*smoothstep(.166,.236,p.y)*(1.-smoothstep(.236,.246,p.y));
      float depth = side-.032-.03*extension+cut;
      float lower = shieldBottom(ax)-p.y;
      float outside = max(depth,lower-.009);
      float inside = min(-side-.017,-lower-.011);
      float tip = .12-.043*extension+.46*(p.y+.02)-ax;
      return max(max(outside,inside),max(tip,p.y-shieldTop(ax)-.008));
    }
    float shieldOutline(vec2 p) {
      return min(shieldLensD(p),shieldTempleD(p,0.));
    }
    float hudCorners(vec2 p, float scale, float pixel) {
      float w = .09*scale;
      float h = .038*scale;
      float line = .004;
      float vertical = 1.-smoothstep(max(0.,line*.5-pixel),line*.5+pixel,
        abs(abs(p.x)-w));
      vertical *= smoothstep(h*.3,h*.5,abs(p.y))*(1.-smoothstep(h-line,h+line,abs(p.y)));
      float horizontal = 1.-smoothstep(max(0.,line*.5-pixel),line*.5+pixel,
        abs(abs(p.y)-h));
      horizontal *= smoothstep(w*.3,w*.5,abs(p.x))*(1.-smoothstep(w-line,w+line,abs(p.x)));
      return max(vertical,horizontal);
    }

    // Fold the eight radial lobes into one machined part. Follow the
    // rolled corner of its front lip and the seam around the sidewall.
    vec3 casingLights(vec3 base, vec3 led, float pixel) {
      vec2 p = abs(local.xy);
      float along = max(max(p.x,p.y),(p.x+p.y)*.70710678);
      float across = min(min(p.x,p.y),abs(p.x-p.y)*.70710678);
      float edge = length(max(vec2(along-.866,across-.092),0.));
      float lip = max(abs(edge-.061),max(across-.15,.86-along));
      float seam = abs(local.z)+max(0.,.71-along);
      float dist = min(lip,seam);
      float aa = max(.002,min(.012,pixel));
      float recess = 1.-smoothstep(.018-aa,.018+aa,dist);
      float strip = 1.-smoothstep(.009-aa,.009+aa,dist);
      float groove = 1.-smoothstep(.0,.007+aa,abs(dist-.021));
      base = mix(base,vec3(.009,.012,.017),recess*drive.x);
      base = mix(base,vec3(.047,.043,.034),recess*.13);
      base += vec3(.15,.17,.2)*groove*drive.x;
      float spill = .25*(1.-smoothstep(.0,.105,dist));
      vec3 lit = base+lamp.w*((led+vec3(.27))*strip+led*spill);
      // Weather film: humid air mists the casing and leaves droplets,
      // freezing air grows crystals that collect in the seams.
      float mist = weatherFx.x*smoothstep(.25,.9,.5+.5*sin(local.x*23.+sin(local.y*17.))*sin(local.y*29.+sin(local.x*13.)));
      lit = mix(lit,vec3(.55,.6,.66),mist*.42);
      float edgeFrost = weatherFx.y*(1.-smoothstep(.0,.12,dist));
      lit += vec3(.6,.72,1.)*edgeFrost*.34;
      float crystal = weatherFx.y*smoothstep(.55,.95,sin(local.x*61.+local.z*37.)*sin(local.y*53.-local.z*29.));
      lit += vec3(.62,.75,1.)*crystal*.26;
      return lit;
    }

    // Cook-Torrance specular with GGX distribution, Smith visibility and
    // Schlick Fresnel. Used for tight energy-conserving key highlights.
    vec3 ggx(vec3 N, vec3 V, vec3 L, float rough, vec3 F0) {
      vec3 H = normalize(V+L);
      float NoL = max(dot(N,L),0.);
      if (NoL <= 0.) return vec3(0.);
      float NoV = max(dot(N,V),1e-3);
      float NoH = max(dot(N,H),0.);
      float VoH = max(dot(V,H),0.);
      float a = rough*rough;
      float a2 = a*a;
      float denom = NoH*NoH*(a2-1.)+1.;
      float D = a2/(3.14159265*denom*denom);
      float k = (rough+1.)*(rough+1.)/8.;
      float G = (NoV/(NoV*(1.-k)+k))*(NoL/(NoL*(1.-k)+k));
      vec3 F = F0+(vec3(1.)-F0)*pow(1.-VoH,5.);
      return F*(D*G/(4.*NoV*NoL))*NoL;
    }

    void main() {
      vec3 N = normalize(n);
      // In the blackout only the glass, shutters and light guides are visible.
      if(shellReveal==0. && layer<.5 && shadow==0.){
        float aa=.65*length(fwidth(local.xy));
        vec3 glassOnly=vec3(0.);
        if(local.z>.21 && abs(local.x)<.52 && abs(local.y-.112)<.35)
          glassOnly=lenses(glassOnly,local.xy-gaze*vec2(.039,.037),aa,true,false);
        color=vec4(glassOnly,1.);
        return;
      }
      float caustic = 0.;
      float crest = 0.;
      if (liquid && layer < .5 && material==0) {
        vec3 field = texture(waves,.5+local.xy*(${gridScale}./${grid}.)).xyz-128./255.;
        vec3 slope = rotation*vec3(field.xy,0.);
        N = normalize(N-.75*(slope-N*dot(slope,N)));
        crest = smoothstep(.014,.26,length(field.xy)+abs(field.z)*.55);
        caustic = smoothstep(.025,.22,field.z)*crest;
      }
      vec3 R = reflect(vec3(0.,0.,-1.),N);
      float rim = pow(1.-clamp(N.z,0.,1.),3.);
      float pixel = .65*length(fwidth(local.xy));
      if (layer > .5) {
        float x = local.x;
        float y = local.y;
        float ax = abs(x);
        float top = shieldTop(x);
        float bottom = shieldBottom(x);
        float lensD = shieldLensD(local.xy);
        float lensBounds = 1.-smoothstep(-pixel,pixel,lensD);
        float leading = mix(top,bottom,visor);
        float lensMask = lensBounds*smoothstep(leading-pixel,leading+pixel,y)*smoothstep(0.,.02,visor);
        float extension = smoothstep(.1,.95,pressure.y);
        float sideD = shieldTempleD(local.xy,extension);
        float browD = roundBox(vec2(ax-.5,abs(y-top)-.009),.008);
        float frameD = min(sideD,browD);
        float frameMask = 1.-smoothstep(-pixel,pixel,frameD);
        float vertical = clamp((y-bottom)/(top-bottom),0.,1.);
        vec3 reflection = mix(lamps[4].rgb,lamps[0].rgb,smoothstep(-.4,.4,x));
        vec3 steel = vec3(.68,.79,.98);

        // A blue-black horizon under two slanted softboxes. Reflections
        // turn independently of the eye slits as the head moves in depth.
        vec3 view = normalize(vec3(0.,0.,1.)-rotation*local/${cameraDistance});
        vec3 mirror = reflect(-view,N);
        float horizon = mirror.y+.14*mirror.x+.045;
        float sky = smoothstep(-.09,.27,horizon);
        float windowX = mirror.x+.47*mirror.y;
        float softbox = 1.-smoothstep(.085,.115,abs(windowX+.47));
        float strip = 1.-smoothstep(.01,.026,abs(windowX+.304));
        float glimmer = 1.-smoothstep(.05,.14,abs(windowX-.64));
        float light = (.44*softbox+.63*strip+.34*glimmer)*smoothstep(.02,.38,mirror.z);
        float bevel = 1.-smoothstep(.0,.014+pixel,-lensD);
        float edge = 1.-smoothstep(.004,.055,-lensD);
        vec3 lensColor = vec3(.008,.012,.023)+steel*(.014+.125*sky+.23*rim);
        lensColor += steel*light*(.14+.86*sky)*(.24+.76*vertical);
        lensColor += steel*(.2*edge+.39*bevel)*(.3+.7*vertical);
        lensColor += reflection*(.07+.18*drive.x)*(.7*edge+light+.7*rim);
        vec2 eyePoint = local.xy-gaze*vec2(.019,.024);
        lensColor += lenses(vec3(0.),eyePoint,pixel,false,true);
        float scale = mix(1.7,1.,hud.x);
        float brackets = max(hudCorners(eyePoint-vec2(-.173,.112),scale,pixel),
          hudCorners(eyePoint-vec2(.173,.112),scale,pixel));
        float scanline = (1.-smoothstep(.003,.009,abs(y-(top-(top-bottom)*hud.x))))*
          (1.-smoothstep(.94,1.,hud.x));
        lensColor = mix(lensColor,pigment,clamp((brackets+scanline*.35)*hud.y,0.,1.));
        // Light travels in from each temple to the bridge at lock.
        float path = abs(y-bottom-.022);
        float rail = 1.-smoothstep(.002,.006+pixel,path);
        float tracer = 1.-smoothstep(0.,.13,abs(ax-.54+.66*hud.x));
        float pulse = tracer+.32*extension+.13;
        vec3 beam = mix(reflection,pigment,1.-smoothstep(.13,.32,ax));
        lensColor += beam*pulse*(rail+.31*(1.-smoothstep(0.,.063,path)));
        lensColor += vec3(1.)*.8*rail*tracer;
        float sweep = abs(x+.48*(y-.13)-glint);
        lensColor += (vec3(.77,.89,1.)+.2*beam)*
          (.6*(1.-smoothstep(.002,.022,sweep))+.35*(1.-smoothstep(.0,.13,sweep)));

        // Pearl white side blades slide apart to reveal a second lit fin.
        float cut = shieldSide(local.xy);
        float fin = 1.-smoothstep(.005,.008+pixel,abs(cut-.016));
        fin *= smoothstep(.055,.112,y)*(1.-smoothstep(.195,.235,y))*extension;
        float polish = smoothstep(.06,.29,y)+.28*light;
        vec3 frameColor = mix(vec3(.51,.56,.65),vec3(1.),polish);
        frameColor += vec3(.24)*(1.-smoothstep(0.,.009,-frameD));
        frameColor = mix(frameColor,vec3(.25,.29,.37)+.72*steel*vertical+.3*light,
          smoothstep(.0,.02,sideD));
        frameColor = mix(frameColor,reflection*(.62+.45*pressure.x),fin);
        vec3 iridescence=.5+.5*cos(6.28318*(.38*R.x+.66*R.y+vec3(.02,.35,.67)));
        lensColor+=iridescence*(.035+.14*light);
        if(ax<.072 && y>.167 && y<.249) lensColor=mix(lensColor,vec3(.91,.89,.82),.88*monogram(local.xy,pixel));
        vec3 shadeColor = mix(lensColor,frameColor,frameMask);
        float leadingEdge = (1.-smoothstep(.002,.009+pixel,abs(y-leading)))*
          lensBounds*(1.-smoothstep(.92,1.,visor));
        shadeColor += (beam+.43)*leadingEdge;
        float coverage = max(max(lensMask,frameMask),leadingEdge);
        float alpha = wear.z*coverage;
        if (alpha < .001) discard;
        color = vec4(shadeColor*alpha,alpha);
        return;
      }
      float depth = smoothstep(.01,.34,local.z);
      // Reflect the studio ceiling, a narrow strip light and the floor.
      vec3 steel = vec3(.68,.75,.86);
      float sky = smoothstep(-.1,.95,R.y);
      vec3 base = vec3(.041,.044,.052)+steel*(.037+.25*sky)*(.4+.6*depth);
      base += steel*.28*pow(max(0.,dot(R,normalize(vec3(-.68,.72,.02)))),8.);
      base += steel*.57*panel(R,vec3(-.7,.85,-.34),vec2(.61,.064),.081);
      base += steel*.72*panel(R,vec3(-1.,.16,-.68),vec2(.058,.62),.079);
      base += steel*.52*panel(R,vec3(.8,.38,.23),vec2(.11,.62),.12);
      base += steel*.25*panel(R,vec3(.28,.96,.34),vec2(.45,.055),.079);
      float radius = length(local.xy);
      float directionalGrain = .5+.5*sin(dot(local.xy,vec2(520.,170.))+sin(radius*61.)*1.3);
      float anisotropic = pow(max(0.,dot(R,normalize(vec3(-.72,.69,.04)))),20.);
      base += steel*anisotropic*(.018+.045*directionalGrain)*(.25+.75*rim+.35*sky);
      float broadSmudge = .5+.5*sin(local.x*17.+sin(local.y*13.)*1.7)*sin(local.y*19.+sin(local.x*11.));
      base *= 1.-.045*broadSmudge*smoothstep(.2,.8,sky);
      // Sparse micro-scratches catch the ceiling light. They follow no
      // machining pattern, unlike the regular tooling marks.
      float scratchLines = smoothstep(.982,1.,sin(dot(local.xy,vec2(761.,349.))+sin(dot(local.xy,vec2(233.,617.)))*2.6))
        + .6*smoothstep(.978,1.,sin(dot(local.xy,vec2(-419.,887.))+sin(radius*241.)*3.1));
      base += steel*scratchLines*.042*sky*smoothstep(.15,.5,depth);

      float accent = panel(R,vec3(.83,.05,-.91),vec2(.15,.81),.104)
                   + panel(R,vec3(-.47,-.58,-.9),vec2(.51,.09),.13);
      vec3 led = mix(pigment,lamp.rgb,smoothstep(.26,.64,radius));
      if(material==0 || material==1){
        // Heat lens distorts the reflected room near an active socket.
        float warp=bell(radius-.708,.106)*(.14+pressure.x+.32*pressure.y);
        R.xy+=warp*.072*vec2(sin(31.*radius-vfx.y*3.),cos(local.x*22.+vfx.y*2.));
        float band=R.y+.21*R.x+.18*sin(4.*R.x+2.*R.y);
        float reflection=.31*bell(band-.42,.105)+.23*bell(band+.53,.052)
          +.18*bell(band-.82,.04)+.22*bell(R.x+.32*R.y+.62,.056);
        base=.21*base+vec3(.78,.88,1.)*(.009+reflection);
        float rail=R.x+.24*R.z+.68*sin(.57*vfx.y);
        float track=bell(rail,.055)*smoothstep(-.27,.58,R.y);
        base+=vec3(.13,.16,.2)*track+led*.065*bell(rail+.15,.024)*sky;
        accent*=.48;
        // Reflect a moving softbox with separated spectral edges.
        vec2 offsetLight=R.xy-studio.xy;
        float spot=dot(offsetLight,offsetLight);
        float source=studio.z*exp(-spot*15.);
        float fringe=R.y+.21*R.x+.18*sin(4.*R.x+2.*R.y)-.42;
        vec3 edgeRGB=vec3(fringe+.032,fringe,fringe-.032);
        base+=.078*exp(-edgeRGB*edgeRGB*430.)*(.5+.5*sky);
        base+=source*(vec3(.22,.27,.32)+led*.16)+.09*led*pow(max(0.,R.x),4.)*sky;
        float slat=sin(28.*(local.y+.28*local.x)+vfx.y*1.4);
        base+=studio.w*smoothstep(.25,.57,slat)*(.14+.22*sky)*vec3(1.,.75,.48);
        base+=optics.x*(.08+.47*sky+.26*rim);
        base*=1.-.69*optics.w-.19*optics.y;
        accent*=1.-.78*optics.w;
        if(eclipse.w>0.){
          float facing=dot(N.xy,eclipse.xy);
          float key=smoothstep(-.35,.92,facing);
          float edge=pow(1.-clamp(N.z,0.,1.),1.45);
          float crescent=bell(dot(R.xy,eclipse.xy)-.77,.09)*key;
          float jewel=bell(dot(R.xy,vec2(-eclipse.y,eclipse.x)),.074)*crescent;
          vec3 hue=mix(vec3(.36,.035,.88),vec3(.07,.47,1.),key);
          vec3 backlight=hue*(edge*(.28+1.86*key)+crescent*.42)+
            vec3(.76,.94,1.)*(jewel*.85+edge*edge*key*.68);
          base=mix(base,base*.36+backlight*(.66+.66*eclipse.z),eclipse.w);
          accent*=1.-.82*eclipse.w;
          rim*=1.-.76*eclipse.w;
        }
        if(storm.w>0.){
          vec2 axis=storm.xy;
          float side=dot(R.xy,axis);
          float sweep=dot(R.xy,vec2(-axis.y,axis.x))+.14*R.z;
          float rimLight=(.11+.84*rim+.21*sky)*(.36+storm.w);
          vec3 tint=mix(vec3(.29,.08,1.),vec3(.05,.71,1.),.5+.5*side);
          base*=.74;
          base+=rimLight*(tint*(.28+bell(sweep,.245))+.62*bell(sweep-.055,.033));
          float edge=bell(radius-.604,.064)*(.18+lamp.w);
          base+=edge*lamp.rgb*.45;
        }
      }
      base += led*(accent+.066*max(0.,-R.y))*(.88+charge*.55);
      base += rim*mix(led,steel,smoothstep(-.53,.53,N.y-N.x))*.54;
      if (material==0 || material==1) {
        // Physically based key, fill and rim highlights plus a tight
        // clearcoat lobe. Smudged patches scatter light with rougher lobes.
        vec3 viewDir = vec3(0.,0.,1.);
        float smudge2 = .5+.5*sin(local.x*17.+sin(local.y*13.)*1.7)*sin(local.y*19.+sin(local.x*11.));
        float rough = mix(.15,.48,smudge2);

        vec3 F0 = mix(vec3(.52,.58,.68),led,.06);
        vec3 keyDir = normalize(vec3(-.5,.72,.45));
        vec3 spec = ggx(N,viewDir,keyDir,rough,F0)*steel*.38
          + ggx(N,viewDir,normalize(vec3(.68,.28,.55)),min(rough+.1,.9),F0)*steel*.22
          + ggx(N,viewDir,normalize(vec3(.05,-.42,.75)),min(rough+.16,.9),F0)*led*.2;
        spec += ggx(N,viewDir,keyDir,max(rough*.3,.045),vec3(.04))*.38*vec3(.9,.95,1.);
        base = base*.94+spec;

        if (glassK>.001) {
          // Transparent shell: the casing becomes dark tinted glass. Diffuse
          // collapses, specular survives amplified, grazing fresnel edges
          // light up, and the surface reads as a smoked transparent skin.
          float fres = pow(1.-clamp(N.z,0.,1.),2.2);
          vec3 glassSkin = base*.14+spec*1.5+vec3(.6,.78,1.)*fres*.42+led*fres*.12;
          base = mix(base,glassSkin,glassK*.92);
        }
      }
      if (crest>0.) {
        // Split the strip light into a cool specular core and a tinted
        // fringe. Both follow the reflected view as the head turns.
        float horizon = R.y+.32*R.x-.16;
        float line = 1.-smoothstep(.01,.105,abs(horizon));
        float fringe = 1.-smoothstep(0.,.24,abs(horizon+.14));
        base += crest*(line*vec3(.85,.95,1.)+led*(.18+.55*fringe));
        base += caustic*(led*.75+steel*.22);
      }
      if (drive.x>.001) {
        float wave = 1.-smoothstep(.0,.14,abs(radius-drive.y));
        float bevel = 1.-abs(N.z);
        base += led*(.24*bevel+.09*sky+.12*rim)*drive.x;
        base += led*(.15+.48*bevel)*wave*drive.x*(1.+drive.z);
        if (material==1) base = casingLights(base,led,pixel);
      }
      if(material==0 || material==1){
        float socket=bell(radius-.69,.145);
        base+=lamp.rgb*socket*(.055+.28*pressure.y);
        vec2 grain=vec2(local.x+local.y*.38,local.y-.38*local.x);
        float scratch=abs(fract(grain.y*81.)-.5);
        float cuts=smoothstep(.82,1.,fract(sin(floor(grain.y*81.)*33.3)*541.));
        base+=steel*.064*cuts*bell(scratch,.075)*bell(grain.x-.23*sin(floor(grain.y*81.)),.18)*sky;
        float microFade = 1.-smoothstep(.0018,.008,pixel);
        float angle = atan(local.y,local.x+.000001);
        float machining = .55*(.5+.5*sin(radius*720.+sin(angle*8.)*1.7))+
          .45*(.5+.5*sin((local.x*.72-local.y*.31)*540.+sin(local.y*29.)*1.4));
        base += steel*(machining-.5)*.028*microFade*(.35+.65*sky);
        float ticks = smoothstep(.965,.995,.5+.5*cos(angle*48.))*bell(radius-.515,.006);
        base += steel*ticks*.055*microFade*(.25+.75*sky);
        float frontPanel = smoothstep(.04,.22,local.z)*smoothstep(.25,.34,radius)*(1.-smoothstep(.57,.72,radius));
        float panelAngle = fract(angle/.785398+.5)-.5;
        float radialGap = abs(panelAngle)*.785398*radius;
        // Flush traces share the housing seams. The park sequence runs inward.
        float lane = mod(floor(angle/.785398+.5)+8.,8.);
        float route = mechanics.z>0. ? 1.-mechanics.z*1.7+.085*lane :
          fract(mechanics.w-.049*lane);
        float pulseHead = (radius-.26)/.44-route;
        float conductor = bell(radialGap-.016,max(.004,pixel))*frontPanel;
        float current = bell(pulseHead,.062)+.27*bell(pulseHead,.19);
        float activity = max(mechanics.x,mechanics.y)+step(.001,mechanics.z);
        base += (led+.23)*conductor*current*activity*.83*(1.+2.2*glassK);
        float panelSeam = (1.-smoothstep(.0018,.0055,radialGap))*frontPanel;
        float ringSeam = max(1.-smoothstep(.0015,.0048,abs(radius-.365)),
          1.-smoothstep(.0015,.0048,abs(radius-.515)))*frontPanel;
        base = mix(base,vec3(.005,.007,.011),clamp(panelSeam*.11+ringSeam*.095,0.,.2));
        float seamLip = (1.-smoothstep(.001,.006,abs(radialGap-.007)))*frontPanel+
          bell(radius-.365,.006)*frontPanel+bell(radius-.515,.006)*frontPanel;
        base += steel*seamLip*.016*(.35+.65*sky);
        float screwMask = 0.;
        float screwHighlight = 0.;
        float screwSlot = 0.;
        for (int screwIndex=0; screwIndex<4; screwIndex++) {
          float screwAngle = float(screwIndex)*1.570796+.785398;
          vec2 screwCenter = vec2(cos(screwAngle),sin(screwAngle))*.43;
          vec2 screwDelta = local.xy-screwCenter;
          float screwRadius = length(screwDelta);
          float body = 1.-smoothstep(.012,.018,screwRadius);
          screwMask = max(screwMask,body);
          screwHighlight = max(screwHighlight,bell(screwRadius-.015,.0035));
          screwSlot = max(screwSlot,(1.-smoothstep(.0012,.0035,abs(screwDelta.x)))*
            (1.-smoothstep(.011,.017,abs(screwDelta.y)))*body);
        }
        float screwFront = frontPanel*smoothstep(.12,.3,local.z);
        base = mix(base,vec3(.007,.009,.013),screwMask*.18*screwFront);
        base += steel*(screwHighlight*.065+screwSlot*.038)*screwFront;
        float edgeWear = smoothstep(.57,.78,radius)*pow(1.-abs(N.z),1.5);
        base += steel*edgeWear*.045*(.3+.7*sky);
        if (glassK>.001) {
          // Gyroscope core: nested rings precessing around the heart of the
          // machine, revealed through the transparent face. Three hoops at
          // different phases tilt as ellipses around a glowing center mass.
          vec2 gc = local.xy*vec2(1.,1.08);
          float gt = vfx.y;
          float gyro = 0.;
          vec3 gyroCol = vec3(0.);
          for (int ring=0; ring<3; ring++) {
            float fr = float(ring);
            float tilt = sin(gt*(.5+fr*.23)+fr*2.1)*.75;
            float rr = .13+fr*.052;
            vec2 e = vec2(gc.x,gc.y*cos(tilt)-gc.x*sin(tilt)*.4);
            float d = abs(length(e)-rr);
            float hoop = bell(d,.0035);
            float spin = atan(gc.y,gc.x+.00001)*3.+gt*(2.2+fr*.9)*(fr==1.?-1.:1.);
            float bead = .6+.4*sin(spin);
            gyro += hoop*bead;
            gyroCol += hoop*bead*mix(steel*vec3(.5,.62,.8),led,.35+fr*.2);
          }
          float hub = bell(length(gc),.02)*(.8+.2*sin(gt*3.));
          vec3 coreGlow = (led+vec3(.35,.42,.55))*(hub*2.6+gyro*1.5)+gyroCol*2.2;
          float centerMask = 1.-smoothstep(.21,.27,length(gc));
          base = mix(base,base*.2+coreGlow,glassK*centerMask*.92);
          base += coreGlow*glassK*centerMask*1.2;
        }
      }
      if (material>0) {
        vec2 p = abs(local.xy);
        float along = max(max(p.x,p.y),(p.x+p.y)*.70710678);
        float across = min(min(p.x,p.y),abs(p.x-p.y)*.70710678);
        float heat = pressure.x;
        float open = smoothstep(.01,.42,pressure.y);
        if (material==1) {
          float edge = 1.-smoothstep(.689,.736,along);
          base += led*edge*open*(.31+.52*heat);
          // Three recessed louvers. The chrome lip shifts with the opening.
          if (local.z>.14 && along>.735 && along<.86 && across<.106) {
            float vent = mechanics.x*(.81+.19*heat);
            float bay = (1.-smoothstep(.084,.104,across))*smoothstep(.14,.182,local.z);
            float blade = mod(along-.736,.041)-.0205;
            float gap = .001+.011*vent;
            float cut = 1.-smoothstep(gap,gap+max(pixel,.002),abs(blade));
            float edgeLight = bell(blade-gap-.003,max(.002,pixel));
            base = mix(base,vec3(.006,.009,.014)+led*.19*vent,cut*bay);
            base += steel*edgeLight*bay*(.11+.33*vent);
            // Turbine fan internals spinning deep inside the vent bay,
            // visible through the louver gaps: hub, blades and rim shadow.
            vec2 fanUV = vec2(across,along-.795);
            float fr = length(fanUV);
            float fanAng = atan(fanUV.y,fanUV.x+.00001)-phase*2.6;
            float blades = .5+.5*sin(fanAng*7.);
            blades = smoothstep(.18,.72,blades);
            float fanMask = (1.-smoothstep(.044,.052,fr))*cut*bay;
            float hub = 1.-smoothstep(.011,.02,fr);
            float rim = bell(fr-.05,.006);
            vec3 fanColor = steel*(.045+.13*blades)+vec3(.3,.34,.4)*hub*.4+steel*rim*.3;
            base = mix(base,fanColor,fanMask*.92);
            base += steel*blades*fanMask*.05;
          }
          // Copper stator coil behind the cap's window: wound turns with
          // dark rotor core, like the reference electromagnetic pods.
          if (glassK>.001) {
            vec2 cw = vec2(across,along-.915);
            float cr = length(cw*vec2(1.,1.35));
            float window = (1.-smoothstep(.048,.056+pixel,cr))*glassK;
            if (window>.001 && local.z>.12) {
              float ca = atan(cw.y,cw.x+.00001);
              // Wound stator turns: wires run radially, so the striation
              // pattern is angular — individual wire bundles around the ring.
              float wires = .55+.45*sin(ca*36.);
              float wire2 = .8+.2*sin(ca*108.+1.7);
              float ridges = .6+.4*smoothstep(.2,.8,.5+.5*sin(cr*240.));
              float coilR0 = .013, coilR1 = .047;
              float coilBand = smoothstep(coilR0,coilR0+.005,cr)*(1.-smoothstep(coilR1-.005,coilR1,cr));
              vec3 copper = vec3(.85,.38,.13)*(.3+.7*wires*wire2)*ridges;
              copper += vec3(1.,.75,.45)*pow(max(0.,sin(ca-2.2)),3.)*.42; // key light catch
              copper *= .8+.2*sin(cr*900.); // lacquered wire sheen bands
              copper += led*.05;
              copper *= 1.+2.4*glassK; // emissive boost to read through the glass shell
              // Rotor core spinning inside the windings.
              float rotorR = .011;
              float core = 1.-smoothstep(rotorR-.002,rotorR+pixel,cr);
              float spoke = .5+.5*sin(ca*6.-phase*2.6);
              vec3 coreCol = steel*(.06+.14*spoke)+vec3(.02,.03,.05);
              vec3 inside = mix(copper*coilBand,coreCol,core);
              // Dark recess behind everything, glass rim at the window edge.
              vec3 recess = vec3(.008,.01,.014)+led*.04;
              inside = mix(recess,inside,max(coilBand,core));
              base = mix(base,inside,window*.96);
              base += steel*bell(cr-.052,.004)*.4; // chrome rim
              base += vec3(1.,.6,.3)*window*coilBand*turns*.03; // copper glow bleed
            }
          }
          // Copper coolant plumbing: paired tubes snaking along the shell
          // toward the socket, raised above the casing with specular tubes.
          if (glassK>.001) {
            float bend = .03*sin((along-.7)*9.4);
            for (int side2=0; side2<2; side2++) {
              float pc = (side2==0?-1.:1.)*(.072+bend);
              float pd = abs(across-pc);
              float pipeR = .0075;
              float run = smoothstep(.69,.72,along)*(1.-smoothstep(.855,.885,along));
              float tube = (1.-smoothstep(pipeR,pipeR+pixel*1.4,pd))*run*glassK;
              if (tube>.001) {
                float roundness = sqrt(max(0.,1.-(pd/pipeR)*(pd/pipeR)));
                vec3 copperTube = vec3(.72,.33,.12)*(.22+.78*roundness);
                copperTube += vec3(1.,.8,.5)*pow(roundness,6.)*.5;
                copperTube += led*.04*roundness;
                copperTube *= 1.+2.8*glassK;
                base = mix(base,copperTube,tube*.9);
                // pipe shadow on casing
                base *= 1.-.3*(1.-smoothstep(pipeR,pipeR*2.6,pd))*run;
              }
            }
          }
        } else if (material==2) {
          int chamber=int(floor(atan(local.y,local.x+.000001)*1.273239545+8.5))%8;
          float angle=float(chamber)*.785398163;
          float lateral=dot(local.xy,vec2(-sin(angle),cos(angle)));
          vec2 q=vec2(lateral,along-.766)/.084;
          float u=lateral/.15, v=q.y;
          vec4 fluid=coolant[chamber];
          float crossTank=dot(q,vec2(-fluid.y,fluid.x));
          q+=.045*vec2(sin(q.y*6.+fluid.z),sin(q.x*4.-fluid.z))*(.4+heat+open*.5);
          vec4 tank=tankState[chamber];
          float level=dot(q,fluid.xy)-.06-.31*(1.-pressure.y)+2.65*(1.-tank.x)-.044*crossTank*crossTank;
          level-=fluid.w*(sin(3.*crossTank+fluid.z)+.38*sin(6.*crossTank-fluid.z*1.4));
          float aa=clamp(pixel*7.,.022,.11);
          float fill=1.-smoothstep(-aa,aa,level);
          float fire=.46+.5*bell(level+.65,.44)+.21*bell(u,.65);
          float lip=bell(level,.047+aa*.34)+.48*bell(level-.095,.032);
          vec3 hue=mix(led,lamps[(chamber+1)%8].rgb,drive.x*.32*(1.+sin(fluid.z+q.x+v)));
          vec3 liquidColor=hue*(.11+fill*fire)+fill*fire*fire*.28*sqrt(max(hue,vec3(0.)));
          float currentFlow=sin(6.*q.x+fluid.z+2.*sin(4.*v-fluid.z));
          float hot=bell(currentFlow+.55*v,.31)*fill;
          liquidColor+=hot*(.16*hue+.055*vec3(1.,.65,.31));
          liquidColor+=optics.z*vec3(1.,.56,.11)*bell(level-.08-.46*hot,.18)*bell(u+.32*sin(fluid.z),.18);
          liquidColor+=lip*(hue+.29);
          for(int j=0;j<6;j++){
            vec3 drop=bubbles[chamber*6+j];
            if(drop.z<=0.) continue;
            vec2 d=q-drop.xy;
            float rr=length(d);
            float sparkle=bell(rr-drop.z,.024+aa*.2)*(.58+.37*dot(d,fluid.xy)/drop.z)
              +bell(length(d+vec2(.29,-.46)*drop.z),.037);
            liquidColor*=.6+.4*smoothstep(drop.z-aa,drop.z+aa,rr);
            liquidColor+=max(0.,sparkle)*(.63+.4*hue);
          }
          float glass=.48*bell(u+.72+.08*v,.036)+.25*bell(u-.69,.02)+.25*bell(v-.83,.025);
          glass+=.37*(bell(abs(v)-.91,.037)+bell(abs(u)-.92,.03));
          // Small beads on the inner wall, with a highlight and a dark lower rim.
          vec2 beadUV=q*vec2(2.4,2.8);
          vec2 cell=floor(beadUV);
          float seed=fract(sin(dot(cell,vec2(17.7,83.1))+float(chamber))*1234.);
          vec2 bead=fract(beadUV)-vec2(.25+.5*seed,.3+.4*fract(seed*9.));
          float size=.064+.105*seed;
          float dew=smoothstep(.35,.76,seed)*smoothstep(.02,.3,level)*(.48+.5*tank.z);
          glass+=dew*(.4*bell(length(bead)-size,.033)+.73*bell(length(bead+vec2(.04,-.045)),.05));
          liquidColor*=1.+.18*tank.y;
          if(storm.w>0.){
            // Curved discharge paths live in chamber coordinates and refract with the fluid.
            float clock=storm.z*3.8+float(chamber)*2.39;
            float spine=.31*sin(3.2*v+clock)+.14*sin(8.*v-clock*1.3)+.054*sin(23.*v+clock);
            float branch=spine+.41*(v+.21)+.074*sin(11.*v+clock*.52);
            float d=abs(u-spine);
            float core=bell(d,.027+.39*aa)+.53*bell(u-branch,.024+.31*aa)*smoothstep(-.3,.2,v);
            float powerArc=.14+1.41*lamp.w;
            liquidColor=.66*liquidColor+powerArc*(vec3(.68,.92,1.)*core+
              (.83*hue+vec3(.09,.1,.34))*bell(d,.185)+.17*vec3(.28,.09,1.)*bell(u-branch,.29));
          }
          // Sustained high thermal warms the coolant and the chamber metal.
          liquidColor += vec3(1.,.34,.09)*tank.z*fill*.42;
          float transmission=(1.-.61*smoothstep(.69,.98,abs(u)))*(1.-.78*smoothstep(.75,.96,abs(v)));
          base=liquidColor*transmission+.19*base+vec3(glass);
          base += vec3(1.,.3,.08)*tank.z*.12*transmission;
          // Gimbal rings carry the joint: two orthogonal hoops that rotate
          // with the socket swing and hinge, visible behind the glass.
          if (open>.001) {
            vec2 gv = vec2(lateral,along-.765);
            float gr = length(gv);
            float ga = atan(gv.y,gv.x+.00001);
            float ringR = .052;
            float swingA = jointXY.x*2.2, hingeA = jointXY.y*2.2;
            float plane1 = sin(ga*2.-swingA*3.);
            float hoop1 = (1.-smoothstep(.004,.009+pixel,abs(gr-ringR)))*smoothstep(.25,.75,plane1);
            float plane2 = sin(ga*2.+1.57+hingeA*3.);
            float hoop2 = (1.-smoothstep(.003,.008+pixel,abs(gr-ringR*.82)))*smoothstep(.2,.8,plane2);
            vec3 gimbalMetal = steel*(.3+.4*bell(gr-ringR,.003));
            float gy = max(hoop1,hoop2*.85)*open;
            base = mix(base,gimbalMetal+led*.12,gy*.55);
            base += steel*gy*.14;
          }
          // Paired telescoping rods and a toothed rotor behind the chamber glass.
          if (local.z>.05 && open>.001) {
            float rod = abs(abs(lateral)-.084);
            float piston = (1.-smoothstep(.009,.015,rod))*open;
            // The rods genuinely telescope with pod extension: the inner
            // sleeve slides further out of the outer barrel as the joint
            // extends, its seal ring tracking the true extension amount.
            float seal = bell(along-.723-.061*pressure.y,.008);
            float inner = abs(abs(lateral)-.084);
            float innerRod = (1.-smoothstep(.005,.009,inner))*open*smoothstep(.723+.061*pressure.y,.743+.061*pressure.y,along);
            float seal2 = bell(along-.723-.061*pressure.y-.055*podExt,.006);
            vec3 chrome = steel*(.13+.65*bell(rod,.004)+.25*seal);
            base = mix(base,chrome,piston*.9);
            base = mix(base,steel*(.3+.4*seal2),innerRod*.7*podExt);
            vec2 gear = vec2(lateral,along-.765);
            float r = length(gear);
            float theta = atan(gear.y,gear.x+.00001)-phase;
            float teeth = smoothstep(-.26,.26,cos(10.*theta));
            float rim = .037+.009*teeth;
            float wheel = (1.-smoothstep(rim,rim+pixel,r))*open;
            float spokes = smoothstep(.42,.63,cos(5.*theta));
            float metal = max(spokes,max(smoothstep(.026,.031,r),1.-smoothstep(.009,.014,r)));
            vec3 rotor = steel*(.22+.24*cos(theta)+.35*bell(r-.033,.004));
            base = mix(base,rotor+led*.16,wheel*metal*.86);
            base += vec3(1.,.32,.07)*tank.z*wheel*metal*.5;
          }
        } else {
          float bevel = smoothstep(.003,.016,abs(along-.687));
          base = base*(.76+.45*bevel)+steel*.25*bevel;
          float teeth=smoothstep(-.24,.43,cos(105.*across+phase*2.));
          float seam=bell(along-.677,.004);
          base*=.47+.36*teeth;
          base+=steel*(.055+.22*teeth)*bevel+led*(.16+.54*heat+.34*open)*(1.-bevel+seam);
        }
      }
      // Thin-film heat tint on the grazing edges, like anodised titanium.
      float film = pow(1.-abs(N.z),2.2)*(.55+.45*sky);
      vec3 tint = .5+.5*cos(6.2831853*(1.7*dot(N,vec3(.42,.71,0.))+.6*R.x+.05*vfx.y+vec3(0.,.33,.67)));
      base += film*mix(tint,led,.35)*.13;
      if (vfx.x > -.5) {
        // A studio light passes over the shell. Each channel is offset to
        // split its edges like a dispersive lens.
        float s = dot(local.xy,vec2(.78,.62))-mix(-1.25,1.25,vfx.x);
        vec3 offset = vec3(s+.028,s,s-.028);
        float lift = .32+.55*sky+.6*rim;
        base += lift*(exp(-offset*offset*320.)*.85+exp(-s*s*1800.)*.6);
      }
      if (shadow > 0. && abs(local.x) < .71 && abs(local.y-.13) < .4) {
        float outlineD = shieldOutline(local.xy);
        float outsideShadow = exp(-max(outlineD,0.)*30.);
        float insideShade = 1.-smoothstep(-.022,.004,outlineD);
        base *= 1.-.6*shadow*outsideShadow;
        base *= 1.-.55*shadow*insideShade;
      }
      base*=sleepShade;
      if(shellReveal<1.){
        float bandPos=local.x-.32*local.y;
        if(openingID==1)bandPos=2.*length(local.xy-vec2(0.,.09))-1.05;
        if(openingID==2)bandPos=-local.x+.16*sin(8.*local.y+5.*shellReveal);
        if(openingID==3)bandPos=1.95*abs(local.x+.12*local.y)-1.05;
        if(openingID==4)bandPos=-local.y+.14*abs(local.x);
        if(openingID==5)bandPos=local.y+.19*cos(6.*local.x-4.*shellReveal);
        if(openingID==6){
          float rad=length(local.xy);
          bandPos=1.86*rad-.97+.54*sin(2.*atan(local.y,local.x+.0001)+10.*rad-6.*shellReveal)*sin(min(1.,rad)*3.141593);
        }
        if(openingID==7)bandPos=1.39*(abs(local.x)+abs(local.y))-.98;
        if(openingID==8){
          float q=local.y+.18*shellReveal;
          float bolt=.18*local.y+.102*sin(13.*q)+.043*sin(41.*q)+.021*cos(95.*q);
          float branch=.35*max(0.,.18-local.y);
          bandPos=1.6*min(abs(local.x-bolt),abs(local.x-bolt+branch+.045*sin(28.*q)))-.69;
        }
        if(openingID==9)bandPos=1.52*length(local.xy-vec2(.58,-.08))-1.24;
        if(openingID==10){
          float q=local.x+.28-.55*shellReveal;
          bandPos=local.y-.28*bell(q+.06,.054)+.23*bell(q-.035,.052)-.087*bell(q-.15,.068)-.075*sin(8.*q);
        }
        float gap=bandPos+.11*N.x+1.51-3.02*shellReveal;
        float reveal=1.-smoothstep(-.43,.04,gap);
        float glint=(bell(gap,.043)+.23*bell(gap,.16))*(.27+1.32*rim+.46*abs(N.x));
        // Split the reflection into a cyan edge and a violet trailing fringe.
        float phase=local.y*4.7+shellReveal*6.5+gap*13.;
        vec3 prism=.57+.43*cos(phase+vec3(0.,-2.094,2.094));
        prism.b=max(prism.b,.61);
        if(openingID!=0)prism=mix(edgeA,edgeB,.5+.5*cos(phase));
        if(openingID>=6){
          float spark=bell(gap,.017)*(.55+.45*cos(phase*2.));
          glint*=1.42;
          prism+=vec3(.72*spark);
          if(openingID==7 || openingID==9)glint+=.52*bell(gap+.175,.022);
        }
        base=base*reveal+glint*prism+
          edgeA*bell(gap-.061,.014)*(.34+rim)+
          edgeB*bell(gap+.086,.023)*(.31+rim);
      }
      if (local.z > .21 && abs(local.x)<.52 && abs(local.y-.112)<.35) {
        vec3 eyes = lenses(base,local.xy-gaze*vec2(.039,.037),pixel,true,false);
        base = mix(eyes,base,shadow*smoothstep(.6,.98,visor));
      }
      float noise = fract(52.982 * fract(dot(gl_FragCoord.xy,vec2(.06711,.00583))));
      color = vec4(base+(noise-.5)*.009*shellReveal, 1.);
    }`;

  function dispatchShades(detail) {
    bloom.dispatchEvent(new CustomEvent('shades',{detail}));
  }

  function setIconScale(scale) {
    iconScale = scale;
  }

  function restoreIcon() {
    iconScale = 1;
  }

  function projectIcon(out) {
    const rect = bloom.getBoundingClientRect();
    out[0] = rect.left+rect.width/2;
    out[1] = rect.top+rect.height/2;
    return 22;
  }

  function setFlightTarget() {
    if (flight.toFace) {
      flight.target[0] = faceAnchor[0];
      flight.target[1] = faceAnchor[1];
    } else {
      const iconWidth = projectIcon(iconAnchor);
      flight.target[0] = iconAnchor[0];
      flight.target[1] = iconAnchor[1];
      flight.sourceScale = iconWidth/(1.08*facePixelsPerUnit);
    }
  }

  function setFlightSpin(duration) {
    const direction = Math.random() < .5 ? -1 : 1;
    const speed = direction*2*Math.PI*1.06/duration;
    flight.angularVelocity[0] = .22/1.002*speed;
    flight.angularVelocity[1] = .18/1.002*speed;
    flight.angularVelocity[2] = .96/1.002*speed;
  }

  function setFlightTrajectory(toFace, preserveVelocity) {
    flight.toFace = toFace;
    flight.reached = false;
    setFlightTarget();
    const dx = flight.target[0]-flight.position[0];
    const dy = flight.target[1]-flight.position[1];
    const distance = Math.hypot(dx,dy);
    flight.duration = Math.min(.95,(toFace ? .56 : .42)+distance/2700);
    flight.origin.set(flight.position);
    flight.elapsed = 0;
    flight.scaleStart = flight.scale;
    flight.scaleTarget = toFace ? 1 : flight.sourceScale;
    flight.alphaStart = flight.alpha;
    flight.visorStart = flight.visor;
    flight.depthStart = flight.depth;
    flight.phase = flightTravel;
    if (!preserveVelocity) {
      // Push out of the button first, then arc down towards the face.
      flight.velocity[0] = Math.max(1.9*dx,innerWidth*.6)/flight.duration;
      flight.velocity[1] = -Math.min(530,flight.origin[1]*3.4)/flight.duration;
    }
    flight.launchVelocity.set(flight.velocity);
  }

  function beginPutOnFlight() {
    projectFaceAnchor(faceAnchor);
    const iconWidth = projectIcon(iconAnchor);
    flight.sourceScale = iconWidth*iconScale/(1.08*facePixelsPerUnit);
    flight.iconStartScale = iconScale;
    flight.position[0] = iconAnchor[0];
    flight.position[1] = iconAnchor[1];
    flight.velocity[0] = 0;
    flight.velocity[1] = 0;
    flight.quaternion.set(iconQuaternion);
    flight.angularVelocity.fill(0);
    flight.active = true;
    flight.phase = flightEject;
    flight.toFace = true;
    flight.reached = false;
    flight.elapsed = 0;
    flight.ejectElapsed = 0;
    flight.accumulator = 0;
    previous = performance.now();
    flight.depth = 0;
    flight.depthStart = 0;
    flight.scale = flight.sourceScale;
    flight.scaleStart = flight.scale;
    flight.scaleTarget = 1;
    flight.hinge = 1.25;
    flight.hingeVelocity = 0;
    flight.visor = 1;
    flight.visorStart = 1;
    flight.alpha = 1;
    flight.alphaStart = 1;
    setIconScale(iconScale);
    flightElement.classList.add('active');
    drawFlight();
    physicsActive = true;
  }

  function beginTakeoffFlight() {
    takeoffPreludeAt = -Infinity;
    flight.position[0] = faceAnchor[0];
    flight.position[1] = faceAnchor[1];
    flight.quaternion.set(faceQuaternion);
    flight.velocity[0] = -Math.min(420,innerWidth*.55);
    flight.velocity[1] = -Math.min(1750,innerHeight*2.1);
    flight.depth = 0;
    flight.scale = 1;
    flight.hinge = shadeHinge;
    flight.hingeVelocity = 0;
    flight.visor = shadeVisor;
    flight.alpha = shadeAlpha;
    flight.active = true;
    flight.phase = flightTravel;
    flight.elapsed = 0;
    flight.accumulator = 0;
    flight.reached = false;
    setFlightTrajectory(false,true);
    setFlightSpin(flight.duration);
    if (!visorEventSent) dispatchShades('visor');
    visorEventSent = true;
    flightElement.classList.add('active');
    drawFlight();
    physicsActive = true;
  }

  function redirectFlight(toFace) {
    if (flight.phase === flightEject && !toFace) {
      flight.toFace = false;
      finishFlight(performance.now());
      return;
    }
    setFlightTrajectory(toFace,true);
  }

  function stepQuaternion(step) {
    const q = flight.quaternion;
    const wx = flight.angularVelocity[0];
    const wy = flight.angularVelocity[1];
    const wz = flight.angularVelocity[2];
    const x = q[0], y = q[1], z = q[2], w = q[3];
    q[0] += .5*(w*wx+y*wz-z*wy)*step;
    q[1] += .5*(w*wy-x*wz+z*wx)*step;
    q[2] += .5*(w*wz+x*wy-y*wx)*step;
    q[3] += .5*(-x*wx-y*wy-z*wz)*step;
    const length = Math.hypot(q[0],q[1],q[2],q[3]) || 1;
    q[0] /= length;
    q[1] /= length;
    q[2] /= length;
    q[3] /= length;
    const progress = Math.min(1,flight.elapsed/flight.duration);
    if (progress > .75) {
      const align = ramp(progress,.75,1);
      const target = flight.toFace ? faceQuaternion : iconQuaternion;
      slerpQuaternion(q,q,target,Math.min(1,step*36*align));
      const damping = Math.exp(-16*align*step);
      flight.angularVelocity[0] *= damping;
      flight.angularVelocity[1] *= damping;
      flight.angularVelocity[2] *= damping;
    }
  }

  function stepFlight(step) {
    const remaining = flight.duration-flight.elapsed;
    const dt = Math.min(step,remaining);
    flight.elapsed += dt;
    const progress = Math.min(1,flight.elapsed/flight.duration);
    // A cubic Hermite arc matches the current velocity on reversal and
    // lands on the projected bridge of the moving visor without a final snap.
    const u = progress;
    const blend = u*u*(3-2*u);
    const launch = u*(1-u)*(1-u);
    for (let axis=0; axis<2; axis++) {
      const distance = flight.target[axis]-flight.origin[axis];
      const speed = flight.launchVelocity[axis];
      flight.position[axis] = flight.origin[axis]+distance*blend+speed*flight.duration*launch;
      flight.velocity[axis] = distance*6*u*(1-u)/flight.duration+speed*(1-u)*(1-3*u);
    }
    const hingeTarget = flight.toFace ?
      (progress < .35 ? 1.25 : 0) : (progress < .22 ? flight.hinge : 1.25);
    flight.hingeVelocity += (-420*(flight.hinge-hingeTarget)-18*flight.hingeVelocity)*dt;
    flight.hinge += flight.hingeVelocity*dt;
    flight.depth = flight.depthStart*(1-progress)+
      focalLength*(flight.toFace ? .2 : .12)*Math.sin(Math.PI*progress);
    const baseScale = flight.scaleStart+
      (flight.scaleTarget-flight.scaleStart)*ramp(progress,0,1);
    const perspectiveScale = focalLength/(focalLength-flight.depth);
    const peakScale = Math.min(flight.toFace ? 1.55 : 1.25,innerWidth*.56/facePixelsPerUnit);
    const arc = Math.sin(Math.PI*progress);
    flight.scale = baseScale+(peakScale/perspectiveScale-baseScale)*arc;
    flight.alpha = flight.alphaStart+((flight.toFace ? 1 : 0)-flight.alphaStart)*
      (flight.toFace ? ramp(progress,0,.15) : ramp(progress,.95,1));
    const visorDeploy = ramp(progress,0,.12);
    const flightVisor = flight.toFace ? 1-ramp(progress,.86,1) : 1;
    flight.visor = flight.visorStart*(1-visorDeploy)+flightVisor*visorDeploy;
    stepQuaternion(dt);
    if (progress >= 1) flight.reached = true;
  }

  function stepSprings(step) {
    headSpring.offsetVelocity += (-180*headSpring.offset-11*headSpring.offsetVelocity)*step;
    headSpring.offset += headSpring.offsetVelocity*step;
    headSpring.tiltXVelocity += (-180*headSpring.tiltX-11*headSpring.tiltXVelocity)*step;
    headSpring.tiltX += headSpring.tiltXVelocity*step;
    headSpring.tiltYVelocity += (-180*headSpring.tiltY-11*headSpring.tiltYVelocity)*step;
    headSpring.tiltY += headSpring.tiltYVelocity*step;
    headSpring.tiltZVelocity += (-180*headSpring.tiltZ-11*headSpring.tiltZVelocity)*step;
    headSpring.tiltZ += headSpring.tiltZVelocity*step;
    seatSpring.liftVelocity += (-260*seatSpring.lift-9*seatSpring.liftVelocity)*step;
    seatSpring.lift += seatSpring.liftVelocity*step;
    seatSpring.rollVelocity += (-260*seatSpring.roll-9*seatSpring.rollVelocity)*step;
    seatSpring.roll += seatSpring.rollVelocity*step;
    if (Math.abs(headSpring.offset)+Math.abs(headSpring.tiltX)+Math.abs(headSpring.tiltY)+
      Math.abs(headSpring.tiltZ)+Math.abs(seatSpring.lift)+Math.abs(seatSpring.roll) < .001 &&
      Math.abs(headSpring.offsetVelocity)+Math.abs(headSpring.tiltXVelocity)+
      Math.abs(headSpring.tiltYVelocity)+Math.abs(headSpring.tiltZVelocity)+
      Math.abs(seatSpring.liftVelocity)+Math.abs(seatSpring.rollVelocity) < .01) {
      headSpring.offset = headSpring.offsetVelocity = 0;
      headSpring.tiltX = headSpring.tiltXVelocity = 0;
      headSpring.tiltY = headSpring.tiltYVelocity = 0;
      headSpring.tiltZ = headSpring.tiltZVelocity = 0;
      seatSpring.lift = seatSpring.liftVelocity = 0;
      seatSpring.roll = seatSpring.rollVelocity = 0;
    }
  }

  function stepCatch(step) {
    catchVelocity += (-320*(catchScale-1)-14*catchVelocity)*step;
    catchScale += catchVelocity*step;
    if (Math.abs(catchScale-1) < .003 && Math.abs(catchVelocity) < .03) {
      catchScale = 1;
      catchVelocity = 0;
      catchActive = false;
      restoreIcon();
    }
  }

  // Project the rigid body onto a single composited layer. The texture is
  // baked from the visor shader, so launching needs no second GL context.
  function drawFlight() {
    const [x,y,z,w] = flight.quaternion;
    const scale = facePixelsPerUnit*flight.scale*focalLength/(focalLength-flight.depth)/300;
    const a = (1-2*(y*y+z*z))*scale;
    const b = -2*(x*y+w*z)*scale;
    const opening = .23+.77*flight.visor;
    const c = -2*(x*y-w*z)*scale;
    const d = (1-2*(x*x+z*z))*scale;
    const [px,py] = flight.position;
    const lift = (1-opening)*46;
    flightElement.style.transform =
      `translate3d(${px-160-c*lift}px,${py-63-d*lift}px,0) matrix(${a},${b},${c*opening},${d*opening},0,0)`;
    flightElement.style.opacity = flight.alpha;
    flightElement.firstElementChild.style.transform = `rotateY(${flight.hinge}rad)`;
    flightElement.lastElementChild.style.transform = `rotateY(${-flight.hinge}rad)`;
  }

  function updateFlight(now, dt) {
    let justStarted = false;
    if (flight.active || takeoffPreludeAt !== -Infinity) projectFaceAnchor(faceAnchor);
    if (flight.active) {
      setFlightTarget();
      if (!flight.toFace) {
        flight.scaleTarget = flight.sourceScale;
      }
    }
    if (takeoffPreludeAt !== -Infinity) {
      const preludeAge = now-takeoffPreludeAt;
      if (!takeoffFlicked && preludeAge >= 220) {
        takeoffFlicked = true;
        headSpring.tiltYVelocity = -.85;
        headSpring.offsetVelocity = .55;
        physicsActive = true;
      }
      if (preludeAge >= 230) {
        beginTakeoffFlight();
        justStarted = true;
      }
    }
    if (!justStarted && (flight.active || physicsActive || catchActive)) {
      // An overloaded renderer must still show the launch, arc and approach.
      flight.accumulator += (flight.active ? Math.min(dt,68) : dt)/1000;
      const fixed = 1/240;
      while (flight.accumulator >= fixed) {
        if (flight.active && !flight.reached) {
          if (flight.phase === flightEject) {
            flight.ejectElapsed += fixed;
            const progress = Math.min(1,flight.ejectElapsed/.075);
            const pop = progress < .32 ? 1+.35*ramp(progress,0,.32) :
              1.35*(1-ramp(progress,.32,1));
            iconScale = flight.iconStartScale*pop;
            flight.scale = flight.sourceScale*(1+.35*ramp(progress,0,.32));
            if (progress >= 1) {
              setIconScale(0);
              setFlightTrajectory(true,false);
              setFlightSpin(flight.duration);
            }
          } else {
            stepFlight(fixed);
          }
        }
        if (physicsActive) stepSprings(fixed);
        if (catchActive) stepCatch(fixed);
        flight.accumulator -= fixed;
      }
      if (flight.active && flight.phase === flightEject) setIconScale(iconScale);
      if (catchActive) setIconScale(catchScale);
      physicsActive = flight.active || catchActive ||
        Math.abs(headSpring.offset)+Math.abs(headSpring.tiltX)+Math.abs(headSpring.tiltY)+
        Math.abs(headSpring.tiltZ)+Math.abs(seatSpring.lift)+Math.abs(seatSpring.roll)+
        .01*(Math.abs(headSpring.offsetVelocity)+Math.abs(headSpring.tiltXVelocity)+
          Math.abs(headSpring.tiltYVelocity)+Math.abs(headSpring.tiltZVelocity)+
          Math.abs(seatSpring.liftVelocity)+Math.abs(seatSpring.rollVelocity)) > .001;
    }
    if (flight.active && !flight.reached) drawFlight();
  }

  function applyImpactImpulse() {
    impactTime = performance.now();
    for (let fi=0;fi<8;fi++) jointFlinch[fi] = Math.min(1,.5+Math.random()*.6);
    triggerSweep(impactTime);
    disturb(-.36,.15,.46);
    disturb(.36,.15,.46);
    const travel = Math.hypot(flight.target[0]-flight.origin[0],flight.target[1]-flight.origin[1]);
    const impulse = Math.min(1.35,Math.max(.55,travel/650));
    const direction = Math.sign(flight.target[0]-flight.origin[0]) || 1;
    headSpring.offset = -.018*impulse;
    headSpring.tiltX = .024*impulse;
    headSpring.tiltZ = direction*.028*impulse;
    seatSpring.lift = -.018*impulse;
    seatSpring.roll = direction*.035*impulse;
    physicsActive = true;
  }

  function finishFlight(now) {
    flight.active = false;
    flight.reached = false;
    flight.phase = 0;
    flightElement.classList.remove('active');
    if (flight.toFace) {
      restoreIcon();
      shadesOn = true;
      shadesAt = now;
      shadeAgeOffset = .58;
      shadeStartLift = 0;
      shadeStartRoll = 0;
      shadeStartAlpha = 1;
      shadeStartHinge = 0;
      shadeStartVisor = 0;
      shadeHudX = 0;
      shadeHudY = 0;
      shadeGlint = 9;
      visorEventSent = false;
      lockEventSent = false;
      hudIdle = false;
      nextHudPingAt = -Infinity;
      hudPingAt = -Infinity;
      impactEventSent = true;
      impactImpulsePending = true;
      dispatchShades('impact');
    } else {
      shadesOn = false;
      shadesAt = -Infinity;
      shadeAgeOffset = 0;
      shadeLift = 0;
      shadeRoll = 0;
      shadeAlpha = 0;
      shadeHinge = 1.25;
      shadeVisor = 0;
      catchScale = 1.4;
      catchVelocity = -2;
      catchActive = true;
      physicsActive = true;
      setIconScale(catchScale);
      dispatchShades('catch');
    }
  }

  function renderer() {
    const program = createShaderProgram(gl, vertex, fragment);
    function meshBuffer(data) {
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER,data.vertices,gl.STATIC_DRAW);
      for (const [name, offset] of [['position',0],['normal',12]]) {
        const id = gl.getAttribLocation(program,name);
        gl.enableVertexAttribArray(id);
        gl.vertexAttribPointer(id,3,gl.FLOAT,false,24,offset);
      }
      if (data.parts) {
        const part = gl.getAttribLocation(program,'part');
        gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER,data.parts,gl.STATIC_DRAW);
        gl.enableVertexAttribArray(part);
        gl.vertexAttribPointer(part,1,gl.UNSIGNED_BYTE,false,0,0);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,data.indices,gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      return {vao,count:data.indices.length};
    }
    const shell = meshBuffer(mesh());
    const shades = meshBuffer(shadesMesh());
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    const locations = {};
    for (const key of ['rotation','offset','gaze','lids','residual','lensMotor','facetDrive','charge','focus','scan','power','pigment','layer','wear','glint','shadow','hinge','visor','hud','vfx','mechanics','studio','optics','storm','eclipse','eyeFx','weatherFx','glassK']) {
      locations[key] = gl.getUniformLocation(program,key);
    }
    locations.palms = gl.getUniformLocation(program,'palms[0]');
    locations.joints = gl.getUniformLocation(program,'joints[0]');
    locations.neckRot = gl.getUniformLocation(program,'neckRot');
    locations.expressionLED = gl.getUniformLocation(program,'expressionLED');
    locations.sleepShade=gl.getUniformLocation(program,'sleepShade');
    for(const key of ['openingID','edgeA','edgeB'])locations[key]=gl.getUniformLocation(program,key);
    locations.shellReveal=gl.getUniformLocation(program,'shellReveal');
    locations.cameraDepth=gl.getUniformLocation(program,'cameraDepth');
    locations.projectionScale=gl.getUniformLocation(program,'projectionScale');
    locations.tankState=gl.getUniformLocation(program,'tankState[0]');
    locations.coolant = gl.getUniformLocation(program,'coolant[0]');
    locations.bubbles = gl.getUniformLocation(program,'bubbles[0]');
    locations.lamps = gl.getUniformLocation(program,'lamps[0]');
    locations.drive = gl.getUniformLocation(program,'drive');
    locations.collars = gl.getUniformLocation(program,'collars[0]');
    locations.actuators = gl.getUniformLocation(program,'actuators[0]');
    locations.liquid = gl.getUniformLocation(program,'liquid');
    let uploadedWaveRevision = -1;
    const wavesTexture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D,wavesTexture);
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,grid,grid);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    const post = createPost();
    // Render into a multisampled HDR target, then build a bloom pyramid,
    // an anamorphic streak and light shafts from the brightest emitters.
    function createPost() {
      const hdr = !!gl.getExtension('EXT_color_buffer_float');
      const format = hdr ? gl.RGBA16F : gl.RGBA8;
      const counts=gl.getInternalformatParameter(gl.RENDERBUFFER,format,gl.SAMPLES);
      const msaaCount=Array.from(counts||[]).find(n=>n>0&&n<=4)||0;
      let samples=0,allocatedTier=-1;
      const quad = `#version 300 es
        out vec2 uv;
        void main() {
          uv = vec2(gl_VertexID&1,gl_VertexID>>1)*2.;
          gl_Position = vec4(uv*2.-1.,0.,1.);
        }`;
      const head = `#version 300 es
        precision highp float;
        in vec2 uv;
        uniform sampler2D source;
        uniform vec2 texel;
        out vec4 color;
        float peak(vec3 c) { return max(c.r,max(c.g,c.b)); }
        // Half-float targets keep NaN and Inf, which blur into whole blocks.
        vec3 safe(vec3 c) {
          bool bad = any(isnan(c)) || any(isinf(c)) || !(c.r+c.g+c.b < 1e4);
          return bad ? vec3(0.) : clamp(c,0.,16.);
        }
      `;
      function program(body) {
        const id = createShaderProgram(gl,quad,head+body);
        const cache = new Map();
        return {id,samplersSet:false,loc(name) {
          if (!cache.has(name)) cache.set(name,gl.getUniformLocation(id,name));
          return cache.get(name);
        }};
      }
      // Soft-knee threshold that favours coloured light over white reflections.
      const prefilter = program(`
        uniform float threshold;
        void main() {
          vec3 c = safe(texture(source,uv+texel*vec2(-.5,-.5)).rgb)+safe(texture(source,uv+texel*vec2(.5,-.5)).rgb)
                 + safe(texture(source,uv+texel*vec2(-.5,.5)).rgb)+safe(texture(source,uv+texel*vec2(.5,.5)).rgb);
          c *= .25;
          float top = peak(c);
          float chroma = top-min(c.r,min(c.g,c.b));
          float knee = .2;
          float soft = clamp(top-threshold+knee,0.,2.*knee);
          soft = soft*soft/(4.*knee);
          float weight = max(soft,top-threshold)/max(top,.0001);
          color = vec4(c*weight*(.1+.9*smoothstep(.06,.45,chroma)),1.);
        }`);
      const down = program(`
        void main() {
          vec3 c = texture(source,uv).rgb*4.;
          c += texture(source,uv-texel).rgb+texture(source,uv+texel).rgb;
          c += texture(source,uv+vec2(texel.x,-texel.y)).rgb+texture(source,uv-vec2(texel.x,-texel.y)).rgb;
          color = vec4(c*.125,1.);
        }`);
      const up = program(`
        uniform sampler2D base;
        void main() {
          vec2 o = texel*.5;
          vec3 c = texture(source,uv+vec2(-2.*o.x,0.)).rgb+texture(source,uv+vec2(2.*o.x,0.)).rgb
                 + texture(source,uv+vec2(0.,-2.*o.y)).rgb+texture(source,uv+vec2(0.,2.*o.y)).rgb;
          c += 2.*(texture(source,uv+vec2(-o.x,o.y)).rgb+texture(source,uv+o).rgb
                 + texture(source,uv+vec2(o.x,-o.y)).rgb+texture(source,uv-o).rgb);
          color = vec4(texture(base,uv).rgb+c/12.,1.);
        }`);
      const streak = program(`
        uniform float stride;
        uniform float isolate;
        void main() {
          vec3 sum = vec3(0.);
          float total = 0.;
          for (int i = -8; i <= 8; i++) {
            float w = exp(-abs(float(i))*.3);
            vec3 c = texture(source,uv+vec2(float(i)*stride*texel.x,0.)).rgb;
            sum += c*w*mix(1.,smoothstep(.12,.45,peak(c)),isolate);
            total += w;
          }
          color = vec4(sum/total,1.);
        }`);
      const rays = program(`
        uniform vec2 focus;
        void main() {
          vec2 march = (uv-focus)*(.62/28.);
          vec2 p = uv;
          float decay = 1.;
          vec3 sum = vec3(0.);
          for (int i = 0; i < 28; i++) {
            p -= march;
            vec3 c = texture(source,p).rgb;
            sum += c*smoothstep(.08,.4,peak(c))*decay;
            decay *= .935;
          }
          color = vec4(sum*.1,1.);
        }`);
      const composite = program(`
        uniform sampler2D bloom;
        uniform sampler2D flare;
        uniform sampler2D shafts;
        uniform vec3 strength;
        uniform vec3 rhythm;
        uniform vec3 tint;
        uniform vec4 leftEye, rightEye;
        vec3 lensFlare(vec4 emitter) {
          if (emitter.z<.003) return vec3(0.);
          vec2 p = uv-emitter.xy;
          float line = abs(p.y+.022*p.x);
          float streak = exp(-line*380.-abs(p.x)*12.);
          vec2 ghost = p+(.5+emitter.w)*(emitter.xy-.5);
          float halo = exp(-abs(length(ghost)-.039)*244.);
          return emitter.z*(streak*mix(tint,vec3(1.),.56)*.68+halo*vec3(.034,.058,.083));
        }
        uniform vec2 focus;
        void main() {
          vec2 d = uv-focus;
          vec4 base = texture(source,uv);
          base.rgb = safe(base.rgb);
          base.a = isnan(base.a) ? 0. : clamp(base.a,0.,1.);
          float edge = smoothstep(0.,.16,uv.x)*smoothstep(0.,.16,1.-uv.y);
          vec3 glow = texture(bloom,uv).rgb*strength.x;
          if(strength.y>0.)glow+=texture(flare,uv).rgb*strength.y*mix(vec3(.55,.78,1.),tint,.5);
          if(strength.z>0.)glow+=texture(shafts,uv).rgb*strength.z*mix(tint,vec3(1.),.25);
          if (rhythm.x>0. && base.a<1.) {
            vec2 axis = vec2(cos(rhythm.y),sin(rhythm.y));
            vec2 beam = abs(vec2(dot(axis,d),dot(vec2(-axis.y,axis.x),d)));
            float spread = min(beam.x,beam.y)/max(.01,max(beam.x,beam.y));
            float fade = 1.-smoothstep(.32,.58,length(d));
            glow += mix(tint,vec3(.36,.62,1.),step(beam.y,beam.x))*
              exp(-spread*spread*46.)*fade*(1.-base.a)*(.14+.24*rhythm.z);
          }
          glow += lensFlare(leftEye)+lensFlare(rightEye);
          vec3 c = base.rgb+safe(glow)*edge;
          c = mix(c,.78+.22*(1.-exp(-(c-.78)/.22)),step(.78,c));
          color = vec4(c,max(base.a,min(1.,peak(c))));
        }`);
      let width = 0, height = 0, ready = false, msaa, scene, chain = [];
      const owned = [];
      function target(w,h) {
        const t = gl.createTexture();
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D,t);
        gl.texStorage2D(gl.TEXTURE_2D,1,format,w,h);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
        const fb = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,t,0);
        owned.push(t,fb);
        return {t,fb,w,h};
      }
      function allocate(tier) {
        for (const item of owned.splice(0)) {
          if (item instanceof WebGLTexture) gl.deleteTexture(item);
          else if (item instanceof WebGLRenderbuffer) gl.deleteRenderbuffer(item);
          else gl.deleteFramebuffer(item);
        }
        width = canvas.width;
        height = canvas.height;
        allocatedTier=tier;
        samples=allocatedTier>=2 || devicePixelRatio>=2 ? 0 : msaaCount;
        scene = target(width,height);
        ready = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        msaa = samples ? gl.createFramebuffer() : scene.fb;
        if (samples) owned.push(msaa);
        gl.bindFramebuffer(gl.FRAMEBUFFER,msaa);
        for (const [attachment, store] of [[gl.COLOR_ATTACHMENT0,format],[gl.DEPTH_ATTACHMENT,gl.DEPTH_COMPONENT24]]) {
          if (!samples && attachment===gl.COLOR_ATTACHMENT0) continue;
          const buffer = gl.createRenderbuffer();
          gl.bindRenderbuffer(gl.RENDERBUFFER,buffer);
          gl.renderbufferStorageMultisample(gl.RENDERBUFFER,samples,store,width,height);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER,attachment,gl.RENDERBUFFER,buffer);
          owned.push(buffer);
        }
        ready = ready && gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        const level = shift => target(Math.max(1,width>>shift),Math.max(1,height>>shift));
        const start=allocatedTier===3?3:allocatedTier>=1?2:1;
        const levels = [start,start+1,start+2,start+3].map(level);
        chain = {down:levels,up:[start,start+1,start+2].map(level),streak:[level(start+1),level(start+1)],rays:level(start+1)};
        gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      }
      function pass(shader, output, inputs, values = {}) {
        gl.useProgram(shader.id);
        gl.bindFramebuffer(gl.FRAMEBUFFER,output ? output.fb : null);
        gl.viewport(0,0,output ? output.w : width,output ? output.h : height);
        let unit = 1;
        for (const name in inputs) {
          const input=inputs[name];
          gl.activeTexture(gl.TEXTURE0+unit);
          gl.bindTexture(gl.TEXTURE_2D,input.t);
          if (!shader.samplersSet) gl.uniform1i(shader.loc(name),unit);
          unit++;
          if (name === 'source') gl.uniform2f(shader.loc('texel'),1/input.w,1/input.h);
        }
        shader.samplersSet=true;
        for (const name in values) {
          const value=values[name];
          const id = shader.loc(name);
          if (typeof value === 'number') gl.uniform1f(id,value);
          else gl[['uniform2fv','uniform3fv','uniform4fv'][value.length-2]](id,value);
        }
        gl.drawArrays(gl.TRIANGLES,0,3);
      }
      return {
        begin() {
          const tier = hero ? 3 : devicePixelRatio>=2 ? 2 : Math.min(2,pacing.tier);
          if (canvas.width !== width || canvas.height !== height || allocatedTier!==tier) allocate(tier);
          if (!ready) return false;
          gl.bindFramebuffer(gl.FRAMEBUFFER,msaa);
          return true;
        },
        finish(focus, tint, flare) {
          if (samples) {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER,msaa);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,scene.fb);
            gl.blitFramebuffer(0,0,width,height,0,0,width,height,gl.COLOR_BUFFER_BIT,gl.NEAREST);
            gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER,[gl.COLOR_ATTACHMENT0,gl.DEPTH_ATTACHMENT]);
          } else {
            gl.invalidateFramebuffer(gl.FRAMEBUFFER,[gl.DEPTH_ATTACHMENT]);
          }
          gl.disable(gl.DEPTH_TEST);
          gl.disable(gl.BLEND);
          gl.bindVertexArray(null);
          const {down: d, up: u} = chain;
          pass(prefilter,d[0],{source:scene},{threshold:.56});
          const moving=hero && bootAge>=1.18;
          const depth=hero?2:d.length;
          for (let i = 1; i < depth; i++) pass(down,d[i],{source:d[i-1]});
          for (let i = depth-2; i >= 0; i--) pass(up,u[i],{source:i === depth-2 ? d[i+1] : u[i+1],base:d[i]});
          if(flare>0){
            pass(streak,chain.streak[0],{source:d[1]},{stride:1.6,isolate:1});
            pass(streak,chain.streak[1],{source:chain.streak[0]},{stride:7,isolate:0});
            pass(rays,chain.rays,{source:d[1]},{focus});
          }
          pass(composite,null,{source:scene,bloom:u[0],flare:chain.streak[1],shafts:chain.rays},
            {strength:[moving?.21:.135,1.1*flare,.27*flare],
              rhythm:[0,.41*Math.sin(elapsed*.95),0],tint,focus,leftEye,rightEye});
          gl.activeTexture(gl.TEXTURE0);
          gl.enable(gl.DEPTH_TEST);
        }
      };
    }
    function drawFaceShades() {
      if (shadeAlpha <= 0) return;
      gl.uniform1f(locations.layer,1);
      gl.uniform3f(locations.wear,shadeLift,shadeRoll,shadeAlpha);
      gl.uniform1f(locations.glint,shadeGlint);
      gl.uniform1f(locations.hinge,shadeHinge);
      gl.uniform1f(locations.shadow,shadeAlpha*(1-ramp(shadeLift,0,.25)));
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
      gl.bindVertexArray(shades.vao);
      gl.drawElements(gl.TRIANGLES,shades.count,gl.UNSIGNED_SHORT,0);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(null);
    }
    const focus = new Float32Array(2);
    const leftEye = flareEyes.subarray(0,4);
    const rightEye = flareEyes.subarray(4);
    function projectFocus() {
      const m = rotation;
      const x = m[3]*.112+m[6]*.3, y = m[4]*.112+m[7]*.3, z = m[5]*.112+m[8]*.3;
      const w = 1-z/cameraDistance;
      const [left, bottom, side] = sceneViewport;
      for (let k=0;k<8;k+=4) {
        flareEyes[k] = (left+flareEyes[k]*side)/canvas.width;
        flareEyes[k+1] = (bottom+flareEyes[k+1]*side)/canvas.height;
      }
      focus[0] = (left+((x*modelScale+faceState.offset[0]*w)/w*.5+.5)*side)/canvas.width;
      focus[1] = (bottom+((y*modelScale+faceState.offset[1]*w)/w*.5+.5)*side)/canvas.height;
    }
    return function paint() {
      const u = locations;
      const posted = post.begin();
      gl.useProgram(program);
      gl.activeTexture(gl.TEXTURE0);
      gl.viewport(...sceneViewport);
      gl.uniform3fv(u.palms,palms);
      gl.uniform4fv(u.expressionLED,expressionLED);
      gl.uniform4fv(u.eyeFx,faceState.fx);
      gl.uniform1f(u.glassK,glassK);
      gl.uniform2fv(u.residual,afterLight);
      const introLens = eyeTime < 3.29;
      const driveLens = introLens ? beat(eyeTime,.48,.83,1.58,2.03)+beat(eyeTime,2.34,2.58,2.92,3.28)
        : ramp(Math.max(faceState.focus,faceState.fx[0]),.14,.88);
      const lockLens = introLens ? (eyeTime<2.2 ? ramp(eyeTime,.62,1.34) : ramp(eyeTime,2.36,2.73)) : driveLens;
      const snapLens = introLens ? beat(eyeTime,1.22,1.34,1.37,1.59)+beat(eyeTime,2.64,2.73,2.79,3.04) : 0;
      const motif=cues[openingID];
      gl.uniform2f(u.facetDrive,introLens?.38+.035*motif[4]:.6,introLens?Math.sign(motif[5]):1);
      gl.uniform3f(u.lensMotor,reduce.matches?0:driveLens,lockLens,snapLens);
      gl.uniform2f(u.lids,1-shutter[0],1-shutter[1]);
      gl.uniform2fv(u.gaze,faceState.gaze);
      gl.uniform1f(u.charge,faceState.charge);
      gl.uniform1f(u.focus,faceState.focus);
      gl.uniform1f(u.scan,faceState.scan);
      gl.uniform1f(u.power,faceState.power*beamBoost);
      gl.uniformMatrix3fv(u.rotation,false,rotation);
      gl.uniform2fv(u.offset,faceState.offset);
      gl.uniform2fv(u.collars,collars);
      gl.uniform4fv(u.joints,joints);
      gl.uniformMatrix3fv(u.neckRot,false,neckMatrix);
      gl.uniform4fv(u.actuators,actuators);
      gl.uniform4fv(u.weatherFx,weatherNow);
      gl.uniform1i(u.liquid,liquid);
      if (liquid && uploadedWaveRevision!==waveRevision) {
        gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,grid,grid,gl.RGBA,gl.UNSIGNED_BYTE,flow);
        uploadedWaveRevision=waveRevision;
      }
      gl.uniform2fv(u.hud,faceState.hud);
      gl.uniform1f(u.visor,shadeVisor);
      gl.uniform1f(u.shadow,shadeAlpha*(1-ramp(shadeLift,0,.25)));
      gl.uniform3fv(u.pigment,amberMix>.01?pigmentShifted:center);
      gl.uniform1f(u.cameraDepth,cameraDistance);
      gl.uniform1f(u.projectionScale,modelScale);
      gl.uniform1f(u.sleepShade,sleepShade);
      gl.uniform1f(u.shellReveal,shellReveal);
      if(shellReveal<1){
        gl.uniform1i(u.openingID,openingID);
        gl.uniform3fv(u.edgeA,openingColors,0,3);gl.uniform3fv(u.edgeB,openingColors,3,3);
      }
      gl.uniform4fv(u.tankState,tankState);
      gl.uniform4fv(u.coolant,coolant);
      gl.uniform3fv(u.bubbles,bubbles);
      gl.uniform4fv(u.lamps,ring);
      gl.uniform3fv(u.drive,drive);
      gl.uniform4fv(u.vfx,vfx);
      gl.uniform4fv(u.mechanics,mechanics);
      gl.uniform4fv(u.studio,studio);gl.uniform4fv(u.optics,optics);gl.uniform4fv(u.storm,storm);gl.uniform4fv(u.eclipse,eclipse);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform1f(u.layer,0);
      gl.uniform3f(u.wear,0,0,1);
      gl.uniform1f(u.glint,9);
      gl.bindVertexArray(shell.vao);
      gl.drawElements(gl.TRIANGLES,shell.count,gl.UNSIGNED_SHORT,0);
      if (!flight.active) drawFaceShades();
      gl.bindVertexArray(null);
      if (posted) {
        projectFocus();
        post.finish(focus,center,vfx[2]+.22*drive[0]+.32*optics[0]);
      }
      if(!canvas.classList.contains('live'))canvas.classList.add('live');
    };
  }

  // WebGL can be disabled or its context can be lost. Rasterize the same
  // triangles on the CPU, with a depth buffer for the shell and visor.
  const afterLight = new Float32Array(2);
  const shutter = [0,0], flapVelocity = [0,0];
  // Damped hinge with magnetic pull near the closed stop.
  function moveFlaps(dt) {
    for (let i=0;i<2;i++) {
      afterLight[i] = reduce.matches ? 0 : Math.max(afterLight[i]*Math.exp(-dt/78),faceState.power*ramp(1-shutter[i],.02,.29));
      const target = 1-ramp(faceState.lids[i],.035,.48);
      if (reduce.matches || !paintedAt) {
        shutter[i] = target;
        flapVelocity[i] = 0;
        continue;
      }
      for (let left=dt;left>0;left-=5) {
        const step = Math.min(5,left)/1000;
        const strength = target > shutter[i] ? 94 : 72;
        const pull = target>.96 && shutter[i]>.72 ? 280 : 0;
        flapVelocity[i] += step*((target-shutter[i])*strength*strength-1.5*strength*flapVelocity[i]+pull);
        shutter[i] += flapVelocity[i]*step;
        if (shutter[i] <= 0 || shutter[i] >= 1) {
          shutter[i] = Math.min(1,Math.max(0,shutter[i]));
          flapVelocity[i] = 0;
        }
      }
    }
  }

  function softwareRenderer(surface) {
    const context = surface.getContext('2d',{willReadFrequently:true});
    const shell = mesh(true);
    const shield = shadesMesh();
    const projected = new Float32Array(shell.vertices.length);
    let image, depth, radiance, side, samples;
    // Keep LED highlights above display white until the final exposure pass.
    const exposure = new Uint8ClampedArray(4096);
    for (let i=0;i<exposure.length;i++) {
      exposure[i] = i<155 ? i : 255-100*Math.exp((155-i)/100);
    }
    let sweepX = 0, sweepY = 0;
    // Cache the fixed studio lights in view-normal space. The normals rotate
    // with the mesh, so the reflections move without tracing per-pixel rays.
    function studioMap(metal) {
      const table = new Float32Array(256*256);
      const f0 = metal ? .53 : .045;
      const rough = metal ? .36 : .22;
      const alpha2 = rough**4;
      const k = (rough+1)**2/8;
      for (let row=0;row<256;row++) {
        for (let col=0;col<256;col++) {
          const x = col/127.5-1, y = row/127.5-1;
          const z = Math.sqrt(Math.max(0,1-x*x-y*y));
          const rx = 2*x*z, ry = 2*y*z;
          const facing = Math.max(0,-.48*x+.64*y+.6*z);
          // GGX distribution, Smith visibility and Schlick Fresnel.
          const nh = Math.max(0,(-.48*x+.64*y+1.6*z)/Math.sqrt(3.2));
          const distribution = alpha2/(Math.PI*(1+(alpha2-1)*nh*nh)**2);
          const visibility = .25/((z*(1-k)+k)*(facing*(1-k)+k));
          const fresnel = f0+(1-f0)*(1-Math.sqrt(.8))**5;
          const key = distribution*visibility*fresnel*facing;
          const edge = f0+(1-f0)*(1-z)**5;
          const width = metal ? .14 : .07;
          const window = bell(rx+.67-.21*ry,width)*ramp(ry,-.52,.18);
          const ceiling = bell(ry-.76,.095)*bell(rx+.12,.58);
          const returnLight = bell(rx-.82,.075)*bell(ry+.23,.56);
          const floor = bell(ry+.65,.19)*.09;
          const room = .014+.043*Math.max(0,ry)+window*1.23+ceiling+returnLight*.59+floor;
          const diffuse = metal ? 0 : .0018+.006*facing;
          table[row*256+col] = 255*Math.sqrt(diffuse+edge*room+.11*key);
        }
      }
      return table;
    }
    const titanium = studioMap(true);
    const ceramicCoat = studioMap(false);
    const armFinish = new Float32Array(8);
    const eyeLip = new Float32Array(2);
    const hingeTilt = new Float32Array(2);
    const eyeFlux = new Float32Array(2);
    function prepareLighting() {
      for (let i=0;i<8;i++) armFinish[i] = travel[i]/.17;
      for (let i=0;i<2;i++) {
        const angle = (1-shutter[i])*Math.PI/2;
        eyeLip[i] = .058-.116*Math.cos(angle);
        hingeTilt[i] = Math.sin(2*angle);
        eyeFlux[i] = faceState.power*ramp(1-shutter[i],.01,.46);
      }
    }

    function resize() {
      const width = bloom.getBoundingClientRect().width;
      if (!width) return;
      // Keep at least one sample per CSS pixel at normal display sizes.
      // Reserve extra detail for the opening close-up and high-density phones.
      const density = Math.min(2,Math.max(1.2,devicePixelRatio));
      const budget = [736,640,560,512][pacing.tier];
      const limit = Math.max(budget,Math.min(768,Math.ceil(width)));
      const size = hero ? Math.min(1024,Math.ceil(width*hero.scale*2.4)) : Math.min(limit,Math.ceil(width*density));
      const bounds = getComputedStyle(surface);
      if(size===side && surface.width===Math.round(parseFloat(bounds.width)*side/width) &&
        surface.height===Math.round(parseFloat(bounds.height)*side/width)) return;
      side = size;
      surface.width = Math.round(parseFloat(bounds.width)*side/width);
      surface.height = Math.round(parseFloat(bounds.height)*side/width);
      image = context.createImageData(surface.width,surface.height);
      radiance = new Float32Array(image.data.length);
      samples = new Uint8Array(surface.width*surface.height);
      depth = new Float32Array(surface.width*surface.height);
    }

    // Match the GPU's bilinear filtering between neighboring wave samples.
    function sampleFlow(x,y,channel) {
      const u = mid+x*gridScale, v = mid+y*gridScale;
      const col = Math.floor(u), row = Math.floor(v);
      const dx = u-col, dy = v-row;
      const a = 4*(row*grid+col)+channel, b = a+4*grid;
      const top = flow[a]+dx*(flow[a+4]-flow[a]);
      const bottom = flow[b]+dx*(flow[b+4]-flow[b]);
      return top+dy*(bottom-top)-128;
    }

    function project(vertices, parts, glasses) {
      const r = rotation;
      const cx = side*.5*(1+faceState.offset[0]);
      const cy = side*.5*(1-faceState.offset[1]);
      const cos = Math.cos(shadeRoll), sin = Math.sin(shadeRoll);
      for (let i=0; i<vertices.length; i+=6) {
        let x = vertices[i], y = vertices[i+1], z = vertices[i+2];
        if (glasses) {
          const arm = Math.max(0,Math.abs(x)-.41);
          x -= Math.sign(x)*arm*(1-Math.cos(shadeHinge));
          z -= arm*Math.sin(shadeHinge);
          const turned = x*cos-(y-.11)*sin;
          y = x*sin+(y-.11)*cos+.11+shadeLift;
          x = turned;
        } else if (parts[i/6]) {
          const part = parts[i/6]-1;
          const sector = Math.floor(part/3);
          let shift = 0;
          if (part%3===0) shift = travel[sector];
          if (part%3===2) shift = collars[sector*2];
          x += axes[sector][0]*shift;
          y += axes[sector][1]*shift;
          if(part%3!==2 && (sector===1 || sector===3)){
            const k=sector===3?0:3;
            const u=part%3===0?1:Math.max(0,Math.min(1,((Math.abs(x)+Math.abs(y))*.70710678-.65)/.238));
            x+=palms[k]*u;y+=palms[k+1]*u;z+=palms[k+2]*u;
          }
        }
        const distance = r[2]*x+r[5]*y+r[8]*z;
        const scale = side*.5*modelScale/(1-distance/cameraDistance);
        projected[i] = cx+scale*(r[0]*x+r[3]*y+r[6]*z);
        projected[i+1] = cy-scale*(r[1]*x+r[4]*y+r[7]*z);
        projected[i+2] = distance;
        let nx = vertices[i+3], ny = vertices[i+4];
        const nz = vertices[i+5];
        if (liquid && !glasses && !parts[i/6]) {
          const strength = Math.sqrt(nx*nx+ny*ny+nz*nz)*.75/255;
          nx -= sampleFlow(x,y,0)*strength;
          ny -= sampleFlow(x,y,1)*strength;
        }
        const length = Math.sqrt(nx*nx+ny*ny+nz*nz) || 1;
        projected[i+3] = (r[0]*nx+r[3]*ny+r[6]*nz)/length;
        projected[i+4] = (r[1]*nx+r[4]*ny+r[7]*nz)/length;
        projected[i+5] = (r[2]*nx+r[5]*ny+r[8]*nz)/length;
      }
    }

    function engrave(x,y){
      const u=x*1000,v=y*1000;
      if(v<167 || v>249)return 0;
      let dist=100;
      for(const [a,b,c,d] of signatureLines){
        const dx=c-a,dy=d-b;
        const k=Math.max(0,Math.min(1,((u-a)*dx+(v-b)*dy)/(dx*dx+dy*dy)));
        dist=Math.min(dist,Math.hypot(u-a-k*dx,v-b-k*dy));
      }
      return 1-ramp(dist,1.2,5.5);
    }

    function shade(index,x,y,z,nx,ny,nz,front,glasses,part) {
      const pixels = radiance;
      const rim = (1-nz)**3;
      const rx = 2*nx*nz, ry = 2*ny*nz;
      const sky = Math.max(0,ry);
      const ceramic = !part && !glasses;
      const material = ceramic ? ceramicCoat : titanium;
      const grainLine = (y-.21*x)*210;
      const grain = ceramic ? 0 : Math.sin(grainLine+.36*Math.sin(63*x))*Math.sin(grainLine*.29);
      const col = Math.max(0,Math.min(255,Math.round(127.5*(1+nx))));
      const row = Math.max(0,Math.min(255,Math.round(127.5*(1+ny)+grain*1.45)));
      const panelOffset = rx*sweepX+ry*sweepY-.49;
      const width = ceramic ? .0007 : .004;
      const movingLight = width/(width+panelOffset*panelOffset)*(.26+.74*sky);
      let steel = material[256*row+col]+movingLight*(ceramic ? 54 : 94)+rim*35;
      if (!ceramic) steel *= 1+.06*grain;
      let light = Math.max(0,-ry)*.2+Math.max(0,nx-ny)*rim*.88;
      light += Math.max(0,nx-.77)*2*Math.max(0,1-Math.abs(ny));
      let white = 0;
      let reveal=1,redEdge=0,greenEdge=0,blueEdge=0;
      if(shellReveal<1){
        const gap=openingGap(x,y,nx);
        reveal=1-ramp(gap,-.43,.04);
        const glint=255*(bell(gap,.043)+.23*bell(gap,.16))*(.27+1.32*(1-Math.min(1,Math.abs(nz)))**3+.46*Math.abs(nx));
        const phase=y*4.7+shellReveal*6.5+gap*13;
        const rim=(1-Math.min(1,Math.abs(nz)))**3;
        const lead=255*bell(gap-.061,.014)*(.34+rim),tail=255*bell(gap+.086,.023)*(.31+rim);
        redEdge=glint*(.57+.43*Math.cos(phase))+.09*lead+.46*tail;
        greenEdge=glint*(.57+.43*Math.cos(phase-2.094))+.54*lead+.06*tail;
        blueEdge=glint*Math.max(.61,.57+.43*Math.cos(phase+2.094))+.84*lead+.71*tail;
        if(openingID!==0){
          const mix=.5+.5*Math.cos(phase);
          const beam=openingID<6?glint:1.42*glint+((openingID===7||openingID===9)?133*bell(gap+.175,.022):0);
          const a=lead+beam*(1-mix),b=tail+beam*mix;
          const spark=openingID>=6?.72*beam*bell(gap,.017)*(.55+.45*Math.cos(phase*2)):0;
          redEdge=spark+a*openingColors[0]+b*openingColors[3];
          greenEdge=spark+a*openingColors[1]+b*openingColors[4];
          blueEdge=spark+a*openingColors[2]+b*openingColors[5];
        }
      }
      if(!glasses && (!part || part%3===1)){
        const rad=Math.hypot(x,y),warp=bell(rad-.708,.106)*(.14+.32*drive[0]+drive[2]);
        const rail=rx+.24*(2*nz*nz-1)+.68*Math.sin(.57*vfx[1]);
        const band=ry+.072*warp*Math.cos(x*22+2*vfx[1])+.21*rx+.18*Math.sin(4*rx+2*ry);
        steel=2+.21*steel+79*bell(band-.42,.105)+59*bell(band+.53,.052)
          +46*bell(band-.82,.04)+56*bell(rx+.32*ry+.62,.056);
        steel+=41*bell(rail,.055)*ramp(ry,-.27,.58);
        light*=.38;
        const spot=(rx-studio[0])**2+(ry-studio[1])**2;
        steel+=studio[2]*82*Math.exp(-15*spot)+optics[0]*(19+118*sky+63*rim);
        if(studio[3])steel+=studio[3]*ramp(Math.sin(28*(y+.28*x)+vfx[1]*1.4),.25,.57)*(35+52*sky);
        steel*=1-.69*optics[3]-.19*optics[1];
        const fringe=band-.42;
        redEdge+=reveal*17*bell(fringe+.032,.048);
        greenEdge+=reveal*17*bell(fringe,.048);
        blueEdge+=reveal*17*bell(fringe-.032,.048);
        light+=.09*Math.max(0,rx)**4*sky;
        if(eclipse[3]>0){
          const key=ramp(nx*eclipse[0]+ny*eclipse[1],-.35,.92);
          const edge=(1-Math.min(1,Math.max(0,nz)))**1.45;
          const crescent=bell(rx*eclipse[0]+ry*eclipse[1]-.77,.09)*key;
          const jewel=bell(ry*eclipse[0]-rx*eclipse[1],.074)*crescent;
          const amount=255*eclipse[3]*(.66+.66*eclipse[2]);
          const shade=amount*(edge*(.28+1.86*key)+crescent*.42);
          const bright=amount*(jewel*.85+edge*edge*key*.68);
          steel*=1-.64*eclipse[3];light*=1-.76*eclipse[3];
          redEdge+=shade*(.36-.29*key)+.76*bright;
          greenEdge+=shade*(.035+.435*key)+.94*bright;
          blueEdge+=shade*(.88+.12*key)+bright;
        }
        if(storm[3]>0){
          const side=rx*storm[0]+ry*storm[1],sweep=ry*storm[0]-rx*storm[1]+.14*(2*nz*nz-1);
          const shine=255*(.11+.84*rim+.21*sky)*(.36+storm[3]);
          const halo=shine*(.28+bell(sweep,.245)),glare=shine*.62*bell(sweep-.055,.033);
          steel*=.74;
          redEdge+=halo*(.17-.12*side)+glare;
          greenEdge+=halo*(.395+.315*side)+glare;
          blueEdge+=halo+glare;
          light+=.38*bell(rad-.604,.064);
        }
      }
      let lamp = 32;
      let inner = 0;
      if (liquid && !glasses && !part) {
        const crest = ramp(Math.abs(sampleFlow(x,y,2)),3,54);
        const line = 1-ramp(Math.abs(ry+.32*rx-.16),.01,.105);
        light += crest*.63;
        steel += crest*(40+line*190);
      }
      if (drive[0]>.001 && !glasses) {
        const ax = Math.abs(x), ay = Math.abs(y);
        const radius = Math.sqrt(x*x+y*y);
        if (radius>.26) {
          inner = 1-ramp(radius,.26,.64);
          if (ay<ax*.4142) lamp = x>0 ? 0 : 16;
          else if (ax<ay*.4142) lamp = y>0 ? 8 : 24;
          else if (y>0) lamp = x>0 ? 4 : 12;
          else lamp = x>0 ? 28 : 20;
        }
        const wave = 1-ramp(Math.abs(radius-drive[1]),0,.14);
        const bevel = 1-Math.abs(nz);
        light += drive[0]*(.28*bevel+.09*sky+wave*(.15+.48*bevel)*(1+drive[2]));
        if (part%3===1) {
          const along = Math.max(ax,ay,(ax+ay)*.707107);
          const across = Math.min(ax,ay,Math.abs(ax-ay)*.707107);
          const edge = Math.sqrt(Math.max(0,along-.866)**2+Math.max(0,across-.092)**2);
          const lip = Math.max(Math.abs(edge-.061),across-.15,.86-along);
          const dist = Math.min(lip,Math.abs(z)+Math.max(0,.71-along));
          const strip = lamps[lamp+3]*(1-ramp(dist,.004,.014));
          steel *= 1-drive[0]*(1-ramp(dist,.012,.022));
          light += strip+.25*lamps[lamp+3]*(1-ramp(dist,0,.105));
          white += 69*strip;
        }
      }
      if (part) {
        const ax = Math.abs(x), ay = Math.abs(y);
        const along = Math.max(ax,ay,(ax+ay)*.707107);
        const across = Math.min(ax,ay,Math.abs(ax-ay)*.707107);
        const sector = Math.floor((part-1)/3);
        const heat = actuators[sector*4+2], open = ramp(actuators[sector*4+3],.01,.42);
        if (part%3===1) {
          light += (1-ramp(along,.689,.736))*open*(.31+.52*heat);
          // Turned edges and a recessed channel follow each telescoping tip.
          if (z>.14 && along>.735 && along<.86 && across<.106) {
            const vent = mechanics[0]*(.81+.19*heat);
            const bay = (1-ramp(across,.084,.104))*ramp(z,.14,.182);
            const blade = (along-.736+.041)%.041-.0205;
            const gap = .001+.011*vent;
            const cut = (1-ramp(Math.abs(blade),gap,gap+.005))*bay;
            steel = steel*(1-.94*cut)+bay*bell(blade-gap-.003,.004)*(29+84*vent);
            light += .19*cut*vent;
          }
          const channel = along-.79;
          steel *= 1-.6*bell(channel,.007);
          steel += (18+28*sky)*bell(channel-.011,.005);
          const piston = bell(across-.067,.013)*armFinish[sector];
          steel += piston*(36+54*bell(along-.71+travel[sector]*.48,.017));
        } else if (part%3===2) {
          const lateral=y*axes[sector][0]-x*axes[sector][1];
          const u=lateral/.15,v=(along-.766)/.084,q=lateral/.084,k=sector*4;
          const ux=coolant[k],uy=coolant[k+1],phase=coolant[k+2];
          const acrossTank=-q*uy+v*ux;
          const level=q*ux+v*uy-.06-.31*(1-travel[sector]/.17)+2.65*(1-tankState[k])-.044*acrossTank**2-coolant[k+3]*(Math.sin(3*acrossTank+phase)+.38*Math.sin(6*acrossTank-phase*1.4));
          const fill=1-ramp(level+.045*(.4+heat+.5*open)*(ux*Math.sin(v*6+phase)+uy*Math.sin(q*4-phase)),-.045,.045);
          const fire=.46+.5*bell(level+.65,.44)+.21*bell(u,.65);
          const lip=bell(level,.062)+.48*bell(level-.095,.032);
          let shine=0,trans=1;
          for(let j=sector*18;j<sector*18+18;j+=3){
            const radius=bubbles[j+2];
            if(!radius)continue;
            const dx=q-bubbles[j],dy=v-bubbles[j+1];
            if(Math.abs(dx)>.32 || Math.abs(dy)>.32)continue;
            const d=Math.sqrt(dx*dx+dy*dy);
            trans*=.6+.4*ramp(d,radius-.04,radius+.04);
            shine+=Math.max(0,bell(d-radius,.032)*(.58+.37*(dx*ux+dy*uy)/radius)+
              bell(Math.hypot(dx+.29*radius,dy-.46*radius),.037));
          }
          const bx=q*2.4,by=v*2.8;
          const random=Math.sin(Math.floor(bx)*17.7+Math.floor(by)*83.1+sector)*1234;
          const seed=random-Math.floor(random),dx=bx-Math.floor(bx)-.25-.5*seed,dy=by-Math.floor(by)-.3-.4*((seed*9)%1);
          const dew=ramp(seed,.35,.76)*ramp(level,.02,.3)*(.48+.5*thermal);
          const glass=dew*(102*bell(Math.hypot(dx,dy)-.064-.105*seed,.033)+186*bell(Math.hypot(dx+.04,dy-.045),.05))+steel*.19+124*bell(u+.72+.08*v,.036)+63*bell(u-.69,.02)+64*bell(v-.83,.025)
            +95*(bell(Math.abs(v)-.91,.037)+bell(Math.abs(u)-.92,.03));
          const transmission=(1-.61*ramp(Math.abs(u),.69,.98))*(1-.78*ramp(Math.abs(v),.75,.96));
          const hot=bell(Math.sin(6*q+phase+2*Math.sin(4*v-phase))+.55*v,.31)*fill;
          const jet=optics[2]*bell(level-.08-.46*hot,.18)*bell(u+.32*Math.sin(phase),.18);
          let stream=0,arcCore=0;
          if(storm[3]>0){
            const clock=storm[2]*3.8+sector*2.39;
            const spine=.31*Math.sin(3.2*v+clock)+.14*Math.sin(8*v-clock*1.3)+.054*Math.sin(23*v+clock);
            const branch=spine+.41*(v+.21)+.074*Math.sin(11*v+clock*.52);
            const amp=.14+1.41*lamps[k+3];
            arcCore=amp*(bell(u-spine,.058)+.53*bell(u-branch,.048)*ramp(v,-.3,.2));
            stream=amp*bell(u-spine,.185);
          }
          let gearMask=0, gearLight=0;
          if (open>.001 && z>.05) {
            const rod = Math.abs(Math.abs(lateral)-.084);
            gearMask = (1-ramp(rod,.009,.015))*open*.9;
            gearLight = 38+154*bell(rod,.004)+61*bell(along-.723-.061*armFinish[sector],.008);
            const radius = Math.hypot(lateral,along-.765);
            if (radius<.052) {
              const angle = Math.atan2(along-.765,lateral)-collars[2*sector+1];
              const edge = .037+.009*ramp(Math.cos(10*angle),-.26,.26);
              const spokes = Math.max(ramp(Math.cos(5*angle),.42,.63),ramp(radius,.026,.031),1-ramp(radius,.009,.014));
              gearMask = (1-ramp(radius,edge,edge+.005))*open*spokes*.86;
              gearLight = 68+53*Math.cos(angle)+86*bell(radius-.033,.004);
            }
          }
          const flowMix=drive[0]*.32*(1+Math.sin(phase+q+v));
          for(let ch=0;ch<3;ch++){
            const hue=lamps[k+ch]*(1-flowMix)+lamps[(k+4)%32+ch]*flowMix;
            let color=(jet*(ch===0?1:ch===1?.56:.11)+hot*(.16*hue+.04)+hue*(.11+fill*fire)+fill*fire*fire*.28*Math.sqrt(hue)+lip*(hue+.29))*trans+shine*(.63+.4*hue);
            if(storm[3]>0)color=.73*color+trans*(arcCore*(ch===0?.68:ch===1?.92:1)+stream*(.83*hue+(ch===2?.34:.09)));
            pixels[index+ch]=(ch===0?redEdge:ch===1?greenEdge:blueEdge)+reveal*((glass+255*transmission*color*(1+.18*tankState[k+1]))*(1-gearMask)+gearLight*gearMask);
          }
          pixels[index+3]=255;
          return true;
        } else {
          const bevel = ramp(Math.abs(along-.687),.003,.016);
          steel = steel*(.76+.45*bevel)+54*bevel;
          const teeth=ramp(Math.cos(105*across+collars[sector*2+1]*2),-.24,.43);
          steel=steel*(.47+.36*teeth)+(14+56*teeth)*bevel;
          light+=(.16+.54*heat+.34*open)*(1-bevel+bell(along-.677,.004));
        }
      }
      if (glasses) {
        const edge = Math.abs(x);
        const top = .271+.04*ramp(edge,0,.51);
        const bottom = -.048+.43*x*x+.111*(1-ramp(edge,.028,.103));
        const side = Math.max(edge-.43-.18*y,edge-.327-.84*y);
        const slot = x<0 ? 16 : 0;
        const extension = ramp(actuators[slot+3],.1,.95);
        const cut = .035*ramp(y,.166,.236)*(1-ramp(y,.236,.246));
        const temple = side<.032+.03*extension-cut && y>bottom-.009 && y<top+.008 &&
          (side>-.017 || y<bottom+.011) && edge>.12-.043*extension+.46*(y+.02);
        const leading = top-(top-bottom)*shadeVisor;
        const brow = edge<.5 && Math.abs(y-top)<.009;
        if (!temple && !brow && (side>0 || y<bottom || y<leading || y>top)) return false;
        const vertical = ramp(y,bottom,top);
        const windowX = rx+.47*ry;
        const softbox = 1-ramp(Math.abs(windowX+.47),.085,.115);
        const stripLight = 1-ramp(Math.abs(windowX+.304),.01,.026);
        const glimmer = 1-ramp(Math.abs(windowX-.64),.05,.14);
        const shine = (.44*softbox+.63*stripLight+.34*glimmer)*ramp(2*nz*nz-1,.02,.38);
        lamp = slot;
        if (temple || brow) {
          const fin = (1-ramp(Math.abs(side-.016),.005,.012))*extension*
            ramp(y,.055,.112)*(1-ramp(y,.195,.235));
          white = (130+123*ramp(y,.06,.29)+70*shine)*(1-fin);
          steel = 0;
          light = fin*(.62+.45*actuators[slot+2]);
        } else {
          const edgeDistance = Math.min(-side,top-y,y-bottom);
          const bevel = 1-ramp(edgeDistance,0,.016);
          const border = 1-ramp(edgeDistance,.004,.055);
          const horizon = ramp(ry+.14*rx+.045,-.09,.27);
          steel = 6+32*horizon+58*rim+shine*(36+219*horizon)*(.24+.76*vertical);
          steel += (51*border+99*bevel)*(.3+.7*vertical);
          const reflection = bell(windowX-.45*sweepX,.065)*vertical;
          steel += reflection*42;
          const path = Math.abs(y-bottom-.022);
          const rail = 1-ramp(path,.002,.01);
          const tracer = 1-ramp(Math.abs(edge-.54+.66*faceState.hud[0]),0,.13);
          const sweep = Math.abs(x+.48*(y-.13)-shadeGlint);
          white = 204*rail*tracer+150*(1-ramp(sweep,.002,.022))+90*(1-ramp(sweep,0,.13));
          inner = 1-ramp(edge,.13,.32);
          light = (.07+.18*drive[0])*(.7*border+shine+.7*rim);
          light += (tracer+.32*extension+.13)*(rail+.31*(1-ramp(path,0,.063)));
          light += (1-ramp(Math.abs(y-leading),.002,.014))*(1-ramp(shadeVisor,.92,1));
        }
      }
      if(!glasses && (!part || part%3===1)){
        const radius=Math.sqrt(x*x+y*y),idx=Math.floor(Math.atan2(y,x)*1.27324+8.5)%8;
        if(radius>.42) light+=bell(radius-.69,.145)*(.055+.28*travel[idx]/.17);
        const grain=(y-.38*x)*81, row=Math.floor(grain),seed=Math.sin(row*33.3)*541;
        if(seed-Math.floor(seed)>.84) steel+=16*sky*bell(grain-row-.5,.075)*bell(x+y*.38-.23*Math.sin(row),.18);
        if(z>.04&&radius>.17&&radius<.72){
          const angle=Math.atan2(y,x),turn=angle/(Math.PI/4)+.5,wrapped=(turn-Math.floor(turn))-.5;
          const radialGap=Math.abs(wrapped)*Math.PI/4*radius;
          const panelWeight=ramp(z,.04,.22)*ramp(radius,.25,.34)*(1-ramp(radius,.57,.72));
          const route = mechanics[2]>0 ? 1-mechanics[2]*1.7+.085*idx : (1+mechanics[3]-.049*idx)%1;
          const progress = (radius-.26)/.44-route;
          const activity = Math.max(mechanics[0],mechanics[1])+Number(mechanics[2]>.001);
          light += bell(radialGap-.016,.006)*panelWeight*(bell(progress,.062)+.27*bell(progress,.19))*activity;
          const seam=(1-ramp(radialGap,.0018,.0055))*panelWeight;
          const ring=Math.max(1-ramp(Math.abs(radius-.365),.0015,.0048),1-ramp(Math.abs(radius-.515),.0015,.0048))*panelWeight;
          // Articulated tips shade the recess as they retract.
          const undercut = bell(radius-.56,.059)*(1-travel[idx]/.17)*panelWeight;
          steel=Math.max(0,steel*(1-.46*undercut)-seam*15-ring*11);
          if (part && radialGap<.045) steel += 23*bell(radialGap-.024,.006)*sky;
          steel+=(bell(radius-.365,.006)+bell(radius-.515,.006))*panelWeight*4*sky;
        }
      }
      if(glasses && Math.abs(x)<.072) white+=186*engrave(x,y);
      steel*=reveal*sleepShade;light*=reveal;white*=reveal;
      if (front && Math.abs(x)<.42 && y>-.08 && y<.32 && (glasses || shadeVisor<.98)) {
        const gx = faceState.gaze[0], gy = faceState.gaze[1];
        const left = x < 0;
        const fx = faceState.fx;
        const aperture = 0;
        let u = Math.abs(x-gx*(glasses ? .019 : .039))-.173;
        let v = y-gy*(glasses ? .024 : .037)-.112-u*(.19+.14*faceState.charge);
        if(expressionLED[0]===5)v+=u*(.19+.14*faceState.charge)*expressionLED[2];
        v-=Math.max(0,-expressionLED[2])*(.16*u-.008);
        u -= .32*v;
        if (glasses) {
          v -= .15*u;
          u -= .38*v;
        } else if (Math.abs(u)<.11 && Math.abs(v)<.052) steel = 4*reveal;
        const eye = left ? 0 : 1;
        const socket = Math.hypot(Math.max(0,Math.abs(u)-.095),Math.max(0,Math.abs(v)-.036))-.018;
        const lip = eyeLip[eye]+hingeTilt[eye]*(.055*u+.48*u*u-.002);
        const depth = v-lip;
        const exposure = 1-shutter[eye];
        if (shutter[eye]>0 && socket<0 && depth>=0 && !glasses) {
          // Foreshortening follows the actual hinge angle, with the axle behind the brow.
          const bevel = 1-ramp(Math.abs(depth-.003),.001,.006);
          const reflection = bell(depth-.024-.4*u*u+.015*exposure,.017);
          const mill = 1-ramp(Math.abs(depth-.012),.001,.004);
          const occlusion = ramp(-socket,0,.012);
          const seam=Math.min(Math.abs(depth-.038-.49*u*u),Math.abs(v-.066+.045*Math.cos(exposure*Math.PI/2)));
          const plate=(3+6*reflection+bevel*5-2*mill-2*bell(seam,.002)+3*bell(Math.abs(u)-.093,.002))*(.55+.45*occlusion)*(.68+.32*reveal);
          const edgeLight=30*bevel*eyeFlux[eye]+14*afterLight[eye]*bell(socket+.003,.005)*ramp(-v,.02,.05)*(1-ramp(exposure,.01,.24));
          pixels[index] = plate*.8+edgeLight*center[0];
          pixels[index+1] = plate*.89+edgeLight*center[1];
          pixels[index+2] = plate+edgeLight*center[2];
          pixels[index+3] = 255;
          return true;
        }
        let pupilX = u-(left ? -1 : 1)*(glasses ? .0145 : .029)*gx;
        let pupilY = v-gy*(glasses ? .008 : .016);
        let coverShine = 0, transmission = 1;
        if (!glasses && socket<.006) {
          // Elliptical polished cover. Refract the viewing ray into the recessed guide.
          const sx = .26*u/.112, sy = .49*v/.054;
          const inv = 1/Math.sqrt(1+sx*sx+sy*sy);
          const vx = rotation[2]*(left ? -1 : 1), vy = rotation[5];
          const incidence = Math.max(0,Math.min(1,(sx*vx+sy*vy+rotation[8])*inv));
          const eta = 1/1.49;
          const bend = (Math.sqrt(1-eta*eta*(1-incidence*incidence))-eta*incidence)*inv;
          pupilX -= .012*(eta*vx+bend*sx);
          pupilY -= .012*(eta*vy+bend*sy);
          const reflectedX = 2*incidence*sx*inv-vx;
          const reflectedY = 2*incidence*sy*inv-vy;
          const fresnel = .039+.961*(1-incidence)**5;
          const reflection = bell(reflectedY+.26*reflectedX-.39,.085)*bell(reflectedX,.64);
          const streak = bell(reflectedX-.46*sweepX,.046)*bell(reflectedY-.18,.36);
          coverShine = (28+620*reflection+450*streak)*fresnel*reveal;
          transmission = 1-fresnel;
        }
        let rippleGlow = 0;
        if (liquid && fx[2]>0) {
          const rippleScale = fx[2]/255;
          pupilX += sampleFlow(x,y,0)*rippleScale*.055;
          pupilY += sampleFlow(x,y,1)*rippleScale*.038;
          rippleGlow = ramp(Math.abs(sampleFlow(x,y,2)),3,54)*fx[2];
        }
        const corner=(glasses ? 0 : .021)*(1-.42*aperture);
        const lensWidth=(glasses ? .083 : .086)*(1-.22*faceState.focus)*(1-.2*aperture)*(1+.035*fx[1]);
        const lensHeight=(glasses ? .012 : .031)*(1-.34*aperture)*(1+.065*fx[1]);
        const dx=Math.abs(pupilX)-lensWidth+corner;
        const dy=Math.abs(pupilY)-lensHeight+corner;
        let dist=Math.hypot(Math.max(dx,0),Math.max(dy,0))+Math.min(0,Math.max(dx,dy))-corner;
        if(aperture>0){
          const facetWidth=Math.max(lensWidth+corner,.0004),facetHeight=Math.max(lensHeight+corner,.0004);
          const facet=(Math.abs(pupilX)/facetWidth+Math.abs(pupilY)/facetHeight-1.02)*Math.min(lensWidth,lensHeight);
          dist+=(Math.max(dist,facet)-dist)*Math.min(1,aperture*.78);
        }
        // A curved cover refracts the light guide at grazing angles.
        const curve = pupilX/lensWidth;
        const glassY = pupilY+.005*curve*curve;
        if (!glasses && expressionLED[1]>0) {
          const x=left?u:-u;
          let glyph;
          if(expressionLED[0]===4){
            const frame=Math.abs(Math.max(Math.abs(x)-.056,Math.abs(v)-.031))-.0045;
            const tip=Math.max(Math.abs(x-.065)-.006,Math.abs(v)-.012);
            const bar=Math.max(Math.abs(x+.037)-.008,Math.abs(v)-.019);
            glyph=Math.min(frame,tip,bar);
          }else if(expressionLED[0]===2){
            const r=Math.hypot(x*.65,v);
            const q=r*36-(Math.atan2(v,x*.65)+expressionLED[2]*8)/(2*Math.PI);
            glyph=Math.max(Math.abs(q-Math.floor(q)-.5)*.02778-.0055,r-.048);
          } else {
            const line=(ax,ay,bx,by)=>{
              const dx=bx-ax,dy=by-ay;
              const k=Math.max(0,Math.min(1,((x-ax)*dx+(v-ay)*dy)/(dx*dx+dy*dy)));
              return Math.hypot(x-ax-k*dx,v-ay-k*dy);
            };
            glyph=Math.min(line(-.052,0,-.014,-.028),line(-.014,-.028,.053,.032))-.01;
          }
          dist+=(glyph-dist)*expressionLED[1];
        }
        if (glasses) dist = Math.max(dist,.005-Math.abs(pupilX-.049-.46*pupilY));
        const shadow = shutter[eye] > 0 ? ramp(-depth,0,.014) : 1;
        let energy = eyeFlux[eye]*transmission*shadow*(glasses ? .82+.17*drive[0] : 1);
        energy *= 1+.38*fx[1]+.24*rippleGlow;
        // A frosted light pipe merges the emitters into a single continuous strip.
        const pattern = .965+.035*Math.cos(pupilX*368)*Math.cos(pupilY*220);
        energy *= pattern+(1-pattern)*expressionLED[1];
        let bladeShade=0,bladeEdge=0;
        if(aperture>0){
          const irisX=pupilX/Math.max(lensWidth+corner,.001),irisY=pupilY/Math.max(lensHeight+corner,.001);
          const radial=Math.hypot(irisX,irisY),spin=aperture*.82+.025*aperture*Math.sin(vfx[1]*1.3);
          for(let bladeIndex=0;bladeIndex<6;bladeIndex++){
            const angle=bladeIndex*Math.PI/3+spin,cover=irisX*Math.cos(angle)+irisY*Math.sin(angle)-(.86-.38*aperture);
            bladeShade=Math.max(bladeShade,ramp(cover,-.03,.035)*ramp(radial,.55,1.12));
            bladeEdge=Math.max(bladeEdge,(1-ramp(Math.abs(cover),0,.035))*ramp(radial,.42,1.02));
          }
          bladeShade*=aperture*(1-ramp(dist,0,.006));bladeEdge*=aperture*(1-ramp(dist,0,.006));
          energy*=1-.18*bladeShade;
          steel+=bladeEdge*11;
        }
        light += Math.exp(-Math.abs(dist)*95)*energy*.075;
        if(!glasses && expressionLED[0]===3){
          const green=energy*expressionLED[1]*(1-ramp(dist,0,.012));
          if(green>.5){
            pixels[index]=28;pixels[index+1]=245;pixels[index+2]=129;pixels[index+3]=255;
            return true;
          }
        }
        if(fx[3]>=0){
          const progress=Math.max(0,Math.min(1,fx[3]));
          const envelope=ramp(progress,0,.08)*(1-ramp(progress,.82,1));
          if(envelope>0){
            const tracerWidth=Math.max(lensWidth+corner,.01),tracerHeight=Math.max(lensHeight+corner,.006);
            const orbitX=pupilX/tracerWidth,orbitY=pupilY/tracerHeight;
            const theta=Math.atan2(orbitY,orbitX),phase=progress*Math.PI*2,tau=Math.PI*2;
            let behind=((left?-1:1)*(phase-theta))%tau;
            if(behind<0)behind+=tau;
            const radial=Math.abs(Math.hypot(orbitX,orbitY)-1);
            const tail=Math.exp(-behind*2.8)*Math.exp(-radial*radial*240);
            const head=Math.exp(-behind*behind*30)*Math.exp(-radial*radial*520);
            const tracer=envelope*(tail*.58+head*1.35)*(.45+.55*energy);
            light+=tracer*.58;
            white+=tracer*210;
          }
        }
        const diffuser = 1-ramp(dist,-.002,.005);
        const glint = bell(glassY-.018-.005*sweepY,.004)*bell(curve-.42*sweepX,.54);
        const scratch = bell(glassY+.3*pupilX-.026,.0017)*bell(curve-.37,.18);
        const reflector = bell(dist-.009,.005)*ramp(-glassY,-.01,.034);
        const guide = (1-expressionLED[1])*energy;
        if (!glasses && socket<0) {
          const recess = bell(dist-.004,.005);
          steel += (1-diffuser)*(16+38*reflector)*(1-.88*recess)*reveal;
        }
        const caustic = bell(glassY+.026-.009*curve*curve,.005);
        white += coverShine*shadow + guide*((53*glint+19*scratch)*diffuser+62*reflector);
        light += guide*(.27*reflector+.14*caustic*bell(curve,.95));
        const edgeFade = ramp(dist,-.018,.002);
        light += energy*(diffuser*(.84-.28*edgeFade)+.11*(1-ramp(dist,0,.08)));
        if (!glasses && socket>0) {
          const reflected = bell(socket-.007,.022)*ramp(-v,.01,.065);
          light += guide*.12*reflected;
          steel *= 1-.34*bell(socket-.016,.013)*ramp(v,.016,.053);
        }
        if (!glasses) {
          const outside = Math.max(0,dist);
          const bounce = Math.exp(-128*Math.abs(socket-.004))*(.12+.63*ramp(-v,.012,.061));
          const spill = .18/(1+860*outside*outside);
          const wall = ramp(-v,.014,.078)*bell(socket-.015,.049);
          light += guide*(spill+.34*bounce+.12*wall);
        }
        white += energy*58*(1-ramp(dist,-.012,.002));
        if (glasses && Math.abs(dist-.035)<.004) light += faceState.hud[1];
      }

      const outer = (1-inner)*255*light;
      const core = inner*255*light;
      pixels[index] = redEdge+steel*.86+lamps[lamp]*outer+center[0]*core+white;
      pixels[index+1] = greenEdge+steel*.93+lamps[lamp+1]*outer+center[1]*core+white;
      pixels[index+2] = blueEdge+steel+lamps[lamp+2]*outer+center[2]*core+white;
      if(glasses){
        const hue=6.28318*(.38*rx+.66*ry);
        for(let ch=0;ch<3;ch++) pixels[index+ch]+=(6+18*sky)*(.5+.5*Math.cos(hue+ch*2.094));
      }
      pixels[index+3] = 255;
      return true;
    }

    function rasterize({vertices,indices,parts},glasses) {
      project(vertices,parts,glasses);
      const p = projected;
      const {width,height} = image;
      for (let i=0; i<indices.length; i+=3) {
        const part = glasses ? 0 : parts[indices[i]];
        const a = indices[i]*6, b = indices[i+1]*6, c = indices[i+2]*6;
        const ax = p[a], ay = p[a+1];
        const bx = p[b]-ax, by = p[b+1]-ay;
        const cx = p[c]-ax, cy = p[c+1]-ay;
        const area = bx*cy-by*cx;
        if (area >= -.0001) continue;
        const left = Math.max(0,Math.ceil(Math.min(ax,p[b],p[c])));
        const right = Math.min(width-1,Math.floor(Math.max(ax,p[b],p[c])));
        const top = Math.max(0,Math.ceil(Math.min(ay,p[b+1],p[c+1])));
        const bottom = Math.min(height-1,Math.floor(Math.max(ay,p[b+1],p[c+1])));
        const front = vertices[a+2] > .21;
        for (let y=top; y<=bottom; y++) {
          for (let x=left; x<=right; x++) {
            const v = ((x-ax)*cy-(y-ay)*cx)/area;
            const w = ((y-ay)*bx-(x-ax)*by)/area;
            const u = 1-v-w;
            if (u<0 || v<0 || w<0) continue;
            const z = u*p[a+2]+v*p[b+2]+w*p[c+2];
            const index = y*width+x;
            if (depth[index] >= z) continue;
            const localX = u*vertices[a]+v*vertices[b]+w*vertices[c];
            const localY = u*vertices[a+1]+v*vertices[b+1]+w*vertices[c+1];
            // Retain full-resolution depth and silhouettes. Shade the face,
            // visor and tiny moving parts directly, sampling broad panels on a grid.
            const detailed = glasses || (front && Math.abs(localX)<.375 && localY>-.04 && localY<.27);
            if (!detailed && ((x|y)&1)) {
              depth[index] = z;
              samples[index] = 1;
              continue;
            }
            const localZ = u*vertices[a+2]+v*vertices[b+2]+w*vertices[c+2];
            const nx = u*p[a+3]+v*p[b+3]+w*p[c+3];
            const ny = u*p[a+4]+v*p[b+4]+w*p[c+4];
            const nz = u*p[a+5]+v*p[b+5]+w*p[c+5];
            if (shade(index*4,localX,localY,localZ,nx,ny,nz,front,glasses,part)) {
              depth[index] = z;
              samples[index] = 2;
            }
          }
        }
      }
    }

    // Composite light in a small buffer so the blur cost stays independent of screen DPI.
    const diffuse = document.createElement('canvas');
    const veil = diffuse.getContext('2d',{willReadFrequently:true});
    const glow = document.createElement('canvas');
    const haze = glow.getContext('2d',{willReadFrequently:true});
    const motes = Array.from({length:64}, (_,i) => ({
      angle:i*2.399963, radius:.18+.31*((i*31)%67)/67, speed:.08+.012*(i%9)
    }));
    let atmosphereFrame = 0;
    function atmosphere() {
      // The readback glow pass is the heaviest CPU work per frame; the glow
      // is low-frequency so running it at a third of the framerate is free.
      atmosphereFrame = (atmosphereFrame+1)%3;
      const width = surface.width, height = surface.height;
      if (atmosphereFrame) {
        context.save();
        context.globalCompositeOperation = 'lighter';
        context.globalAlpha = .075;
        context.drawImage(glow,0,0,width,height);
        context.globalAlpha = .18;
        context.drawImage(diffuse,0,0,width,height);
        context.restore();
      } else {
      haze.clearRect(0,0,glow.width,glow.height);
      const small = Math.ceil(width/4);
      if (glow.width !== small || glow.height !== Math.ceil(height/4)) {
        glow.width = small;
        glow.height = Math.ceil(height/4);
        diffuse.width = Math.ceil(width/15);
        diffuse.height = Math.ceil(height/15);
      }
      haze.clearRect(0,0,glow.width,glow.height);
      haze.drawImage(surface,0,0,glow.width,glow.height);
      const sample = haze.getImageData(0,0,glow.width,glow.height);
      const data = sample.data;
      for (let i=0;i<data.length;i+=4) {
        const peak = Math.max(data[i],data[i+1],data[i+2]);
        data[i+3] *= ramp(peak,164,250);
      }
      haze.putImageData(sample,0,0);
      context.save();
      context.globalCompositeOperation = 'lighter';
      context.globalAlpha = .075;
      context.drawImage(glow,0,0,width,height);
      veil.clearRect(0,0,diffuse.width,diffuse.height);
      veil.drawImage(glow,0,0,diffuse.width,diffuse.height);
      context.globalAlpha = .18;
      context.drawImage(diffuse,0,0,width,height);
      context.globalAlpha = 1;
      }
      const cx = side*.5*(1+faceState.offset[0]);
      const cy = side*.5*(1-faceState.offset[1]);
      for (let k=0;k<8;k+=4) {
        if (flareEyes[k+2]<.003) continue;
        const x = flareEyes[k]*side, y = (1-flareEyes[k+1])*side;
        const width = side*.19;
        const streak = context.createLinearGradient(x-width,y,x+width,y);
        streak.addColorStop(0,'transparent');
        streak.addColorStop(.5,'#c9eaff');
        streak.addColorStop(1,'transparent');
        context.globalAlpha = .66*flareEyes[k+2];
        context.fillStyle = streak;
        context.fillRect(x-width,y-side*.0017,width*2,side*.0034);
      }
      context.globalAlpha = 1;
      context.translate(cx,cy);
      if (!reduce.matches && shellReveal>.6) {
        context.fillStyle = 'rgb('+Array.from(center,c=>Math.round(135+120*c)).join(',')+')';
        for (const mote of motes) {
          const phase = mote.angle+elapsed*mote.speed;
          const distance = side*mote.radius;
          context.globalAlpha = (.12+.25*Math.sin(phase*3)**2)*.48;
          const size = side*.0025*(1+.45*Math.cos(phase*2));
          context.beginPath();
          context.arc(distance*Math.cos(phase),distance*Math.sin(phase)*.86,size,0,Math.PI*2);
          context.fill();
        }
      }
      context.restore();
    }
    function render() {
      if (!image) return;
      sweepX = Math.cos(elapsed*.36+faceState.tilt[0]);
      sweepY = Math.sin(elapsed*.36+faceState.tilt[0]);
      samples.fill(0);
      depth.fill(-Infinity);
      prepareLighting();
      rasterize(shell,false);
      if (shadeAlpha > 0 && !flight.active) rasterize(shield,true);
      const buffer = image.data;
      const width = image.width;
      for (let p=0;p<samples.length;p++) {
        const i = p*4;
        if (!samples[p]) {
          buffer[i+3] = 0;
          continue;
        }
        if (samples[p]===1) {
          // Reconstruct only from this frame, excluding background and far surfaces.
          const x = p%width;
          const y = Math.floor(p/width);
          const dx = x&1, dy = (y&1)*width;
          const right = x+dx<width ? dx : -dx;
          const a = p-dy-dx, b = p-dy+right, c = p+dy-dx, d = p+dy+right;
          const wa = samples[a]===2 ? 1/(.015+Math.abs(depth[p]-depth[a])) : 0;
          const wb = samples[b]===2 ? 1/(.015+Math.abs(depth[p]-depth[b])) : 0;
          const wc = samples[c]===2 ? 1/(.015+Math.abs(depth[p]-depth[c])) : 0;
          const wd = samples[d]===2 ? 1/(.015+Math.abs(depth[p]-depth[d])) : 0;
          const sum = wa+wb+wc+wd;
          if (!sum) {
            buffer[i+3] = 0;
            continue;
          }
          for (let ch=0;ch<3;ch++) {
            radiance[i+ch] = ((wa ? wa*radiance[4*a+ch] : 0)+(wb ? wb*radiance[4*b+ch] : 0)+
              (wc ? wc*radiance[4*c+ch] : 0)+(wd ? wd*radiance[4*d+ch] : 0))/sum;
          }
        }
        buffer[i+3] = 255;
        for (let c=i;c<i+3;c++) buffer[c] = exposure[Math.max(0,Math.min(4095,radiance[c]|0))];
      }
      context.putImageData(image,0,0);
      atmosphere();
    }
    return {render,resize};
  }

  let previous = 0;
  let elapsed = 0;
  const sceneViewport = [0,0,1,1];
  const vfx = new Float32Array([-1,0,.5,0]);
  let sweepAt = -Infinity;
  let flareAt = -Infinity;
  let nextSweep = 5200;
  let activeEnergySparks = 0;
  function emitEnergySparks(x,y,count=9,spread=1) {
    if (reduce.matches || document.hidden || activeEnergySparks > 34) return;
    const rect = bloom.getBoundingClientRect();
    if (!rect.width) return;
    const scale = rect.width/500;
    const tint = Array.from(center,v => Math.max(48,Math.min(255,Math.round(v*255+42))));
    for (let i=0; i<count && activeEnergySparks<42; i++) {
      const spark = document.createElement('i');
      const angle = Math.random()*Math.PI*2;
      const distance = (20+Math.random()*58)*scale*spread;
      const dx = Math.cos(angle)*distance;
      const dy = Math.sin(angle)*distance-(7+Math.random()*18)*scale;
      spark.className = 'energy-spark';
      spark.setAttribute('aria-hidden','true');
      spark.style.left = (x-rect.left)+'px';
      spark.style.top = (y-rect.top)+'px';
      spark.style.color = `rgb(${tint.join(',')})`;
      spark.style.setProperty('--dx',dx.toFixed(1)+'px');
      spark.style.setProperty('--dy',dy.toFixed(1)+'px');
      spark.style.setProperty('--angle',angle.toFixed(3)+'rad');
      spark.style.animationDelay = (Math.random()*.11).toFixed(3)+'s';
      spark.style.animationDuration = (.58+Math.random()*.34).toFixed(3)+'s';
      activeEnergySparks++;
      const done = () => { spark.remove(); activeEnergySparks--; };
      spark.addEventListener('animationend',done,{once:true});
      setTimeout(() => { if (spark.isConnected) done(); },1200);
      bloom.append(spark);
    }
  }
  function triggerSweep(now) {
    sweepAt = flareAt = now;
    nextSweep = now+9000+Math.random()*4000;
    const eye = [0,0];
    projectMascotPoint(eye,0,.13,.24);
    emitEnergySparks(eye[0],eye[1],9,.92);
  }
  function updateVfx(now) {
    if (!reduce.matches && now > nextSweep && !act && doze<.1) triggerSweep(now);
    const sweep = (now-sweepAt)/1150;
    vfx[0] = reduce.matches || sweep > 1 ? -1 : sweep;
    vfx[1] = reduce.matches?0:elapsed;
    vfx[2] = reduce.matches ? .5 : .46+.12*Math.sin(elapsed*1.7)+.95*Math.exp(-(now-flareAt)/420);
  }
  let paintedAt = 0;
  // Follow the browser's display clock. Quality changes only after a sustained
  // timing trend; isolated long frames and tab switches don't trigger reallocations.
  const pacing={tier:0,interval:1000/60,samples:[],stable:0,slow:0,window:0,cost:0,lock:0};
  function tuneFrames(dt){
    const p=pacing;
    if(!dt || reduce.matches || document.hidden)return;
    p.window+=dt;
    p.samples.push(dt);
    if(p.window<480 || p.samples.length<4)return;
    const samples=p.samples.sort((a,b)=>a-b);
    const low=samples[Math.floor(samples.length*.12)],mid=samples[samples.length>>1];
    if(low>=2.5)p.interval=Math.max(frameInterval,Math.min(p.interval,low));
    const dropped=samples.filter(x=>x>p.interval*1.42).length/samples.length;
    const busy=mid>p.interval*1.32 || dropped>.17 || p.cost>p.interval*.89;
    p.slow=busy?p.slow+p.window:0;
    p.stable=!busy && dropped<.035 && p.cost<p.interval*.57?p.stable+p.window:0;
    p.lock=Math.max(0,p.lock-p.window);
    const old=p.tier;
    if(p.slow>=470 && old<3 && !p.lock)p.tier++;
    else if(p.stable>8000 && old>0 && !p.lock)p.tier--;
    if(old!==p.tier){
      if(hero && !canvas.hidden){p.window=0;p.samples.length=0;return;}
      p.lock=old<p.tier?600:1600;
      p.slow=p.stable=0;
      if(canvas.hidden)software.resize();else resizeBuffer();
    }
    p.window=0;p.samples.length=0;
  }
  function resetPacing(){
    nextRender=0;
    pacing.samples.length=0;
    pacing.interval=1000/60;
    pacing.window=pacing.stable=pacing.slow=pacing.cost=0;
    paintedAt=0;
  }

  let paint;
  function useSoftware() {
    if (!software) {
      softwareCanvas = document.createElement('canvas');
      softwareCanvas.setAttribute('aria-hidden','true');
      bloom.append(softwareCanvas);
      software = softwareRenderer(softwareCanvas);
    }
    canvas.classList.remove('live');
    canvas.hidden = true;
    softwareCanvas.hidden = false;
    software.resize();
    paint = software.render;
    if(hero)flyHome(bootAge);
  }

  const frameInterval=1000/120;
  let nextRender=0;
  let renderInterval=frameInterval;
  function frameDue(now){
    const interval=hero ? 1000/60 : frameInterval;
    if(interval!==renderInterval){nextRender=0;renderInterval=interval;}
    if(reduce.matches || !nextRender || now-nextRender>interval*2){
      nextRender=now+interval;
      return true;
    }
    if(now+.6<nextRender)return false;
    nextRender+=interval*(1+Math.floor((now+.6-nextRender)/interval));
    return true;
  }
  function draw(now) {
    frame = null;
    if (document.hidden) return;
    if(!frameDue(now)){restart();return;}
    const dt = previous ? Math.max(0,Math.min(250,now-previous)) : 0;
    previous = Math.max(previous,now);
    const started=performance.now();
    tuneFrames(dt);
    if (!reduce.matches) elapsed += dt/1000;
    updateSystems(now,dt);
    animateFace(now,reduce.matches ? 0 : elapsed,dt);
    updateFlight(now,dt);
    if (flight.active && flight.reached) {
      finishFlight(now);
      updateShades(now,reduce.matches);
    }
    if (impactImpulsePending && !flight.active) {
      impactImpulsePending = false;
      applyImpactImpulse();
    }
    const paintDelta=paintedAt?Math.min(100,Math.max(0,now-paintedAt)):16;
    moveFlaps(paintDelta);
    updateMechanics(now,paintDelta);
    updateLighting(now,paintDelta);
    updateActuators(now,paintDelta);
    updateCoolant(paintDelta);
    updateWaves(now,paintDelta);
    updateVfx(now);
    paint();
    renderAlloy(now,dt);
    paintedAt=now;
    pacing.cost+=(performance.now()-started-pacing.cost)*.12;
    if (!reduce.matches) restart();
  }

  function resizeBuffer() {
    // Keep the square projection, but allocate only the visible top-left
    // portion. This saves multisample memory without upscaling the silhouette.
    const side = bloom.getBoundingClientRect().width;
    if (!side) return;
    // One allocation throughout the intro. Crop the eye shot via the viewport.
    if(hero){
      const density=Math.min(2,Math.max(1.5,devicePixelRatio));
      const projection=Math.ceil(Math.min(1512,side*hero.scale*2.42*density));
      const w=projection-2*Math.floor(projection*.16),h=w;
      const full=hero.macro?projection:w;
      const dx=(full-w)/2,dy=dx,unit=side/full;
      Object.assign(canvas.style,{width:w*unit+'px',height:h*unit+'px',
        marginLeft:dx*unit+'px',marginTop:dy*unit+'px',
        transformOrigin:'50% '+(hero.eyeLine*side-dy*unit)+'px'});
      if(canvas.width!==w)canvas.width=w;
      if(canvas.height!==h)canvas.height=h;
      sceneViewport.splice(0,4,-dx,-dy,full,full);
      gl.viewport(...sceneViewport);
      return;
    }
    // Prefer reducing glow resolution before lowering mesh resolution.
    // Retina beyond 2x costs quadruple fill-rate for detail the eye can't resolve at this size.
    const density = Math.min(2304/side,Math.max(1.5,Math.min(devicePixelRatio,2)));
    const size = Math.round(side*density);
    const bounds = getComputedStyle(canvas);
    const width = Math.round(parseFloat(bounds.width)*density);
    const height = Math.round(parseFloat(bounds.height)*density);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    sceneViewport.splice(0,4,0,height-size,size,size);
    gl.viewport(...sceneViewport);
  }

  // A stream of resize or touch events must not cancel a pending draw.
  function restart() {
    if (paint && frame === null && !document.hidden) frame = requestAnimationFrame(draw);
  }

  function startRenderer() {
    try {
      gl = canvas.getContext('webgl2',{alpha:true,antialias:false,powerPreference:'high-performance'});
      if (gl && !gl.isContextLost()) {
        paint = renderer();
        canvas.hidden = false;
        if (softwareCanvas) softwareCanvas.hidden = true;
        resizeBuffer();
        if(hero)flyHome(bootAge);
      } else useSoftware();
    } catch (error) {
      console.warn('Using CPU renderer',error);
      useSoftware();
    }
    previous = 0;
    resetPacing();
    restart();
  }

  function activate() {
    if (paint || document.hidden) return;
    clearTimeout(warmup);
    startRenderer();
    function resize() {
      if (canvas.hidden) software.resize();
      else resizeBuffer();
      restart();
    }
    new ResizeObserver(resize).observe(bloom);
    window.addEventListener('resize',resize);
  }

  function suspend() {
    releaseDrag();
    cancelAnimationFrame(frame);
    frame = null;
    previous = 0;resetPacing();
  }

  function resume() {
    if (document.hidden) return;
    if (!paint) {
      activate();
      return;
    }
    // Safari can discard an outstanding frame or GL context in the page cache.
    suspend();
    if (!canvas.hidden && gl.isContextLost()) useSoftware();
    restart();
  }

  window.addEventListener('pagehide',suspend);
  window.addEventListener('pageshow',event => {
    if (event.persisted) resume();
  });
  document.addEventListener('visibilitychange',() => {
    if (document.hidden) suspend();
    else resume();
  });

  canvas.addEventListener('webglcontextrestored',startRenderer);
  canvas.addEventListener('webglcontextlost',event => {
    event.preventDefault();
    useSoftware();
    restart();
  });
  const warmup = setTimeout(activate,0);
  window.addEventListener('openingend',activate,{once:true});
  bloom.addEventListener('pointerdown',activate,{once:true});
  reduce.addEventListener('change',() => {
    if (reduce.matches) {
      if (flight.active || catchActive || physicsActive || takeoffPreludeAt !== -Infinity) {
        setShades(shadesOn,true);
        dispatchShades(shadesOn ? 'impact' : 'catch');
      }
    }
    restart();
  });

  function watchPointer(event) {
    followLight(event,performance.now());
    if(!reduce.matches)sense(event,performance.now());
    const now = performance.now();
    noteInput(now);
    if (!reduce.matches) {
      if (hoverTarget || focusTarget) pointer.time = now;
      else if (touchGlanceUntil > now) {
        pointer.x = touchTargetX;
        pointer.y = touchTargetY;
        pointer.time = now;
      } else {
        mapPointer(event.clientX,event.clientY,now);
      }
      if (event.type === 'pointermove' && lastPointerTime !== -Infinity) {
        const elapsed = (now-lastPointerTime)/1000;
        if (elapsed > 0 && Math.hypot(event.clientX-lastPointerX,event.clientY-lastPointerY)/
          (innerWidth*elapsed) > 2.5) flickAt = now;
      }
      lastPointerX = event.clientX;
      lastPointerY = event.clientY;
      lastPointerTime = now;
    }
    if (event.pointerId === dragPointer) {
      const dx = event.clientX-grabX;
      const dy = grabY-event.clientY;
      dragged ||= Math.hypot(dx,dy) > 6;
      if (dragged && !reduce.matches) {
        const x = contact[0], y = contact[1];
        locateTouch(event.clientX,event.clientY);
        const step = Math.hypot(contact[0]-x,contact[1]-y);
        disturb(contact[0],contact[1],Math.min(.2,step*1.15));
      }
      dragYaw = 1.3*Math.tanh(dx/100);
      dragPitch = .94*Math.tanh(dy/100);
      const motionStep = (now-dragMotionAt)/1000;
      if (dragMotionAt && motionStep > 0) {
        const yawVelocity = (dragYaw-lastDragYaw)/motionStep;
        const pitchVelocity = (dragPitch-lastDragPitch)/motionStep;
        const smoothing = Math.min(1,motionStep*18);
        dragYawVelocity += (yawVelocity-dragYawVelocity)*smoothing;
        dragPitchVelocity += (pitchVelocity-dragPitchVelocity)*smoothing;
      }
      lastDragYaw = dragYaw;
      lastDragPitch = dragPitch;
      dragMotionAt = now;
      if (reduce.matches) restart();
    }
  }
  window.addEventListener('pointermove',watchPointer,{passive:true});
  window.addEventListener('pointerdown',watchPointer,{passive:true});
  window.addEventListener('scroll',() => {
    const now = performance.now();
    const nextScrollY = window.scrollY;
    scrollKick = -Math.max(-.5,Math.min(.5,(nextScrollY-scrollY)*.004));
    scrollY = nextScrollY;
    scrollAt = now;
    noteInput(now);
  },{passive:true});
  window.addEventListener('touchstart',event => {
    const now = performance.now();
    noteInput(now);
    if (event.touches.length && touchGlanceUntil <= now) {
      mapPointer(event.touches[0].clientX,event.touches[0].clientY,now);
    }
  },{passive:true});
  document.addEventListener('keydown',() => noteInput(performance.now()),{passive:true});
  for (const element of reactionElements) {
    element.addEventListener('pointerenter',event => {
      if (event.pointerType !== 'mouse') return;
      hoverTarget = element;
      mapElement(element,performance.now());
    });
    element.addEventListener('pointerleave',event => {
      if (event.pointerType !== 'mouse' || hoverTarget !== element) return;
      hoverTarget = null;
      const now = performance.now();
      if (focusTarget) mapElement(focusTarget,now);
      else mapPointer(event.clientX,event.clientY,now);
    });
    element.addEventListener('focus',() => {
      focusTarget = element;
      mapElement(element,performance.now());
    });
    element.addEventListener('blur',() => {
      if (focusTarget !== element) return;
      focusTarget = null;
      const now = performance.now();
      if (hoverTarget) mapElement(hoverTarget,now);
      else pointer.time = now;
    });
    element.addEventListener('pointerdown',event => {
      if (event.pointerType !== 'touch') return;
      const now = performance.now();
      const rect = element.getBoundingClientRect();
      touchTargetX = unitX(rect.left+rect.width/2);
      touchTargetY = unitY(rect.top+rect.height/2);
      touchGlanceUntil = now+1200;
      pointer.x = touchTargetX;
      pointer.y = touchTargetY;
      pointer.time = now;
    },{passive:true});
  }
  function setShades(turningOn,instant=false) {
    activate();
    const now = performance.now();
    noteInput(now);
    if (instant || reduce.matches) {
      physicsActive = false;
      for (const spring of [headSpring,seatSpring]) {
        for (const key in spring) spring[key] = 0;
      }
      flight.active = false;
      flightElement.classList.remove('active');
      catchActive = false;
      takeoffPreludeAt = -Infinity;
      shadesOn = turningOn;
      shadesAt = turningOn ? now : -Infinity;
      shadeAgeOffset = turningOn ? 1.6 : 0;
      shadeLift = shadeRoll = 0;
      shadeAlpha = Number(turningOn);
      shadeHinge = 0;
      shadeVisor = Number(turningOn);
      shadeHudX = shadeHudY = 0;
      restoreIcon();
      updateShades(now,true);
      bloom.classList.toggle('shades',turningOn);
      dispatchShades(turningOn ? 'start-on' : 'start-off');
      restart();
      return;
    }
    // While the arms are still attached, reversing just closes the visor.
    if (turningOn && takeoffPreludeAt !== -Infinity) {
      updateShades(now,false);
      takeoffPreludeAt = -Infinity;
      shadesOn = true;
      shadesAt = now;
      shadeAgeOffset = .58;
      shadeStartVisor = shadeVisor;
      shadeStartLift = shadeLift;
      shadeStartRoll = shadeRoll;
      shadeStartAlpha = shadeAlpha;
      impactEventSent = true;
      visorEventSent = lockEventSent = false;
    } else if (flight.active) {
      shadesOn = turningOn;
      shadesAt = -Infinity;
      shadeAgeOffset = 0;
      if (turningOn) {
        setIconScale(0);
      } else {
        headSpring.tiltYVelocity = -.85;
        headSpring.offsetVelocity = .55;
        physicsActive = true;
        dispatchShades('visor');
      }
      takeoffPreludeAt = -Infinity;
      takeoffFlicked = false;
      redirectFlight(turningOn);
      impactEventSent = false;
      visorEventSent = false;
      lockEventSent = false;
    } else {
      updateShades(now,reduce.matches);
      if (shadesOn || shadesAt !== -Infinity) {
        shadeStartLift = shadeLift;
        shadeStartRoll = shadeRoll;
        shadeStartAlpha = shadeAlpha;
      } else {
        shadeStartLift = .42;
        shadeStartRoll = .22;
        shadeStartAlpha = 0;
      }
      shadeStartHinge = shadeHinge;
      shadeStartVisor = shadeVisor;
      shadesOn = turningOn;
      shadesAt = now;
      shadeAgeOffset = 0;
      hudIdle = false;
      nextHudPingAt = -Infinity;
      hudPingAt = -Infinity;
      lastFastGlintAt = -Infinity;
      impactEventSent = false;
      visorEventSent = false;
      lockEventSent = false;
      takeoffPreludeAt = -Infinity;
      catchActive = false;
      if (turningOn) beginPutOnFlight();
      else {
        takeoffPreludeAt = now;
        takeoffFlicked = false;
      }
    }
    bloom.classList.toggle('shades',shadesOn);
    dispatchShades(turningOn ? 'start-on' : 'start-off');
    restart();
  }

  bloom.oncontextmenu = event => { if (held) event.preventDefault(); };
  bloom.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0 || held) return;
    stareAt=Infinity;
    dragPointer = event.pointerId;
    // An interrupted touch may already have left Safari's active pointer list.
    try {
      bloom.setPointerCapture(dragPointer);
    } catch (error) {
      if (error.name !== 'NotFoundError') throw error;
      dragPointer = null;
      return;
    }
    if(act && act.name!=='happy') act=null;
    spinDistance=0;travelX=event.clientX;travelY=event.clientY;
    grabX = event.clientX;
    grabY = event.clientY;
    dragged = false;
    dragYawVelocity = dragPitchVelocity = 0;
    lastDragYaw = lastDragPitch = dragMotionAt = 0;
    gripAt = performance.now();
    held = true;
    gesture.press=closestArm(grabX,grabY);
    locateTouch(grabX,grabY);
    disturb(contact[0],contact[1],.56);
  };
  function releaseDrag(event) {
    if (!held || (event?.pointerId != null && event.pointerId !== dragPointer)) return;
    dragPointer = null;
    releasedAt = performance.now();
    gripDuration = releasedAt-gripAt;
    if(event?.type==='pointerup' && spinDistance>bloom.clientWidth*1.72 && releasedAt-spinAt<450) react('dizzy',releasedAt);
    if (gripDuration>=holdThreshold) disturb(contact[0],contact[1],-.48);
    if (gripDuration>=holdThreshold && !reduce.matches) dragged = true;
    if (dragged && !reduce.matches) {
      const throwX = Math.max(-2.4,Math.min(2.4,dragYawVelocity));
      const throwY = Math.max(-2.4,Math.min(2.4,dragPitchVelocity));
      headSpring.tiltXVelocity += throwX*.38;
      headSpring.tiltYVelocity += throwY*.32;
      headSpring.tiltZVelocity += throwX*.18;
      headSpring.offsetVelocity += Math.min(.7,Math.hypot(throwX,throwY)*.06);
      physicsActive = true;
    }
    held = false;
    dragYaw = dragPitch = 0;
    dragYawVelocity = dragPitchVelocity = 0;
    lastDragYaw = lastDragPitch = dragMotionAt = 0;
    restart();
  }
  bloom.addEventListener('lostpointercapture',releaseDrag);
  window.addEventListener('pointerup',releaseDrag,true);
  window.addEventListener('pointercancel',releaseDrag,true);
  window.addEventListener('blur',releaseDrag);
  bloom.addEventListener('click',event => {
    if (dragged && event.detail) event.stopImmediatePropagation();
  },true);
  bloom.onclick = event => {
    if(event.detail&&!reduce.matches&&handshake(performance.now()))return;
    if (tapReaction(event)) return;
    if (!event.detail) disturb(0,.12,.54);
    entryTheme=null;
    modeIndex = (modeIndex+1) % modes.length;
    lightingTime = 0;
    lastTap = performance.now();
    for (let fi=0;fi<8;fi++) jointFlinch[fi] = Math.min(1,jointFlinch[fi]+.4+Math.random()*.4);
    triggerSweep(lastTap);
    noteInput(lastTap);
    bloom.setAttribute('aria-label',modes[modeIndex].name+' lighting. Tap to change RGB mode, hold to open the chrome tips, or drag to rotate.');
    headSpring.offsetVelocity += .28;
    headSpring.tiltXVelocity += (Math.random()<.5 ? -1 : 1)*.22;
    headSpring.tiltZVelocity += (Math.random()<.5 ? -1 : 1)*.18;
    physicsActive = true;
    document.documentElement.style.setProperty('--turn', (360 * ++turns) + 'deg');
    restart();
  };
})();
