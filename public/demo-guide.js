// 演示站的自动播放：在真实的看板上自己点、自己说。只在演示站加载，产品页面不带它。
(() => {
  "use strict";
  const doc = document;
  const bar = doc.querySelector(".lumi-demo-bar");
  if (window.top !== window) {
    if (bar) bar.remove();
    return;
  }
  const self = doc.currentScript;
  const restarted = Boolean(self && self.dataset.restarted === "1");
  const RM = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const onBoard = location.pathname === "/" && doc.body.dataset.page === "board";
  const SEGMENTS = Array.from(bar ? bar.querySelectorAll(".lumi-demo-steps li") : []).map((li) => [li.textContent || "", li.dataset.line || ""]);

  /* ---------- 进度：换页、刷新都接得上 ---------- */
  const KEY = "lumi-guide";
  const FRESH = { i: 0, t: 0, playing: true, now: "", lost: 0, done: false };
  let st = { ...FRESH };
  try {
    st = { ...FRESH, ...JSON.parse(sessionStorage.getItem(KEY) || "{}") };
  } catch {
    /* 存不了就只在这一页有效 */
  }
  const save = () => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(st));
    } catch {
      /* 同上 */
    }
  };
  if (restarted) st = { ...FRESH, lost: st.lost + 1, playing: st.lost < 2 };

  /* ---------- 左下角的细条、一句说明、指针 ---------- */
  const style = doc.createElement("style");
  style.textContent = `
.lumi-demo-bar{display:none!important}
.lg{position:fixed;z-index:9;left:max(16px,calc((100% - var(--board-width))/2 + 16px));bottom:16px;display:flex;align-items:center;gap:10px;height:40px;padding:0 6px 0 16px;border-radius:99px;background:rgba(20,26,46,.92);color:#fff;font-size:13px;white-space:nowrap}
.lg .d{display:flex;gap:5px}
.lg .d i{width:6px;height:6px;border-radius:99px;background:rgba(255,255,255,.3);transition:width .4s,background .4s}
.lg .d i.was{background:rgba(255,255,255,.7)}
.lg .d i.on{width:20px;background:#c9b8ff}
.lg b{font-weight:500;min-width:4em}
.lg button{display:inline-grid;place-items:center;width:32px;height:32px;padding:0;border:0;border-radius:99px;background:transparent;color:#fff;cursor:pointer}
.lg button.w{width:auto;padding:0 12px;background:rgba(255,255,255,.16);font:inherit}
.lg button:hover{background:rgba(255,255,255,.22)}
.lg button:focus-visible{outline:2px solid #c9b8ff;outline-offset:1px}
.lg svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.lg-n{position:fixed;z-index:10;left:max(16px,calc((100% - var(--board-width))/2 + 16px));bottom:64px;width:min(400px,calc(100vw - 32px));padding:16px 18px;border-radius:20px;background:#fff;color:var(--color-text);font-size:13px;line-height:1.65;box-shadow:0 18px 50px var(--color-shadow)}
.lg-n p{margin:0 0 8px}.lg-n p:last-child{margin:0}
.lg-s{position:absolute;left:30%;top:calc(60% + 112px);transform:translateX(-50%);white-space:nowrap;margin:0;font-size:1.125rem;font-weight:600;line-height:1.5;color:var(--color-text);pointer-events:none;animation:lg-in2 .6s both}
.news>.lg-s{position:static;transform:none;text-align:left;font-size:.9375rem;color:var(--color-ai);margin:0 0 4px}
.toast{left:max(16px,calc((100% - var(--board-width))/2 + 16px));bottom:var(--lumi-lift,64px);transform:none}
@keyframes lg-in{from{opacity:0;transform:translateY(6px)}}
.lg-r{position:absolute;right:0;bottom:0;width:46%;height:46%;overflow:hidden;font-size:13px;line-height:26px;display:flex;flex-direction:column;justify-content:flex-end;-webkit-mask:linear-gradient(transparent,#000 22%);mask:linear-gradient(transparent,#000 22%)}
.lg-r p{display:flex;gap:10px;margin:0;color:var(--color-muted);animation:lg-in .35s both;white-space:nowrap}
.lg-r p span:nth-child(2){color:var(--color-text)}.lg-r p span:last-child{margin-left:auto}
.lg-r p.hit span:last-child{color:var(--color-accent);font-weight:600}
.lg-r p.ok{color:var(--color-ok)}.lg-r p.said{color:var(--color-accent)}.lg-r p.ok span,.lg-r p.said span{color:inherit;margin:0;font-weight:400}
.lg-e{position:absolute;right:0;top:50%;transform:translateY(-50%);width:48%;animation:lg-in2 .8s both}
@keyframes lg-in2{from{opacity:0}}
.lg-e strong{display:block;font:600 2rem/1.3 var(--font-display);letter-spacing:-.02em}
.lg-e strong em{font-style:normal;background:var(--gradient-text);-webkit-background-clip:text;background-clip:text;color:transparent}
.lg-e p{margin:8px 0 18px;color:var(--color-muted);font-size:1.0625rem}
.lg-e button{font:inherit;font-size:14px;min-height:42px;padding:0 20px;margin:0 8px 8px 0;border-radius:99px;border:1px solid var(--color-rim);background:var(--color-surface-2);color:var(--color-text);cursor:pointer}
.lg-e button.m{background:var(--color-brand);color:var(--color-brand-ink)}
.lg-c{position:fixed;z-index:31;left:0;top:0;width:22px;height:22px;pointer-events:none;opacity:0;transition:transform .7s cubic-bezier(.3,.7,.2,1),opacity .3s;filter:drop-shadow(0 2px 5px rgba(20,26,46,.45))}
.lg-c.on{transition:transform .7s cubic-bezier(.3,.7,.2,1),opacity .3s .4s}
.lg-c.on{opacity:1}
.lg-c.tap>*{transform:scale(.82)}.lg-c>*{display:block;transition:transform .12s}
.lg-c i{width:36px;height:36px;margin:-18px 0 0 -18px;border-radius:99px;background:rgba(20,26,46,.3);border:2px solid rgba(255,255,255,.9);box-sizing:border-box}
.news-list li{transition:background .6s,box-shadow .6s}
.news-list li.glow{background:var(--color-surface-solid);box-shadow:0 0 0 2px #b9a6ff;border-radius:12px;padding-left:12px;padding-right:12px;margin:4px 0;border-top-color:transparent}
.news-list li.glow+li{border-top-color:transparent}
body.lumi-pre .lg,body.lumi-pre .lg-n,.lumi-intro~.lg{visibility:hidden}
html{scroll-padding:84px 0 84px}
@media (max-width:640px){
.lg,.lg-n,.toast{left:12px}.lg{bottom:12px}.lg-n{bottom:60px}
.lg-s{top:auto;bottom:0;left:0;right:0;transform:none;text-align:center;font-size:.9375rem}
.lg-r{width:49%;height:52%;bottom:30px;font-size:12px;line-height:22px}.lg-r p{gap:6px}.lg-r p span:first-child{display:none}.lg-r p.ok span,.lg-r p.said span{display:inline;white-space:normal}
.lg-e{width:52%}.lg-e strong{font-size:1.5rem}.lg-e p{font-size:.875rem;margin:6px 0 12px}
.lumi-chat{bottom:64px!important;height:min(68vh,38rem)!important}.lumi-sheet,body>.lumi-pick{bottom:64px!important}
.lg-v{position:fixed;z-index:5;left:0;right:0;bottom:0;height:96px;background:linear-gradient(transparent,var(--color-bg) 70%);pointer-events:none}}
@media (prefers-reduced-motion:reduce){.lg-c,.lg-c.on{transition:none}}`;
  doc.head.append(style);
  const el = (tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  };
  const strip = el("div", "lg");
  strip.setAttribute("role", "region");
  strip.setAttribute("aria-label", "自动播放");
  const cursor = el("div", "lg-c");
  // 手机上是手指点的圆点，电脑上是鼠标箭头
  const TOUCH = innerWidth <= 640 || matchMedia("(pointer: coarse)").matches;
  cursor.innerHTML = TOUCH ? "<i></i>" : '<svg viewBox="0 0 22 22" width="22" height="22"><path d="M3 2l15 8-6.5 1.8L8 18z" fill="#141a2e" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  const note = el("div", "lg-n");
  note.hidden = true;
  if (bar) note.append(...Array.from(bar.querySelectorAll(".lumi-demo-real p")).map((p) => p.cloneNode(true)));
  // 手机上细条后面的内容淡出去，字不会叠在一起
  doc.body.append(el("div", "lg-v"), strip, note, cursor);
  const ICON = {
    pause: '<svg viewBox="0 0 16 16"><path d="M5.5 3.5v9M10.5 3.5v9"/></svg>',
    replay: '<svg viewBox="0 0 16 16"><path d="M3 8a5 5 0 1 0 1.6-3.7M4.4 1.8v2.8h2.8"/></svg>',
    info: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/><path d="M8 7.4v3.4M8 5.1v.1"/></svg>',
  };
  function button(label, html, fn, wide) {
    const node = el("button", wide ? "w" : "");
    node.type = "button";
    node.setAttribute("aria-label", label);
    if (wide) node.textContent = label;
    else {
      node.innerHTML = html;
      node.title = label;
    }
    node.addEventListener("click", fn);
    return node;
  }
  const segment = () => (st.done ? SEGMENTS.length - 1 : STEPS[Math.min(st.i, STEPS.length - 1)][0]);
  function draw() {
    const at = segment();
    const dots = el("span", "d");
    dots.setAttribute("aria-hidden", "true");
    SEGMENTS.forEach((_, i) => dots.append(el("i", i === at ? "on" : i < at ? "was" : "")));
    const name = el("b", "", SEGMENTS[at] ? SEGMENTS[at][0] : "");
    // 自动播放时，光泡不冒出自己的话
    if (st.playing) doc.body.dataset.tip = "off";
    else delete doc.body.dataset.tip;
    strip.replaceChildren(dots, name);
    if (!st.done) strip.append(st.playing ? button("暂停", ICON.pause, () => pause()) : button("继续", "", resume, true));
    strip.append(button("重播", ICON.replay, () => replay()), button("真实和模拟", ICON.info, () => {
      note.hidden = !note.hidden;
    }));
  }
  function pause() {
    st.playing = false;
    cursor.classList.remove("on");
    save();
    draw();
  }
  function resume() {
    st.playing = true;
    note.hidden = true;
    save();
    draw();
    if (!onBoard) location.href = "/";
    else if (!running) play();
  }

  /* ---------- 小工具 ---------- */
  let run = 0;
  let running = false;
  const STOP = {};
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const check = (my) => {
    if (my !== run) throw STOP;
  };
  // 播放时间：暂停和切到别的标签页时不走
  let lastTick = performance.now();
  setInterval(() => {
    const now = performance.now();
    if (running && st.playing && !doc.hidden && !waitingIntro) st.t += Math.min(250, now - lastTick);
    lastTick = now;
  }, 50);
  async function gate(my) {
    while (my === run && (!st.playing || doc.hidden)) await sleep(80);
    check(my);
  }
  async function hold(ms, my) {
    const end = st.t + ms;
    while (st.t < end) {
      await sleep(40);
      await gate(my);
    }
  }
  const until = (seconds, my) => hold(Math.max(0, seconds * 1000 - st.t), my);
  const shown = (node) => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden" && getComputedStyle(node).opacity !== "0";
  async function waitFor(find, my, ms = 9000) {
    for (let left = ms; left > 0; left -= 80) {
      check(my);
      const node = find();
      if (node) return node;
      await sleep(80);
    }
    return null;
  }
  const heard = (name, ms = 9000) =>
    new Promise((done) => {
      const timer = setTimeout(done, ms);
      doc.addEventListener("lumi:" + name, () => {
        clearTimeout(timer);
        done();
      }, { once: true });
    });
  const tell = (name, detail) => doc.dispatchEvent(new CustomEvent("lumi:" + name, { detail }));
  async function bring(node, my) {
    const r = node.getBoundingClientRect();
    if (r.top > 80 && r.bottom < innerHeight - 70) return;
    node.scrollIntoView({ block: "center", behavior: RM ? "auto" : "smooth" });
    await hold(RM ? 60 : 650, my);
  }
  async function tap(node, my, inside) {
    if (!inside) await bring(node, my);
    const base = inside ? inside.getBoundingClientRect() : { left: 0, top: 0 };
    const r = node.getBoundingClientRect();
    cursor.style.transform = `translate(${base.left + r.left + Math.min(r.width / 2, 140)}px,${base.top + r.top + r.height / 2}px)`;
    cursor.classList.add("on");
    await hold(RM ? 200 : 900, my);
    if (!node.isConnected) return false;
    cursor.classList.add("tap");
    // 点完在原处淡出，不停在新出来的字上
    setTimeout(() => cursor.classList.remove("tap", "on"), 160);
    node.click();
    return true;
  }
  async function type(box, text, my) {
    for (let k = RM ? text.length : 1; k <= text.length; k++) {
      await gate(my);
      box.value = text.slice(0, k);
      await sleep(60);
    }
  }
  const nonce = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) => "abcdefghijklmnopqrstuvwxyz0123456789"[n % 36]).join("");
  async function post(path, fields = {}) {
    const csrf = doc.querySelector('input[name="csrf"]');
    const body = new URLSearchParams({ csrf: csrf ? csrf.value : "", nonce: nonce(), ret: "/", ...fields });
    const res = await fetch(path, { method: "POST", body });
    if (!res.ok) throw new Error(`${path} ${res.status}`);
    return res;
  }
  async function refresh(html, lit) {
    const done = heard("synced", 4000);
    tell("refresh", { html, lit });
    await done;
  }
  const field = () => doc.querySelector(".lumi-field");
  const facts = () => {
    const node = doc.querySelector(".demo-facts") || latest;
    return node ? { checks: Number(node.dataset.checks), asks: Number(node.dataset.asks), now: node.dataset.now || "", rows: Array.from(node.children) } : { checks: 0, asks: 0, now: "", rows: [] };
  };
  let latest = null;
  // 看板换内容时，数字也跟着换
  async function take(res) {
    const html = await res.text();
    const next = new DOMParser().parseFromString(html, "text/html").querySelector(".demo-facts");
    if (next) {
      doc.querySelectorAll(".demo-facts").forEach((node) => node.remove());
      latest = doc.importNode(next, true);
    }
    return html;
  }
  async function reload(lit) {
    await refresh(await take(await fetch("/")), lit);
  }

  /* ---------- 说明 ---------- */
  let said = null;
  function say(at) {
    if (said) said.remove();
    said = null;
    const line = SEGMENTS[at] ? SEGMENTS[at][1] : "";
    const news = at === 3 && doc.querySelector(".news");
    const host = news || field();
    if (!line || !host) return;
    said = el("p", "lg-s", line);
    host.prepend(said);
  }
  doc.addEventListener("lumi:synced", () => {
    if (said && !said.isConnected && running) say(segment());
  });
  let side = null;
  function clearSide() {
    if (side) side.remove();
    side = null;
  }

  /* ---------- 剧情 ---------- */
  const card = (todo, kind) => doc.querySelector(`.suggestion[data-todo="${todo}"][data-kind="${kind}"]`);
  const byText = (selector, text) => Array.from(doc.querySelectorAll(selector)).find((node) => shown(node) && (node.textContent || "").trim().startsWith(text));
  const row = (id) => doc.getElementById("todo-" + id);
  const CHANGE = "改日期";
  /** 点一个泡泡上的按钮。已经被你点掉了就跳过 */
  async function decide(todo, kind, label, my, read = 1500) {
    const art = card(todo, kind);
    if (!art) return false;
    const name = art.dataset.title || "";
    if (innerWidth <= 864 && scrollY > 0) {
      window.scrollTo({ top: 0, behavior: RM ? "auto" : "smooth" });
      await hold(RM ? 60 : 700, my);
    }
    const find = () => byText(":is(.lumi-ask, .lumi-sheet, .suggestion:not(.in-bubble)) :is(button, a)", label);
    const bubble = () => Array.from(doc.querySelectorAll(".lumi-bl")).find((node) => shown(node) && (node.textContent || "").includes(name));
    let target = null;
    for (let tries = 0; tries < 3 && !target; tries++) {
      const ready = await waitFor(() => find() || bubble(), my);
      if (!ready) return false;
      target = find();
      if (target) break;
      await tap(ready, my);
      target = await waitFor(find, my, 1500);
    }
    if (!target) return false;
    await hold(read, my);
    target = find();
    if (!target) return false;
    let done = heard("acted");
    await tap(target, my);
    if (label === CHANGE) {
      // 新日期已经选好：停一下让人看清，再点「确定」
      const ok = await waitFor(() => doc.querySelector('.lumi-pick button[type="submit"]'), my, 3000);
      if (!ok) return false;
      await hold(1700, my);
      // 你中途关掉了，就再打开一次
      if (!ok.isConnected) return decide(todo, kind, label, my, 300);
      done = heard("acted");
      await tap(ok, my);
    }
    await done;
    return true;
  }
  const inner = () => {
    const frame = doc.querySelector(".lumi-chat iframe");
    return frame && frame.contentDocument ? { frame, doc: frame.contentDocument } : null;
  };
  const inChat = (selector) => {
    const chat = inner();
    if (!chat || chat.doc.readyState !== "complete") return null;
    const list = Array.from(chat.doc.querySelectorAll(selector));
    return list[list.length - 1] || null;
  };
  const CONFIRM = 'form[action^="/cards/"][action$="/confirm"] button';
  async function confirmCard(my, after) {
    const yes = await waitFor(() => inChat(CONFIRM), my, 12000);
    if (!yes) return;
    yes.scrollIntoView({ block: "nearest" });
    await hold(1500, my);
    await tap(yes, my, inner().frame);
    await waitFor(() => inChat("main") && !inChat(CONFIRM) && (!after || inChat(after)), my, 12000);
  }
  async function endChat() {
    tell("close");
    cursor.classList.remove("on");
    await reload();
  }
  function record(from) {
    if (!side || !side.classList.contains("lg-r")) {
      clearSide();
      side = el("div", "lg-r");
      side.setAttribute("aria-label", "追踪记录");
      field().append(side);
    }
    return facts().rows.slice(from).map((li) => () => {
      const line = el("p", li.dataset.tag === "有变化" ? "hit" : "");
      line.append(el("span", "", li.dataset.when), el("span", "", li.textContent || ""), el("span", "", li.dataset.tag));
      side.append(line);
    });
  }
  async function finish(ids, my) {
    const names = [];
    let asked = false;
    for (const id of ids) {
      const item = row(id);
      if (!item) continue;
      names.push(`「${(item.querySelector(':scope > a') || {}).textContent || ""}」`);
      const page = await (await post(`/todos/${id}/done`)).text();
      if (page.includes('data-kind="done"')) asked = true;
    }
    if (names.length === 0) return;
    check(my);
    const line = el("p", "ok");
    line.append(el("span", "", `✓ 你做完了${names.join("")}`));
    side.append(line);
    // 办完的事它会问一句；这里替你跳过，次数照算
    if (asked) {
      await hold(250, my);
      const said = el("p", "said");
      said.append(el("span", "", "问了一句「怎么样了？」，你跳过了"));
      side.append(said);
    }
    await reload();
  }
  const SIGNUP = "t_signup000001";
  const REVIEW = "t_review000001";
  const TALK = "t_sharing00001";
  const INTERVIEW = "t_interview001";
  const DRAFT = "t_draft0000001";
  const THURSDAY = "2026-12-24";

  const STEPS = [
    [0, async (my) => {
      await waitFor(() => awake, my, 60000);
      await until(5.6, my);
    }],
    [1, (my) => until(14.5, my)],
    [2, async (my) => {
      if (await decide(SIGNUP, "change", CHANGE, my, 1300)) await until(24.5, my);
    }],
    [2, async (my) => {
      if (await decide(TALK, "clash", "改看回放", my, 2200)) await until(32, my);
    }],
    [2, async (my) => {
      if (await decide(INTERVIEW, "overdue", CHANGE, my, 1300)) await until(41.5, my);
    }],
    [3, async (my) => {
      const news = doc.querySelector(".news");
      if (!news) return;
      news.scrollIntoView({ block: innerWidth <= 640 ? "start" : "center", behavior: RM ? "auto" : "smooth" });
      await hold(1100, my);
      for (const li of doc.querySelectorAll(".news-list li.mine")) {
        li.classList.add("glow");
        await hold(700, my);
      }
      await until(46, my);
      const chip = byText('form[action="/demo-topic"] button:not([aria-pressed="true"])', "竞品动态");
      if (chip) {
        const done = heard("acted");
        await tap(chip, my);
        await done;
        doc.querySelectorAll(".news-list li.mine").forEach((li) => li.classList.add("glow"));
      }
      await until(52, my);
      doc.querySelectorAll(".news-list li.glow").forEach((li) => li.classList.remove("glow"));
    }],
    [4, async (my) => {
      if (facts().rows.some((li) => (li.textContent || "").includes("Anthropic"))) return;
      tell("warm");
      window.scrollTo({ top: 0, behavior: RM ? "auto" : "smooth" });
      await hold(1000, my);
      const orb = doc.querySelector(".lumi-hit");
      if (!orb) return;
      if (!byText(".lumi-chat", "")) await tap(orb, my);
      const box = await waitFor(() => inChat('form[action="/chat"] [name="text"]'), my);
      if (!box) return;
      if (!inChat(CONFIRM)) {
        await hold(300, my);
        await type(box, "帮我盯着 Anthropic 的新论文", my);
        await tap(inChat('form[action="/chat"] button'), my, inner().frame);
      }
      await confirmCard(my, ".steps");
      await hold(600, my);
      await until(65, my);
      await endChat();
    }],
    [5, async (my) => {
      window.scrollTo({ top: 0, behavior: RM ? "auto" : "smooth" });
      let seen = facts().checks;
      record(seen);
      for (let n = 0; n < 10 && facts().now < THURSDAY; n++) {
        const night = n % 2 === 0;
        await refresh(await take(await post("/clock", { action: "next_due" })));
        check(my);
        // 周四早上「资料变了」的泡泡要冒出来，记录先让开
        if (facts().now >= THURSDAY) {
          clearSide();
          break;
        }
        for (const add of record(seen)) {
          add();
          await hold(150, my);
        }
        seen = facts().checks;
        if (night && n === 0) await finish([INTERVIEW, DRAFT], my);
        if (night && n === 4) await finish([SIGNUP], my);
        await until(67.2 + n * 1.6, my);
      }
      await until(77.5, my);
    }],
    [6, async (my) => {
      if (await decide(REVIEW, "source", "换成新的", my, 1000)) await hold(1500, my);
    }],
    [6, async (my) => {
      clearSide();
      if (row(REVIEW)) {
        await refresh(await take(await post("/demo-later")));
        await hold(500, my);
        const tick = doc.querySelector(`#todo-${REVIEW} form[action$="/done"] button`);
        if (tick) {
          const done = heard("acted");
          await tap(tick, my);
          await done;
        }
      }
      window.scrollTo({ top: 0, behavior: RM ? "auto" : "smooth" });
      const open = await waitFor(() => byText(".lumi-ask button", "说一句") || (innerWidth <= 864 && byText(".lumi-bl", "记忆方案评审")), my, 5000);
      if (!open) return;
      await hold(500, my);
      await tap(open, my);
      const box = await waitFor(() => doc.querySelector('.lumi-sheet input[name="text"]'), my, 3000);
      if (!box) return;
      await type(box, "评审过了，下周三前出一版原型", my);
      await tap(box.form.querySelector("button"), my);
      await confirmCard(my);
      await hold(1500, my);
      await endChat();
    }],
    [6, async (my) => {
      cursor.classList.remove("on");
      window.scrollTo({ top: 0, behavior: RM ? "auto" : "smooth" });
      await reload();
      ending();
      await hold(3000, my);
    }],
  ];
  function ending() {
    clearSide();
    const { checks, asks } = facts();
    if (!field()) return;
    side = el("div", "lg-e");
    const line = el("strong");
    line.append(`查了 ${checks} 次，`, el("br"), el("em", "", `只问你 ${asks} 次`));
    const again = el("button", "m", "再看一遍");
    again.type = "button";
    again.addEventListener("click", () => replay());
    const self = el("button", "", "自己来一遍");
    self.type = "button";
    self.addEventListener("click", mine);
    side.append(line, el("p", "", SEGMENTS[6][1]), again, self);
    if (said) said.remove();
    said = null;
    field().append(side);
  }

  /* ---------- 播放 ---------- */
  // 入口页写明要花多久
  const LENGTH = "约 95 秒";
  function price() {
    const line = doc.querySelector(".lumi-intro-c > p:last-child");
    if (line && !(line.textContent || "").includes(LENGTH)) line.textContent += ` · ${LENGTH}`;
  }
  let awake = false;
  let waitingIntro = false;
  doc.addEventListener("lumi:begin", () => {
    waitingIntro = false;
    st.t = 0;
  });
  doc.addEventListener("lumi:awake", () => {
    awake = true;
    waitingIntro = false;
  });
  async function play() {
    const my = ++run;
    running = true;
    let at = -1;
    try {
      while (st.i < STEPS.length) {
        await gate(my);
        const [seg, step] = STEPS[st.i];
        if (seg !== at) {
          at = seg;
          say(seg);
          log.push([seg, Math.round(st.t)]);
        }
        draw();
        await step(my);
        check(my);
        // 换了服务实例又丢了进度：日子倒回去了，就从头来
        const now = facts().now;
        if (now && now < st.now && st.lost < 2) {
          st.lost += 1;
          await replay();
          return;
        }
        st.now = now || st.now;
        st.i += 1;
        save();
      }
      st.done = true;
      st.playing = false;
      log.push(["end", Math.round(st.t)]);
      save();
      draw();
    } catch (error) {
      if (error !== STOP) pause();
    } finally {
      if (my === run) running = false;
    }
  }
  async function replay() {
    run += 1;
    running = false;
    note.hidden = true;
    clearSide();
    if (said) said.remove();
    said = null;
    cursor.classList.remove("on");
    const lost = st.lost;
    st = { ...FRESH, lost };
    save();
    window.scrollTo({ top: 0 });
    const res = await fetch("/demo-restart", { method: "POST" });
    if (!onBoard || !doc.body.classList.contains("lumi-on")) {
      location.href = "/";
      return;
    }
    awake = false;
    log.length = 0;
    tell("intro", { html: await take(res) });
    price();
    draw();
    play();
  }
  // 回到周一早上的看板，不自动播放
  async function mine() {
    await fetch("/demo-restart", { method: "POST" });
    st = { ...FRESH, i: 1, playing: false, lost: st.lost };
    save();
    location.href = "/";
  }
  // 你自己点页面时，自动播放停下来等你
  const hands = (event) => {
    if (!event.isTrusted || !st.playing || !running) return;
    const at = event.target instanceof Element ? event.target : null;
    if (at && at.closest(".lg, .lg-n, .lg-e, .lumi-pill, .lumi-intro")) return;
    pause();
  };
  doc.addEventListener("pointerdown", hands, true);
  doc.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" && event.key !== "Tab") hands(event);
  }, true);

  const log = [];
  window.lumiGuide = { log, time: () => Math.round(st.t), state: () => ({ ...st }) };

  if (!onBoard) {
    st.playing = false;
    draw();
    return;
  }
  latest = doc.querySelector(".demo-facts");
  if (st.done) {
    draw();
    ending();
    return;
  }
  draw();
  const introUp = doc.querySelector(".lumi-intro") !== null;
  if (st.i === 0) {
    // 每次从头播都先过心跳开屏。没人点也不干等：静音进入
    if (!introUp && !RM && doc.body.classList.contains("lumi-on")) tell("intro", { ask: true });
    waitingIntro = doc.querySelector(".lumi-intro") !== null;
    price();
    if (!waitingIntro) awake = true;
    const mute = async () => {
      for (let left = 7000; left > 0; left -= 100) {
        await sleep(100);
        if (!waitingIntro) return;
        if (doc.hidden) left += 100;
      }
      const quiet = doc.querySelector('.lumi-intro button[data-s="0"]');
      if (quiet) quiet.click();
    };
    mute();
  } else awake = true;
  if (st.playing) play();
})();
