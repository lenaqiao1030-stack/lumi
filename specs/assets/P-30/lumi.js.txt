// Lumi 前端：光泡、交付泡泡、开屏、对话板块与音效。页面不依赖它也能完整使用。
(() => {
  "use strict";
  const doc = document;
  const root = doc.documentElement;
  const RM = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const store = {
    get(key, fallback) {
      try {
        const raw = localStorage.getItem("lumi:" + key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem("lumi:" + key, JSON.stringify(value));
      } catch {
        /* 浏览器不让存就算了 */
      }
    },
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const today = () => {
    const d = new Date();
    return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
  };

  /* ---------- inside the chat panel: just the conversation ---------- */
  if (window.top !== window) {
    root.classList.add("embed");
    doc.addEventListener("click", (event) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (link === null) return;
      const href = link.getAttribute("href") || "";
      if (href.startsWith("#") || href.startsWith("/chat")) return;
      link.setAttribute("target", "_top");
    });
    const toBottom = () => window.scrollTo(0, doc.body.scrollHeight);
    if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", toBottom);
    else toBottom();
    return;
  }

  /* ---------- sound: short CC0 samples, off until you turn it on ---------- */
  const NAMES = ["beat", "wake", "hover", "open", "close", "send", "reply", "work", "step", "deliver", "ask", "pop", "decide", "check", "add", "remove", "undo", "watchon", "watchoff", "select", "nav", "drawer", "remind", "save", "quiet"];
  const GAIN = { beat: 0.95, wake: 0.8, hover: 0.25, open: 0.4, close: 0.3, send: 0.35, reply: 0.3, work: 0.3, step: 0.22, deliver: 0.5, ask: 0.45, pop: 0.55, decide: 0.45, check: 0.35, add: 0.45, remove: 0.35, undo: 0.35, watchon: 0.35, watchoff: 0.3, select: 0.2, nav: 0.2, drawer: 0.3, remind: 0.4, save: 0.4, quiet: 0.4 };
  const S = { on: store.get("sound", false), ctx: null, buf: {}, loaded: false };
  function loadSounds() {
    if (S.loaded) return;
    S.loaded = true;
    try {
      S.ctx = new (window.AudioContext || window.webkitAudioContext)();
    } catch {
      return;
    }
    for (const name of NAMES) {
      fetch("/assets/sfx/" + name + ".mp3")
        .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error("no sound"))))
        .then((data) => S.ctx.decodeAudioData(data))
        .then((buffer) => {
          S.buf[name] = buffer;
        })
        .catch(() => {});
    }
  }
  function play(name, opts = {}) {
    if (!S.on || S.ctx === null || !S.buf[name]) return;
    try {
      const src = S.ctx.createBufferSource();
      const gain = S.ctx.createGain();
      src.buffer = S.buf[name];
      src.playbackRate.value = opts.rate || 1;
      gain.gain.value = (opts.gain ?? 1) * GAIN[name];
      src.connect(gain).connect(S.ctx.destination);
      src.start(S.ctx.currentTime + (opts.at || 0));
    } catch {
      /* 播不了就不播 */
    }
  }
  const hasTTS = "speechSynthesis" in window;
  let voice = null;
  function pickVoice() {
    try {
      const list = speechSynthesis.getVoices().filter((v) => /^zh[-_](CN|Hans)/i.test(v.lang));
      voice = list.find((v) => /Premium|Enhanced|Tingting|Meijia|Xiaoxiao|Yunxi/i.test(v.name)) || list[0] || null;
    } catch {
      voice = null;
    }
  }
  if (hasTTS) {
    pickVoice();
    try {
      speechSynthesis.onvoiceschanged = pickVoice;
    } catch {
      /* ignore */
    }
  }
  function say(text) {
    if (!S.on || !hasTTS) return;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "zh-CN";
      if (voice) u.voice = voice;
      u.rate = 1.08;
      u.pitch = 1.08;
      speechSynthesis.speak(u);
    } catch {
      /* ignore */
    }
  }
  function setSound(on) {
    S.on = on;
    store.set("sound", on);
    if (on) {
      loadSounds();
      if (S.ctx) S.ctx.resume().catch(() => {});
    } else if (hasTTS) {
      try {
        speechSynthesis.cancel();
      } catch {
        /* ignore */
      }
    }
    if (pill) {
      pill.textContent = on ? "声音：开" : "声音：关";
      pill.setAttribute("aria-pressed", String(on));
    }
  }

  // forms and links: a sound right before the page changes
  function formSound(action) {
    if (/\/done$/.test(action)) return "check";
    if (/\/undo-done$|^\/undo\//.test(action)) return "undo";
    if (/\/tick$/.test(action)) return "remind";
    if (/\/delete$/.test(action)) return "remove";
    if (/\/dismiss$/.test(action)) return "close";
    if (/^\/suggestions\//.test(action)) return "decide";
    if (/^\/watches\/.*\/(stop|remove)$/.test(action)) return "watchoff";
    if (/^\/chat/.test(action)) return "send";
    if (/^\/about/.test(action)) return "save";
    if (/^\/cards\//.test(action) || /confirm/.test(action)) return "add";
    if (/^\/todos$|^\/goals$/.test(action)) return "add";
    return "select";
  }
  doc.addEventListener("submit", (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || event.defaultPrevented) return;
    if (form.dataset.lumiGo === "1" || !S.on) return;
    event.preventDefault();
    play(formSound(form.getAttribute("action") || ""));
    form.dataset.lumiGo = "1";
    const submitter = event.submitter;
    setTimeout(() => {
      if (submitter instanceof HTMLElement && submitter.form === form) form.requestSubmit(submitter);
      else form.requestSubmit();
    }, 130);
  });
  doc.addEventListener("click", (event) => {
    if (!S.on || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (link === null || link.classList.contains("bubble") || link.target) return;
    const href = link.getAttribute("href") || "";
    if (!href.startsWith("/") || href.startsWith("//")) return;
    event.preventDefault();
    play(href.includes("news=") || href.includes("dialog=") ? "drawer" : "nav");
    setTimeout(() => {
      location.href = href;
    }, 110);
  });

  /* ---------- page structure ---------- */
  const isChatPage = location.pathname === "/chat";
  const bubbleLink = doc.querySelector("a.bubble");
  const pageName = doc.body.dataset.page || "";
  const onBoard = pageName === "board" && location.pathname === "/";
  let field = null;
  if (onBoard) {
    const main = doc.querySelector("main");
    if (main) {
      const cols = doc.createElement("div");
      cols.className = "board-cols";
      const left = doc.createElement("div");
      left.className = "col-l";
      const right = doc.createElement("div");
      right.className = "col-r";
      field = doc.createElement("div");
      field.className = "lumi-field";
      field.setAttribute("aria-label", "Lumi 和它做好的东西");
      right.append(field);
      for (const node of Array.from(main.children)) {
        if (node.matches(".news")) right.append(node);
        else if (node.matches("h1, .board-status, .reminders, .goals, .todos, section, article") && !node.matches('[role="dialog"], .drawer, .backdrop')) left.append(node);
      }
      main.prepend(cols);
      cols.append(left, right);
      main.classList.add("has-cols");
    }
  }

  /* ---------- WebGL: Lumi (a clear bubble with a soft core) and the work bubbles ---------- */
  const canvas = doc.createElement("canvas");
  canvas.className = "lumi-gl";
  canvas.setAttribute("aria-hidden", "true");
  const fx = doc.createElement("canvas");
  fx.className = "lumi-gl";
  fx.setAttribute("aria-hidden", "true");
  const gl = canvas.getContext("webgl", { premultipliedAlpha: true, alpha: true, antialias: false });
  if (gl === null || (!bubbleLink && !onBoard) || isChatPage) {
    return;
  }
  const MAXB = 10;
  const FS = `precision highp float;
uniform vec2 uRes;uniform float uT,uDpr,uIntro,uE,uGlow;uniform vec3 uRev;uniform int uN;
uniform vec4 uB[${MAXB}];uniform vec4 uP[${MAXB}];uniform vec4 uQ[${MAXB}];uniform vec4 uK[${MAXB}];uniform vec4 uLA,uLB;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n2(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){return .55*n2(p)+.3*n2(p*2.03+3.7)+.15*n2(p*4.1+1.3);}
vec3 pal(float t){vec3 c1=vec3(.42,.55,1.),c2=vec3(.69,.49,1.),c3=vec3(1.,.56,.78),c4=vec3(1.,.77,.6),c5=vec3(.56,.94,.84);
 t=fract(t)*5.;if(t<1.)return mix(c1,c2,t);if(t<2.)return mix(c2,c3,t-1.);if(t<3.)return mix(c3,c4,t-2.);if(t<4.)return mix(c4,c5,t-3.);return mix(c5,c1,t-4.);}
float lshape(float th){return uLA.x*cos(2.*th)+uLA.y*sin(2.*th)+uLA.z*cos(3.*th)+uLA.w*sin(3.*th)+uLB.x*cos(4.*th)+uLB.y*sin(4.*th)+uLB.z*cos(5.*th)+uLB.w*sin(5.*th);}
void main(){
 vec2 f=vec2(gl_FragCoord.x,uRes.y-gl_FragCoord.y)/uDpr;vec2 res=uRes/uDpr;
 vec4 acc=vec4(0.);
 float e=clamp(uE,0.,1.);float hd=length(res*.5)+8.;float ge=smoothstep(0.,.82,e);
 vec2 mc=mix(uRev.xy,res*.5,ge);float R=mix(uRev.z,hd*1.06,ge*ge*(3.-2.*ge));
 float sdC=length(f-mc)-R;
 vec2 qq=abs(f-res*.5)-res*.5-vec2(2.)+28.;float sdF=length(max(qq,0.))+min(max(qq.x,qq.y),0.)-28.;
 float sd=mix(sdC,sdF,smoothstep(.8,1.,e));
 if(uIntro>0.){
  float o=smoothstep(-2.,2.,uE<0.?1e5:sd);float s=min(res.x,res.y);
  vec3 dk=vec3(.95,.945,.975);float cl=smoothstep(.12,.5,length(f-uRev.xy)/s);
  for(int j=0;j<5;j++){float fj=float(j);vec2 c=res*vec2(.5,.45)+vec2(cos(uT*.07+fj*1.9)*1.4,sin(uT*.09+fj*2.3))*s*(.42+.1*fj);float dd=length(f-c)/(s*(.5+.08*fj));dk=mix(dk,mix(pal(fj*.2+uT*.008),vec3(1.),.3),exp(-dd*dd*1.6)*.5*(.3+.7*cl));}
  acc=vec4(dk+(h(f+fract(uT))-.5)*.02,1.)*o*uIntro;
 }
 float gs=uE<0.?0.:max(uGlow,uIntro>0.?1.:0.);
 if(gs>.001){
  vec2 gp=f/min(res.x,res.y);float lf=fbm(gp*1.4+vec2(uT*.025,-uT*.018)+fbm(gp*1.1-uT*.02)*.8);
  vec3 pc=mix(pal(lf*.9+uT*.012),vec3(1.),.22);float w=mix(12.,30.,e)+R*.015*(1.-e);
  float band=exp(-pow(sd/w,2.)),rim=exp(-pow(sd/(w*.28),2.)),inner=sd<0.?exp(sd/(w*2.8)):0.;
  float ga=clamp((band*.62+inner*.34)*gs,0.,.82);vec3 gc=pc*ga+vec3(rim*.28*gs);
  if(e<.85&&uIntro>0.){vec2 qv=(f-mc)/max(R,1.);float L2=length(qv);if(L2<1.){vec3 N=vec3(qv,sqrt(1.-L2*L2));float sp=pow(max(dot(N,normalize(vec3(-.35,-.45,1.))),0.),90.)*(1.-e/.85);gc+=vec3(sp*.7);ga=max(ga,sp*.5);}}
  acc=vec4(gc,ga)+acc*(1.-ga);
 }
 for(int i=0;i<${MAXB};i++){
  if(i>=uN)break;
  vec4 b=uB[i];vec4 p=uP[i];vec4 hq=uQ[i];vec4 k=uK[i];
  float r=b.z;vec2 d=f-b.xy;bool isL=p.z>1.5&&p.z<3.5;bool warm=p.z>.5&&p.z<1.5;
  if(dot(d,d)>r*r*(isL?3.2:(warm?2.:1.5)))continue;
  if(isL){
   vec2 dl=d/r;float Ll=length(dl);float sh=lshape(atan(dl.y,dl.x));float Ls=Ll/(1.+sh);float fl=p.z>2.5?2.2:1.;
   float hw=exp(-max(Ls-1.,0.)*4.)*.24*step(1.,Ls)*smoothstep(1.75,1.35,Ll)*b.w;
   acc=vec4(pal(uT*.04+dl.y*.15)*hw,hw)+acc*(1.-hw);
   if(Ls<1.){
    vec3 N=vec3(dl/(1.+sh),0.);N.z=sqrt(max(0.,1.-dot(N.xy,N.xy)));
    vec2 lq=N.xy*.95+vec2(0.,uT*.12*fl);float lf=fbm(lq+fbm(lq*1.25+uT*.08*fl)*1.3);
    vec3 liq=mix(pal(lf*.95+uT*.02*fl+N.y*.25),vec3(1.),.2*(.4+.6*N.z*N.z));
    float fr=pow(1.-N.z,2.2);vec3 c=mix(liq,pal(fr*1.2+uT*.05+lf*.3)+.15,fr*.85);
    vec3 Hh=normalize(normalize(vec3(-.5,-.6,1.))+vec3(0,0,1));
    float sp=pow(max(dot(N,Hh),0.),160.)*.56+pow(max(dot(N,normalize(vec3(.4,.5,1.))),0.),30.)*.05;
    vec2 kk=N.xy-k.xy*.5-vec2(0.,.05);float cg=(exp(-dot(kk,kk)/.05)*.5+exp(-dot(kk,kk)/.2)*.22)*.4*clamp(k.w/.62,.6,1.25);
    c+=vec3(sp)+mix(vec3(1.),pal(uT*.03),.4)*cg;
    float al=mix(.97,.32+.62*fr,.62);al=max(al,max(sp,cg*.8));al=min(1.,al+fr*.21);
    float aa=smoothstep(1.,.985,Ls);al*=aa*b.w;c*=aa*b.w;acc=vec4(c*al,al)+acc*(1.-al);
   }
   continue;
  }
  vec2 dir=vec2(cos(p.y),sin(p.y));float s=1.+p.x;
  vec2 u=vec2(dot(d,dir)/s,dot(d,vec2(-dir.y,dir.x))*s)/r;vec2 q=vec2(u.x*dir.x-u.y*dir.y,u.x*dir.y+u.y*dir.x);
  float th=atan(q.y,q.x);float L=length(q)*(1.+.012*sin(3.*th+uT*1.1+p.w*6.)+.007*sin(5.*th-uT*1.7+p.w*3.));
  if(L>1.){if(warm){float hw=exp(-(L-1.)*7.)*smoothstep(1.41,1.2,L)*.22*k.w*b.w;acc=vec4(vec3(1.,.56,.78)*hw,hw)+acc*(1.-hw);}continue;}
  if(hq.z>0.&&length(q-hq.xy)<hq.z)continue;
  float z=sqrt(max(0.,1.-L*L)),ct=sqrt(1.-L*L/1.77);
  vec2 fq=q*1.6+vec2(p.w*7.,p.w*3.);vec2 wq=vec2(fbm(fq*1.2+vec2(uT*.05,0.)),fbm(fq*1.2-vec2(0.,uT*.04)+5.2));
  float sw=fbm(fq+vec2(0.,-uT*.07)+wq*1.3);float th0=mix(200.,950.,smoothstep(-1.05,1.15,q.y*.8+(sw-.5)*1.6));
  if(warm)th0=mix(380.,640.,sw);
  vec3 fc=pal(th0*ct/900.+sw*.35+uT*.015+p.w);if(warm)fc=mix(fc,vec3(1.,.56,.78),.55);
  float fres=mix(.12,1.,pow(1.-z,2.2));vec3 col=mix(vec3(1.),fc,p.z>3.5?.3:.85);float a=fres*.82;
  vec3 N=vec3(q,z);vec3 Hh=normalize(normalize(vec3(-.5,-.6,1.))+vec3(0.,0.,1.));
  float hl=pow(max(dot(N,Hh),0.),110.)*.85+pow(max(dot(N,normalize(vec3(.35,.45,1.))),0.),40.)*.12;
  vec3 pc=col*a+vec3(hl);float pa=min(1.,a+hl*.8);
  vec3 cc=p.z>3.5?vec3(.78,.8,.88):(warm?vec3(1.,.5,.74):vec3(.55,.6,1.));
  vec2 cd=q-k.xy;float cs=max(k.z,.05);float dd=dot(cd,cd);float g=exp(-dd/(cs*cs))*1.05+exp(-dd/(cs*cs*6.))*.4;
  float inner=smoothstep(1.,.7,L);vec3 Ci=cc*g*k.w+vec3(1.)*.26*inner;float Ai=max(min(1.,g*k.w*.55),.26*inner);
  pc=pc+Ci*(1.-pa);pa=pa+Ai*(1.-pa);
  float edge=smoothstep(.935,1.,L);pc=mix(pc,mix(fc,vec3(.45,.4,.8),.25),edge*.7);pa=max(pa,edge*.75);
  float aa=1.-smoothstep(.985,1.,L);pc*=b.w*aa;pa*=b.w*aa;acc=vec4(pc,pa)+acc*(1.-pa);
 }
 gl_FragColor=acc;}`;
  const U = {};
  try {
    const shader = (type, source) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "shader");
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}"));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("link");
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    for (const name of ["uRes", "uT", "uDpr", "uIntro", "uE", "uGlow", "uRev", "uN", "uB", "uP", "uQ", "uK", "uLA", "uLB"]) U[name] = gl.getUniformLocation(prog, name);
  } catch {
    return;
  }

  // from here on Lumi is drawn by the script
  doc.body.append(canvas, fx);
  doc.body.classList.add("lumi-on");
  const cx = fx.getContext("2d");
  const layer = doc.createElement("div");
  layer.className = "lumi-layer";
  const hit = doc.createElement("button");
  hit.className = "lumi-hit";
  hit.type = "button";
  hit.setAttribute("aria-label", "Lumi，点一下跟它说话");
  const tip = doc.createElement("div");
  tip.className = "lumi-tip";
  tip.setAttribute("aria-hidden", "true");
  tip.innerHTML = "<p></p><p></p><p></p>";
  layer.append(hit, tip);
  doc.body.append(layer);
  const pill = doc.createElement("button");
  pill.className = "lumi-pill";
  pill.type = "button";
  doc.body.append(pill);
  pill.addEventListener("click", () => setSound(!S.on));
  setSound(S.on);
  if (S.on) {
    const unlock = () => {
      if (S.ctx) S.ctx.resume().catch(() => {});
      doc.removeEventListener("pointerdown", unlock);
    };
    doc.addEventListener("pointerdown", unlock);
  }

  let W = innerWidth;
  let H = innerHeight;
  let DPR = Math.min(devicePixelRatio || 1, 1.5);
  function size() {
    W = innerWidth;
    H = innerHeight;
    DPR = Math.min(devicePixelRatio || 1, 1.5);
    canvas.width = fx.width = Math.round(W * DPR);
    canvas.height = fx.height = Math.round(H * DPR);
  }
  addEventListener("resize", size);
  size();
  const mobile = () => W <= 640;

  /* bodies */
  const B = [];
  const mk = (o) => {
    const b = Object.assign({ x: W - 70, y: H - 70, vx: 0, vy: 0, r: 0, tr: 40, rv: 0, a: 0, va: 0, ang: 0, film: 0, seed: Math.random(), alpha: 0, hx: 0, hy: 0, state: "live", hole: 0, hpx: 0, hpy: 0, glow: 0.85, cx: 0, cy: -0.44, cs: 0.15 }, o);
    B.push(b);
    return b;
  };
  const lumi = mk({ kind: "lumi", film: 2, alpha: 1, cx: 0, cy: 0, cs: 0.26, glow: 0.62, seed: 0.37 });
  const kick = (b, ang, amt) => {
    b.ang = ang;
    b.va += amt * 16;
    if (b === lumi) pokeModes(ang, amt * 4);
  };
  const MODES = [2, 3, 4, 5].map((n) => ({ n, u: 0, v: 0, vu: 0, vv: 0, ph1: Math.random() * 9, ph2: Math.random() * 9, w: Math.sqrt((n * (n - 1) * (n + 2)) / 8) }));
  function pokeModes(ang, str) {
    for (const m of MODES) {
      const s = (str || 1) * (1.6 / m.n) * (0.6 + Math.random() * 0.8);
      m.vu += Math.cos(m.n * ang) * s * 6;
      m.vv += Math.sin(m.n * ang) * s * 6;
    }
  }
  let lpvx = 0;
  let lpvy = 0;
  function stepModes(dt) {
    const w0 = 2 * Math.PI * 1.3;
    const ax = (lumi.vx - lpvx) / Math.max(dt, 1e-3);
    const ay = (lumi.vy - lpvy) / Math.max(dt, 1e-3);
    lpvx = lumi.vx;
    lpvy = lumi.vy;
    const A = Math.min(3500, Math.hypot(ax, ay));
    const psi = Math.atan2(ay, ax);
    for (const m of MODES) {
      const w = w0 * m.w;
      let fu = 0.55 * w * w * 0.012 * (Math.sin(T * (0.7 + m.n * 0.23) + m.ph1) + 0.6 * Math.sin(T * (1.3 + m.n * 0.31) + m.ph2));
      let fv = 0.55 * w * w * 0.012 * (Math.cos(T * (0.8 + m.n * 0.19) + m.ph2) + 0.6 * Math.sin(T * (1.1 + m.n * 0.27) + m.ph1));
      if (m.n <= 3 && A > 1 && phase === "app") {
        const k = (0.45 * A * (m.n === 2 ? 0.0016 : 0.0005) * w * w) / 60;
        fu -= Math.cos(m.n * psi) * k;
        fv -= Math.sin(m.n * psi) * k;
      }
      m.vu += (-w * w * m.u - 2 * 0.16 * w * m.vu + fu) * dt;
      m.vv += (-w * w * m.v - 2 * 0.16 * w * m.vv + fv) * dt;
      m.u += m.vu * dt;
      m.v += m.vv * dt;
      const L = Math.hypot(m.u, m.v);
      if (L > 0.18) {
        m.u *= 0.18 / L;
        m.v *= 0.18 / L;
      }
    }
  }

  /* state */
  let T = 0;
  let phase = "app";
  let revT = 0;
  let revE = -1;
  let glowS = 0;
  let revC = { x: 0, y: 0, r: 64 };
  let introR0 = 64;
  let docked = true;
  let busy = 0;
  let energy = 0.62;
  let sc = 1;
  let chatOpen = false;
  const P = { x: -1e4, y: -1e4, vx: 0, vy: 0, t: 0, in: false };
  const SLOTS = [[0.74, 0.24], [0.86, 0.72], [0.48, 0.14], [0.16, 0.2], [0.66, 0.9], [0.92, 0.36]];
  const SLOTS_M = [[0.76, 0.26], [0.82, 0.76], [0.42, 0.14], [0.1, 0.2], [0.56, 0.9], [0.94, 0.5]];
  function fieldRect() {
    return field ? field.getBoundingClientRect() : null;
  }
  function homes() {
    const fr = fieldRect();
    const vis = fr !== null && fr.bottom > 150 && fr.top < H - 120 && !focusOn();
    docked = !vis;
    if (fr) sc = Math.max(0.68, Math.min(1.08, fr.width / 820));
    const base = 92 * sc;
    if (focusOn() && !mobile()) {
      lumi.hx = W / 2;
      lumi.hy = Math.max(56, chatBox.getBoundingClientRect().top - 64);
      lumi.tbase = Math.min(46, H * 0.06);
    } else if (docked) {
      lumi.hx = W - (mobile() ? 50 : 70);
      lumi.hy = H - (mobile() ? 50 : 70);
      if (mobile() && chatOpen) lumi.hy = chatBox.getBoundingClientRect().top - 46;
      lumi.tbase = mobile() ? 30 : 36;
    } else {
      const lp = mobile() ? [0.3, 0.62] : [0.34, 0.6];
      lumi.hx = fr.left + fr.width * lp[0];
      lumi.hy = fr.top + fr.height * lp[1];
      if (chatOpen && !mobile() && lumi.hx + base + 430 > W - 16) lumi.hx = Math.max(fr.left + base + 10, W - 16 - 400 - base - 36);
      lumi.tbase = base + (chatOpen ? 8 : 0);
    }
    const slots = mobile() ? SLOTS_M : SLOTS;
    for (const b of B) {
      if (b.si === undefined || fr === null) continue;
      b.hx = fr.left + fr.width * slots[b.si][0];
      b.hy = fr.top + fr.height * slots[b.si][1];
      b.tr = b.r0 * sc * (b.hover ? 1.07 : 1);
    }
  }

  /* intro particles, rings, droplets, neural points */
  const mist = [];
  for (let i = 0; i < 150; i++) mist.push({ a: Math.random() * 6.283, k: 1.25 + Math.random() * 2.4, o: 0, v: 0, s: 0.6 + Math.random() * 1.4, w: (Math.random() - 0.5) * 0.25, al: 0.25 + Math.random() * 0.6 });
  const rings = [];
  const drops = [];
  const NP = [];
  for (let i = 0; i < 22; i++) NP.push({ rr: 0.18 + Math.random() * 0.55, a: Math.random() * 6.283, sp: (Math.random() - 0.5) * 0.5, wy: Math.random() * 6.28, s: 0.6 + Math.random() * 1.1 });
  const pulses = [];
  const watchCount = () => {
    const status = doc.querySelector(".board-status");
    const m = status ? /我在盯 (\d+) 件/.exec(status.textContent || "") : null;
    return m ? Number(m[1]) : 3;
  };

  function tick(dt) {
    T += dt;
    P.vx *= Math.exp(-7 * dt);
    P.vy *= Math.exp(-7 * dt);
    homes();
    if (phase !== "app") {
      lumi.hx = W / 2;
      lumi.hy = H * 0.42;
      if (phase !== "reveal") {
        lumi.x = lumi.hx;
        lumi.y = lumi.hy;
      }
    }
    if (phase === "app") lumi.tr = (lumi.tbase || 36) + (lumi.hover ? 5 : 0) + Math.sin(T * 1.6) * 1.1;
    else if (phase === "wait") lumi.tr = introR0 + Math.sin(T * 1.7) * 2.2;
    const eT = busy > 0 ? 1.1 : lumi.hover ? 0.9 : 0.62;
    energy += (eT - energy) * Math.min(1, dt * 3);
    lumi.flash = (lumi.flash || 0) * Math.exp(-4 * dt);
    lumi.glow = energy + lumi.flash;
    let tx = 0;
    let ty = 0;
    if (chatOpen) {
      const r = chatBox.getBoundingClientRect();
      tx = r.left + r.width / 2 - lumi.x;
      ty = r.top + r.height / 2 - lumi.y;
    } else if (P.in) {
      tx = P.x - lumi.x;
      ty = P.y - lumi.y;
    } else {
      tx = Math.sin(T * 0.3) * 100;
      ty = Math.cos(T * 0.23) * 60;
    }
    const dl = Math.hypot(tx, ty) || 1;
    const mm = Math.min(0.26, dl / 700);
    lumi.cx += ((tx / dl) * mm - lumi.cx) * Math.min(1, dt * 4);
    lumi.cy += ((ty / dl) * mm - lumi.cy) * Math.min(1, dt * 4);
    lumi.film = busy > 0 ? 3 : 2;
    for (const b of B) {
      if (b !== lumi) {
        const show = onBoard && !b.dead && !focusOn();
        b.alpha += ((show ? 1 : 0) - b.alpha) * Math.min(1, dt * 5);
      }
      if (b.kind === "decide") b.glow = 0.75 + 0.35 * Math.sin(T * 2.2 + b.seed * 5);
      if (b.state === "bud") {
        b.bt += dt;
        const dist = lumi.r * 0.8 + b.r * 0.45;
        b.x = lumi.x + Math.cos(b.dir) * dist;
        b.y = lumi.y + Math.sin(b.dir) * dist;
        lumi.ang = b.dir;
        lumi.a += (0.05 * Math.min(1, b.bt / 0.8) - lumi.a) * dt * 6;
        if (b.bt > 0.85) {
          b.state = "live";
          b.vx = Math.cos(b.dir) * 150;
          b.vy = Math.sin(b.dir) * 150;
          kick(lumi, b.dir + Math.PI, 0.06);
          play(b.kind === "decide" ? "ask" : "deliver");
          lumi.flash = 0.6;
        }
      } else if (b.state === "pop") {
        b.pt += dt;
        b.hole = (b.pt / 0.085) * 2.3;
        if (b.pt > 0.085) {
          b.dead = true;
          burst(b);
        }
      } else if (b !== lumi || phase === "app") {
        const bob = Math.sin(T * (b.kind === "decide" ? 0.9 : 0.55) + b.seed * 9) * (b.kind === "decide" ? 9 : 6);
        const K = b === lumi ? (docked ? 9 : 3.2) : 1.8;
        let fxx = (b.hx - b.x) * K;
        let fyy = (b.hy + (b === lumi && docked ? 0 : bob) - b.y) * K;
        if (!RM && !(b === lumi && docked)) {
          fxx += Math.sin(T * 0.31 + b.seed * 20) * 10;
          fyy += Math.cos(T * 0.27 + b.seed * 13) * 8;
        }
        if (P.in && !RM && b.alpha > 0.3) {
          const dx = b.x - P.x;
          const dy = b.y - P.y;
          const d = Math.hypot(dx, dy);
          const R = b.r + 140;
          if (d < R) {
            const k = (1 - d / R) ** 2;
            const wgt = b === lumi ? 0.35 : 1;
            fxx += (P.vx * k * 2.2 + (dx / (d + 1)) * k * 80) * wgt;
            fyy += (P.vy * k * 2.2 + (dy / (d + 1)) * k * 80) * wgt;
            const sp = Math.hypot(P.vx, P.vy);
            if (d < b.r * 1.2 && sp > 260) kick(b, Math.atan2(P.vy, P.vx), Math.min(0.05, sp / 24000) * dt * 20);
          }
        }
        if (b === lumi && lumi.hover) {
          fxx *= 0.4;
          fyy *= 0.4;
        }
        if (b !== lumi) {
          const top = 86 + b.r;
          if (b.y < top) fyy += (top - b.y) * 30;
        }
        if (chatOpen && b !== lumi && !mobile()) {
          const c = chatBox.getBoundingClientRect();
          const l = c.left - b.r - 12;
          const t = c.top - b.r - 12;
          const rr = c.right + b.r + 12;
          const bt = c.bottom + b.r + 12;
          if (b.x > l && b.x < rr && b.y > t && b.y < bt) {
            const e = [b.x - l, rr - b.x, b.y - t, bt - b.y];
            const mn = Math.min(...e);
            if (mn === e[0]) fxx -= 420;
            else if (mn === e[1]) fxx += 420;
            else if (mn === e[2]) fyy -= 420;
            else fyy += 420;
          }
        }
        b.vx += fxx * dt;
        b.vy += fyy * dt;
        const drag = Math.exp(-(b === lumi && docked ? 6 : 2.2) * dt);
        b.vx *= drag;
        b.vy *= drag;
      }
    }
    const live = B.filter((b) => b.state === "live" && b.alpha > 0.5);
    if (phase === "app") {
      for (let i = 0; i < live.length; i++) {
        for (let j = i + 1; j < live.length; j++) {
          const a = live[i];
          const c = live[j];
          if ((a === lumi || c === lumi) && docked) continue;
          const dx = c.x - a.x;
          const dy = c.y - a.y;
          const d = Math.hypot(dx, dy) || 1;
          const m = a.r + c.r + 6;
          if (d < m) {
            const nx = dx / d;
            const ny = dy / d;
            const o = m - d;
            const ma = a.r * a.r;
            const mc = c.r * c.r;
            const t = ma + mc;
            a.x -= (nx * o * mc) / t;
            a.y -= (ny * o * mc) / t;
            c.x += (nx * o * ma) / t;
            c.y += (ny * o * ma) / t;
            const rv = (c.vx - a.vx) * nx + (c.vy - a.vy) * ny;
            if (rv < 0) {
              const j2 = (-1.5 * rv) / t;
              a.vx -= j2 * mc * nx;
              a.vy -= j2 * mc * ny;
              c.vx += j2 * ma * nx;
              c.vy += j2 * ma * ny;
              const amt = Math.min(0.05, -rv / 2500);
              kick(a, Math.atan2(ny, nx), amt);
              kick(c, Math.atan2(ny, nx), amt);
            }
          }
        }
      }
    }
    for (let i = B.length - 1; i >= 0; i--) {
      const b = B[i];
      if (b.dead) {
        if (b.lab) b.lab.remove();
        B.splice(i, 1);
        continue;
      }
      if (b.state === "live" && (b !== lumi || phase === "app")) {
        b.x += b.vx * dt;
        b.y += b.vy * dt;
      }
      b.rv += ((b.tr - b.r) * 110 - b.rv * 11) * dt;
      b.r = Math.max(0, b.r + b.rv * dt);
      b.va += (-196 * b.a - 4.5 * b.va) * dt;
      b.a += b.va * dt;
      b.a = Math.max(-0.22, Math.min(0.22, b.a));
      if (b.lab) {
        const s = b.r / b.lw;
        b.lab.style.transform = `translate(${b.x - b.lw}px,${b.y - b.lw}px) scale(${s.toFixed(3)})`;
        b.lab.style.opacity = b.state === "bud" ? "0" : String(b.alpha);
        b.lab.style.pointerEvents = b.alpha > 0.6 && b.state === "live" ? "auto" : "none";
      }
    }
    if (phase === "reveal") {
      revT += dt;
      const k = Math.min(1, revT / 1.15);
      revE = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      lumi.alpha = Math.max(0, 1 - k * 6);
      if (k > 0.3) doc.body.classList.remove("lumi-pre");
      if (k >= 1) finishIntro();
    }
    if (phase === "app") glowS += (0 - glowS) * Math.min(1, dt * 0.55);
    const lr = Math.max(lumi.r, 24);
    hit.style.width = hit.style.height = 2 * lr + "px";
    hit.style.transform = `translate(${lumi.x - lr}px,${lumi.y - lr}px)`;
    if (tipOn) placeTip();
    for (const p of NP) p.a += p.sp * dt * (busy > 0 ? 3 : 1) * (0.6 + energy * 0.6);
    if (busy > 0 && Math.random() < dt * 9) pulses.push({ i: (Math.random() * NP.length) | 0, j: (Math.random() * NP.length) | 0, t: 0 });
    for (const p of pulses) p.t += dt * 2.2;
    for (let i = pulses.length - 1; i >= 0; i--) if (pulses[i].t >= 1) pulses.splice(i, 1);
    for (const m of mist) {
      m.v += (-m.o * 9 - m.v * 2.4) * dt;
      m.o += m.v * dt;
      m.a += m.w * dt * (phase === "reveal" ? 3 : 1);
    }
    for (const g of rings) {
      g.r += g.sp * dt;
      g.al -= dt * 0.9;
    }
    for (let i = rings.length - 1; i >= 0; i--) if (rings[i].al <= 0) rings.splice(i, 1);
    for (const d of drops) {
      d.vy += 520 * dt;
      d.vx *= Math.exp(-1.5 * dt);
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.l -= dt;
    }
    for (let i = drops.length - 1; i >= 0; i--) if (drops[i].l <= 0) drops.splice(i, 1);
    for (const b of B) {
      if (b.kind === "decide" && b.state === "live" && T - (b.nudge || 0) > 11) {
        b.nudge = T;
        kick(b, -Math.PI / 2, 0.045);
      }
    }
  }
  function burst(b) {
    const n = Math.round(14 + b.r * 0.25);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283;
      const sp = 60 + Math.random() * 200;
      drops.push({ x: b.x + Math.cos(a) * b.r * 0.9, y: b.y + Math.sin(a) * b.r * 0.9, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60, l: 0.35 + Math.random() * 0.45, s: 0.8 + Math.random() * 1.8 });
    }
    rings.push({ x: b.x, y: b.y, r: b.r, sp: 260, al: 0.35, w: 1.2 });
  }

  const fB = new Float32Array(MAXB * 4);
  const fP = new Float32Array(MAXB * 4);
  const fQ = new Float32Array(MAXB * 4);
  const fK = new Float32Array(MAXB * 4);
  function render() {
    let n = 0;
    for (const b of [lumi, ...B.filter((x) => x !== lumi)]) {
      if (n >= MAXB) break;
      if (b.r < 1 || b.alpha <= 0.01) continue;
      fB.set([b.x, b.y, b.r, b.alpha], n * 4);
      fP.set([b.a, b.ang, b.film, b.seed], n * 4);
      fQ.set([b.hpx, b.hpy, b.hole, 0], n * 4);
      fK.set([b.cx, b.cy, b.cs, b.glow], n * 4);
      n++;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(U.uRes, canvas.width, canvas.height);
    gl.uniform1f(U.uT, T);
    gl.uniform1f(U.uDpr, DPR);
    gl.uniform1f(U.uIntro, phase === "app" ? 0 : 1);
    gl.uniform3f(U.uRev, revC.x, revC.y, revC.r);
    gl.uniform1f(U.uE, phase === "reveal" ? revE : phase === "app" ? 1 : -1);
    gl.uniform1f(U.uGlow, glowS);
    gl.uniform1i(U.uN, n);
    gl.uniform4fv(U.uB, fB);
    gl.uniform4fv(U.uP, fP);
    gl.uniform4fv(U.uQ, fQ);
    gl.uniform4fv(U.uK, fK);
    const a = 0.6;
    const w2 = lumi.a * 0.25;
    gl.uniform4f(U.uLA, MODES[0].u * a + w2 * Math.cos(2 * lumi.ang), MODES[0].v * a + w2 * Math.sin(2 * lumi.ang), MODES[1].u * a, MODES[1].v * a);
    gl.uniform4f(U.uLB, MODES[2].u * a, MODES[2].v * a, MODES[3].u * a, MODES[3].v * a);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    cx.setTransform(DPR, 0, 0, DPR, 0, 0);
    cx.clearRect(0, 0, W, H);
    if (lumi.r > 8 && lumi.alpha > 0.05 && !(phase === "reveal" && revT > 0.5)) {
      cx.save();
      cx.beginPath();
      cx.arc(lumi.x, lumi.y, lumi.r * 0.9, 0, 6.283);
      cx.clip();
      const pts = NP.map((p, i) => {
        const r = lumi.r;
        const rr = p.rr * (1 + 0.06 * Math.sin(T * 0.8 + i));
        return [lumi.x + lumi.cx * r * 0.6 + Math.cos(p.a) * rr * r, lumi.y + lumi.cy * r * 0.6 + Math.sin(p.a) * rr * r * 0.88 + Math.sin(T * 0.6 + p.wy) * r * 0.05];
      });
      const lim = lumi.r * 0.42;
      const e = Math.min(1.4, energy + (lumi.flash || 0));
      cx.lineWidth = 0.8;
      cx.strokeStyle = "#ffffff";
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          const d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
          if (d < lim) {
            cx.globalAlpha = (1 - d / lim) * 0.55 * e;
            cx.beginPath();
            cx.moveTo(pts[i][0], pts[i][1]);
            cx.lineTo(pts[j][0], pts[j][1]);
            cx.stroke();
          }
        }
      }
      cx.fillStyle = "#ffffff";
      cx.shadowColor = "#7a5cff";
      cx.shadowBlur = 6;
      for (let i = 0; i < pts.length; i++) {
        cx.globalAlpha = Math.min(1, 0.45 + 0.5 * e);
        cx.beginPath();
        cx.arc(pts[i][0], pts[i][1], NP[i].s * (lumi.r > 50 ? 1.1 : 0.75), 0, 6.283);
        cx.fill();
      }
      cx.shadowBlur = 0;
      for (const p of pulses) {
        const a2 = pts[p.i];
        const b2 = pts[p.j];
        cx.globalAlpha = Math.sin(p.t * 3.14);
        cx.beginPath();
        cx.arc(a2[0] + (b2[0] - a2[0]) * p.t, a2[1] + (b2[1] - a2[1]) * p.t, 1.8, 0, 6.283);
        cx.fill();
      }
      const nw = Math.min(6, watchCount());
      for (let i = 0; i < nw; i++) {
        const an = (i / nw) * 6.283 + T * 0.5;
        const rad = lumi.r * 0.62;
        for (let k = 1; k < 7; k++) {
          const a3 = an - k * 0.06;
          cx.globalAlpha = 0.32 * (1 - k / 7);
          cx.fillStyle = "#ffd0ea";
          cx.beginPath();
          cx.arc(lumi.x + Math.cos(a3) * rad, lumi.y + Math.sin(a3) * rad * 0.9, 2.2 * (1 - k / 9), 0, 6.283);
          cx.fill();
        }
        cx.globalAlpha = 0.95;
        cx.fillStyle = "#ffffff";
        cx.shadowColor = "#ff6fb0";
        cx.shadowBlur = 8;
        cx.beginPath();
        cx.arc(lumi.x + Math.cos(an) * rad, lumi.y + Math.sin(an) * rad * 0.9, lumi.r > 50 ? 2.8 : 2, 0, 6.283);
        cx.fill();
        cx.shadowBlur = 0;
      }
      cx.restore();
    }
    if (phase !== "app") {
      const fade = phase === "reveal" ? Math.max(0, 1 - revT / 0.9) : 1;
      cx.fillStyle = "#9c86ff";
      for (const m of mist) {
        const rad = lumi.r * (m.k + m.o);
        cx.globalAlpha = m.al * fade * (0.35 + 0.65 * Math.min(1, Math.abs(m.v) / 120 + 0.3));
        cx.beginPath();
        cx.arc(lumi.x + Math.cos(m.a) * rad, lumi.y + Math.sin(m.a) * rad * 0.92, m.s, 0, 6.283);
        cx.fill();
      }
    }
    cx.strokeStyle = "#9c86ff";
    for (const g of rings) {
      cx.globalAlpha = Math.max(0, g.al);
      cx.lineWidth = g.w || 1.5;
      cx.beginPath();
      cx.arc(g.x, g.y, g.r, 0, 6.283);
      cx.stroke();
    }
    cx.fillStyle = "#a48cff";
    for (const d of drops) {
      cx.globalAlpha = Math.max(0, d.l * 1.6) * 0.8;
      cx.beginPath();
      cx.arc(d.x, d.y, d.s, 0, 6.283);
      cx.fill();
    }
    cx.globalAlpha = 1;
  }

  /* ---------- suggestions become bubbles on the board ---------- */
  const sheet = doc.createElement("div");
  sheet.className = "lumi-sheet";
  sheet.hidden = true;
  sheet.setAttribute("role", "region");
  sheet.setAttribute("aria-label", "Lumi 的建议");
  doc.body.append(sheet);
  const holder = doc.querySelector(".suggestions");
  function cutTitle(text) {
    const s = text.trim();
    return s.length > 9 ? s.slice(0, 9) + "…" : s;
  }
  function readCards() {
    if (!holder) return [];
    const out = [];
    for (const art of Array.from(holder.querySelectorAll(".suggestion"))) {
      const forms = Array.from(art.querySelectorAll("form")).map((f) => f.getAttribute("action") || "");
      const m = forms.map((a) => /^\/suggestions\/([A-Za-z0-9_]+)\/(view|keep|retain)$/.exec(a)).find(Boolean);
      if (!m) continue;
      const ps = Array.from(art.querySelectorAll(":scope > p")).map((p) => (p.textContent || "").trim());
      const head = ps[0] || "";
      const title = head.includes("·") ? head.split("·").slice(1).join("·").trim() : ps[1] || "";
      let label;
      let kind;
      if (m[2] === "view") {
        kind = "ready";
        label = { i: "已备好 · " + (ps[1] || ""), b: (ps[1] || "资料") + "好了", s: cutTitle(title) };
      } else if (m[2] === "keep") {
        kind = "decide";
        label = { i: "待确认", b: "要你定", s: cutTitle(title) };
      } else {
        kind = "trim";
        label = { i: "建议清理", b: ps[2] || "放了很久", s: cutTitle(ps[1] || "") };
      }
      out.push({ id: m[1], kind, label, art });
    }
    return out;
  }
  function freeSlot() {
    const used = new Set(B.filter((b) => b.si !== undefined && !b.dead).map((b) => b.si));
    for (let i = 0; i < SLOTS.length; i++) if (!used.has(i)) return i;
    return null;
  }
  function addBubble(card, bud) {
    const si = freeSlot();
    if (si === null) return;
    const r0 = card.kind === "decide" ? 66 : card.kind === "trim" ? 56 : 64;
    const b = mk({ kind: card.kind, card, si, r0, film: card.kind === "decide" ? 1 : card.kind === "trim" ? 4 : 0, glow: card.kind === "trim" ? 0.5 : 0.85, state: bud ? "bud" : "live", bt: 0, r: bud ? 0 : r0 * 0.3 });
    homes();
    b.lw = b.r0 * sc;
    b.tr = b.lw;
    if (!bud) {
      b.x = b.hx;
      b.y = b.hy;
    }
    b.dir = Math.atan2(b.hy - lumi.y, b.hx - lumi.x);
    const lab = doc.createElement("button");
    lab.type = "button";
    lab.className = "lumi-bl" + (card.kind === "decide" ? " decide" : "");
    const i = doc.createElement("i");
    i.textContent = card.label.i;
    const bb = doc.createElement("b");
    bb.textContent = card.label.b;
    const sp = doc.createElement("span");
    sp.textContent = card.label.s;
    lab.append(i, bb, sp);
    lab.setAttribute("aria-label", `${card.label.i}：${card.label.b}，${card.label.s}`);
    lab.style.width = lab.style.height = 2 * b.lw + "px";
    lab.addEventListener("pointerenter", () => {
      b.hover = true;
    });
    lab.addEventListener("pointerleave", () => {
      b.hover = false;
    });
    lab.addEventListener("click", (event) => popBubble(b, event));
    layer.insertBefore(lab, tip);
    b.lab = lab;
  }
  function popBubble(b, event) {
    if (b.state !== "live") return;
    let hx = 0;
    let hy = -0.7;
    if (event && event.clientX) {
      hx = (event.clientX - b.x) / b.r;
      hy = (event.clientY - b.y) / b.r;
      const l = Math.hypot(hx, hy);
      if (l > 0.9) {
        hx *= 0.9 / l;
        hy *= 0.9 / l;
      }
    }
    b.hpx = hx;
    b.hpy = hy;
    b.state = "pop";
    b.pt = 0;
    b.hole = 0.01;
    play("pop");
    const card = b.card;
    setTimeout(() => {
      if (card.kind === "ready") {
        const form = card.art.querySelector("form");
        if (form) {
          form.dataset.lumiGo = "1";
          form.requestSubmit();
        }
        return;
      }
      openSheet(card.art);
    }, 160);
  }
  function openSheet(art) {
    sheet.replaceChildren();
    const close = doc.createElement("button");
    close.type = "button";
    close.textContent = "✕";
    close.setAttribute("aria-label", "关闭");
    close.addEventListener("click", closeSheet);
    sheet.append(close, art);
    sheet.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => sheet.classList.add("on")));
    const first = art.querySelector("a, button");
    if (first instanceof HTMLElement) first.focus({ preventScroll: true });
  }
  function closeSheet() {
    if (sheet.hidden) return;
    sheet.classList.remove("on");
    play("close");
    setTimeout(() => {
      const art = sheet.querySelector(".suggestion");
      if (art && holder) holder.append(art);
      sheet.hidden = true;
    }, 380);
  }
  function placeCards(withBud) {
    const cards = readCards();
    const seen = new Set(store.get("seen", []));
    let delay = withBud ? 900 : 300;
    for (const card of cards) {
      const fresh = !seen.has(card.id);
      if (fresh || withBud) {
        setTimeout(() => addBubble(card, true), delay);
        delay += 800;
      } else addBubble(card, false);
    }
    store.set("seen", cards.map((c) => c.id).concat(Array.from(seen)).slice(0, 200));
  }

  /* ---------- hover: Lumi introduces itself, typing fast ---------- */
  let tipOn = false;
  let typing = 0;
  let tipHide = 0;
  function placeTip() {
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let x = lumi.x + lumi.r * 0.55;
    let y = lumi.y - lumi.r - th - 8;
    if (x + tw > W - 12) x = lumi.x - lumi.r * 0.55 - tw;
    x = Math.max(12, Math.min(W - tw - 12, x));
    if (y < 70) y = lumi.y + lumi.r + 10;
    if (y + th > H - 8) y = lumi.y - lumi.r - th - 8;
    tip.style.transform = `translate(${x}px,${y}px)`;
  }
  async function typeLines(lines) {
    const my = ++typing;
    const ps = tip.querySelectorAll("p");
    ps.forEach((p) => {
      p.textContent = "";
    });
    tipOn = true;
    placeTip();
    tip.classList.add("on");
    for (let i = 0; i < ps.length; i++) {
      const text = lines[i] || "";
      if (!text) continue;
      const caret = doc.createElement("i");
      caret.className = "lumi-caret";
      for (let k = 1; k <= text.length; k++) {
        if (my !== typing) return;
        ps[i].textContent = text.slice(0, k);
        ps[i].append(caret);
        await wait("。，".includes(text[k - 1]) ? 70 : 16);
      }
      if (lines[i + 1]) caret.remove();
      await wait(90);
    }
  }
  function tipLines() {
    if (onBoard) return ["Hi，我是 Lumi。", `我在盯 ${watchCount()} 件事，做好了会自己浮上来。`, "点一下，跟我说话。"];
    const spans = bubbleLink ? Array.from(bubbleLink.querySelectorAll("span")).map((s) => (s.textContent || "").trim()) : [];
    return [spans[0] || "我是 Lumi。", spans[1] || "", ""];
  }
  function showTip() {
    if (phase !== "app" || chatOpen) return;
    clearTimeout(tipHide);
    lumi.hover = true;
    if (tipOn && tip.classList.contains("on")) return;
    play("hover");
    typeLines(tipLines());
  }
  function hideTip(delay = 420) {
    lumi.hover = false;
    clearTimeout(tipHide);
    tipHide = setTimeout(() => {
      typing++;
      tip.classList.remove("on");
      tipOn = false;
    }, delay);
  }
  hit.addEventListener("pointerenter", showTip);
  hit.addEventListener("pointerleave", () => hideTip());
  hit.addEventListener("focus", showTip);
  hit.addEventListener("blur", () => hideTip());

  /* ---------- the chat panel, pulled out of Lumi ---------- */
  const chatBox = doc.createElement("div");
  chatBox.className = "lumi-chat";
  chatBox.hidden = true;
  chatBox.setAttribute("role", "region");
  chatBox.setAttribute("aria-label", "和 Lumi 对话");
  chatBox.innerHTML = '<div class="lumi-chat-h"><strong><span class="lumi-dot"></span>Lumi</strong><button type="button" data-a="focus">专注</button><button type="button" data-a="full">全屏</button><button type="button" data-a="close" aria-label="关闭对话">✕</button></div>';
  const frame = doc.createElement("iframe");
  frame.title = "和 Lumi 对话";
  chatBox.append(frame);
  const veil = doc.createElement("div");
  veil.className = "lumi-veil";
  doc.body.append(veil, chatBox);
  const focusOn = () => chatBox.classList.contains("focus");
  function chatHref() {
    return bubbleLink ? bubbleLink.getAttribute("href") || "/chat" : "/chat";
  }
  function placeChat() {
    if (mobile()) return;
    const cw = chatBox.offsetWidth;
    const ch = chatBox.offsetHeight;
    homes();
    let x;
    let y;
    if (docked) {
      x = W - cw - 24;
      y = H - ch - 110;
    } else {
      x = lumi.hx + (lumi.tbase || 80) + 28;
      if (x + cw > W - 12) x = Math.max(12, lumi.hx - (lumi.tbase || 80) - 28 - cw);
      y = Math.max(70, Math.min(H - ch - 16, lumi.hy - ch * 0.5));
    }
    chatBox.style.left = Math.max(12, x) + "px";
    chatBox.style.top = Math.max(64, y) + "px";
  }
  const INTRO_LINE = "Hi，我是 Lumi。你告诉我想做成的事，我替你盯着变化、整理资料，做好了就放进泡泡里；只有需要你拍板的事，我才会来问你。";
  function openChat() {
    if (chatOpen) return;
    chatOpen = true;
    hideTip(0);
    if (!frame.getAttribute("src")) frame.setAttribute("src", chatHref());
    chatBox.hidden = false;
    placeChat();
    play("open");
    kick(lumi, 0, 0.05);
    if (store.get("greeted", "") !== today()) {
      store.set("greeted", today());
      say(INTRO_LINE);
    }
  }
  function closeChat() {
    if (!chatOpen) return;
    chatOpen = false;
    chatBox.hidden = true;
    chatBox.classList.remove("focus");
    veil.classList.remove("on");
    doc.body.classList.remove("lumi-focus");
    chatBox.querySelector('[data-a="focus"]').textContent = "专注";
    if (hasTTS) {
      try {
        speechSynthesis.cancel();
      } catch {
        /* ignore */
      }
    }
    play("close");
  }
  function toggleFocus() {
    const on = chatBox.classList.toggle("focus");
    veil.classList.toggle("on", on);
    doc.body.classList.toggle("lumi-focus", on);
    chatBox.querySelector('[data-a="focus"]').textContent = on ? "还原" : "专注";
    play(on ? "open" : "close");
    if (!on) placeChat();
  }
  chatBox.addEventListener("click", (event) => {
    const btn = event.target instanceof Element ? event.target.closest("[data-a]") : null;
    if (!btn) return;
    const a = btn.getAttribute("data-a");
    if (a === "close") closeChat();
    else if (a === "focus") toggleFocus();
    else if (a === "full") location.href = chatHref();
  });
  veil.addEventListener("click", closeChat);
  hit.addEventListener("click", (event) => {
    if (phase !== "app") return;
    if (event.metaKey || event.ctrlKey) {
      location.href = chatHref();
      return;
    }
    if (chatOpen) closeChat();
    else openChat();
  });
  addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (!sheet.hidden) closeSheet();
      else if (chatOpen) closeChat();
      else if (phase === "wait" || phase === "beat") skipIntro();
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      if (chatOpen) closeChat();
      else openChat();
    }
  });
  let drag = null;
  const head = chatBox.querySelector(".lumi-chat-h");
  head.addEventListener("pointerdown", (event) => {
    if (event.target instanceof Element && event.target.closest("button")) return;
    if (focusOn() || mobile()) return;
    drag = { x: event.clientX - chatBox.offsetLeft, y: event.clientY - chatBox.offsetTop };
    head.setPointerCapture(event.pointerId);
  });
  head.addEventListener("pointermove", (event) => {
    if (!drag) return;
    chatBox.style.left = Math.max(-200, Math.min(W - 120, event.clientX - drag.x)) + "px";
    chatBox.style.top = Math.max(60, Math.min(H - 60, event.clientY - drag.y)) + "px";
  });
  head.addEventListener("pointerup", () => {
    drag = null;
  });
  // Lumi works faster while the conversation shows a running step; a new reply rings once
  let lastReplies = -1;
  setInterval(() => {
    if (!chatOpen) return;
    let inner;
    try {
      inner = frame.contentDocument;
    } catch {
      inner = null;
    }
    if (!inner) return;
    const running = inner.querySelector(".step-doing") !== null || /正在想|苦思冥想/.test(inner.body ? inner.body.textContent || "" : "");
    busy = running ? 1 : 0;
    const replies = inner.querySelectorAll(".msg-lumi").length;
    if (lastReplies >= 0 && replies > lastReplies) play("reply");
    if (running && lastReplies === replies) {
      /* 还在干活 */
    }
    lastReplies = replies;
  }, 700);

  /* ---------- intro: once a day on the board ---------- */
  let intro = null;
  function thump(strength, dub) {
    play("beat", { rate: dub ? 1.22 : 0.9, gain: dub ? 0.55 * strength : strength });
    lumi.rv += (dub ? 110 : 190) * strength;
    if (!dub) introR0 += 7;
    lumi.flash = dub ? 0.5 : 1.1;
    kick(lumi, Math.random() * 6.283, 0.05 * strength);
    rings.push({ x: lumi.x, y: lumi.y, r: lumi.r, sp: dub ? 160 : 240, al: dub ? 0.25 : 0.45 * strength, w: 1.2 });
    for (const m of mist) m.v += (dub ? 60 : 130) * strength * (0.6 + Math.random() * 0.6);
    for (let i = 0; i < 6; i++) pulses.push({ i: (Math.random() * NP.length) | 0, j: (Math.random() * NP.length) | 0, t: 0 });
  }
  function enterIntro(withSound) {
    if (phase !== "wait") return;
    setSound(withSound);
    if (withSound && hasTTS) {
      try {
        speechSynthesis.speak(new SpeechSynthesisUtterance(""));
      } catch {
        /* ignore */
      }
    }
    intro.classList.add("go");
    phase = "beat";
    const beats = [[0, 0.8], [0.26, 0.5], [1.0, 1], [1.25, 0.6], [1.92, 1.2], [2.16, 0.8]];
    beats.forEach(([t, s], i) => setTimeout(() => {
      thump(s, i % 2 === 1);
      if (i === 5) setTimeout(startReveal, 90);
    }, 300 + t * 1000));
  }
  function startReveal() {
    phase = "reveal";
    revT = 0;
    revE = 0;
    introR0 = lumi.r;
    revC = { x: lumi.x, y: lumi.y, r: lumi.r * 0.98 };
    play("wake");
    for (const m of mist) m.v += 260;
  }
  function finishIntro() {
    if (phase === "app") return;
    phase = "app";
    glowS = 1;
    doc.body.classList.remove("lumi-pre");
    if (intro) intro.remove();
    intro = null;
    homes();
    lumi.alpha = 1;
    lumi.r = 0;
    lumi.rv = 0;
    lumi.x = lumi.hx;
    lumi.y = lumi.hy;
    lumi.vx = lumi.vy = 0;
    placeCards(true);
  }
  function skipIntro() {
    if (phase === "app") return;
    phase = "app";
    doc.body.classList.remove("lumi-pre");
    if (intro) intro.remove();
    intro = null;
    homes();
    lumi.x = lumi.hx;
    lumi.y = lumi.hy;
    lumi.alpha = 1;
    placeCards(false);
  }
  function startIntro() {
    intro = doc.createElement("div");
    intro.className = "lumi-intro";
    intro.innerHTML = '<button type="button" class="skip">跳过</button><div class="lumi-intro-c"><h2>Lumi</h2><p>你定目标，跑腿的事交给它。</p><div class="row"><button type="button" data-s="1">带声音进入</button><button type="button" class="ghost" data-s="0">静音进入</button></div><p style="font-size:.8125rem">戴上耳机，听它醒过来</p></div>';
    doc.body.append(intro);
    doc.body.classList.add("lumi-pre");
    intro.addEventListener("click", (event) => {
      const btn = event.target instanceof Element ? event.target.closest("button") : null;
      if (!btn) return;
      if (btn.classList.contains("skip")) skipIntro();
      else enterIntro(btn.getAttribute("data-s") === "1");
    });
    phase = "wait";
    lumi.x = lumi.hx = W / 2;
    lumi.y = lumi.hy = H * 0.42;
    introR0 = Math.min(64, W * 0.14);
    lumi.tr = introR0;
    lumi.r = 4;
    store.set("intro", today());
  }

  /* ---------- pointer air ---------- */
  addEventListener("pointermove", (event) => {
    const t = performance.now();
    if (P.in) {
      const d = Math.max(8, t - P.t);
      P.vx = P.vx * 0.5 + (0.5 * (event.clientX - P.x) / d) * 1000;
      P.vy = P.vy * 0.5 + (0.5 * (event.clientY - P.y) / d) * 1000;
    }
    P.x = event.clientX;
    P.y = event.clientY;
    P.t = t;
    P.in = true;
  }, { passive: true });
  doc.addEventListener("pointerout", (event) => {
    if (!event.relatedTarget) P.in = false;
  });

  /* ---------- go ---------- */
  homes();
  lumi.x = lumi.hx;
  lumi.y = lumi.hy;
  lumi.r = lumi.tbase || 36;
  if (onBoard && !RM && store.get("intro", "") !== today()) startIntro();
  else if (onBoard) placeCards(false);
  let last = performance.now();
  function frameLoop(now) {
    const dt = Math.min(0.033, (now - last) / 1000);
    last = now;
    tick(dt);
    if (!RM) stepModes(dt);
    render();
    requestAnimationFrame(frameLoop);
  }
  requestAnimationFrame(frameLoop);
})();
