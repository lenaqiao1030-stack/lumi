// Lumi 前端：光泡、待确认泡泡、开屏、对话板块与音效。页面不依赖它也能完整使用。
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
  // 演示有自己的步骤和节奏：下面这些「记着、接着、重试」都不动它
  const demo = doc.querySelector(".lumi-demo-bar") !== null;
  /** 只在这个标签页里记着，关掉就没了 */
  const tab = {
    get(key) {
      try {
        return demo ? null : JSON.parse(sessionStorage.getItem("lumi:" + key) || "null");
      } catch {
        return null;
      }
    },
    set(key, value) {
      try {
        if (!demo) sessionStorage.setItem("lumi:" + key, JSON.stringify(value));
      } catch {
        /* 存不了就算了 */
      }
    },
  };

  /* ---------- 连不上：旧内容留着，说一句，自己再试 ---------- */
  const LOST = "没连上，正在重试";
  let lostNote = null;
  let lostTimer = 0;
  /** 空字符串就是收起；brief：过几秒自己收起 */
  function sayLost(text, brief = false) {
    clearTimeout(lostTimer);
    if (text === "") {
      if (lostNote !== null) lostNote.remove();
      lostNote = null;
      return;
    }
    if (lostNote === null) {
      lostNote = doc.createElement("p");
      lostNote.className = "lumi-lost";
      lostNote.setAttribute("role", "status");
      doc.body.append(lostNote);
    }
    lostNote.textContent = text;
    if (brief) lostTimer = setTimeout(() => sayLost(""), 8000);
  }
  /** 服务器自己的毛病（5xx）和断线一样，过一会儿会好 */
  const down = (res) => res === null || res.status >= 500;
  /** 取一页；断了、太久没回都返回 null。带上版本号，没变就只回一句 204 */
  async function getPage(url, seen = "", briefing = false) {
    try {
      const headers = seen === "" ? {} : { "x-lumi-seen": seen };
      if (briefing) headers["x-lumi-briefing"] = "1";
      const res = await fetch(url, { signal: AbortSignal.timeout(20000), headers });
      return { res, html: await res.text() };
    } catch {
      return { res: null, html: "" };
    }
  }
  /** 你点的这一步：没连上就隔一会儿再交。内容和编号都一样，交几次也只算一次；一直不行返回 null */
  async function steady(ask) {
    for (const ms of [700, 1500, 3000, 6000, 0]) {
      try {
        const res = await ask();
        const html = await res.text();
        if (!down(res)) {
          sayLost("");
          return { res, html };
        }
      } catch {
        /* 断线：下面再试 */
      }
      if (ms === 0) return null;
      sayLost(LOST);
      await wait(ms);
    }
    return null;
  }
  const dropLate = (search) => search.replace(/([?&])undone=[^&]*&?/, "$1").replace(/[?&]$/, "");
  // 「已经过了撤销的时间」只说一次，刷新不再说
  if (!demo && /[?&]undone=/.test(location.search)) history.replaceState(null, "", location.pathname + dropLate(location.search));
  const today = () => {
    const d = new Date();
    return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
  };

  /* ---------- 真实版的页面带着版本号：再来看的时候带上，没变就只回一句「没变」。演示和本地版没有，照旧 ---------- */
  const seenOf = (from) => {
    const tag = from.querySelector('meta[name="lumi-seen"]');
    return tag ? tag.getAttribute("content") || "" : "";
  };
  // 服务器忙的时候会说至少隔几秒再来
  const waitFor = (res, seconds) => Math.max(seconds, Number(res.headers.get("x-lumi-wait")) || 0); // 只在有版本号的页面里用

  let picked = -1000; // 上一次选完字的时刻
  doc.addEventListener("compositionend", (event) => {
    picked = event.timeStamp;
  });
  // Safari 选完字才发那个 keydown
  const inIme = (event) => event.isComposing || event.keyCode === 229 || event.timeStamp - picked < 100;

  /* ---------- 对话框：有实体键盘时回车发送，Shift+回车换行 ---------- */
  {
    const keys = matchMedia("(hover: hover) and (pointer: fine)");
    let going = false; // 整页提交已经出发
    doc.addEventListener("keydown", (event) => {
      const box = event.target;
      if (event.key !== "Enter" || !(box instanceof Element) || !box.matches('form[action="/chat"] textarea')) return;
      if (!keys.matches || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
      // 输入法用回车选字不算发送
      if (inIme(event)) return;
      event.preventDefault();
      const form = box.closest("form");
      const button = form.querySelector('button[type="submit"]');
      if (event.repeat || going || box.value.trim() === "" || button.disabled) return;
      form.requestSubmit(button);
    });
    // 小窗里的对话不换页，由它自己挡住重复发送
    if (window.top === window) {
      addEventListener("pageshow", () => {
        going = false;
      });
      doc.addEventListener("submit", (event) => {
        if (event.target instanceof HTMLFormElement && event.target.getAttribute("action") === "/chat" && !event.defaultPrevented) going = true;
      });
    }
  }

  /* ---------- 小窗和整页的对话：旧内容一直留着，新内容到了直接换上 ----------
     place：翻到的地方记在哪个名字下；restore：打开时要不要回到那里 */
  function chatInPlace(toBottom, tell, place, restore) {
    const main = doc.querySelector("main");
    if (!main) return;
    main.setAttribute("aria-live", "polite"); // 读屏念新加的那几句
    const IN_CHAT = /^\/(chat|cards\/[^/]+\/(confirm|decline)|watches\/[^/]+\/remove|undo\/[^/]+|feedback\/[^/]+\/(send|undo))$/;
    const plain = (node) => node.outerHTML.replace(/(name="nonce" value=")[^"]*/g, "$1").replace(/ tabindex="-1"/g, "").replace(/<details open="">/g, "<details>");
    const sendForm = (from) => Array.from(from.children).find((node) => node.matches('form[action="/chat"]')) || null;
    const boxOf = (from) => {
      const form = sendForm(from);
      return form ? form.querySelector("textarea") : null;
    };
    const parse = (html) => new DOMParser().parseFromString(html, "text/html");
    let here = location.pathname + location.search;
    let sending = false;
    let turn = 0; // 你一点按钮，之前取的刷新就作废
    let timer = 0;
    let seen = seenOf(doc);
    let every = 0; // 隔几秒看一次；0 是不用看
    let draft = ""; // 输入框暂时不在时，你没发出去的字
    let refocus = "";
    let misses = 0; // 连着几次没连上
    let unsure = null; // 交了几次都没回音的那句：可能已经到了，看到最新的对话才知道
    let asked = null; // 刚发出去的那句，等着看见回答：只有真实版记，记的只有毫秒
    /** 「不对」正展开着、还没选：页面自己更新时不收起、不挪走 */
    const choosing = () => main.querySelector(".wrong > details[open]");
    /** 点「看更早的」拿来的，和被新的几句顶出最近 50 条的：平时看的那一页里没有它们，一直留着 */
    const isOld = (node) => node.dataset.old !== undefined;
    const oldOnes = () => Array.from(main.children).filter((node) => isOld(node) && node.matches("article"));
    const firstLive = () => Array.from(main.children).find((node) => node.matches("article") && !isOld(node)) || null;
    /** 早的那些占了多高：下次打开时没有它们，记翻到哪里要减掉 */
    const oldHeight = () => {
      const [first] = oldOnes();
      const live = firstLive();
      return first && live ? live.getBoundingClientRect().top - first.getBoundingClientRect().top : 0;
    };
    const isLow = () => innerHeight + scrollY > doc.body.scrollHeight - 80;
    const note = () => {
      const box = boxOf(main);
      tab.set("typed", box ? box.value : draft);
      tab.set(place, isLow() ? null : Math.max(0, Math.round(scrollY - oldHeight())));
    };

    /** 只动变了的那几条；输入框是同一个，光标和正在打的字都不受影响 */
    function swap(next, sent) {
      const fresh = next.querySelector("main");
      const keep = sendForm(main);
      const form = sendForm(fresh);
      const had = doc.activeElement;
      const inForm = keep !== null && keep.contains(had);
      const inMain = main.contains(had);
      const box = boxOf(main);
      if (unsure !== null) {
        const last = Array.from(fresh.querySelectorAll(".msg-user > p")).pop();
        if (sent === null && last && last.textContent === unsure.trim()) sent = unsure;
        unsure = null;
      }
      if (box) {
        draft = sent !== null && box.value === sent ? "" : box.value;
        if (box.value !== draft) box.value = draft;
      }
      if (keep && form) {
        for (const old of keep.querySelectorAll('input[type="hidden"]')) old.remove();
        for (const one of Array.from(form.querySelectorAll('input[type="hidden"]')).reverse()) keep.prepend(doc.importNode(one, true));
        // Lumi 在答的时候能打字、不能发
        const button = keep.querySelector('button[type="submit"]');
        if (button) button.disabled = form.querySelector("button[disabled]") !== null;
      }
      const added = [];
      keepOld(fresh);
      const more = oldOnes().length > 0;
      let at = main.firstElementChild;
      // 「不对」展开着，而新内容里那条回复已经不是最近的了：先留着，新的接在它下面
      const held = (node) => sent === null && node !== null && node.matches(".wrong") && node.contains(choosing()) && fresh.querySelector(`.wrong[data-reply="${node.dataset.reply}"]`) === null;
      const dropTo = (end) => {
        while (at && at !== end) {
          const gone = at;
          at = at.nextElementSibling;
          if (!held(gone) && !isOld(gone)) gone.remove();
        }
      };
      for (const node of Array.from(fresh.children)) {
        // 上面已经多列了一些，「看更早的」以自己这个为准
        if (more && node.dataset.older !== undefined) continue;
        let hit = at;
        if (node === form && keep) hit = keep;
        else while (hit && (hit === keep || isOld(hit) || plain(hit) !== plain(node))) hit = hit === keep ? null : hit.nextElementSibling;
        if (hit) {
          dropTo(hit);
          at = hit.nextElementSibling;
          continue;
        }
        if (held(at)) at = at.nextElementSibling;
        if (node.matches("article")) while (at && isOld(at)) at = at.nextElementSibling;
        const made = doc.importNode(node, true);
        main.insertBefore(made, at);
        added.push(made);
      }
      dropTo(null);
      const now = boxOf(main);
      if (now && now !== box && draft !== "") now.value = draft;
      if (inForm && !had.isConnected) refocus = had.tagName;
      if (refocus !== "" && now) {
        if (doc.hasFocus() && doc.activeElement === doc.body) sendForm(main).querySelector(refocus.toLowerCase()).focus({ preventScroll: true });
        refocus = "";
      } else if (inMain && !inForm && doc.hasFocus() && !had.isConnected && added.length > 0) {
        // 点过的按钮没了：焦点留在换上来的那一条
        added[0].setAttribute("tabindex", "-1");
        added[0].focus({ preventScroll: true });
      }
      // 正文以外只有撤销提示和体验版的剩余句数会变
      for (const part of [".toast", '[role="note"]']) {
        const old = doc.querySelector("body > " + part);
        const one = next.querySelector("body > " + part);
        if (old && one && plain(old) === plain(one)) continue;
        if (old && one) old.replaceWith(doc.importNode(one, true));
        // 定时刷新不收走提示条，到时间它自己收
        else if (old && (part !== ".toast" || sent !== null)) old.remove();
        else if (one && part === ".toast") doc.body.append(doc.importNode(one, true));
      }
      return added;
    }
    /** 新的几句来了，最上面那几条不在最近 50 条里了：留着，不一条条消失 */
    function keepOld(fresh) {
      const ids = new Set(Array.from(fresh.querySelectorAll("article")).map((node) => node.getAttribute("id")));
      const live = Array.from(main.children).filter((node) => node.matches("article") && !isOld(node));
      const start = live.findIndex((node) => ids.has(node.getAttribute("id")));
      for (const node of live.slice(0, Math.max(0, start))) node.dataset.old = "";
      const link = main.querySelector("[data-older]");
      if (link && oldOnes().length > 0) link.dataset.old = "";
    }
    /** 「看更早的」：只取多出来的那一段，接在上面，正在看的那句留在原处 */
    let fetching = false;
    async function older(link) {
      const first = Array.from(main.children).find((node) => node.matches("article"));
      if (fetching || !first) return;
      fetching = true;
      link.setAttribute("aria-busy", "true");
      const href = link.getAttribute("href");
      const { res, html } = await getPage(href.replace(/#.*$/, "") + "&before=" + first.getAttribute("id"));
      fetching = false;
      link.removeAttribute("aria-busy");
      if (down(res)) {
        sayLost("没连上，请再点一次", true);
        return;
      }
      const from = parse(html).querySelector("main");
      const got = from ? Array.from(from.children).filter((node) => node.matches("article")) : [];
      if (!res.ok || got.length === 0) {
        location.replace(href);
        return;
      }
      sayLost("");
      const y = scrollY;
      const top = first.getBoundingClientRect().top;
      const made = got.map((node) => doc.importNode(node, true));
      for (const node of made) {
        node.dataset.old = "";
        main.insertBefore(node, first);
      }
      const next = from.querySelector("[data-older]");
      const now = main.querySelector("[data-older]");
      if (now && next) {
        const fresh = doc.importNode(next, true);
        fresh.dataset.old = "";
        now.replaceWith(fresh);
      } else if (now) now.remove();
      // 点的那个链接换掉了：焦点放到刚接上的最后一句，往上接着看
      const last = made[made.length - 1];
      last.setAttribute("tabindex", "-1");
      last.focus({ preventScroll: true });
      window.scrollTo(0, y + first.getBoundingClientRect().top - top);
      watchOld(from);
    }
    /** 你点了早的那段里的卡片：那一段也重新取一次 */
    let oldTimer = 0;
    async function freshOld() {
      clearTimeout(oldTimer);
      const [first] = oldOnes();
      const live = firstLive();
      if (!first || !live || doc.hidden) return;
      const { res, html } = await getPage("/chat?from=" + first.getAttribute("id") + "&before=" + live.getAttribute("id"));
      const from = down(res) || !res.ok ? null : parse(html).querySelector("main");
      if (!from) return;
      const mine = new Map(oldOnes().map((node) => [node.getAttribute("id"), node]));
      for (const node of Array.from(from.children)) {
        const old = mine.get(node.getAttribute("id"));
        if (!old) continue;
        const made = doc.importNode(node, true);
        made.dataset.old = "";
        if (plain(made) !== plain(old)) old.replaceWith(made);
      }
      watchOld(from);
    }
    /** 早的那段里有刚开始查的：查完以前隔几秒看一次 */
    function watchOld(from) {
      clearTimeout(oldTimer);
      if (from.querySelector(".steps .step-doing")) oldTimer = setTimeout(freshOld, 3000);
    }
    main.addEventListener("click", (event) => {
      const link = event.target instanceof Element ? event.target.closest("[data-older] > a") : null;
      if (link === null || event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      older(link);
    });
    /** 服务器说几秒后再看一次（Lumi 还在想，或者第一次追踪还在跑） */
    function plan(from, res) {
      const tag = from.querySelector('meta[name="lumi-refresh"], meta[http-equiv="refresh"]');
      every = tag ? Number(tag.getAttribute("content")) : 0;
      seen = seenOf(from);
      later(res && seen !== "" ? waitFor(res, every) : every);
    }
    function later(seconds) {
      clearTimeout(timer);
      if (every > 0) timer = setTimeout(refresh, seconds * 1000);
    }
    // 页面藏到后台就不看了，回到前台马上看一次
    const away = () => seen !== "" && doc.hidden;
    doc.addEventListener("visibilitychange", () => {
      if (doc.hidden) asked = null;
      if (seen !== "" && !doc.hidden && !sending && (every > 0 || misses > 0)) refresh();
    });
    function show(res, html, sent, acted, stay = false) {
      const next = parse(html);
      const url = new URL(res.url);
      if (!res.ok || url.pathname !== "/chat" || !next.querySelector("main")) return false;
      // 「已经过了撤销的时间」只说一次，下次刷新不再带着它
      here = url.pathname + dropLate(url.search);
      const low = isLow();
      const open = sent === null ? choosing() : null;
      const top = open ? open.getBoundingClientRect().top : 0;
      // 你在往上翻旧的，定时刷新就不把你拽回来
      const added = swap(next, sent);
      if (open && open.isConnected) window.scrollBy(0, open.getBoundingClientRect().top - top);
      else if (added.length > 0 && (low || (sent !== null && !stay))) toBottom();
      // 你点了卡片、移除、撤销，或者 Lumi 当场做了什么（带「移除」或「撤销」的那条）：外面的看板也该变了
      const auto = (node) => node.querySelector('form[action^="/watches/"], form[action^="/undo/"]') !== null;
      if (acted || added.some(auto)) tell("changed");
      history.replaceState(null, "", here);
      misses = 0;
      sayLost("");
      note();
      plan(next, res);
      tookNow();
      return true;
    }
    /** 回答已经在页面上了：记下从发出到现在多久。中途藏到后台、一直没连上的不算 */
    function tookNow() {
      if (asked === null || every === 1) return;
      const said = Array.from(main.querySelectorAll(".msg-user > p")).pop();
      const last = Array.from(main.querySelectorAll("article")).pop();
      if (!said || said.textContent !== asked.text || !last.matches(".msg-lumi")) return;
      const ms = Math.round(performance.now() - asked.at);
      asked = null;
      // 换页也发得出去；没发到就算了
      fetch("/took", { method: "POST", body: new URLSearchParams({ ms: String(ms) }), keepalive: true }).catch(() => {});
    }
    /** 没连上：旧内容留着，隔一会儿再看，越隔越久，最多 5 秒 */
    function retry() {
      clearTimeout(timer);
      timer = setTimeout(refresh, Math.min(5000, 2000 * 2 ** misses));
      misses += 1;
    }
    async function refresh() {
      clearTimeout(timer);
      if (away()) return;
      const my = ++turn;
      // 有一句不知道到没到，就要看到全文，不能只问变没变
      const { res, html } = await getPage(here, unsure === null ? seen : "");
      if (my !== turn) return;
      if (down(res)) {
        sayLost(LOST);
        retry();
        return;
      }
      if (res.status === 204) {
        misses = 0;
        sayLost("");
        later(waitFor(res, every));
        return;
      }
      if (show(res, html, null, false)) return;
      // 登录失效这类：真的要换页
      stash("", false);
      location.reload();
    }
    // 要整页打开时，没发出去的字先记下，新页面里再放回输入框
    function stash(sent, unsure) {
      const box = boxOf(main);
      const typed = box ? box.value : draft;
      try {
        sessionStorage.setItem("lumi:draft", JSON.stringify([unsure ? sent : "", typed === sent ? "" : typed]));
      } catch {
        /* 存不了就算了 */
      }
    }
    function unstash() {
      let saved = null;
      try {
        saved = JSON.parse(sessionStorage.getItem("lumi:draft") || "null");
        sessionStorage.removeItem("lumi:draft");
      } catch {
        /* 同上 */
      }
      if (!Array.isArray(saved)) return;
      // 那句其实已经发出去了，就不再放回来
      const said = Array.from(main.querySelectorAll(".msg-user > p")).pop();
      const [sent, rest] = saved;
      const lost = said && said.textContent === sent.trim() ? "" : sent;
      draft = rest.startsWith(lost) ? rest : lost + (rest === "" ? "" : "\n" + rest);
      const box = boxOf(main);
      if (box && box.value === "") box.value = draft;
    }
    async function submit(form, submitter) {
      const url = form.getAttribute("action");
      if (unsure !== null) {
        // 上一句到没到还不知道：先看最新的对话，免得说两遍或者把改过的字丢了
        sending = true;
        await refresh();
        sending = false;
        const again = boxOf(main);
        if (unsure !== null || (url === "/chat" && (!again || again.value.trim() === ""))) return;
      }
      const fields = new FormData(form);
      const wrong = url.startsWith("/feedback/");
      const inOld = oldOnes().some((node) => node.contains(form));
      const box = url === "/chat" ? form.querySelector("[name=text]") : null;
      const sent = box ? box.value : "";
      if (box) asked = seen !== "" && !doc.hidden ? { text: sent.replace(/\r\n?/g, "\n").trim(), at: performance.now() } : null;
      sending = true;
      turn += 1;
      clearTimeout(timer);
      let landed = "";
      form.setAttribute("aria-busy", "true");
      try {
        const body = new URLSearchParams();
        for (const [name, value] of fields) body.append(name, String(value));
        // 说话和点卡片：先只交，再去取页面。取不到时重新打开就行，不会交第二次
        const known = url === "/chat" || url.startsWith("/cards/");
        let got = await steady(() => fetch(url, { method: "POST", body, redirect: known ? "manual" : "follow" }));
        if (got !== null && known) {
          if (got.res.type !== "opaqueredirect") throw new Error(String(got.res.status));
          const ctx = url === "/chat" ? fields.get("ctx") : null;
          landed = ctx ? "/chat?ctx=" + encodeURIComponent(String(ctx)) : "/chat";
          got = await steady(() => fetch(landed));
        }
        form.removeAttribute("aria-busy");
        if (got === null) {
          asked = null;
          // 一直连不上：字留在输入框里，自己接着看，连上就知道到没到
          sending = false;
          if (box) unsure = sent;
          sayLost(landed !== "" ? LOST : box ? "没连上，这句还没发出去" : "没连上，这一步没做成，请再点一次");
          retry();
          return;
        }
        // 撤销只改那一条，你翻到哪就留在哪
        if (!show(got.res, got.html, sent, url !== "/chat" && !wrong, wrong || inOld || url.startsWith("/undo/"))) throw new Error("page");
        if (inOld) freshOld();
      } catch {
        form.removeAttribute("aria-busy");
        if (landed !== "") {
          stash(sent, false);
          location.replace(landed);
          return;
        }
        // 没交成：按普通网页的方式再交一次；编号相同，不会做两遍
        stash(sent, true);
        if (box) box.value = sent;
        form.dataset.lumiGo = "1";
        if (submitter && submitter.form === form) form.requestSubmit(submitter);
        else form.requestSubmit();
        return;
      }
      sending = false;
    }
    doc.addEventListener("submit", (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || form.dataset.lumiGo === "1" || !IN_CHAT.test(form.getAttribute("action") || "")) return;
      event.preventDefault();
      if (!sending) submit(form, event.submitter);
    });
    // 「不对」展开的那一行别藏在输入框后面
    main.addEventListener("toggle", (event) => {
      const row = event.target;
      if (row !== choosing()) return;
      const form = sendForm(main);
      const over = row.getBoundingClientRect().bottom + 16 - (form ? form.getBoundingClientRect().top : innerHeight);
      if (over > 0) window.scrollBy(0, over);
    }, true);
    // 先收起它，再按一次才关小窗
    doc.addEventListener("keydown", (event) => {
      const row = event.key === "Escape" && !inIme(event) ? choosing() : null;
      if (row === null) return;
      event.preventDefault();
      row.open = false;
      row.querySelector("summary").focus({ preventScroll: true });
    }, true);
    unstash();
    const box = boxOf(main);
    const typed = tab.get("typed");
    if (box && box.value === "" && typeof typed === "string") box.value = typed;
    draft = box ? box.value : draft || (typeof typed === "string" ? typed : "");
    const at = restore ? tab.get(place) : null;
    if (typeof at === "number") window.scrollTo(0, at);
    if (!demo) {
      let noted = 0;
      const later = () => {
        clearTimeout(noted);
        noted = setTimeout(note, 150);
      };
      doc.addEventListener("input", note);
      addEventListener("scroll", later, { passive: true });
      addEventListener("pagehide", note);
    }
    plan(doc);
  }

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
    const tell = (what) => window.top.postMessage({ lumi: what }, "*");
    doc.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.defaultPrevented || inIme(event)) return;
      const menu = doc.querySelector("details.menu[open], details.hint[open]");
      if (menu) menu.open = false;
      else if (doc.querySelector('[role="dialog"]') === null) tell("close");
    });
    if (location.pathname === "/chat") chatInPlace(toBottom, tell, "panel-at", true);
    return;
  }

  /* ---------- 手机键盘弹出来时，输入框和小窗停在键盘上面，顶上的一行也跟着 ---------- */
  if (window.visualViewport && !demo) {
    const vv = window.visualViewport;
    const fit = () => {
      if (vv.scale > 1.01) return; // 放大着看，不挪
      const keys = Math.max(0, innerHeight - vv.height - vv.offsetTop);
      root.style.setProperty("--keys", (keys > 60 ? Math.round(keys) : 0) + "px");
      root.style.setProperty("--view-top", Math.round(vv.offsetTop) + "px");
    };
    vv.addEventListener("resize", fit);
    vv.addEventListener("scroll", fit);
  }

  /* ---------- 改日期：全站只有这一个日期选择 ---------- */
  let pick = null;
  const pad = (n) => String(n).padStart(2, "0");
  const dayOf = (text) => {
    const [y, m, d] = text.split("-").map(Number);
    return new Date(y, m - 1, d, 12);
  };
  const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const plusDays = (text, n) => {
    const d = dayOf(text);
    d.setDate(d.getDate() + n);
    return isoOf(d);
  };
  // 1月31日往后翻一个月是 2月28日，不会跳到三月
  const plusMonths = (text, n) => {
    const d = dayOf(text);
    const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0, 12);
    last.setDate(Math.min(d.getDate(), last.getDate()));
    return isoOf(last);
  };
  // 周一是一周的第一天
  const weekAt = (text) => (dayOf(text).getDay() + 6) % 7;
  const sayDay = (text) => {
    const d = dayOf(text);
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日，星期${"日一二三四五六"[d.getDay()]}`;
  };
  /** 「9:30」「930」「9」都认；认不出来返回 null */
  function readTime(text) {
    const raw = text.trim().replace("：", ":");
    if (raw === "") return "";
    const m = /^(\d{1,2})(?::?(\d{2}))?$/.exec(raw);
    return m && Number(m[1]) < 24 && Number(m[2] || 0) < 60 ? pad(m[1]) + ":" + (m[2] || "00") : null;
  }
  const newNonce = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) => "abcdefghijklmnopqrstuvwxyz0123456789"[n % 36]).join("");
  function closePick(refocus) {
    if (pick === null) return;
    const { box, back, sheet } = pick;
    pick = null;
    box.remove();
    if (sheet) sheet.classList.remove("picking");
    if (refocus && back.isConnected) back.focus({ preventScroll: true });
  }
  // 从按钮旁边弹出，不出屏，也不盖住要改的那一行
  function placePick() {
    if (pick === null || pick.sheet || innerWidth <= 640) return;
    const { box, back, row } = pick;
    const a = back.getBoundingClientRect();
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const over = (x, y, r) => Math.max(0, Math.min(x + w, r.right) - Math.max(x, r.left)) * Math.max(0, Math.min(y + h, r.bottom) - Math.max(y, r.top));
    let best = null;
    for (const [px, py] of [[a.left, a.bottom + 8], [a.right + 12, a.top - 40], [a.left - w - 12, a.top - 40], [a.left, a.top - h - 8]]) {
      const x = Math.max(12, Math.min(px, innerWidth - w - 12));
      const y = Math.max(12, Math.min(py, innerHeight - h - 12));
      const cost = over(x, y, a) + (row ? over(x, y, row.getBoundingClientRect()) * 10 : 0);
      if (best === null || cost < best.cost) best = { x, y, cost };
    }
    box.style.left = best.x + "px";
    box.style.top = best.y + "px";
  }
  function openPick(link) {
    closePick(false);
    const { pick: id = "", title = "", old = "", today: now = "", card = "" } = link.dataset;
    const menu = link.closest("details.menu");
    if (menu) menu.open = false;
    const box = doc.createElement("div");
    box.className = "lumi-pick";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", "lumi-pick-h lumi-pick-n");
    box.innerHTML = '<form method="post" novalidate><input type="hidden" name="csrf"><input type="hidden" name="nonce"><input type="hidden" name="ret"><input type="hidden" name="date"><div class="pick-h"><button type="button" data-p="back" aria-label="返回">‹</button><h2 id="lumi-pick-h">改日期</h2><p id="lumi-pick-n"></p></div><div class="pick-q" role="group" aria-label="快捷选项"><button type="button">今天</button><button type="button">明天</button><button type="button">下周一</button></div><div class="pick-m"><strong id="lumi-pick-m" aria-live="polite"></strong><button type="button" data-p="prev" aria-label="上个月">‹</button><button type="button" data-p="next" aria-label="下个月">›</button></div><div class="pick-g" role="grid" aria-labelledby="lumi-pick-m"></div><div class="pick-t"><label for="lumi-pick-t">时间（选填）</label><input id="lumi-pick-t" name="time" type="text" inputmode="numeric" autocomplete="off" maxlength="5" placeholder="不设" aria-describedby="lumi-pick-e"><button type="button" data-p="clear">清空</button></div><p class="pick-e" id="lumi-pick-e" role="alert"></p><div class="pick-f"><button type="submit" class="btn-primary">确定</button><button type="button" class="btn-secondary" data-p="cancel">取消</button></div></form>';
    const form = box.querySelector("form");
    const time = form.elements.time;
    const grid = box.querySelector(".pick-g");
    const clear = box.querySelector('[data-p="clear"]');
    form.setAttribute("action", `/todos/${id}/date`);
    form.dataset.card = card;
    form.elements.csrf.value = link.dataset.csrf || "";
    form.elements.nonce.value = newNonce();
    form.elements.ret.value = link.dataset.ret || "/";
    box.querySelector("p").textContent = title;
    time.value = link.dataset.time || "";
    let day = link.dataset.date || now;
    let month = day.slice(0, 8) + "01";
    // 查到几个新时间时，快捷选项就是它们：[写什么, 日期, 时间]
    const times = JSON.parse(link.dataset.times || "[]");
    const quick = times.length > 0 ? times.map((one) => one[1]) : [now, plusDays(now, 1), plusDays(now, 7 - weekAt(now))];
    if (times.length > 0) box.querySelector(".pick-q").replaceChildren(...times.map(([text]) => {
      const node = doc.createElement("button");
      node.type = "button";
      node.textContent = text;
      return node;
    }));

    function draw(focus) {
      form.elements.date.value = day;
      box.querySelectorAll(".pick-q button").forEach((node, i) => node.setAttribute("aria-pressed", String(quick[i] === day && (times.length === 0 || times[i][2] === time.value))));
      box.querySelector(".pick-m strong").textContent = `${Number(month.slice(0, 4))}年${Number(month.slice(5, 7))}月`;
      const head = doc.createElement("div");
      head.setAttribute("role", "row");
      for (const name of "一二三四五六日") {
        const cell = doc.createElement("span");
        cell.setAttribute("role", "columnheader");
        cell.setAttribute("aria-label", "星期" + name);
        cell.textContent = name;
        head.append(cell);
      }
      const rows = [head];
      const first = plusDays(month, -weekAt(month));
      // 选中的那天不在这个月里，方向键就从 1 号开始
      const from = day.slice(0, 7) === month.slice(0, 7) ? day : month;
      for (let i = 0; i < 42; i++) {
        if (i % 7 === 0) {
          rows.push(doc.createElement("div"));
          rows[rows.length - 1].setAttribute("role", "row");
        }
        const at = plusDays(first, i);
        const cell = doc.createElement("button");
        cell.type = "button";
        cell.dataset.day = at;
        cell.textContent = String(Number(at.slice(8)));
        cell.tabIndex = at === from ? 0 : -1;
        cell.setAttribute("role", "gridcell");
        cell.setAttribute("aria-selected", String(at === day));
        cell.setAttribute("aria-label", sayDay(at) + (at === now ? "，今天" : "") + (at === old ? "，原来的日期" : ""));
        if (at === now) cell.setAttribute("aria-current", "date");
        if (at === old) cell.classList.add("old");
        if (at.slice(0, 7) !== month.slice(0, 7)) cell.classList.add("out");
        rows[rows.length - 1].append(cell);
      }
      grid.replaceChildren(...rows);
      if (focus) grid.querySelector(`[data-day="${day}"]`).focus({ preventScroll: true });
    }
    function choose(at, focus) {
      day = at;
      month = at.slice(0, 8) + "01";
      draw(focus);
    }
    function checkTime() {
      const bad = readTime(time.value) === null;
      box.querySelector(".pick-e").textContent = bad ? "时间要写成 09:00 这样" : "";
      time.setAttribute("aria-invalid", String(bad));
      clear.hidden = time.value === "";
      return !bad;
    }
    time.addEventListener("input", () => {
      if (/^\d{4}$/.test(time.value) && readTime(time.value) !== null) time.value = readTime(time.value);
      clear.hidden = time.value === "";
      if (time.getAttribute("aria-invalid") === "true") checkTime();
    });
    time.addEventListener("change", checkTime);
    form.addEventListener("submit", (event) => {
      if (checkTime()) {
        time.value = readTime(time.value);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      time.focus();
    });
    box.addEventListener("click", (event) => {
      const node = event.target instanceof Element ? event.target.closest("button") : null;
      if (node === null) return;
      const what = node.dataset.p;
      if (node.dataset.day) choose(node.dataset.day, true);
      else if (node.closest(".pick-q")) {
        const at = Array.from(node.parentElement.children).indexOf(node);
        if (times.length > 0) time.value = times[at][2];
        choose(quick[at], false);
        checkTime();
      }
      else if (what === "prev" || what === "next") {
        month = plusMonths(month, what === "prev" ? -1 : 1);
        draw(false);
      } else if (what === "clear") {
        time.value = "";
        checkTime();
        time.focus();
      } else if (what === "back" || what === "cancel") closePick(true);
    });
    box.addEventListener("keydown", (event) => {
      const at = event.target instanceof HTMLElement ? event.target.dataset.day : undefined;
      if (event.key === "Tab") {
        const all = Array.from(box.querySelectorAll('button:not([tabindex="-1"]), input:not([type="hidden"])')).filter((node) => node.getClientRects().length > 0);
        const end = event.shiftKey ? all[0] : all[all.length - 1];
        if (event.target !== end) return;
        event.preventDefault();
        (event.shiftKey ? all[all.length - 1] : all[0]).focus();
        return;
      }
      if (at === undefined) return;
      const moves = { ArrowLeft: () => plusDays(at, -1), ArrowRight: () => plusDays(at, 1), ArrowUp: () => plusDays(at, -7), ArrowDown: () => plusDays(at, 7), Home: () => plusDays(at, -weekAt(at)), End: () => plusDays(at, 6 - weekAt(at)), PageUp: () => plusMonths(at, -1), PageDown: () => plusMonths(at, 1) };
      if (event.key === "Enter") {
        event.preventDefault();
        choose(at, true);
        form.requestSubmit();
      } else if (Object.hasOwn(moves, event.key)) {
        event.preventDefault();
        choose(moves[event.key](), true);
      }
    });
    draw(false);
    checkTime();
    // 手机上从底部面板里点的，就在那个面板里换成日期选择
    const sheet = innerWidth <= 640 ? link.closest(".lumi-sheet") : null;
    const row = doc.getElementById("todo-" + id);
    pick = { box, back: menu ? menu.querySelector("summary") : link, sheet, row };
    if (sheet) {
      sheet.classList.add("picking");
      sheet.append(box);
    } else doc.body.append(box);
    placePick();
    if (innerWidth <= 640 && row) {
      const r = row.getBoundingClientRect();
      const low = (sheet || box).getBoundingClientRect().top - 12;
      if (r.top < 76 || r.bottom > low) scrollBy({ top: r.bottom - Math.max(low, 76 + r.height), behavior: RM ? "auto" : "smooth" });
    }
    grid.querySelector('[tabindex="0"]').focus({ preventScroll: true });
  }
  doc.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a[data-pick]") : null;
    if (link === null || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    openPick(link);
  });
  doc.addEventListener("pointerdown", (event) => {
    if (pick !== null && !pick.sheet && !pick.box.contains(event.target)) closePick(false);
  }, true);
  doc.addEventListener("keydown", (event) => {
    if (pick === null || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    closePick(true);
  }, true);
  addEventListener("resize", placePick);

  /* ---------- sound: only what tells you something, off until you turn it on ----------
     beat / wake 开屏，ask 有事要你定，reply Lumi 回话了，check 完成待办，hello 第一次打开对话时的一句人声 */
  const GAIN = { beat: 0.95, wake: 0.8, ask: 0.45, reply: 0.3, check: 0.35, hello: 0.9 };
  const S = { on: store.get("sound", false), ctx: null, buf: {}, files: null, ready: null, voice: null };
  // 先把文件取回来，等你点了「带声音进入」再解码，第一声心跳才赶得上
  function fetchSounds() {
    if (S.files) return;
    S.files = Object.keys(GAIN).map((name) => [
      name,
      fetch("/assets/sfx/" + name + ".mp3")
        .then((res) => (res.ok ? res.arrayBuffer() : null))
        .catch(() => null),
    ]);
  }
  function loadSounds() {
    if (S.ready) return S.ready;
    fetchSounds();
    try {
      S.ctx = new (window.AudioContext || window.webkitAudioContext)();
    } catch {
      return (S.ready = Promise.resolve());
    }
    S.ready = Promise.all(
      S.files.map(async ([name, file]) => {
        try {
          const data = await file;
          if (data) S.buf[name] = await S.ctx.decodeAudioData(data);
        } catch {
          /* 这个声音播不了就没有 */
        }
      }),
    );
    return S.ready;
  }
  let askedAt = -1e9;
  function play(name, opts = {}) {
    if (!S.on || S.ctx === null || !S.buf[name]) return null;
    // 几件事一起冒出来，只提醒一声
    if (name === "ask") {
      if (performance.now() - askedAt < 4000) return null;
      askedAt = performance.now();
    }
    try {
      const src = S.ctx.createBufferSource();
      const gain = S.ctx.createGain();
      src.buffer = S.buf[name];
      src.playbackRate.value = opts.rate || 1;
      gain.gain.value = (opts.gain ?? 1) * GAIN[name];
      src.connect(gain).connect(S.ctx.destination);
      src.start();
      return src;
    } catch {
      return null;
    }
  }
  function sayHello() {
    if (!S.on) return;
    loadSounds().then(() => {
      if (chatOpen) S.voice = play("hello");
    });
  }
  function hush() {
    try {
      if (S.voice) S.voice.stop();
    } catch {
      /* 已经说完了 */
    }
    S.voice = null;
  }
  function setSound(on) {
    S.on = on;
    store.set("sound", on);
    if (on) {
      loadSounds();
      if (S.ctx) S.ctx.resume().catch(() => {});
    } else {
      hush();
    }
    if (pill) {
      pill.textContent = on ? "声音：开" : "声音：关";
      pill.setAttribute("aria-pressed", String(on));
    }
  }

  // finishing a to-do: one sound right before the page changes
  let actInPlace = null;
  doc.addEventListener("submit", (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || event.defaultPrevented) return;
    if (form.dataset.lumiGo !== "1" && actInPlace !== null && actInPlace(form)) {
      event.preventDefault();
      return;
    }
    if (form.dataset.lumiGo === "1" || !S.on || !/\/done$/.test(form.getAttribute("action") || "")) return;
    event.preventDefault();
    play("check");
    form.dataset.lumiGo = "1";
    const submitter = event.submitter;
    setTimeout(() => {
      if (submitter instanceof HTMLElement && submitter.form === form) form.requestSubmit(submitter);
      else form.requestSubmit();
    }, 130);
  });

  /* ---------- page structure ---------- */
  const isChatPage = location.pathname === "/chat";
  const bubbleLink = doc.querySelector("a.bubble");
  const pageName = doc.body.dataset.page || "";
  const onBoard = pageName === "board" && location.pathname === "/";
  let field = null;

  // 真实版北京早 7 点只问一次。只换早报，不动输入框和弹窗；没有 WebGL 时也能用。
  let readingBriefing = false;
  if (!demo && (onBoard || location.pathname === "/news") && doc.querySelector('meta[name="lumi-briefing-utc-hour"][content="23"]')) {
    // 按服务端给出的剩余时间等，避免设备钟快几秒就错过整天。只有旧页才按设备 UTC 推算。
    const day = 86400000;
    const start = Date.now();
    const delay = Number(doc.querySelector('meta[name="lumi-briefing-wait-ms"]')?.getAttribute("content") || NaN);
    const local = new Date(start).setUTCHours(23, 0, 0, 0);
    let at = Number.isInteger(delay) && delay >= 0 && delay <= day ? start + delay : local > start ? local : local + day;
    let timer = 0;
    const check = async () => {
      clearTimeout(timer);
      if (doc.hidden) return;
      const now = Date.now();
      const due = now >= at;
      if (due) at += (Math.floor((now - at) / day) + 1) * day;
      timer = setTimeout(check, at - now);
      if (!due) return;
      readingBriefing = true;
      const { res, html } = await getPage(location.pathname, seenOf(doc), true);
      readingBriefing = false;
      if (!res?.ok || res.status === 204 || !html) return;
      const fresh = new DOMParser().parseFromString(html, "text/html");
      const selector = onBoard ? "main .news" : "main > ul";
      const block = fresh.querySelector(selector);
      const old = doc.querySelector(selector);
      if (!block || fresh.body.dataset.page !== pageName || old?.outerHTML === block.outerHTML) return;
      const body = old?.querySelector(".news-body");
      const content = block.querySelector(".news-body");
      if (body && content) body.replaceWith(doc.importNode(content, true));
      else if (old) old.replaceWith(doc.importNode(block, true));
      else doc.querySelector(onBoard ? ".col-r" : "main")?.append(doc.importNode(block, true));
    };
    doc.addEventListener("visibilitychange", check);
    addEventListener("pageshow", check);
    check();
  }

  /* ---------- 整页的对话：停在最新一条 ---------- */
  if (isChatPage && !demo && doc.querySelector(".chat-top") !== null) {
    // 真实版：和小窗用同一套，不整页重开
    const toBottom = () => window.scrollTo(0, doc.body.scrollHeight);
    const [nav] = performance.getEntriesByType("navigation");
    try {
      history.scrollRestoration = "manual";
    } catch {
      /* 不让改就算了 */
    }
    toBottom();
    chatInPlace(toBottom, () => {}, "page-at", nav !== undefined && nav.type !== "navigate");
  } else if (isChatPage) {
    const low = () => innerHeight + scrollY > doc.body.scrollHeight - 80;
    let moved = false; // 你自己发了话、点了按钮，下一页就到最新一条
    let left = null;
    try {
      left = JSON.parse(sessionStorage.getItem("lumi:chat-at") || "null");
      sessionStorage.removeItem("lumi:chat-at");
      history.scrollRestoration = "manual";
    } catch {
      /* 存不了就都到最新一条 */
    }
    // 点「看更早的」来的，停在刚才最上面那一句
    if (!/[?&]from=/.test(location.search)) window.scrollTo(0, typeof left === "number" ? left : doc.body.scrollHeight);
    doc.addEventListener("submit", () => {
      moved = true;
    });
    // Lumi 在想的时候页面隔 2 秒重开一次：你在往上翻旧的，就留在原处
    addEventListener("pagehide", () => {
      if (moved || low() || doc.querySelector('meta[http-equiv="refresh"], meta[name="lumi-refresh"]') === null) return;
      try {
        sessionStorage.setItem("lumi:chat-at", String(Math.round(scrollY)));
      } catch {
        /* 同上 */
      }
    });
  }

  /* ---------- 有正在查的：隔几秒看一次，查完就停（追踪、目标、待办页） ---------- */
  const liveSeconds = (from) => {
    const tag = from.querySelector('meta[name="lumi-refresh"]');
    return tag ? Number(tag.getAttribute("content")) || 0 : 0;
  };
  if (!isChatPage && !onBoard && (liveSeconds(doc) > 0 || seenOf(doc) !== "")) {
    let seconds = liveSeconds(doc);
    let seen = seenOf(doc);
    let owed = false; // 小窗里改了东西，或者上次没连上：这一页还欠一次
    let looks = 0;
    let timer = 0;
    const same = (node) => node.outerHTML.replace(/(name="nonce" value=")[^"]*/g, "$1").replace(/ open=""/g, "");
    const words = (node) => Array.from(node.childNodes, (one) => (one.nodeType === 3 ? one.data : "")).join("|");
    // 只换变了的那几处；打开着的「追踪记录」还开着
    const patch = (old, fresh) => {
      if (same(old) === same(fresh)) return;
      const a = Array.from(old.children);
      const b = Array.from(fresh.children);
      if (a.length > 0 && a.length === b.length && words(old) === words(fresh) && a.every((node, i) => node.tagName === b[i].tagName)) {
        a.forEach((node, i) => patch(node, b[i]));
        return;
      }
      const made = doc.importNode(fresh, true);
      if (old.querySelector("details[open]")) for (const one of made.querySelectorAll("details:not(.menu):not(.hint)")) one.open = true;
      old.replaceWith(made);
    };
    // 你正开着菜单或对话框，就等下一次再换
    const free = () => !doc.hidden && doc.querySelector('main .menu[open], main [role="dialog"]') === null;
    const look = async () => {
      clearTimeout(timer);
      if (doc.hidden || (seconds === 0 && !owed)) return;
      const my = ++looks;
      let next = 4;
      if (free()) {
        const { res, html } = await getPage(location.href, seen);
        if (my !== looks) return;
        if (down(res)) {
          sayLost(LOST);
          owed = true;
        } else {
          if (lostNote !== null) sayLost("");
          if (seen !== "") next = waitFor(res, next);
          const page = res.ok && res.status !== 204 ? new DOMParser().parseFromString(html, "text/html") : null;
          if (page === null || page.body.dataset.page !== pageName || !page.querySelector("main")) owed = false;
          else if (free()) {
            patch(doc.querySelector("main"), page.querySelector("main"));
            seconds = liveSeconds(page);
            seen = seenOf(page);
            owed = false;
          }
        }
      }
      if (seconds > 0 || owed) timer = setTimeout(look, Math.max(next, seconds) * 1000);
    };
    if (seconds > 0) timer = setTimeout(look, seconds * 1000);
    if (seen !== "") {
      doc.addEventListener("lumi:chat-changed", () => {
        owed = true;
        look();
      });
    }
    doc.addEventListener("visibilitychange", () => {
      if (!doc.hidden) look();
    });
  }
  function boardBlocks(main) {
    return Array.from(main.children).filter((node) => node.matches("h1, .board-status, section, article") && !node.matches('[role="dialog"], .drawer, .backdrop'));
  }
  const emit = (name, detail = null) => doc.dispatchEvent(new CustomEvent("lumi:" + name, { detail }));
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
      field.setAttribute("aria-label", "Lumi 和要你定的事");
      right.append(field);
      for (const node of boardBlocks(main)) (node.matches(".news") ? right : left).append(node);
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
   float hw=exp(-max(Ls-1.,0.)*4.)*.24*smoothstep(.96,1.,Ls)*smoothstep(1.75,1.35,Ll)*b.w;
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
    float aw=max(.02,2./(r*uDpr));al*=(1.-smoothstep(1.-aw,1.,Ls))*b.w;acc=vec4(c*al,al)+acc*(1.-al);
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
 float am=min(1.,max(acc.a,max(acc.r,max(acc.g,acc.b))));gl_FragColor=vec4(min(acc.rgb+(am-acc.a)*.95,vec3(am)),am);}`;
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
  // 泡泡画在固定的一层上：页面滚多少，它们跟着走多少
  let scrolled = scrollY;
  addEventListener("scroll", () => {
    const dy = scrollY - scrolled;
    scrolled = scrollY;
    for (const b of B) if (b !== lumi || (!pinned && phase === "app")) b.y -= dy;
  }, { passive: true });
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
  let pinned = true; // 光泡现在是不是停在屏幕角落
  let busy = 0;
  let energy = 0.62;
  let sc = 1;
  let chatOpen = false;
  const P = { x: -1e4, y: -1e4, vx: 0, vy: 0, t: 0, in: false };
  // 第一个位置给正在问你的那个：大一点，旁边有按钮
  const SLOTS = [[0.61, 0.21], [0.91, 0.6], [0.69, 0.82]];
  const SLOTS_M = [[0.74, 0.18], [0.78, 0.68], [0.24, 0.2]];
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
      const lp = mobile() ? [0.3, 0.7] : [0.3, 0.6];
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
      b.tr = bubbleSize(b) * (b.hover ? 1.05 : 1);
    }
  }

  const bubbleSize = (b) => (mobile() ? 57 : b.si === 0 ? 96 * sc : 74 * Math.max(sc, 0.8));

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
    if (status && status.dataset.watching) return Number(status.dataset.watching);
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
        // 看板滚上去了，泡泡跟着收起来，不浮在正文上
        // 面板开着的时候，泡泡和它的按钮都收起来
        const show = onBoard && !b.dead && !focusOn() && !panelOn() && b.hy > 86 + b.r * 0.4;
        b.alpha += ((show ? 1 : 0) - b.alpha) * Math.min(1, dt * (show ? 5 : 14));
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
          play("ask");
          if (!RM) kick(b, -Math.PI / 2, 0.09);
          lumi.flash = 0.6;
        }
      } else if (b.state === "pop") {
        b.pt += dt;
        b.hole = (b.pt / 0.085) * 2.3;
        if (b.pt > 0.085) {
          b.dead = true;
          if (b.alpha > 0.3) burst(b);
        }
      } else if (b === lumi && phase === "app" && hop(dt)) {
        b.vx = b.vy = 0;
      } else if (b !== lumi || phase === "app") {
        const bob = Math.sin(T * (b.kind === "decide" ? 0.9 : 0.55) + b.seed * 9) * (b.kind === "decide" ? 9 : 6);
        // 离家远的时候快步回去，不在正文上慢慢飘
        const calm = b === lumi && (docked || Math.hypot(b.hx - b.x, b.hy - b.y) > 90);
        const K = b === lumi ? (calm ? 14 : 3.2) : 1.8;
        let fxx = (b.hx - b.x) * K;
        let fyy = (b.hy + (b === lumi && docked ? 0 : bob) - b.y) * K;
        if (!RM && !(b === lumi && docked)) {
          fxx += Math.sin(T * 0.31 + b.seed * 20) * 10;
          fyy += Math.cos(T * 0.27 + b.seed * 13) * 8;
        }
        if (P.in && !RM && b.alpha > 0.3 && b.kind !== "decide") {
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
          if (b.y < top && b.hy > 86 + b.r * 0.4) fyy += (top - b.y) * 30;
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
        const drag = Math.exp(-(calm ? 6 : 2.2) * dt);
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
        if (b.ask) b.ask.remove();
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
      if (b.ask) {
        const aw = b.ask.offsetWidth;
        const ay = b.y + b.r + 8;
        let ax = b.x - aw / 2;
        // 按钮多的时候往右让，不压在光泡上
        const off = Math.max(0, ay - lumi.y, lumi.y - ay - b.ask.offsetHeight);
        if (!docked && off < lumi.r) ax = Math.max(ax, lumi.x + Math.sqrt(lumi.r * lumi.r - off * off) + 14);
        b.ask.style.transform = `translate(${Math.max(12, Math.min(ax, W - aw - 12))}px,${ay}px)`;
        const asking = b.state === "live" && b.si === 0 && !chatOpen && !panelOn() && !arriving && Math.hypot(b.hx - b.x, b.hy - b.y) < 70;
        b.ask.style.opacity = asking ? String(b.alpha) : "0";
        b.ask.style.visibility = asking ? "visible" : "hidden";
        b.ask.style.pointerEvents = b.alpha > 0.6 && asking ? "auto" : "none";
      }
    }
    for (const f of flights) stepFlight(f, dt);
    for (let i = flights.length - 1; i >= 0; i--) if (flights[i].t >= 1.35) flights.splice(i, 1);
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
    if (arriving && (performance.now() > arriveBy || (buds === 0 && bubbles().every((b) => b.state === "live" && Math.hypot(b.hx - b.x, b.hy - b.y) < 70)))) arriving = false;
    lift();
    if (tipOn) quiet() ? hideTip(0) : placeTip();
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
  }
  // 手机上光泡换地方：在原处淡出，到新位置淡入，不从正文上飞过
  function hop(dt) {
    if (!mobile()) {
      pinned = docked;
      return false;
    }
    if (Math.hypot(lumi.hx - lumi.x, lumi.hy - lumi.y) <= 90) {
      pinned = docked;
      lumi.alpha = Math.min(1, lumi.alpha + dt * 4);
      return false;
    }
    lumi.alpha = Math.max(0, lumi.alpha - dt * 5);
    if (lumi.alpha === 0) {
      lumi.x = lumi.hx;
      lumi.y = lumi.hy;
    }
    return true;
  }
  // 手机上面板开着时，撤销提示停在面板正上方
  let lifted = "";
  function lift() {
    const panel = !mobile() ? null : panelOn() ? sheet : chatOpen ? chatBox : null;
    const next = panel ? `${H - panel.offsetTop + 8}px` : "";
    if (next === lifted) return;
    lifted = next;
    if (next) root.style.setProperty("--lumi-lift", next);
    else root.style.removeProperty("--lumi-lift");
  }
  /* 你点了以后：一道光从泡泡沿弧线飞到那条待办 */
  const flights = [];
  function flyTo(from, target) {
    if (RM) return Promise.resolve();
    return new Promise((resolve) => flights.push({ x: from.x, y: from.y, target, t: 0, to: null, resolve }));
  }
  function stepFlight(f, dt) {
    f.t += dt / 0.8;
    const r = f.target.getBoundingClientRect();
    if (r.width > 0) f.to = { x: r.right - 70, y: r.top + r.height / 2 };
    if (f.t < 1 || f.resolve === null) return;
    if (f.to) rings.push({ x: f.to.x, y: f.to.y, r: 6, sp: 150, al: 0.5, w: 1.4 });
    f.resolve();
    f.resolve = null;
  }
  function drawFlight(f) {
    if (!f.to) return;
    const mx = (f.x + f.to.x) / 2;
    const my = Math.min(f.y, f.to.y) - 40 - Math.abs(f.x - f.to.x) * 0.12;
    const ease = (k) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
    const fade = f.t > 1 ? Math.max(0, 1 - (f.t - 1) / 0.35) : 1;
    for (let i = 0; i < 26; i++) {
      const k = ease(Math.max(0, Math.min(1, f.t) - i * 0.016));
      const x = (1 - k) * (1 - k) * f.x + 2 * (1 - k) * k * mx + k * k * f.to.x;
      const y = (1 - k) * (1 - k) * f.y + 2 * (1 - k) * k * my + k * k * f.to.y;
      const s = 1 - i / 26;
      cx.globalAlpha = s * s * fade * 0.85;
      cx.fillStyle = i < 3 ? "#ffffff" : i < 12 ? "#ff8fc8" : "#8a74ff";
      cx.shadowColor = "#a46bff";
      cx.shadowBlur = i < 12 ? 16 : 0;
      cx.beginPath();
      cx.arc(x, y, 1 + 5.5 * s, 0, 6.283);
      cx.fill();
    }
    cx.shadowBlur = 0;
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
            cx.globalAlpha = lumi.alpha * ((1 - d / lim) * 0.55 * e);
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
        cx.globalAlpha = lumi.alpha * (Math.min(1, 0.45 + 0.5 * e));
        cx.beginPath();
        cx.arc(pts[i][0], pts[i][1], NP[i].s * (lumi.r > 50 ? 1.1 : 0.75), 0, 6.283);
        cx.fill();
      }
      cx.shadowBlur = 0;
      for (const p of pulses) {
        const a2 = pts[p.i];
        const b2 = pts[p.j];
        cx.globalAlpha = lumi.alpha * (Math.sin(p.t * 3.14));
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
          cx.globalAlpha = lumi.alpha * (0.32 * (1 - k / 7));
          cx.fillStyle = "#ffd0ea";
          cx.beginPath();
          cx.arc(lumi.x + Math.cos(a3) * rad, lumi.y + Math.sin(a3) * rad * 0.9, 2.2 * (1 - k / 9), 0, 6.283);
          cx.fill();
        }
        cx.globalAlpha = lumi.alpha * 0.95;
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
    for (const f of flights) drawFlight(f);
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

  /* ---------- only what needs your decision becomes a bubble ---------- */
  const sheet = doc.createElement("div");
  sheet.className = "lumi-sheet";
  sheet.hidden = true;
  sheet.setAttribute("role", "region");
  sheet.setAttribute("aria-label", "Lumi 的建议");
  doc.body.append(sheet);
  const panelOn = () => !sheet.hidden && sheet.classList.contains("on");
  // 几个泡泡一起来：都到位了再露出按钮，不从按钮后面穿过
  let arriving = false;
  let arriveBy = 0;
  let buds = 0;
  function budLater(card, delay) {
    arriving = true;
    arriveBy = Math.max(arriveBy, performance.now() + delay + 5000);
    buds += 1;
    setTimeout(() => {
      buds -= 1;
      addBubble(card, true);
    }, delay);
  }
  // the first three become bubbles; any others stay as cards on the page
  const bubbles = () => B.filter((b) => b.kind === "decide" && !b.dead && b.state !== "pop");
  // 泡泡放不下时（服务端写明了一共几件，或者还多一张「怎么样了」），越靠前越急，泡泡只留给最急的几件
  const crowded = () => doc.querySelector(".suggest-count") !== null || (doc.querySelector('.suggestions [data-kind="done"]') !== null && doc.querySelectorAll(".suggestions .suggestion").length > SLOTS.length);
  function readCards() {
    const crowd = crowded();
    return Array.from(doc.querySelectorAll(".suggestions .suggestion[data-moved]")).map((art, i) => ({
      rank: crowd ? i : 0,
      id: art.dataset.id || "", title: art.dataset.title || "", moved: art.dataset.moved || "", note: art.dataset.note || "", todo: art.dataset.todo || "", art,
    }));
  }
  function freeSlot() {
    const used = new Set(bubbles().map((b) => b.si));
    for (let i = 0; i < SLOTS.length; i++) if (!used.has(i)) return i;
    return null;
  }
  function addBubble(card, bud) {
    const si = freeSlot();
    if (!card.art.isConnected || bubbles().some((b) => b.card.id === card.id)) return;
    if (si === null) {
      card.art.classList.remove("in-bubble");
      return;
    }
    card.art.classList.add("in-bubble");
    const b = mk({ kind: "decide", card, si, film: 1, glow: 0.85, state: bud ? "bud" : "live", bt: 0, r: bud ? 0 : 26 });
    homes();
    b.lw = mobile() ? 57 : 74;
    b.tr = bubbleSize(b);
    if (!bud) {
      b.x = b.hx;
      b.y = b.hy;
    }
    b.dir = Math.atan2(b.hy - lumi.y, b.hx - lumi.x);
    const lab = doc.createElement("button");
    lab.type = "button";
    lab.className = "lumi-bl decide";
    const what = doc.createElement("i");
    const moved = doc.createElement("b");
    lab.append(what, moved, doc.createElement("span"));
    lab.style.width = lab.style.height = 2 * b.lw + "px";
    lab.addEventListener("pointerenter", () => {
      b.hover = true;
    });
    lab.addEventListener("pointerleave", () => {
      b.hover = false;
    });
    lab.addEventListener("click", () => pickBubble(b));
    layer.insertBefore(lab, tip);
    b.lab = lab;
    b.ask = doc.createElement("div");
    b.ask.className = "lumi-ask";
    layer.insertBefore(b.ask, tip);
    dress(b, card);
  }
  // 标题只在空格处换行；一段太长放不下，先把字缩小一点，还不行才拆开
  function fitTitle(node) {
    node.classList.remove("cut");
    node.style.fontSize = "";
    for (let px = parseFloat(getComputedStyle(node).fontSize) - 0.5; node.scrollWidth > node.clientWidth && px >= 9.5; px -= 0.5) node.style.fontSize = px + "px";
    if (node.scrollWidth > node.clientWidth) node.classList.add("cut");
  }
  // 泡泡上的字和按钮，都从卡片里来
  function dress(b, card) {
    b.card = card;
    card.art.classList.add("in-bubble");
    b.lab.querySelector("i").textContent = card.title;
    // 日期是一整块，窄的时候换行也不从中间断开
    b.lab.querySelector("b").replaceChildren(...card.moved.split(/(\d+月\d+日(?: 周.)?)/).filter(Boolean).map((part) => {
      if (!/^\d+月/.test(part)) return part;
      const day = doc.createElement("em");
      day.textContent = part;
      return day;
    }));
    b.lab.querySelector("span").textContent = card.note;
    b.lab.setAttribute("aria-label", `待确认：${card.title}，${card.moved}${card.note ? "，" + card.note : ""}`);
    fitTitle(b.lab.querySelector("i"));
    b.ask.replaceChildren();
    for (const node of card.art.querySelectorAll(":scope > form, :scope > a")) {
      if (node.querySelector('input:not([type="hidden"])')) {
        const say = doc.createElement("button");
        say.type = "button";
        say.className = "main";
        say.textContent = "说一句";
        say.addEventListener("click", () => openSheet(card));
        b.ask.append(say);
        continue;
      }
      if (node instanceof HTMLAnchorElement) {
        const link = node.cloneNode(true);
        link.className = node.classList.contains("btn-primary") ? "main" : "";
        b.ask.append(link);
        continue;
      }
      const real = node.querySelector("button");
      const twin = doc.createElement("button");
      twin.type = "button";
      twin.textContent = real.textContent;
      if (real.classList.contains("btn-primary")) twin.className = "main";
      twin.addEventListener("click", () => node.requestSubmit(real));
      b.ask.append(twin);
    }
    const skip = card.art.querySelector("[data-skip]");
    if (skip) {
      const twin = doc.createElement("button");
      twin.type = "button";
      twin.textContent = skip.textContent;
      twin.addEventListener("click", () => skip.click());
      b.ask.append(twin);
    }
  }
  // 点别的泡泡，它换到最前面；点最前面这个，看完整的说明
  function pickBubble(b) {
    if (b.state !== "live") return;
    if (W <= 864 || b.si === 0) {
      openSheet(b.card);
      return;
    }
    bringFront(b);
  }
  function bringFront(b) {
    const front = bubbles().find((item) => item.si === 0);
    if (front) front.si = b.si;
    b.si = 0;
  }
  function popBubble(b) {
    if (b.state === "pop") return;
    b.hpx = 0;
    b.hpy = -0.7;
    b.state = "pop";
    b.pt = 0;
    b.hole = 0.01;
    const next = bubbles().sort((left, right) => left.card.rank - right.card.rank || left.si - right.si)[0];
    if (b.si === 0 && next && !mobile()) setTimeout(() => {
      if (!bubbles().some((item) => item.si === 0)) next.si = 0;
    }, 500);
  }
  let sheetHome = null;
  function openSheet(card) {
    if (!sheet.hidden) putBack();
    const { art } = card;
    sheetHome = doc.createComment("card");
    art.before(sheetHome);
    art.classList.remove("in-bubble");
    sheet.replaceChildren();
    const close = doc.createElement("button");
    close.type = "button";
    close.textContent = "✕";
    close.setAttribute("aria-label", "关闭");
    close.addEventListener("click", closeSheet);
    sheet.append(close, art);
    sheet.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => sheet.classList.add("on")));
    const first = art.querySelector('input:not([type="hidden"]), button, a');
    if (first instanceof HTMLElement) first.focus({ preventScroll: true });
    // 手机上：选项在下面，要改的那一条同时露在上面
    const row = mobile() ? rowOf(card.todo) : null;
    if (row === null) return;
    const r = row.getBoundingClientRect();
    const low = H - sheet.offsetHeight - 24;
    if (r.top < 90 || r.bottom > low) scrollBy({ top: (r.top + r.bottom) / 2 - (90 + low) / 2, behavior: RM ? "auto" : "smooth" });
  }
  function putBack() {
    if (pick !== null && pick.sheet) closePick(false);
    const art = sheet.querySelector(".suggestion");
    if (art && sheetHome && sheetHome.isConnected) sheetHome.replaceWith(art);
    if (art && bubbles().some((b) => b.card.art === art)) art.classList.add("in-bubble");
    sheetHome = null;
    sheet.hidden = true;
  }
  function closeSheet() {
    if (sheet.hidden) return;
    sheet.classList.remove("on");
    setTimeout(() => {
      if (!sheet.classList.contains("on")) putBack();
    }, RM ? 0 : 380);
  }
  function placeCards(withBud) {
    const seen = new Set(store.get("seen", []));
    const cards = readCards().slice(0, SLOTS.length);
    let delay = withBud ? 900 : 300;
    for (const card of cards) {
      card.art.classList.add("in-bubble");
      if (!seen.has(card.id) || withBud) {
        budLater(card, delay);
        delay += 800;
      } else addBubble(card, false);
    }
    store.set("seen", cards.map((c) => c.id).concat(Array.from(seen)).slice(0, 200));
    setTimeout(() => emit("ready"), delay + 900);
  }

  /* ---------- one tap: change it on the spot, no page load ---------- */
  const IN_PLACE = /^\/(suggestions\/[a-z0-9_]+\/(replay|keep|view)|todos\/[a-z0-9_]+\/(done|undo-done|date)|undo\/[a-z0-9_]+|chat)$/;
  let acting = false;
  const plain = (html) => html.replace(/(name="nonce" value=")[^"]*/g, "$1").replace(/ in-bubble/g, "");
  const keyOf = (node) => (node.tagName === "H1" ? "h1" : node.className.split(" ")[0] || node.tagName);
  const rowOf = (id) => (id ? doc.getElementById("todo-" + id) : null);

  /** 用新页面换掉看板上变了的部分；没变的不动，泡泡跟着增减 */
  function syncBoard(html, lit, own = true) {
    const next = new DOMParser().parseFromString(html, "text/html");
    const main = next.querySelector("main");
    const cols = doc.querySelector(".board-cols");
    if (!main || !cols || next.body.dataset.page !== "board") return false;
    if (!sheet.hidden) putBack();
    const old = new Map(Array.from(cols.querySelectorAll(":scope > div > :not(.lumi-field)")).map((node) => [keyOf(node), node]));
    const asking = doc.querySelector('.suggestion[data-kind="done"]:not([data-gone])');
    const was = lit ? rowOf(lit) : null;
    const wasLabel = was ? was.querySelector('[class^="label-"]') : null;
    const sides = [[cols.querySelector(".col-l"), []], [cols.querySelector(".col-r"), field ? [field] : []]];
    for (const fresh of boardBlocks(main)) {
      const key = keyOf(fresh);
      // 你还没回答的「怎么样了」，不因为别的事刷新就不见
      if (key === "suggestions" && asking && !fresh.querySelector('[data-kind="done"]')) (fresh.querySelectorAll(".suggestion")[SLOTS.length - 1] || fresh.querySelector("h2")).after(asking);
      const have = old.get(key);
      for (const d of fresh.querySelectorAll("details")) if (have && have.querySelector("details[open]:not(.menu)") && !d.matches(".menu")) d.open = true;
      const keep = have && plain(have.outerHTML) === plain(fresh.outerHTML);
      sides[fresh.matches(".news") ? 1 : 0][1].push(keep ? have : doc.importNode(fresh, true));
    }
    // 只看在列表里的位置：整块上下移动时不滑
    const spot = (a) => a.parentElement.offsetTop - a.closest("ul").offsetTop;
    const spots = new Map(Array.from(doc.querySelectorAll(".news-list li > a")).map((a) => [a.textContent, spot(a)]));
    for (const [side, nodes] of sides) if (nodes.some((node, i) => side.children[i] !== node) || side.children.length !== nodes.length) side.replaceChildren(...nodes);
    if (asking && !asking.isConnected) {
      const home = doc.querySelector(".suggestions");
      if (home) home.append(asking);
    }
    // 早报换了顺序：各自滑到新位置
    for (const a of RM ? [] : doc.querySelectorAll(".news-list li > a")) {
      const by = (spots.get(a.textContent) ?? NaN) - spot(a);
      if (Math.abs(by) > 2) a.parentElement.animate([{ transform: `translateY(${by}px)` }, { transform: "none" }], { duration: 700, easing: "cubic-bezier(.3,.8,.2,1)" });
    }
    const row = rowOf(lit);
    if (row && was) {
      const label = row.querySelector('[class^="label-"]');
      row.classList.add("lit");
      if (label && wasLabel && label.textContent !== wasLabel.textContent) {
        const gone = doc.createElement("s");
        gone.textContent = wasLabel.textContent;
        label.before(gone);
        setTimeout(() => gone.remove(), 3200);
      }
      setTimeout(() => row.classList.remove("lit"), 3200);
    }
    // 不是你点出来的刷新，不收走还看得见的「撤销」
    const said = next.querySelector("body > .toast");
    if (own || said) for (const node of doc.querySelectorAll("body > .toast")) node.remove();
    if (said) doc.body.append(doc.importNode(said, true));
    syncBubbles();
    emit("synced");
    return true;
  }
  function syncBubbles() {
    if (phase !== "app") return;
    const cards = readCards();
    const all = new Map(cards.map((card) => [card.id, card]));
    const byId = new Map((crowded() ? cards.slice(0, SLOTS.length) : cards).map((card) => [card.id, card]));
    const late = [];
    for (const b of bubbles()) {
      const card = all.get(b.card.id);
      if (!card) popBubble(b);
      else if (byId.delete(card.id)) dress(b, card);
      else late.push(b);
    }
    // 来了更急的：泡泡换成它，原来那件回到列表里
    for (const b of late) {
      const [card] = byId.values();
      if (!card) break;
      byId.delete(card.id);
      all.get(b.card.id).art.classList.remove("in-bubble");
      dress(b, card);
      if (!mobile() && bubbles().every((item) => item === b || item.card.rank > card.rank)) bringFront(b);
    }
    let delay = 500;
    for (const card of byId.values()) {
      if (bubbles().length + (delay - 500) / 800 >= SLOTS.length) break;
      card.art.classList.add("in-bubble");
      budLater(card, delay);
      delay += 800;
    }
    store.set("seen", cards.map((c) => c.id).concat(store.get("seen", [])).slice(0, 200));
  }
  async function inView(node) {
    const r = node.getBoundingClientRect();
    if (r.top > 90 && r.bottom < H - 120) return;
    node.scrollIntoView({ block: "center", behavior: RM ? "auto" : "smooth" });
    let last = NaN;
    for (let i = 0; i < 24; i++) {
      await wait(50);
      const y = node.getBoundingClientRect().top;
      if (y === last) return;
      last = y;
    }
  }
  async function act(form, card) {
    acting = true;
    const url = form.getAttribute("action") || "";
    const bubble = card ? bubbles().find((b) => b.card.art === card) : null;
    const body = new URLSearchParams(new FormData(form));
    if (/\/done$/.test(url)) play("check");
    const got = await steady(() => fetch(url, { method: "POST", body }));
    if (got === null) {
      // 一直连不上：看板和泡泡都留在原样，请你再点一次；编号相同，不会做两遍
      acting = false;
      sayLost("没连上，这一步没做成，请再点一次", true);
      return;
    }
    const { html } = got;
    const at = new URL(got.res.url).pathname + new URL(got.res.url).search;
    if (!got.res.ok) {
      // 没办成就按普通网页的方式再交一次；编号相同，不会做两遍
      acting = false;
      form.dataset.lumiGo = "1";
      form.requestSubmit();
      return;
    }
    if (!at.startsWith("/chat") && !/^\/(\?|$)/.test(at)) {
      location.href = at;
      return;
    }
    const picker = form.closest(".lumi-pick");
    const pressed = picker ? picker.querySelector(".pick-f button").getBoundingClientRect() : sheet.hidden ? null : form.getBoundingClientRect();
    const inSheet = !sheet.hidden;
    if (picker && !(pick !== null && pick.sheet)) closePick(false);
    const lit = card ? card.dataset.todo || "" : (/^\/todos\/([a-z0-9_]+)\//.exec(url) || [])[1] || "";
    closeSheet();
    const row = at.startsWith("/chat") ? null : rowOf(lit);
    if (bubble || picker) {
      // 电脑上光从泡泡出发；在面板里点的，或者没有泡泡，就从按钮出发
      const from = pressed && (inSheet || !bubble) ? { x: pressed.left + pressed.width / 2, y: pressed.top + pressed.height / 2 } : { x: bubble.x, y: bubble.y };
      if (bubble) popBubble(bubble);
      if (row) {
        await inView(row);
        await flyTo(from, row);
      }
    }
    if (at.startsWith("/chat")) {
      if (card) {
        card.dataset.gone = "1";
        card.remove();
      }
      loadChat(at);
      openChat();
    } else if (!syncBoard(html, lit)) location.href = at;
    else if (picker && rowOf(lit)) rowOf(lit).querySelector(":scope > a").focus({ preventScroll: true });
    acting = false;
    emit("acted", { url });
  }
  if (onBoard) {
    actInPlace = (form) => {
      const url = form.getAttribute("action") || "";
      const card = form.dataset.card ? readCards().find((item) => item.id === form.dataset.card)?.art || null : form.closest(".suggestion[data-moved]");
      if (!IN_PLACE.test(url) && card === null && form.dataset.live === undefined) return false;
      if (!acting) act(form, card);
      return true;
    };
    doc.addEventListener("click", (event) => {
      const link = event.target instanceof Element ? event.target.closest("a[data-skip]") : null;
      if (link === null) return;
      event.preventDefault();
      const art = link.closest(".suggestion");
      closeSheet();
      const b = bubbles().find((item) => item.card.art === art);
      if (b) popBubble(b);
      art.dataset.gone = "1";
      setTimeout(() => art.remove(), 400);
      emit("skipped");
    });
    // 别的脚本可以请看板重新取一次内容，或者再放一遍开屏
    doc.addEventListener("lumi:refresh", async (event) => {
      const { html, lit = "" } = event.detail || {};
      try {
        if (html) syncBoard(html, lit);
        else {
          const res = await fetch("/");
          if (res.ok) syncBoard(await res.text(), lit);
        }
      } catch {
        /* 下次再说 */
      }
    });
    doc.addEventListener("lumi:intro", (event) => {
      const { html, ask = false } = event.detail || {};
      closeChat();
      closePick(false);
      frame.classList.remove("in");
      frame.removeAttribute("src");
      if (!sheet.hidden) putBack();
      if (phase !== "app") return;
      for (const b of B) if (b !== lumi) b.dead = true;
      if (!RM) startIntro();
      if (html) syncBoard(html, "");
      if (RM) {
        placeCards(true);
        emit("awake");
      } else if (!ask) enterIntro(S.on);
    });
    doc.addEventListener("lumi:close", closeChat);
    doc.addEventListener("lumi:warm", warmChat);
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
    if (onBoard) return ["Hi，我是 Lumi。", `我在盯 ${watchCount()} 件事，做好了会放在看板上。`, "点一下，跟我说话。"];
    const spans = bubbleLink ? Array.from(bubbleLink.querySelectorAll("span")).map((s) => (s.textContent || "").trim()) : [];
    return [spans[0] || "我是 Lumi。", spans[1] || "", ""];
  }
  // 有脚本替你演示时，光泡不自己冒话
  const quiet = () => doc.body.dataset.tip === "off";
  function showTip() {
    if (phase !== "app" || chatOpen || quiet()) return;
    clearTimeout(tipHide);
    lumi.hover = true;
    if (tipOn && tip.classList.contains("on")) return;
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
  for (const name of ["pointerenter", "pointerdown", "focus"]) hit.addEventListener(name, warmChat);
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
  // 内容没到之前先放这个
  const waiting = doc.createElement("div");
  waiting.className = "lumi-chat-wait";
  waiting.innerHTML = '<i></i><i></i><p role="status"></p><i></i>';
  const waitSays = waiting.querySelector("p");
  const frame = doc.createElement("iframe");
  frame.title = "和 Lumi 对话";
  // 对话页收拾好再露出来，不闪一下整页的样子
  let tries = 0;
  let frameTimer = 0;
  /** 没连上：隔一会儿自己再取，占位一直在 */
  function frameLost() {
    clearTimeout(frameTimer);
    waitSays.textContent = LOST;
    frameTimer = setTimeout(() => {
      watchFrame();
      frame.setAttribute("src", frameHref);
    }, Math.min(8000, 1000 * 2 ** tries));
    tries += 1;
  }
  function watchFrame() {
    clearTimeout(frameTimer);
    if (demo) return;
    // Safari 里断了不出声：过几秒还没到，就自己去问一次
    frameTimer = setTimeout(async () => {
      const my = frameTimer;
      const { res } = await getPage(frameHref);
      if (my !== frameTimer || frame.classList.contains("in")) return;
      if (down(res)) frameLost();
      else frameTimer = setTimeout(frameLost, 8000);
    }, navigator.onLine === false ? 0 : 4000);
  }
  frame.addEventListener("load", () => {
    let inner = null;
    try {
      inner = frame.contentDocument;
    } catch {
      /* 浏览器自己的出错页，看不到里面 */
    }
    if (!demo) {
      // 还没让它去取：是刚放进页面时那张白纸
      if (frame.getAttribute("src") === null) return;
      if (inner === null || inner.querySelector("main") === null) {
        frameLost();
        return;
      }
      clearTimeout(frameTimer);
      tries = 0;
      waitSays.textContent = "";
    }
    frame.classList.add("in");
    frame.contentWindow.addEventListener("pagehide", () => frame.classList.remove("in"));
    keepPanel();
  });
  chatBox.append(frame, waiting);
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
  /* 换页、返回、刷新以后，小窗还是原来的样子（翻到的地方和没发的字由里面那一页自己记） */
  function framePath() {
    try {
      const at = new URL(frame.contentDocument.URL);
      return at.pathname === "/chat" ? "/chat" + at.search : frameHref;
    } catch {
      return frameHref;
    }
  }
  function keepPanel() {
    tab.set("panel", chatOpen ? { focus: focusOn(), x: parseFloat(chatBox.style.left), y: parseFloat(chatBox.style.top), href: framePath() } : null);
  }
  function holdPanel(x, y) {
    chatBox.style.left = Math.max(12, Math.min(W - chatBox.offsetWidth - 12, x)) + "px";
    chatBox.style.top = Math.max(64, Math.min(Math.max(64, H - chatBox.offsetHeight - 12), y)) + "px";
  }
  function restorePanel() {
    const was = tab.get("panel");
    if (was === null || chatOpen) return;
    chatOpen = true;
    loadChat(typeof was.href === "string" && /^\/chat(\?|$)/.test(was.href) ? was.href : chatHref());
    chatBox.classList.remove("warm");
    if (was.focus === true) toggleFocus();
    if (Number.isFinite(was.x) && Number.isFinite(was.y) && !mobile()) holdPanel(was.x, was.y);
    keepPanel();
  }
  let opening = 0;
  let frameHref = "/chat";
  function loadChat(href) {
    if (!chatOpen) chatBox.classList.add("warm");
    chatBox.hidden = false;
    placeChat();
    frame.classList.remove("in");
    frameHref = href;
    watchFrame();
    frame.setAttribute("src", href);
  }
  function warmChat() {
    if (!frame.getAttribute("src")) loadChat(chatHref());
  }
  async function openChat() {
    if (chatOpen || opening) return;
    const my = (opening = performance.now());
    hideTip(0);
    warmChat();
    busy = 1;
    // 点了马上展开，内容没到先放占位。演示照旧先取好再展开，最多等 4 秒
    while (demo && opening === my && !frame.classList.contains("in") && performance.now() - my < 4000) await wait(40);
    if (opening !== my) return;
    opening = 0;
    busy = 0;
    chatOpen = true;
    chatBox.classList.remove("warm");
    chatBox.hidden = false;
    placeChat();
    keepPanel();
    kick(lumi, 0, 0.05);
    if (store.get("greeted", "") !== today()) {
      store.set("greeted", today());
      sayHello();
    }
  }
  function closeChat() {
    if (opening) busy = 0;
    opening = 0;
    if (!chatOpen) return;
    chatOpen = false;
    chatBox.hidden = true;
    chatBox.classList.remove("focus");
    veil.classList.remove("on");
    doc.body.classList.remove("lumi-focus");
    chatBox.querySelector('[data-a="focus"]').textContent = "专注";
    hush();
    keepPanel();
    emit("chat-closed");
  }
  function toggleFocus() {
    const on = chatBox.classList.toggle("focus");
    veil.classList.toggle("on", on);
    doc.body.classList.toggle("lumi-focus", on);
    chatBox.querySelector('[data-a="focus"]').textContent = on ? "还原" : "专注";
    if (!on) placeChat();
    keepPanel();
  }
  chatBox.addEventListener("click", (event) => {
    const btn = event.target instanceof Element ? event.target.closest("[data-a]") : null;
    if (!btn) return;
    const a = btn.getAttribute("data-a");
    if (a === "close") closeChat();
    else if (a === "focus") toggleFocus();
    else if (a === "full") location.href = demo ? chatHref() : framePath();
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
  // 小窗里按键、点按钮，外面收不到，由它说一声
  addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow || !event.data) return;
    if (event.data.lumi === "changed") emit("chat-changed");
    if (event.data.lumi !== "close" || !chatOpen) return;
    closeChat();
    frame.blur();
    window.focus();
  });
  /* ---------- 小窗里定下的事，看板当场跟着变；说完话回到看板就是新的。演示站有自己的节奏，不在这里换 ---------- */
  if (onBoard && doc.querySelector(".lumi-demo-bar") === null) {
    let until = 0;
    let later = 0;
    let live = liveSeconds(doc) > 0; // 有正在查的，查完为止
    let missed = false; // 上次没连上：连上为止
    let looks = 0;
    let seen = location.search === "" ? seenOf(doc) : ""; // 只对「/」这一页有用
    // 第一次查资料要一两分钟：关上对话后的 3 分钟里，每 10 秒看一次有没有结果
    const look = async () => {
      clearTimeout(later);
      const my = ++looks; // 又看了一次，上一次取回来的就不用了
      let wait = 10;
      const still = () => my === looks && !doc.hidden && !acting && sheet.hidden && pick === null && phase === "app";
      if (still()) {
        const { res, html } = await getPage("/", seen);
        if (my !== looks) return;
        missed = down(res);
        if (missed) {
          if (still()) sayLost(LOST);
          wait = 4;
        } else {
          if (lostNote !== null && !acting) sayLost("");
          if (seen !== "") wait = waitFor(res, wait);
          if (res.ok && html !== "" && still()) {
            const bar = new DOMParser().parseFromString(html, "text/html").querySelector("body > .lumi-cloud-bar");
            if (bar) doc.querySelector("body > .lumi-cloud-bar").replaceWith(doc.importNode(bar, true));
            live = html.includes('<meta name="lumi-refresh"');
            seen = (/<meta name="lumi-seen" content="([^"]*)"/.exec(html) || ["", ""])[1];
            syncBoard(html, "", false);
          }
        }
      }
      if (my === looks && !doc.hidden && (live || missed || performance.now() < until)) later = setTimeout(look, wait * 1000);
    };
    if (live) later = setTimeout(look, 10000);
    doc.addEventListener("lumi:chat-changed", look);
    doc.addEventListener("lumi:chat-closed", () => {
      until = performance.now() + 180000;
      look();
    });
    doc.addEventListener("visibilitychange", () => {
      if (!doc.hidden && (!readingBriefing || live || missed || performance.now() < until)) look();
    });
    doc.addEventListener("click", (event) => {
      if (doc.querySelector("body > .lumi-cloud-bar") === null) return;
      if (!(event.target instanceof Element) || event.target.closest("a[data-talk]") === null) return;
      event.preventDefault();
      openChat();
    });
  }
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
    keepPanel();
  });
  addEventListener("resize", () => {
    if (chatOpen && !demo && !mobile() && !focusOn()) holdPanel(chatBox.offsetLeft, chatBox.offsetTop);
  });
  // 按返回回到浏览器留着的旧页面：照你在别的页面里最后的样子来
  addEventListener("pageshow", (event) => {
    if (!event.persisted || demo) return;
    const was = tab.get("panel");
    if (chatOpen) {
      closeChat();
      tab.set("panel", was);
    }
    if (was === null) frame.removeAttribute("src");
    else restorePanel();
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
    intro.classList.add("go");
    emit("begin");
    phase = "beat";
    // 声音没到就等一下，最多 1.5 秒，不让心跳空跳
    if (withSound) Promise.race([loadSounds(), new Promise((done) => setTimeout(done, 1500))]).then(startBeats);
    else startBeats();
  }
  function startBeats() {
    if (phase !== "beat") return;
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
    emit("awake");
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
    emit("awake");
    placeCards(false);
  }
  function startIntro() {
    fetchSounds();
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
  else if (onBoard) {
    placeCards(false);
    emit("awake");
  }
  // 开屏还在放就等它放完
  if (phase === "app") restorePanel();
  else doc.addEventListener("lumi:awake", restorePanel, { once: true });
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
