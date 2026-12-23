// 演示站的自动演示：在真实页面上自己打字、点按钮。只在演示站加载，产品页面不带它。
(() => {
  "use strict";
  const doc = document;
  const bar = doc.querySelector(".lumi-demo-bar");
  if (window.top !== window) {
    if (bar) bar.remove();
    return;
  }
  const self = doc.currentScript;
  const start = (self && self.dataset.start) || "";
  const RM = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const KEY = "lumi-guide";
  const FRESH = { mode: "", i: 0, playing: false, speed: 1, small: false, back: -1, lost: 0 };
  let st = { ...FRESH };
  try {
    st = { ...FRESH, ...JSON.parse(sessionStorage.getItem(KEY) || "{}") };
  } catch {
    /* 存不了就只在这一页有效 */
  }
  if (self && self.dataset.restarted === "1") st = { ...FRESH, speed: st.speed };
  const save = () => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(st));
    } catch {
      /* 同上 */
    }
  };

  const day = (n) => {
    const [y, m, d] = start.split("-").map(Number);
    const at = new Date(Date.UTC(y, m - 1, d + n));
    return `${at.getUTCMonth() + 1}月${at.getUTCDate()}日`;
  };
  const SEND = 'form[action="/chat"] button';
  const CONFIRM = 'form[action^="/cards/"][action$="/confirm"] button';
  const LIST = ".goals .board-card";
  const DATE = ".lumi-ask a, .suggestion a[href*='dialog=date']";
  const STEPS = [
    ["说出目标", "你只说想做成什么。Lumi 整理成一张卡，你确认了才生效。", [
      { go: "/chat" },
      { type: "想在下个月底前给我的 AI 助手加上记忆功能，用户最担心它记错了改不掉" },
      { click: SEND }, { click: CONFIRM, last: true }, { look: "article:last-of-type", ms: 2200 },
    ]],
    ["交代一件要盯的事", "说一次就行。它马上先查一遍，每一步都看得见，以后每天自己查。", [
      { go: "/chat" }, { type: "Anthropic 有关于记忆的新论文就告诉我" },
      { click: SEND }, { click: CONFIRM, last: true }, { look: ".steps, article:last-of-type", ms: 4200 },
    ]],
    ["记一件有截止日期的事", "加入待办后，Lumi 会顺手盯着报名时间。这个大会是模拟的。", [
      { go: "/chat" }, { type: `${day(9)}前要报名 AI 开发者大会` },
      { click: SEND }, { click: CONFIRM, last: true }, { look: "article:last-of-type", ms: 2600 },
    ]],
    ["做好了，就安静地放在看板上", "论文清单挂在目标下面，不弹窗。你有空再点开，每一条都能看原文。", [
      { forward: "list" }, { go: "/" }, { look: LIST, ms: 3200 },
      { click: `${LIST} button`, text: "查看" }, { look: "main section", ms: 4600 },
    ]],
    ["没有新消息，就不提醒", "又过了三天，它每天都查了，没有新论文，所以一声没出。想看时，记录都在这里。", [
      { forward: "days" }, { go: "/watches" }, { click: "li details > summary", text: "追踪记录", row: "Anthropic", stay: true },
      { look: "li details[open] ul", ms: 5200 },
    ]],
    ["早报里有用的，直接变成要做的事", "用的是 12月18日到 20日的真实新闻。问它能不能用到你的产品，能用就记一件待办。", [
      { go: "/" }, { click: ".news a[href*='news=']", text: "OpenAI" }, { look: ".drawer", ms: 3600 },
      { ask: true }, { type: "这条能用到我的产品里吗？能的话记一件待办" }, { click: SEND }, { click: CONFIRM, last: true }, { look: "article:last-of-type", ms: 2600 },
    ]],
    ["会影响你的安排，才马上提醒", "报名截止提前了两天，所以冒出泡泡。改不改由你点头。这条改期是模拟的，不是真实活动。", [
      { forward: "change" }, { go: "/" }, { look: ".lumi-bl, .suggestion", ms: 4600 },
      // 手机上泡泡旁没有按钮，要先点开泡泡
      { click: ".lumi-bl", unless: DATE, stay: true }, { click: DATE }, { click: '[role="dialog"] form[action$="/date"] button' },
      { look: ".todo-row", text: "报名", ms: 2600 },
    ]],
    ["做完了，接上下一步", "打勾后它只问一句。你说结果，它记进目标，也排好下一件待办。", [
      { forward: "reminder" }, { go: "/" }, { look: ".reminder", ms: 2600 },
      { click: '.todo-row form[action$="/done"] button', row: "报名" },
      // 「怎么样了？」现在是泡泡，先点开才有输入框
      { click: '.lumi-bl[style*="pointer-events: auto"]', unless: '.lumi-sheet [name="text"]', stay: true },
      { type: `报名成功，大会${day(30)}上午 9 点开始` }, { click: SEND }, { click: CONFIRM, last: true },
      { look: "article:last-of-type", ms: 2600 }, { go: "/" }, { look: ".goals", ms: 2600 },
    ]],
  ];
  const ACTIONS = STEPS.flatMap(([, , list], s) => list.map((a) => ({ ...a, s })));

  /* ---------- 面板 ---------- */
  const style = doc.createElement("style");
  style.textContent = `
.lumi-demo-bar{display:none!important}
.lg{position:fixed;z-index:30;left:50%;bottom:14px;transform:translateX(-50%);width:min(620px,calc(100vw - 20px));box-sizing:border-box;padding:14px 16px 12px;border-radius:20px;background:rgba(20,26,46,.94);color:#fff;font:14px/1.55 system-ui,-apple-system,"PingFang SC",sans-serif;box-shadow:0 18px 50px rgba(20,26,46,.35)}
.lg h3{margin:0;font:600 16px/1.4 inherit;font-size:16px;color:#fff}
.lg p{margin:3px 0 0;color:#cdd3ea}
.lg .n{color:#a9b1d6;font-size:12px}
.lg .r{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px}
.lg button{font:inherit;font-size:13px;min-height:36px;padding:0 14px;border-radius:99px;border:1px solid rgba(255,255,255,.28);background:transparent;color:#fff;cursor:pointer}
.lg button.m{background:#fff;color:#141a2e;border-color:#fff;font-weight:600}
.lg button:focus-visible,.lg input:focus-visible{outline:2px solid #a99bff;outline-offset:2px}
.lg label{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:#cdd3ea}
.lg input{width:96px;accent-color:#a99bff}
.lg .x{position:absolute;right:12px;top:16px}
.lg h3{padding-right:72px}
.lg .b{height:3px;border-radius:3px;background:rgba(255,255,255,.16);margin-bottom:10px;overflow:hidden}
.lg .b i{display:block;height:100%;background:linear-gradient(90deg,#8f9bff,#ff9ccb)}
.lg.s{width:auto;padding:8px 10px}
.lg-c{position:fixed;z-index:31;left:0;top:0;width:22px;height:22px;pointer-events:none;transition:transform .5s cubic-bezier(.3,.7,.2,1);filter:drop-shadow(0 2px 5px rgba(20,26,46,.45))}
.lg-t{outline:3px solid #7a5cff!important;outline-offset:4px;border-radius:12px}
.lg-f{position:fixed;inset:0;z-index:29;display:grid;place-content:center;text-align:center;background:rgba(238,240,250,.86);color:#141a2e;font:16px/1.6 system-ui,-apple-system,"PingFang SC",sans-serif}
.lg-f b{display:block;font-size:clamp(40px,9vw,72px);font-weight:300;line-height:1.2}
html{scroll-padding:84px 0 calc(var(--lg-h,170px) + 28px)}
body{padding-bottom:calc(var(--lg-h,170px) + 28px)}
main>form:has(textarea){bottom:calc(var(--lg-h,170px) + 22px)!important}
.lumi-intro~.lg{display:none}
@media (max-width:640px){.lg{padding:10px 12px}.lg p{font-size:13px}.lg .r{gap:6px}.lg .n{display:none}.lg input{width:74px}.lg button{padding:0 10px}}`;
  doc.head.append(style);
  const box = doc.createElement("div");
  box.className = "lg";
  box.setAttribute("role", "region");
  box.setAttribute("aria-label", "自动演示");
  doc.body.append(box);
  const cursor = doc.createElement("div");
  cursor.className = "lg-c";
  cursor.hidden = true;
  cursor.innerHTML = '<svg viewBox="0 0 22 22" width="22" height="22"><path d="M3 2l15 8-6.5 1.8L8 18z" fill="#141a2e" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  doc.body.append(cursor);

  // 页面底部给面板让位，输入框和按钮不会被挡住
  new ResizeObserver(() => doc.documentElement.style.setProperty("--lg-h", `${box.offsetHeight}px`)).observe(box);

  let run = 0;
  let note = "";
  function button(label, fn, main) {
    const el = doc.createElement("button");
    el.type = "button";
    el.textContent = label;
    if (main) el.className = "m";
    el.addEventListener("click", fn);
    return el;
  }
  function el(tag, text, cls) {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    node.textContent = text;
    return node;
  }
  function draw() {
    box.replaceChildren();
    box.classList.toggle("s", st.small);
    if (st.small) {
      box.append(button("展开演示", () => set({ small: false }), true));
      return;
    }
    const row = el("div", "", "r");
    const small = button("收起", () => set({ small: true, playing: st.mode === "manual" && st.playing }));
    small.classList.add("x");
    if (st.mode === "") {
      box.append(
        el("h3", "Lumi 演示版"),
        el("p", "8 步看完 Lumi 怎么陪你做成一件事：什么时候提醒，什么时候安静。新闻和论文是真的，回答是预设的，大会是模拟的。"),
      );
      row.append(button("自动播放", () => begin("auto"), true), button("我来点，帮我填好字", () => begin("manual")), small);
      box.append(row);
      return;
    }
    const done = st.i >= ACTIONS.length;
    const s = done ? STEPS.length - 1 : ACTIONS[st.i].s;
    const progress = el("div", "", "b");
    const fill = doc.createElement("i");
    fill.style.width = `${Math.round((st.i / ACTIONS.length) * 100)}%`;
    progress.append(fill);
    box.append(progress);
    if (done) {
      box.append(el("h3", "演示完了，接下来随便点"), el("p", "页面和按钮都能用，也可以从头再看一遍。"));
      row.append(button("再看一遍", () => begin(st.mode), true), small);
      box.append(row);
      return;
    }
    box.append(el("span", `${s + 1} / ${STEPS.length}`, "n"), el("h3", STEPS[s][0]), el("p", note || STEPS[s][1]));
    if (st.mode === "auto") {
      row.append(button(st.playing ? "暂停" : "继续", () => set({ playing: !st.playing }), true));
      const label = el("label", "速度");
      const range = doc.createElement("input");
      range.type = "range";
      range.min = "0.5";
      range.max = "3";
      range.step = "0.25";
      range.value = String(st.speed);
      const value = el("span", `${st.speed}×`);
      range.addEventListener("input", () => {
        st.speed = Number(range.value);
        value.textContent = `${st.speed}×`;
        save();
      });
      label.append(range, value);
      row.append(label, button("我来点", () => set({ mode: "manual", playing: true })));
    } else {
      row.append(button("替我点这一步", () => {
        helped = true;
        go();
      }, true), button("自动播放", () => set({ mode: "auto", playing: true })));
    }
    row.append(button("重来", () => begin(st.mode)), small);
    box.append(row);
  }
  let helped = false;
  function set(patch) {
    Object.assign(st, patch);
    note = "";
    save();
    go();
  }
  async function begin(mode, lost = 0) {
    st = { ...FRESH, mode, playing: true, speed: st.speed, lost };
    save();
    try {
      // 开屏动画挡在演示前面，今天先记为看过
      const now = new Date();
      localStorage.setItem("lumi:intro", JSON.stringify(`${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`));
    } catch {
      /* 不影响演示 */
    }
    await fetch("/demo-restart", { method: "POST", redirect: "manual" });
    location.href = "/chat";
  }

  /* ---------- 播放 ---------- */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const alive = (my) => my === run && st.playing;
  async function hold(ms, my) {
    let left = ms;
    while (left > 0 && alive(my)) {
      await sleep(50);
      left -= 50 * (st.mode === "auto" ? st.speed : 1.6);
    }
    return alive(my);
  }
  const shown = (node) => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden";
  function find(a) {
    let list = Array.from(doc.querySelectorAll(a.click || a.look || 'form[action="/chat"] [name="text"]')).filter((n) => shown(n) && !box.contains(n));
    if (a.text) list = list.filter((n) => (n.textContent || "").includes(a.text));
    if (a.row) list = list.filter((n) => (n.closest("li")?.textContent || "").includes(a.row));
    return (a.last ? list[list.length - 1] : list[0]) || null;
  }
  async function waitFor(a, my) {
    for (let t = 0; t < 120 && my === run; t++) {
      const node = find(a) || (a.unless ? find({ click: a.unless }) : null);
      if (node) return node;
      await sleep(100);
    }
    return null;
  }
  async function point(node, my) {
    node.scrollIntoView({ block: "center", behavior: RM ? "auto" : "smooth" });
    await hold(RM ? 80 : 420, my);
    const r = node.getBoundingClientRect();
    cursor.hidden = false;
    cursor.style.transitionDuration = RM ? "0s" : `${0.5 / st.speed}s`;
    cursor.style.transform = `translate(${r.left + Math.min(r.width / 2, 180)}px,${r.top + r.height / 2}px)`;
    return hold(620, my);
  }
  function next(my) {
    if (my !== run) return false;
    st.i += 1;
    note = "";
    save();
    draw();
    return true;
  }
  const parse = (html) => new DOMParser().parseFromString(html, "text/html");
  async function page(path) {
    return parse(await (await fetch(path)).text());
  }
  async function press(form) {
    const body = new URLSearchParams(new FormData(form));
    await fetch(form.getAttribute("action"), { method: "POST", body, redirect: "manual" });
  }
  // 用演示时钟快进，走的是产品自己的到点逻辑，只是不来回换页
  async function forward(kind, my) {
    const veil = el("div", "", "lg-f");
    const date = el("b", "");
    veil.append(el("span", kind === "days" ? "三天过去，Lumi 每天照常去查" : "时间快进，Lumi 照常在盯"), date);
    doc.body.append(veil);
    try {
      for (let n = 0; n < 80 && my === run; n++) {
        const demo = await page("/demo");
        date.textContent = /\d{1,2}月\d{1,2}日/.exec(demo.querySelector("main")?.textContent || "")?.[0] || "";
        const board = await page("/");
        if (!board.querySelector(".todo-row")) return false;
        if (kind === "list" && board.querySelector(LIST)) return true;
        if (kind === "change" && board.querySelector("[data-moved]")) return true;
        if (kind === "reminder" && board.querySelector(".reminder")) return true;
        if (kind === "days" && n >= 3) {
          const news = Array.from(board.querySelectorAll(".news a[href*='news=']"));
          if (news.some((a) => (a.textContent || "").includes("OpenAI"))) return true;
          const make = demo.querySelector('form[action="/briefings/generate"]');
          if (make) await press(make);
          await sleep(300);
          continue;
        }
        const want = kind === "days" ? "plus_day" : "next_due";
        const form = Array.from(demo.querySelectorAll('form[action="/clock"]')).find((f) => new FormData(f).get("action") === want);
        if (!form) return false;
        await press(form);
        await sleep(RM ? 0 : 260 / st.speed);
      }
      return false;
    } finally {
      veil.remove();
    }
  }
  // 服务器重启会清空演示数据：说过话之后对话却是空的，就从头来，最多自动两次
  const SAID = ACTIONS.findIndex((a) => a.click === SEND);
  async function broken() {
    if (st.i <= SAID) return false;
    return (await page("/chat")).querySelector(".msg-user") === null;
  }
  async function stuck(my) {
    if (my !== run) return;
    if (st.lost < 2 && (await broken())) {
      if (my === run) await begin(st.mode, st.lost + 1);
      return;
    }
    if (my !== run) return;
    st.playing = false;
    note = "这一步没等到结果。点「继续」再试一次，或点「重来」。";
    save();
    draw();
  }
  // 按钮现在当场生效、不换页；这份演示靠换页接下一步，所以按普通网页的方式提交
  function reloads(node) {
    if (node.type !== "submit" || !node.form) return false;
    node.form.submit();
    return true;
  }
  let marked = null;
  function unmark() {
    if (marked) marked.classList.remove("lg-t");
    marked = null;
  }
  async function go() {
    const my = ++run;
    unmark();
    draw();
    if (location.pathname === "/chat" && st.playing && st.i > SAID && !doc.querySelector(".msg-user")) return stuck(my);
    while (alive(my) && st.i < ACTIONS.length) {
      const a = ACTIONS[st.i];
      const byHand = st.mode === "manual" && !helped;
      if (a.go) {
        if (location.pathname + location.search === a.go) {
          next(my);
          continue;
        }
        if (!(await hold(300, my))) return;
        location.href = a.go;
        return;
      }
      if (a.forward) {
        const ok = await forward(a.forward, my);
        if (my !== run) return;
        if (!ok) return stuck(my);
        next(my);
        // 快进后已经在要去的页面上：刷新一次，才看得到新内容
        if (ACTIONS[st.i]?.go === location.pathname + location.search) {
          location.reload();
          return;
        }
        continue;
      }
      if (a.ask) {
        const link = doc.querySelector("a.bubble");
        if (!link) return stuck(my);
        const orb = doc.querySelector(".lumi-hit") || link;
        if (!(await point(orb, my))) return;
        next(my);
        location.href = link.getAttribute("href");
        return;
      }
      const node = await waitFor(a, my);
      if (my === run && a.unless && find({ click: a.unless })) {
        next(my);
        continue;
      }
      if (my !== run) return;
      if (!node) {
        // 中途去了别的页面：先回到这一步所在的页面再试一次
        const home = ACTIONS.slice(0, st.i).findLast((item) => item.go);
        if (home && st.back !== st.i && location.pathname !== home.go) {
          st.back = st.i;
          save();
          location.href = home.go;
          return;
        }
        return stuck(my);
      }
      // 填好字以后刷新过页面，字没了就重新填
      if (a.click === SEND && node.form && !new FormData(node.form).get("text")) {
        st.i -= 1;
        save();
        continue;
      }
      if (a.look) {
        node.scrollIntoView({ block: "center", behavior: RM ? "auto" : "smooth" });
        if (!(await hold(a.ms, my))) return;
        next(my);
        continue;
      }
      if (a.type) {
        if (byHand || RM) {
          node.value = a.type;
          node.scrollIntoView({ block: "center" });
        } else {
          if (!(await point(node, my))) return;
          for (let k = 1; k <= a.type.length; k++) {
            if (my !== run) return;
            node.value = a.type.slice(0, k);
            if (!(await hold(45, my))) return;
          }
        }
        next(my);
        continue;
      }
      // 点击：手动时把按钮圈出来等人点；自动时替他点
      if (byHand) {
        node.scrollIntoView({ block: "center", behavior: RM ? "auto" : "smooth" });
        marked = node;
        node.classList.add("lg-t");
        node.addEventListener("click", (event) => {
          if (my !== run) return;
          next(my);
          if (reloads(node)) event.preventDefault();
          if (a.stay) setTimeout(go, 700);
        }, { once: true, capture: true });
        return;
      }
      if (!(await point(node, my))) return;
      helped = false;
      next(my);
      if (!reloads(node)) node.click();
      if (!a.stay) return;
      if (!(await hold(900, my))) return;
    }
    if (my === run) draw();
  }
  go();
})();
