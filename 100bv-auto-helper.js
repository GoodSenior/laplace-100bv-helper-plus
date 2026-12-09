/*!
 * 100B VTubers 助手
 * Copyright (c) 2026 GoodSenior — GNU Lesser General Public License v3.0
 * 许可全文：LICENSE（LGPLv3）、COPYING（GPLv3）；来源与改动说明：NOTICE
 * 本项目基于 laplace-100bv-helper（MIT, Copyright (c) 2026）修改；
 * 上游原始部分仍受 MIT 约束，本项目的修改与新增部分以 LGPLv3 发布。
 * https://github.com/GoodSenior/laplace-100bv-helper-plus
 */
(() => {
  'use strict';

  const VERSION = '1.0.2-stable';
  const GLOBAL_KEY = '__100bvHelper';
  if (window[GLOBAL_KEY] && typeof window[GLOBAL_KEY].destroy === 'function') {
    window[GLOBAL_KEY].destroy();
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // --- Gift Code Generator & Decoder (V1 format) ---

  function xorStream(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) {
      out[i] = str.charCodeAt(i) ^ ((153 + 29 * i) & 0xff);
    }
    return out;
  }

  function fnv1aBase36(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 0x01000193);
    }
    return (h >>> 0).toString(36);
  }

  function bytesToBase64Url(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  }

  function base64UrlToBytes(b64url) {
    const padded = b64url.replaceAll('-', '+').replaceAll('_', '/') + '==='.slice((b64url.length + 3) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  function generateGiftCode(uid) {
    const raw = String(uid ?? '').trim();
    if (!/^\d+$/.test(raw)) {
      throw new Error('UID 必须为纯数字');
    }
    const big = BigInt(raw);
    if (big <= 0n) {
      throw new Error('UID 必须大于 0');
    }
    const payload = `b.${big.toString(36)}`;
    const encoded = bytesToBase64Url(xorStream(payload));
    const checksum = fnv1aBase36(payload);
    return `V1.${encoded}.${checksum}`;
  }

  function decodeGiftCode(giftCode) {
    const raw = String(giftCode ?? '').trim();
    const match = raw.match(/^V1\.([\w-]{2,70})\.([a-z0-9]{1,7})$/);
    if (!match) {
      return { valid: false, error: '格式不符合 V1 礼物码规范' };
    }
    const [, encoded, checksum] = match;
    try {
      const bytes = base64UrlToBytes(encoded);
      let payload = '';
      for (let i = 0; i < bytes.length; i++) {
        payload += String.fromCharCode(bytes[i] ^ ((153 + 29 * i) & 0xff));
      }
      if (fnv1aBase36(payload) !== checksum) {
        return { valid: false, error: '校验和不匹配', payload };
      }
      const parts = payload.split('.');
      if (parts[0] === 'b' && parts.length === 2) {
        let uid = 0n;
        for (const ch of parts[1]) {
          const digit = parseInt(ch, 36);
          if (Number.isNaN(digit)) return { valid: false, error: '无效的 36 进制 UID', payload };
          uid = uid * 36n + BigInt(digit);
        }
        return { valid: true, kind: 'real', uid: uid.toString(), payload, checksum };
      }
      if (parts[0] === 'f' && parts.length === 5) {
        return { valid: true, kind: 'fake', parts: parts.slice(1), payload, checksum };
      }
      return { valid: false, error: '未知的载荷类型', payload };
    } catch (err) {
      return { valid: false, error: err?.message || String(err) };
    }
  }

  async function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }

  const state = {
    running: false,
    mode: 'idle', // 'idle' | 'auto' | 'packs' | 'chests' | 'market'
    stopRequested: false,
    stats: {
      marketClaimed: 0,
      chestsOpened: 0,
      packsOpened: 0,
      cardsAdvanced: 0,
      // fixed9：市场里的黄金包、宝箱开出的黄金包、以及结果卡里的高罕命中数
      marketGold: 0,
      chestGold: 0,
      highRarity: 0,
    },
    // 统计属于哪一天（Y-M-D）；跨天自动清零（fixed7）
    statsDay: '',
    lastStatus: '就绪',
    notices: [],
    // fixed9：本地提醒日志（上限 5000 条，可导出 .txt），与提醒窗的 20 条分开存
    noticeLog: [],
    // fixed9：「全部最小化」是否处于收起状态（不落盘）
    allMin: false,
    minimized: false,
    miniUnread: false,
    ownership: null,
    ownExpanded: false,
    missClick: null,
    // 上层“重要消息”：礼物码、出错、存档等，避免被挂机状态每 0.5s 顶掉
    notice: { text: '', until: 0 },
  };

  // --- 统计持久化（fixed7）：同一天跨版本保留，跨天零点清零 ---

  const STATS_KEY = '100bvHelper.stats';
  const STATS_SAVE_MS = 1500;
  let statsSaveTimer = null;

  function statsDayKey() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function resetStatsCounters() {
    state.stats.marketClaimed = 0;
    state.stats.chestsOpened = 0;
    state.stats.packsOpened = 0;
    state.stats.cardsAdvanced = 0;
    state.stats.marketGold = 0;
    state.stats.chestGold = 0;
    state.stats.highRarity = 0;
  }

  function loadStats() {
    state.statsDay = statsDayKey();
    try {
      const raw = localStorage.getItem(STATS_KEY);
      if (!raw) return false;
      const o = JSON.parse(raw);
      if (!o || o.day !== state.statsDay) return false; // 不是同一天 → 保持 0
      state.stats.marketClaimed = Number(o.market) || 0;
      state.stats.chestsOpened = Number(o.chests) || 0;
      state.stats.packsOpened = Number(o.packs) || 0;
      state.stats.cardsAdvanced = Number(o.cards) || 0;
      state.stats.marketGold = Number(o.marketGold) || 0;
      state.stats.chestGold = Number(o.chestGold) || 0;
      state.stats.highRarity = Number(o.highRarity) || 0;
      return true;
    } catch (e) {
      return false;
    }
  }

  function writeStatsNow() {
    if (statsSaveTimer) {
      clearTimeout(statsSaveTimer);
      statsSaveTimer = null;
    }
    ensureStatsDay(); // 跨零点后第一次落盘要先归零，别把昨天的数字写成今天的
    try {
      localStorage.setItem(
        STATS_KEY,
        JSON.stringify({
          day: state.statsDay || statsDayKey(),
          market: state.stats.marketClaimed,
          chests: state.stats.chestsOpened,
          packs: state.stats.packsOpened,
          cards: state.stats.cardsAdvanced,
          marketGold: state.stats.marketGold,
          chestGold: state.stats.chestGold,
          highRarity: state.stats.highRarity,
        })
      );
    } catch (e) {
      /* ignore */
    }
  }

  function scheduleStatsSave() {
    if (statsSaveTimer) return;
    statsSaveTimer = setTimeout(() => {
      statsSaveTimer = null;
      writeStatsNow();
    }, STATS_SAVE_MS);
  }

  function ensureStatsDay() {
    const d = statsDayKey();
    if (state.statsDay === d) return;
    state.statsDay = d;
    resetStatsCounters();
  }

  function bumpStat(key, n = 1) {
    ensureStatsDay();
    state.stats[key] = (Number(state.stats[key]) || 0) + n;
    scheduleStatsSave();
  }

  // --- DOM Helpers (adapted to Tailwind + data-* UI, ZH & EN compatible) ---

  function getNavTabs() {
    const nav =
      document.querySelector('nav[data-vt-dock]') ||
      document.querySelector('nav[aria-label="游戏导航"], nav[aria-label="Game Navigation"]');
    if (!nav) return [];
    return Array.from(nav.querySelectorAll('button'));
  }

  function findTab(kind) {
    const tabs = getNavTabs();
    if (kind === 'home') {
      return tabs.find((b) => /^(主页|Home)\b/i.test((b.innerText || '').trim())) || tabs[0] || null;
    }
    if (kind === 'market') {
      return tabs.find((b) => /^(市场|Market)/i.test((b.innerText || '').trim())) || null;
    }
    if (kind === 'codex') {
      return tabs.find((b) => /^(图鉴|图鑑|Collection|Cards|Codex|Album)/i.test((b.innerText || '').trim())) || null;
    }
    return null;
  }

  function isTabActive(tab) {
    return !!tab && tab.getAttribute('aria-current') === 'page';
  }

  function getMarketBadgeCount() {
    const tab = findTab('market');
    if (!tab) return 0;
    const badge = tab.querySelector('small');
    if (!badge) return 0;
    const n = parseInt((badge.textContent || '').trim(), 10);
    return Number.isFinite(n) ? n : 0;
  }

  async function ensureTab(kind) {
    const tab = findTab(kind);
    if (!tab) {
      // 市场入口只在有可领卡包时出现，没有入口 = 现在没东西可领，不算错误
      if (kind === 'market') return false;
      throw new Error(`未找到导航标签: ${kind}`);
    }
    if (!isTabActive(tab)) {
      tab.click();
      for (let i = 0; i < 20; i++) {
        await sleep(50);
        if (isTabActive(findTab(kind))) break;
      }
      await sleep(120);
    }
    return true;
  }

  // --- 图鉴跳转（3.27.fixed4）：用图鉴自带的「搜索卡片…」定位，再点开那张卡 ---
  // 站点事实（实测 2026-12-08）：图鉴是 SPA，URL 不变；卡片网格按行虚拟滚动，
  // 但工具栏有搜索框，按名字或「B+UID」都能筛到只剩那一张；点开是 Radix 弹窗。

  const CODEX_CARD_SEL = 'main button';

  function codexCards() {
    return Array.from(document.querySelectorAll(CODEX_CARD_SEL)).filter((b) =>
      /^100B\s*VTubers/i.test((b.innerText || '').trim())
    );
  }

  function codexSearchInput() {
    return Array.from(document.querySelectorAll('main input')).find((i) => /搜索卡片|Search/i.test(i.placeholder || '')) || null;
  }

  // React 受控 input：直接赋值不触发 onChange，必须用原生 setter + input 事件
  function setNativeValue(el, value) {
    try {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, value);
    } catch (e) {
      el.value = value;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function codexCardFor(uid) {
    const want = 'B' + String(uid);
    const re = new RegExp('(^|[^0-9A-Za-z])' + want + '([^0-9]|$)');
    const cards = codexCards();
    return cards.find((b) => re.test((b.innerText || '').replace(/\s+/g, ' '))) || null;
  }

  function codexPressable(text) {
    const t = String(text);
    return Array.from(document.querySelectorAll('main button')).find((b) => (b.innerText || '').trim() === t) || null;
  }

  // 把「全部」这类单选项恢复到不挡路的状态（只动 main 里的 radio，不碰下拉菜单）
  function codexResetFilters() {
    for (const b of Array.from(document.querySelectorAll('main button[role="radio"]'))) {
      if ((b.innerText || '').trim() !== '全部') continue;
      const on = b.getAttribute('aria-checked') === 'true' || b.getAttribute('data-state') === 'checked';
      if (!on) {
        b.click();
        return true;
      }
    }
    return false;
  }

  // fixed7：图鉴「全部团体」筛选还原——挨个试候选下拉，哪个菜单里有「全部团体」就点它
  // （不靠猜哪个按钮是团体筛选，避免点错；只在搜索失败后调用，平时不点）
  async function codexResetGroupFilter() {
    const inp = codexSearchInput();
    if (!inp) return false;
    // 若还挡着公告/稀有度变动，第一次点会落在遮罩上，先把它们清掉
    dismissInfoDialogs(true);
    await sleep(150);
    const ir = inp.getBoundingClientRect();
    const cands = Array.from(document.querySelectorAll('main button[aria-haspopup="menu"]')).filter((b) => {
      const t = (b.innerText || '').trim();
      const r = b.getBoundingClientRect();
      return !/VTubers/i.test(t) && r.width > 0 && Math.abs(r.top - ir.top) < 220;
    });
    const findItem = () => {
      const nodes = Array.from(
        document.querySelectorAll('[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"],[data-radix-collection-item]')
      );
      return nodes.find((n) => /^全部团体$/.test((n.innerText || '').trim()));
    };
    for (const cand of cands) {
      if ((cand.innerText || '').trim() === '全部团体') return false; // 已经是全部
      let item = null;
      for (let attempt = 0; attempt < 3 && !item; attempt++) {
        // 每轮先清遮挡（稀有度变动 / 公告会盖住工具栏，第一下只会点到遮罩）
        dismissInfoDialogs(true);
        await sleep(150);
        cand.click();
        item = await waitUntil(findItem, 450, 60);
      }
      if (item) {
        item.click();
        await sleep(250);
        return true;
      }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      await sleep(120);
    }
    return false;
  }

  function codexToggleFictional() {
    const b = codexPressable('隐藏虚构主播');
    if (!b) return false;
    b.click();
    return true;
  }

  async function waitUntil(fn, ms, step = 60) {
    const end = Date.now() + ms;
    for (;;) {
      let v = null;
      try {
        v = fn();
      } catch (e) {
        v = null;
      }
      if (v) return v;
      if (Date.now() >= end) return null;
      await sleep(step);
    }
  }

  async function openCardInCodex(uid, name) {
    const tab = findTab('codex');
    if (!tab) throw new Error('没找到「图鉴」标签');
    // 先把挡路的公告 / 稀有度变动弹窗清掉（fixed7），否则点不到页面
    dismissInfoDialogs(true);
    await sleep(120);
    if (tab.getAttribute('aria-current') !== 'page') {
      tab.click();
      await waitUntil(() => {
        const t = findTab('codex');
        return !!t && t.getAttribute('aria-current') === 'page';
      }, 1500);
      await sleep(250);
    }
    const inp0 = await waitUntil(codexSearchInput, 1500);
    if (!inp0) throw new Error('图鉴里没找到搜索框');
    // 过滤器最多重试两次（两个「全部」）
    for (let i = 0; i < 2; i++) {
      if (!codexResetFilters()) break;
      await sleep(200);
    }
    const prev = inp0.value || '';
    const restore = () => {
      try {
        const cur = codexSearchInput();
        if (cur) setNativeValue(cur, prev);
      } catch (e) {
        /* ignore */
      }
    };
    // 每次写搜索框都重新取一次节点：切页签后 React 可能把输入框整个换掉
    const typeSearch = async (text) => {
      for (let i = 0; i < 3; i++) {
        const inp = codexSearchInput();
        if (!inp) return;
        setNativeValue(inp, text);
        await sleep(120);
        const cur = codexSearchInput();
        if (cur && cur.value === text) return;
      }
    };
    await typeSearch('B' + String(uid));
    let card = await waitUntil(() => codexCardFor(uid), 700, 80);
    if (!card && name) {
      await typeSearch(String(name));
      card = await waitUntil(() => codexCardFor(uid), 700, 80);
    }
    // 团体筛选：只在搜不到时才尝试还原（还原要点几下，平时不点）
    if (!card) {
      const resetGroup = await codexResetGroupFilter();
      if (resetGroup) {
        await typeSearch('B' + String(uid));
        card = await waitUntil(() => codexCardFor(uid), 800, 80);
        if (!card && name) {
          await typeSearch(String(name));
          card = await waitUntil(() => codexCardFor(uid), 800, 80);
        }
      }
    }
    let retoggled = false;
    if (!card && codexToggleFictional()) {
      retoggled = true;
      await sleep(300);
      card = codexCardFor(uid);
    }
    if (!card) {
      if (retoggled) codexToggleFictional();
      restore();
      throw new Error('图鉴里没找到这张卡（可能未收录或筛选器挡住了）');
    }
    try {
      card.scrollIntoView({ block: 'center' });
    } catch (e) {
      /* ignore */
    }
    await sleep(80);
    card.click();
    // 只认「标题就是这张卡」的弹窗：站点可能先弹个「稀有度变动」之类的公告，
    // 那个不算成功，先按 Esc 关掉继续等（F6-1 顺带修掉的误判）
    const matchDlg = () => {
      const want = String(name || '').trim();
      const wantUid = 'B' + String(uid);
      for (const d of Array.from(document.querySelectorAll('[role="dialog"]'))) {
        const title = ((d.querySelector('h2') || {}).textContent || '').trim();
        const body = d.textContent || '';
        if (want && title.includes(want)) return d;
        if (!want && body.includes(wantUid)) return d;
      }
      return null;
    };
    let dlg = await waitUntil(matchDlg, 1200, 80);
    if (!dlg) {
      // 有别的弹窗挡着：先按 F7-5 关掉公告类，再点一次卡
      const stray = document.querySelector('[role="dialog"]');
      if (stray) {
        dismissInfoDialogs(true);
        await sleep(300);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
        await sleep(250);
        card.click();
        dlg = await waitUntil(matchDlg, 1200, 80);
      }
    }
    restore();
    if (retoggled) setTimeout(() => codexToggleFictional(), 0);
    if (!dlg) throw new Error('点开卡片后没弹出这张卡的详情');
    return true;
  }

  function dismissLevelUpDialog() {
    // New level-up dialog is a Radix/Shadcn [role="dialog"] containing a 9-tier odds <table>
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
    for (const dlg of dialogs) {
      if (dlg.querySelector('table')) {
        const btn = dlg.querySelector('button:not(:disabled)');
        if (btn) {
          btn.click();
          return true;
        }
      }
    }
    return false;
  }

  // fixed7：自动关掉「稀有度变动」和开场公告这类只读弹窗（绝不点领取类按钮）
  const INFO_DIALOG_RE = /稀有度变动|稀有度变化|稀有度调整|公告|更新日志|开发日志|版本更新|更新内容|维护通知/;
  const SAFE_CLOSE_RE = /^(关闭|关闭并继续|知道了|我知道了|我明白了|知道了！|确定|好的|继续|Close|OK|Got it|Dismiss)$/i;
  const UNSAFE_BTN_RE = /领取|兑换|购买|充值|立即领|确认领|分享|复制/;
  let lastInfoDismissAt = 0;

  function dismissInfoDialogs(force) {
    const now = Date.now();
    if (!force && now - lastInfoDismissAt < 1500) return 0;
    let closed = 0;
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"],[aria-modal="true"],[data-slot*="dialog"]')).filter(
      (d) => !d.closest('.' + UI_CLASS)
    );
    for (const dlg of dialogs) {
      const text = (dlg.textContent || '').slice(0, 800);
      const allBtns = Array.from(dlg.querySelectorAll('button'));
      const btnTexts = allBtns.map((b) => (b.textContent || '').trim());
      // 判定为「只读信息弹窗」：文案命中关键词，或者它只有一个「我知道了」这类确认键
      const isInfo = INFO_DIALOG_RE.test(text) || btnTexts.some((t) => /^(我知道了|知道了|我明白了|明白了)$/.test(t));
      if (!isInfo) continue;
      const btns = allBtns.filter((b) => !UNSAFE_BTN_RE.test(b.textContent || ''));
      const safe = btns.find(
        (b) => SAFE_CLOSE_RE.test((b.textContent || '').trim()) || SAFE_CLOSE_RE.test((b.getAttribute('aria-label') || '').trim())
      );
      if (safe) {
        safe.click();
        closed++;
        lastInfoDismissAt = now;
        continue;
      }
      const x = dlg.querySelector('button[aria-label*="lose"],button[aria-label*="关闭"]');
      if (x) {
        x.click();
        closed++;
        lastInfoDismissAt = now;
        continue;
      }
      // 实在没有安全按钮就不动它，避免误点「所有开发日志」「领取」这类会跳转/发奖的键
    }

    // 站点的「开场公告」不是 role=dialog，而是固定层里一张卡片，唯一的确认键是「我知道了」。
    // 这里单独按按钮文案找，且必须在一个 fixed 的高层容器里，避免误点我们自己的窗口。
    const CONFIRM_RE = /^(我知道了|知道了|我明白了|明白了)$/;
    for (const btn of Array.from(document.querySelectorAll('button'))) {
      const t = (btn.textContent || '').trim();
      if (!CONFIRM_RE.test(t)) continue;
      if (btn.closest('.' + UI_CLASS)) continue;
      let host = btn.parentElement;
      let inFixed = false;
      for (let i = 0; i < 8 && host; i++, host = host.parentElement) {
        const st = getComputedStyle(host);
        if (st.position === 'fixed' && Number(st.zIndex) >= 20) {
          inFixed = true;
          break;
        }
      }
      if (!inFixed) continue;
      btn.click();
      closed++;
      lastInfoDismissAt = now;
    }
    return closed;
  }

  function getChestButton() {
    const btn = document.querySelector('button.group\\/chest');
    if (btn) return btn;
    const buttons = Array.from(document.querySelectorAll('main button, header button'));
    return (
      buttons.find((b) => /^(宝箱|Chests)\s*·?\s*\d+/.test((b.innerText || '').trim())) || null
    );
  }

  function isChestBusy(btn) {
    if (!btn) return false;
    return btn.getAttribute('data-busy') === 'true' || btn.getAttribute('aria-busy') === 'true';
  }

  function isChestReady(btn) {
    if (!btn) return false;
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true' || isChestBusy(btn)) {
      return false;
    }
    const readyAttr = btn.getAttribute('data-ready');
    if (readyAttr !== null) return readyAttr === 'true';
    const match = (btn.innerText || '').match(/\d+/);
    return match ? parseInt(match[0], 10) > 0 : false;
  }

  function getChestCount(btn) {
    if (!btn) return 0;
    const match = (btn.innerText || '').match(/\d+/);
    return match ? parseInt(match[0], 10) : 0;
  }

  function getOwnedPackButtons() {
    return Array.from(document.querySelectorAll('button[data-pack-key]'));
  }

  function getClosedPackButton() {
    return (
      document.querySelector('button.group\\/pouch') ||
      document.querySelector('button[aria-label^="打开"], button[aria-label^="Open "]')
    );
  }

  function getRevealStageContainer() {
    // Note: data-phase is omitted by React when phase === null (e.g., after pause/tab-switch/reload),
    // so always detect the reveal stage via div[data-tier] inside div[data-vt-shake].
    return (
      document.querySelector('div[data-vt-shake] > div[data-tier]') ||
      document.querySelector('div[data-vt-shake] div[data-tier]')
    );
  }

  function getAdvanceButton() {
    const stageEl = getRevealStageContainer();
    if (!stageEl) return null;
    // Action bar is the last child div of div[data-tier], with Advance as its last button
    const actionBar = stageEl.querySelector(':scope > div:last-child');
    if (!actionBar) return null;
    return actionBar.querySelector('button:last-child');
  }

  function isRevealStageActive() {
    return !!getRevealStageContainer();
  }

  function isPackTearing() {
    const stage = document.querySelector('div.group\\/pack-stage[data-opening="true"]');
    if (stage) return true;
    const pouch = getClosedPackButton();
    return !!(pouch && pouch.getAttribute('aria-busy') === 'true');
  }

  // --- Core Actions ---

  function setStatus(text) {
    state.lastStatus = text;
    renderUI();
  }

  // 上层重要消息：不会被挂机状态覆盖，到点自动消失
  function setStatusNotice(text, ms = 8000) {
    state.notice = { text: String(text || ''), until: Date.now() + ms };
    renderUI();
  }

  function clearExpiredNotice() {
    if (state.notice && state.notice.text && Date.now() > state.notice.until) {
      state.notice = { text: '', until: 0 };
      renderUI();
    }
  }

  // 实抓的 DOM：两张特殊卡都是 article[data-shelf][data-ready]，按钮文案固定为「领取」
  const SPECIAL_PACK_RE = /(基础包|基础卡包|黄金真实主播包|basic|gold real)/i;

  function isDisabledLike(el) {
    if (!el) return true;
    if (el.disabled) return true;
    if (el.getAttribute('aria-disabled') === 'true') return true;
    if (el.getAttribute('data-disabled') === 'true') return true;
    if (el.getAttribute('aria-busy') === 'true' || el.getAttribute('data-busy') === 'true') return true;
    const cls = typeof el.className === 'string' ? el.className : '';
    if (/(^|\s)(pointer-events-none|opacity-(40|50))(\s|$)/.test(cls)) return true;
    return false;
  }

  function getButtonLabel(el) {
    return [el.innerText, el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('data-label')]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // 市场卡片里按钮本身只写“领取”，关键词在卡片的标题上，所以要往上看几层
  function getCardContext(btn) {
    let el = btn.parentElement;
    for (let i = 0; i < 5 && el && el !== document.body; i++, el = el.parentElement) {
      const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (SPECIAL_PACK_RE.test(text) && text.length <= 160) return text;
      if (text.length > 300) break; // 已经到整页容器，别再把整页文字当卡片
    }
    return '';
  }

  function getSpecialPackButtons() {
    // 主路径：特殊卡带 data-ready（基础包 data-ready=true，黄金包未解锁时 false）
    const btns = [];
    for (const card of document.querySelectorAll('article[data-shelf][data-ready]')) {
      const b = card.querySelector('button');
      if (b) btns.push(b);
    }
    if (btns.length) return btns;

    // 兜底：改版后属性没了，就按卡片标题兜
    const root = document.querySelector('main') || document.body;
    for (const b of root.querySelectorAll('button, [role="button"]')) {
      if (b.closest('.laplace-100bv-helper-ui')) continue;
      if (b.hasAttribute('data-pack-key')) continue;
      const label = getButtonLabel(b);
      if (!label) continue;
      if (/^(领取|领取奖励|claim)$/i.test(label) && getCardContext(b)) btns.push(b);
    }
    return btns;
  }

  function dumpMarketButtons() {
    const main = document.querySelector('main');
    const root = main && main.querySelectorAll('button, [role="button"]').length ? main : document.body;
    const rows = Array.from(root.querySelectorAll('button, [role="button"]')).map((b) => ({
      text: getButtonLabel(b).slice(0, 60),
      disabled: isDisabledLike(b),
      ariaDisabled: b.getAttribute('aria-disabled') || '',
      tag: b.tagName.toLowerCase(),
      cls: (typeof b.className === 'string' ? b.className : '').slice(0, 70),
    }));
    if (console.table) console.table(rows);
    return rows;
  }

  // fixed9：市场黄金包单独计数。同一个卡片节点只算一次（避免货架/特殊包两条路径重复计）
  const countedGoldCards = new WeakSet();

  function bumpGoldShelfCard(btn, key) {
    const card = btn && btn.closest ? btn.closest('article[data-shelf]') : null;
    if (!card) return false;
    if ((card.getAttribute('data-shelf') || '') !== 'gold') return false;
    if (countedGoldCards.has(card)) return false;
    countedGoldCards.add(card);
    bumpStat(key);
    return true;
  }

  // 每轮都重新查 DOM：React 重渲染会让旧节点失效，原脚本缓存按钮数组是漏领的原因之一
  async function claimShelfOffers() {
    let claimed = 0;
    for (let i = 0; i < 20 && !state.stopRequested; i++) {
      const btn = Array.from(
        document.querySelectorAll('article[data-shelf][data-taken="false"] button')
      ).find((b) => !isDisabledLike(b));
      if (!btn) break;
      bumpGoldShelfCard(btn, 'marketGold');
      btn.click();
      claimed++;
      bumpStat('marketClaimed');
      setStatus(`已领取货架卡包 (${claimed})...`);
      await sleep(150);
    }
    return claimed;
  }

  async function claimSpecialPacks() {
    let claimed = 0;
    const tried = new Map();
    for (let i = 0; i < 12 && !state.stopRequested; i++) {
      const keyOf = (b) => `${getButtonLabel(b)}|${getCardContext(b).slice(0, 40)}`;
      const btn = getSpecialPackButtons().find(
        (b) => !isDisabledLike(b) && (tried.get(keyOf(b)) || 0) < 2
      );
      if (!btn) break;
      const label = getButtonLabel(btn) || '特殊卡包';
      tried.set(keyOf(btn), (tried.get(keyOf(btn)) || 0) + 1); // 同一张卡最多点 2 次，避免空转连点
      bumpGoldShelfCard(btn, 'marketGold');
      btn.click();
      claimed++;
      bumpStat('marketClaimed');
      setStatus(`已领取特殊卡包 (${claimed}): ${label.slice(0, 24)}`);
      await sleep(400);
    }
    return claimed;
  }

  async function claimMarketOnce() {
    setStatus('切换到市场，检查可领取卡包...');
    const onMarket = await ensureTab('market');
    if (!onMarket) {
      setStatus('市场入口未出现（当前无可领卡包），跳过本次领取');
      return 0;
    }
    await sleep(250);

    const shelfClaimed = await claimShelfOffers();
    const specialClaimed = state.stopRequested ? 0 : await claimSpecialPacks();
    const total = shelfClaimed + specialClaimed;

    // 领完必须回主页：包/箱按钮只在主页渲染，留在市场会被当成“没活可干”
    await ensureTab('home');

    if (total > 0) {
      setStatus(`市场领取完成：货架 ${shelfClaimed} · 特殊包 ${specialClaimed}`);
    } else {
      const found = getSpecialPackButtons().length;
      setStatus(
        found > 0
          ? '市场卡包冷却中，暂无可领取'
          : '未找到特殊卡包按钮，可运行 __100bvHelper.dumpMarketButtons() 排查'
      );
    }
    return total;
  }

  async function waitChestAnimationDone() {
    let ticks = 0;
    while (!state.stopRequested && ticks < 200) {
      const btn = getChestButton();
      if (!isChestBusy(btn)) return;
      ticks++;
      await sleep(100);
    }
  }

  async function openAllChests() {
    await ensureTab('home');
    dismissLevelUpDialog();
    dismissInfoDialogs();
    await sleep(150);

    let totalOpened = 0;
    let idleChecks = 0;

    // New chest button opens ALL available chests in a single click and runs a busy animation queue
    while (!state.stopRequested && idleChecks < 3) {
      dismissLevelUpDialog();
      const btn = getChestButton();
      if (isChestBusy(btn)) {
        setStatus('等待宝箱飞入动画完成...');
        await waitChestAnimationDone();
        idleChecks = 0;
        await sleep(120);
        continue;
      }

      if (isChestReady(btn)) {
        const count = Math.max(1, getChestCount(btn));
        btn.click();
        totalOpened += count;
        bumpStat('chestsOpened', count);
        idleChecks = 0;
        setStatus(`正在一键开启 ${count} 个宝箱...`);
        await sleep(120);
        await waitChestAnimationDone();
        await sleep(120);
      } else {
        idleChecks++;
        await sleep(120);
      }
    }

    dismissLevelUpDialog();
    setStatus(totalOpened > 0 ? `宝箱已全部开启 (本次 ${totalOpened} 个)` : '当前没有可开启的宝箱');
    return totalOpened;
  }

  async function finishCurrentReveal() {
    let stallCount = 0;
    let advanced = 0;
    while (!state.stopRequested && stallCount < 250) {
      if (dismissLevelUpDialog()) {
        await sleep(120);
        continue;
      }

      if (isPackTearing()) {
        stallCount = 0;
        await sleep(60);
        continue;
      }

      const stageEl = getRevealStageContainer();
      if (!stageEl) {
        return advanced;
      }

      const phase = stageEl.getAttribute('data-phase');
      const isAnimating = phase === 'turn' || phase === 'settle' || phase === 'exit';
      const advBtn = getAdvanceButton();
      if (!isAnimating && advBtn && !advBtn.disabled) {
        advBtn.click();
        advanced++;
        bumpStat('cardsAdvanced');
        stallCount = 0;
        await sleep(60);
      } else {
        stallCount++;
        await sleep(80);
      }
    }
    return advanced;
  }

  function getBulkButton() {
    return (
      Array.from(document.querySelectorAll('button')).find((b) => {
        if (b.closest('.laplace-100bv-helper-ui')) return false;
        return /(再开十包|开启剩余\s*\d+\s*包)/.test(getButtonLabel(b));
      }) || null
    );
  }

  // 返回剩余包数；文案里读不到「剩余 N 包」时返回 null（未知），
  // 0 表示明确的「没有卡包了」。不能用固定值兜底，否则会被误判成「点了没变化」。
  function getBulkRemaining(btn) {
    const label = getButtonLabel(btn);
    const m = label.match(/剩余\s*(\d+)\s*包/);
    if (m) return parseInt(m[1], 10);
    if (/没有卡包了/.test(label)) return 0;
    return null;
  }

  function getCollectButton() {
    return (
      Array.from(document.querySelectorAll('button')).find((b) => {
        if (b.closest('.laplace-100bv-helper-ui')) return false;
        const label = getButtonLabel(b).trim();
        return /^(收好卡片|收下全部|收下)$/.test(label) && !isDisabledLike(b);
      }) || null
    );
  }

  function getSkipButton() {
    return (
      Array.from(document.querySelectorAll('button')).find((b) => {
        if (b.closest('.laplace-100bv-helper-ui')) return false;
        return /^(跳过|Skip)$/.test(getButtonLabel(b).trim()) && !isDisabledLike(b);
      }) || null
    );
  }

  async function openAllPacks({ includeChests = false } = {}) {
    await ensureTab('home');
    let openedThisRun = 0;
    let advancedThisRun = 0;
    let lastBulkRemain = -1;
    let staleBulk = 0; // 同一剩余值连续出现的次数
    let bulkSinceCollect = 0; // 连续点了几次批量按钮都没收到卡（剩余未知时兜底）
    let pouchStall = 0; // 台上卡包按钮一直不可用时的空转计数

    while (!state.stopRequested) {
      if (document.hidden) {
        setStatus('标签页在后台，等待切回前台以继续开包...');
        await sleep(500);
        continue;
      }

      if (dismissLevelUpDialog()) {
        await sleep(150);
        continue;
      }

      dismissInfoDialogs(); // fixed7：开包过程中冒出公告 / 稀有度变动也一并关掉

      // 1) 十连结果页 / 单张翻牌页：先跳过逐张动画，再点“收好卡片”
      if (getCollectButton()) {
        const skip = getSkipButton();
        if (skip) {
          skip.click();
          await sleep(150);
        }
        // 等这一轮所有卡渲染完，再扫高稀有度
        await waitCardsStable();
        scanHighRarity();
        setStatus('收下本次开出的卡片...');
        const collect = getCollectButton();
        if (collect) {
          collect.click();
          bulkSinceCollect = 0;
          staleBulk = 0;
          await sleep(650);
          continue;
        }
      }

      // 2) 正在撕包，等结果
      if (isPackTearing()) {
        await sleep(200);
        continue;
      }

      // 3) 优先十连开：不足 10 包会自动开剩下全部，且不同卡包可一起开
      const bulk = getBulkButton();
      if (bulk && !isDisabledLike(bulk)) {
        const remain = getBulkRemaining(bulk); // null = 文案里读不到剩余，按未知处理
        const known = remain !== null;
        if (known && remain === lastBulkRemain) staleBulk++;
        else staleBulk = 0;
        if (known && staleBulk >= 2) break; // 连续两次读到的剩余都没变，判定卡住
        lastBulkRemain = known ? remain : -1;
        bulkSinceCollect++;
        if (!known && bulkSinceCollect > 6) break; // 剩余未知时：连续 6 轮都没收到卡就收手
        const n = known ? Math.min(10, Math.max(1, remain || 1)) : 1;
        setStatus(known ? `十连开包中（剩余 ${remain} 包）...` : '十连开包中（剩余未知）...');
        bulk.click();
        openedThisRun += n;
        bumpStat('packsOpened', n);
        await sleep(900);
        continue;
      }

      // 4) 没有批量入口时，退回原来的单包逻辑
      if (isRevealStageActive()) {
        setStatus('正在翻开/收下当前展示的卡牌...');
        const adv = await finishCurrentReveal();
        advancedThisRun += adv;
        if (adv > 0) {
          bulkSinceCollect = 0;
          staleBulk = 0;
        }
        await sleep(100);
        continue;
      }

      if (includeChests) {
        const chestBtn = getChestButton();
        if (isChestBusy(chestBtn) || isChestReady(chestBtn)) {
          await openAllChests();
          continue;
        }
      }

      let packetBtn = getClosedPackButton();

      if (!packetBtn) {
        const trayPacks = getOwnedPackButtons().filter((b) => !b.disabled);
        if (trayPacks.length === 0) {
          if (includeChests) {
            await sleep(350);
            dismissLevelUpDialog();
            const chestBtn = getChestButton();
            if (isChestBusy(chestBtn) || isChestReady(chestBtn)) {
              await openAllChests();
              continue;
            }
          }
          break;
        }
        trayPacks[0].click();
        await sleep(150);
        packetBtn = getClosedPackButton();
      }

      if (!packetBtn || packetBtn.disabled || packetBtn.getAttribute('aria-busy') === 'true') {
        // 台上卡包按钮不可用：不能无条件 continue，否则原地空转到用户手动停止
        pouchStall++;
        if (pouchStall >= 25) break;
        await sleep(100);
        continue;
      }
      pouchStall = 0;

      const label = packetBtn.getAttribute('aria-label') || '卡包';
      setStatus(`正在打开: ${label}...`);
      packetBtn.click();
      openedThisRun++;
      bumpStat('packsOpened');
      await sleep(400);
      scanHighRarity();
      advancedThisRun += await finishCurrentReveal();
      await sleep(80);
    }

    dismissLevelUpDialog();
    if (openedThisRun > 0) {
      setStatus(`所有卡包已开完 (本次 ${openedThisRun} 包)`);
    } else if (advancedThisRun > 0) {
      setStatus(`已收下当前展示卡牌 (推进 ${advancedThisRun} 张)`);
    } else {
      setStatus('当前没有可开启的卡包');
    }
    return openedThisRun;
  }

  // fixed9：开箱前卡包区必须是空的；开完箱隔 1.5s 再快照对比卡包区
  const CHEST_SETTLE_MS = 1500;
  const PACK_LOOP_MAX = 40;

  // 卡包区快照：key（basic:1 / goldReal:1 …）→ 数量
  function packKeyCounts() {
    const m = new Map();
    for (const b of getOwnedPackButtons()) {
      const key = b.getAttribute('data-pack-key') || '';
      if (!key) continue;
      m.set(key, (m.get(key) || 0) + 1);
    }
    return m;
  }

  // 前后快照对比：新增总数 / 其中 goldReal 开头的数量
  function diffPackKeys(before, after) {
    let total = 0;
    let gold = 0;
    const b = before || new Map();
    for (const [key, n] of after || new Map()) {
      const d = (Number(n) || 0) - (Number(b.get(key)) || 0);
      if (d <= 0) continue;
      total += d;
      if (String(key).startsWith('goldReal')) gold += d;
    }
    return { total, gold };
  }

  // 新顺序（fixed9）：① 先开光卡包 → ② 没包才开箱 → ③ 硬直 1.5s → ④ 快照对比 → ⑤ 回到 ①
  // 宝箱开出来的卡包会在下一圈被 ① 开掉，所以整段循环天然覆盖「箱生包、包再开」的链。
  async function openPacksThenChests() {
    let total = 0; // 本次直接开掉的卡包数
    let fromChests = 0; // 宝箱开出来的卡包总数
    let chestGold = 0; // 其中黄金包
    let stall = 0;

    for (let round = 0; round < PACK_LOOP_MAX && !state.stopRequested; round++) {
      // ① 卡包区有包（或台面上有 pouch）→ 先全部开掉，开箱前必须清空
      if (hasOpenablePacks()) {
        const opened = await openAllPacks({ includeChests: false });
        total += opened;
        if (state.stopRequested) break;
        if (opened === 0) {
          // 有包的迹象却一包没开：连两圈就收手，别原地空转到用户手动停止
          if (++stall >= 2) break;
          await sleep(300);
        } else {
          stall = 0;
        }
        continue; // ⑤ 回到 ①
      }

      // ② 有宝箱（且不在飞入动画里）→ 开箱
      const chest = getChestButton();
      if (!chest || isChestBusy(chest) || !isChestReady(chest)) break; // ⑥ 既没包也没箱 → 结束

      const before = packKeyCounts();
      await openAllChests();
      if (state.stopRequested) break;

      // ③ 硬直：等宝箱动画把新卡包落进卡包区
      await sleep(CHEST_SETTLE_MS);

      // ④ 快照对比卡包区：新增 goldReal → chestGold +1；新增总数 → 从宝箱获得卡包数
      const gain = diffPackKeys(before, packKeyCounts());
      if (gain.gold > 0) bumpStat('chestGold', gain.gold);
      chestGold += gain.gold;
      fromChests += gain.total;
    }

    if (!state.stopRequested) {
      setStatus(
        fromChests > 0
          ? `开包完成（本次 ${total} 包，宝箱另出 ${fromChests} 包${chestGold ? `，其中 GOLD ${chestGold}` : ''}）`
          : `所有卡包已开完 (本次 ${total} 包)`
      );
      // 一轮开包结束 → 自动刷一次持有度（只在挂机中，且两次至少间隔 30s）
      maybeAutoRefreshOwnership();
    }
    return total;
  }

  // ---------- 一轮开完自动刷持有度（E 条） ----------
  let lastOwnRefreshAt = 0;
  let ownRefreshing = false;

  function maybeAutoRefreshOwnership() {
    if (ownRefreshing) return;
    if (!(state.running && state.mode === 'auto')) return; // 只认挂机
    if (Date.now() - lastOwnRefreshAt < 30000) return; // 节流：30s
    ownRefreshing = true;
    lastOwnRefreshAt = Date.now();
    checkOwnership()
      .then((data) => {
        state.ownership = data;
        closeAllMissDetails();
        for (const m of ['missing', 'owned']) if (listPanels[m]) renderListPanel(m, true);
        setStatusNotice('开包完成，已自动刷新持有度', 6000);
      })
      .catch((err) => setStatus(`自动刷新持有度失败: ${err?.message || err}`))
      .finally(() => {
        ownRefreshing = false;
      });
  }

  async function runExclusive(mode, fn) {
    if (state.running) {
      setStatus('已有任务正在运行，请先点击停止');
      return;
    }
    state.running = true;
    state.mode = mode;
    state.stopRequested = false;
    renderUI();
    try {
      await fn();
    } catch (err) {
      console.error('[100BV Helper]', err);
      setStatus(`出错: ${err?.message || err}`);
    } finally {
      state.running = false;
      state.mode = 'idle';
      state.stopRequested = false;
      renderUI();
    }
  }

  // 市场红点检查间隔（毫秒）：空闲时每 5 秒看一次；开包期间不查
  const MARKET_POLL_MS = 5000;

  const HIGH_TIERS = ['UR', 'SP', 'SSP'];
  const NOTICE_LIMIT = 20;
  const TIER_BG = {
    N: '#8a90a6', UC: '#86d6b6', R: '#7fbaff', SR: '#c99cff', SSR: '#ffc46b',
    UR: 'linear-gradient(90deg,#ff9fe0,#99efff,#fff2a1)',
    SP: 'linear-gradient(90deg,#ff8fb1,#ffb36b)',
    SSP: 'linear-gradient(90deg,#9fa9ff,#ffb3f0,#9ee8ff)',
    SEC: 'linear-gradient(90deg,#ffe39a,#fffaf0,#c3f0ff)',
  };

  function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  // 结果页每张卡都是 div[data-tier][data-real]，名字在档位那一行的下一行
  // 结果卡上「真实主播 / 虚构主播」是徽章行，不是名字（F6-2）
  const CARD_BADGE_WORDS = new Set(['真实主播', '虚构主播', '真实', '虚构']);

  // 用名单快照按 uid 反查名字：比解析 DOM 稳，快照里有就直接用
  function nameFromOwnership(uid) {
    const key = String(uid || '');
    if (!key) return '';
    const data = state.ownership;
    if (!data || !data.tiers) return '';
    for (const t of Object.keys(data.tiers)) {
      const d = data.tiers[t];
      if (!d) continue;
      for (const field of ['owned', 'missing']) {
        const arr = Array.isArray(d[field]) ? d[field] : [];
        for (const m of arr) {
          if (m && typeof m === 'object' && String(m.uid) === key) return String(m.name || '');
        }
      }
    }
    return '';
  }

  function readResultCards() {
    return Array.from(document.querySelectorAll('div[data-tier][data-real]')).map((card) => {
      const tier = (card.getAttribute('data-tier') || '').toUpperCase();
      const lines = (card.innerText || '').split('\n').map((x) => x.trim()).filter(Boolean);
      // 真实主播是 B<uid>，虚构是 #<id>
      const idLine = lines.find((x) => /^[#B]\d+$/.test(x)) || '';
      const uid = idLine ? idLine.slice(1) : '';
      // F6-1：三条同时满足才算真实主播；# 开头的伪人靠第二条就不可能进来
      const real =
        card.getAttribute('data-real') === 'true' && /^B\d+$/.test(idLine) && /^\d+$/.test(uid);
      // F6-2：名字优先用名单快照；拿不到再解析 DOM，并跳过徽章行
      let name = nameFromOwnership(uid);
      if (!name) {
        const i = lines.findIndex((x) => x.toUpperCase() === tier);
        for (let j = i >= 0 ? i + 1 : 0; j < lines.length; j++) {
          const s = lines[j];
          if (!s) continue;
          if (s.toUpperCase() === tier) continue;
          if (CARD_BADGE_WORDS.has(s)) continue;
          if (/^[#B]\d+$/.test(s)) continue;
          if (/^100B\s*VTubers$/i.test(s)) continue;
          if (/^[\d,.\s]+$/.test(s)) continue;
          name = s;
          break;
        }
      }
      return { tier, real, name, uid };
    });
  }

  // 等卡片全部挂载：数量连续 3 次不变（约 360ms）即认为稳定，最多约 3 秒
  async function waitCardsStable() {
    let prev = -1, stable = 0;
    for (let i = 0; i < 25; i++) {
      const n = document.querySelectorAll('div[data-tier][data-real]').length;
      if (n === prev) stable++;
      else { stable = 0; prev = n; }
      if (n > 0 && stable >= 3) return n;
      await sleep(120);
    }
    return prev;
  }

  // fixed9：提醒时间改成完整日期时间（2026-12-09 12:34:56），导出日志时也用它
  function noticeTimeText(d) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  // fixed9：开包 High Rarity 统计——结果卡里 UR/SP/SSP 的真卡，每张 DOM 节点只算一次，
  // 所以同一次结果不会因为反复扫描而重复累加；下一次抽到同样的卡是新节点，照样算（不去重）。
  const seenHighCards = new WeakSet();

  function countHighRarityStats(nodes) {
    const infos = readResultCards(); // 与 nodes 同序（同一个选择器、同一时刻）
    let n = 0;
    for (let i = 0; i < nodes.length && i < infos.length; i++) {
      const c = infos[i];
      if (!(c.real && HIGH_TIERS.includes(c.tier) && c.uid)) continue;
      if (seenHighCards.has(nodes[i])) continue;
      seenHighCards.add(nodes[i]);
      n++;
    }
    if (n > 0) bumpStat('highRarity', n);
    return n;
  }

  function scanHighRarity() {
    const nodes = Array.from(document.querySelectorAll('div[data-tier][data-real]'));
    if (!nodes.length) return []; // 没有结果卡时别白扫
    const hits = readResultCards().filter((c) => c.real && HIGH_TIERS.includes(c.tier) && c.uid);
    countHighRarityStats(nodes);
    if (!hits.length) return [];
    const time = noticeTimeText(new Date());
    let added = 0;
    const fresh = [];
    for (const h of hits) {
      if (state.notices.some((n) => n.uid === h.uid)) continue; // 同一张卡只记一次
      const item = { uid: h.uid, tier: h.tier, name: h.name, time };
      state.notices.push(item);
      fresh.push(item);
      added++;
    }
    if (state.notices.length > NOTICE_LIMIT) state.notices = state.notices.slice(-NOTICE_LIMIT);
    if (added) {
      saveNotices();
      appendNoticeLog(fresh); // fixed9：同时写进本地日志（上限 5000）
      markNoticesUnread();
      setStatus(`本次抽卡出了 ${added} 位高稀有度真实主播`);
    } else {
      renderUI();
    }
    return hits;
  }

  // fixed9：常驻高罕检测——**独立于全自动挂机**，不管 state.running 是什么，每 1.5s 扫一次。
  // 只在「主页」页签是当前页时扫（不切页），只认 UR / SP / SSP，按 uid 去重由 scanHighRarity 负责。
  const HIGH_SCAN_MS = 1500;
  let highScanTimer = null;
  let highScanBusy = false;

  function homeTabActive() {
    const t = findTab('home');
    return !!(t && t.getAttribute('aria-current') === 'page');
  }

  function startHighRarityWatcher() {
    if (highScanTimer) return;
    highScanTimer = setInterval(() => {
      if (highScanBusy) return;
      highScanBusy = true;
      try {
        if (!homeTabActive()) return; // 只在主页扫，不为它抢页签
        scanHighRarity();
      } catch (e) {
        /* ignore */
      } finally {
        highScanBusy = false;
      }
    }, HIGH_SCAN_MS);
  }

  function stopHighRarityWatcher() {
    if (highScanTimer) {
      clearInterval(highScanTimer);
      highScanTimer = null;
    }
    highScanBusy = false;
  }


  // 还有可开的卡包吗（批量按钮 / 卡包栏 / 台上待拆的包）
  // 注意：只「存在」不算有活，必须真的可点；否则一个禁用的 pouch 会让挂机永远以为有活，
  // 每轮都把用户从图鉴拽回主页（违反「空闲不要抢页面」）。
  function hasOpenablePacks() {
    if (isPackTearing()) return true; // 正在撕包：算有活，别转头去查市场
    const bulk = getBulkButton();
    if (bulk && !isDisabledLike(bulk)) {
      const remain = getBulkRemaining(bulk);
      if (remain === null || remain > 0) return true; // 剩余未知时有按钮就算有活
    }
    if (getOwnedPackButtons().some((b) => !isDisabledLike(b))) return true;
    const pouch = getClosedPackButton();
    if (pouch && !isDisabledLike(pouch)) return true;
    return false;
  }

  async function autoLoop() {
    let lastMarketCheckAt = 0;
    let workTicks = 0; // hasWork 连续为真的轮数

    // 启动先回主页看一眼：包和宝箱按钮只在主页渲染，先确认有没有活可干
    await ensureTab('home');
    await sleep(200);

    while (!state.stopRequested) {
      if (document.hidden) {
        setStatus('挂机中（标签页在后台，请保持可见以确保开包计时运行）');
        await sleep(1000);
        continue;
      }

      dismissLevelUpDialog();
      dismissInfoDialogs(); // fixed7：公告 / 稀有度变动这类只读弹窗，出现就关（内部有节流）

      // 1) 市场：只在没有可开卡包时查，5 秒一次；开包期间完全不碰市场
      if (!hasOpenablePacks()) {
        const now = Date.now();
        if (now - lastMarketCheckAt >= MARKET_POLL_MS) {
          lastMarketCheckAt = now;
          if (getMarketBadgeCount() > 0) {
            await claimMarketOnce();
            if (state.stopRequested) break;
            continue;
          }
        }
      }

      // 2) 没活可干时不要抢用户的页面：不切标签，只等下一轮
      const chestBtn = getChestButton();
      const hasWork = hasOpenablePacks() || isChestBusy(chestBtn) || isChestReady(chestBtn);
      if (!hasWork) {
        workTicks = 0;
        setStatus('挂机中（当前没有可开的包/箱，等待刷新）...');
        await sleep(1000);
        continue;
      }

      // 2.5) 连确认两轮才切页：抗 React 重渲染时的瞬时假阳性，避免闪切把用户拽走
      workTicks++;
      if (workTicks < 2) {
        await sleep(400);
        continue;
      }
      workTicks = 0;

      // 3) 有包或有箱才回主页，先把卡包开完，再开这一轮攒下的宝箱
      await ensureTab('home');
      await openPacksThenChests();
      if (state.stopRequested) break;
    }

    setStatus('全自动挂机已停止');
  }

  // --- Floating UI（3.20：面板 / 高罕提醒 / 持有度 三窗独立） ---

  const UI_CLASS = 'laplace-100bv-helper-ui';
  const WIN_IDS = {
    panel: 'laplace-100bv-helper-panel',
    notices: 'laplace-100bv-helper-notices',
    own: 'laplace-100bv-helper-own',
  };
  const WIN_TITLES = {
    panel: '100B VTubers 助手',
    notices: '高罕提醒',
    own: '高罕持有度',
  };
  const WIN_KINDS = ['panel', 'notices', 'own'];
  // 1.0.0：窗口字号从「五档按钮」改成滑条——12~24px，步进 2；缩放系数仍由 px/12 推导
  const FONT_MIN = 12;
  const FONT_MAX = 24;
  const FONT_STEP = 2;
  const FONT_DEFAULT = 14;
  // 拖拽条高度：改成真实倍率滑条 1×~6×，步进 0.25
  // （旧版菜单上的 ×1~×6 是假的，实际倍率是 0.8/1/1.5/2/2.5/3，迁移时按下表换算）
  const BAR_MULT_MIN = 1;
  const BAR_MULT_MAX = 6;
  const BAR_MULT_STEP = 0.25;
  const BAR_BASE = 26;
  const BAR_DEFAULT = 3; // 3× = 26 × 3 = 78px（14px 档），与用户确认一致
  const LEGACY_TIER_PX = [12, 14, 16, 18, 20];
  const LEGACY_BAR_MULT = [0.8, 1, 1.5, 2, 2.5, 3];
  // 小字字号（20px 档基准，6~20px，步进 1）：四组，默认值 = 1.0.0 之前的固定尺寸
  const SMALL_TEXT_SPEC = {
    bigSub: { label: '副标', def: 11, title: '两个大按钮的副标（自动挂机 / 全部最小化）' },
    statLabel: { label: '档位', def: 11, title: '统计块档位标签（领包 / 宝箱 / 开包）' },
    goldSub: { label: 'GOLD', def: 10, title: 'GOLD / High Rarity 副标' },
    statTitle: { label: '统计', def: 12, title: '「统计信息」标题' },
  };
  const SMALL_TEXT_MIN = 6;
  const SMALL_TEXT_MAX = 20;
  const SMALL_TEXT_STEP = 1;
  const SMALL_TEXT_KEYS = Object.keys(SMALL_TEXT_SPEC);
  // 人气浮层三部分：小标题 5 档、数值 5 档、公式 5 档，全部用固定 px 表
  const POP_LABEL_PX = [20, 25, 30, 35, 40];
  const POP_VALUE_PX = [34, 48, 62, 76, 90];
  const POP_FORMULA_PX = [16, 20, 24, 28, 32];
  const POP_WIDTH_MIN = 80;
  const POP_WIDTH_MAX = 200;
  const POP_EDGE_KEEP = 200; // 浮层宽度上限 = 视口宽 - 200
  const POP_REV = 2; // 2 = 小标题改五档；旧存档的档位序号需要重置
  const BASE_WIDTH = 264;

  const PREF_KEY = '100bvHelper.panelPref';
  // F6-4：名单窗口尺寸从「按列数算 %」改成「固定基准 × 倍率」，旧值需要重置一次
  const MISS_PREF_REV = 2;

  function readPrefRaw() {
    try {
      return JSON.parse(localStorage.getItem(PREF_KEY)) || {};
    } catch (e) {
      return {};
    }
  }

  function writePrefRaw(obj) {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify(obj));
    } catch (e) {
      /* ignore */
    }
  }

  // 把任意输入夹进 [lo, hi] 并按 step 对齐（0.25 这种步进也能对齐干净）
  function snapNum(v, def, lo, hi, step) {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    const snapped = Math.round(Math.round(n / step) * step * 1000) / 1000;
    return Math.min(hi, Math.max(lo, snapped));
  }

  // 兼容 3.19 的 {x, y, minimized}：自动迁移到 windows.panel
  function loadPref() {
    const p = readPrefRaw();
    let dirty = false;
    if (!p.windows || typeof p.windows !== 'object') {
      p.windows = {};
      dirty = true;
    }
    if (typeof p.x === 'number' || typeof p.y === 'number' || typeof p.minimized === 'boolean') {
      const wp = p.windows.panel || (p.windows.panel = {});
      if (typeof p.x === 'number') wp.x = p.x;
      if (typeof p.y === 'number') wp.y = p.y;
      if (typeof p.minimized === 'boolean') wp.min = p.minimized;
      delete p.x;
      delete p.y;
      delete p.minimized;
      dirty = true;
    }
    for (const kind of WIN_KINDS) {
      if (!p.windows[kind] || typeof p.windows[kind] !== 'object') {
        p.windows[kind] = {};
        dirty = true;
      }
      const w = p.windows[kind];
      // 1.0.0：tier（0~4 索引）→ fontPx（12~24px，步进 2）；老值换算后外观完全不变
      if (typeof w.fontPx !== 'number') {
        const legacy = Number(w.tier);
        w.fontPx = Number.isFinite(legacy) && typeof LEGACY_TIER_PX[legacy] === 'number' ? LEGACY_TIER_PX[legacy] : FONT_DEFAULT;
        dirty = true;
      }
      const fp = snapNum(w.fontPx, FONT_DEFAULT, FONT_MIN, FONT_MAX, FONT_STEP);
      if (fp !== w.fontPx) {
        w.fontPx = fp;
        dirty = true;
      }
      if ('tier' in w) {
        delete w.tier;
        dirty = true;
      }
    }
    // 拖拽条：全局一个真实倍率 1×~6×，步进 0.25
    if (typeof p.barMult !== 'number') {
      const legacy = Number(p.dragBar);
      p.barMult =
        Number.isFinite(legacy) && typeof LEGACY_BAR_MULT[legacy] === 'number'
          ? Math.max(BAR_MULT_MIN, LEGACY_BAR_MULT[legacy])
          : BAR_DEFAULT;
      dirty = true;
    }
    const bm = snapNum(p.barMult, BAR_DEFAULT, BAR_MULT_MIN, BAR_MULT_MAX, BAR_MULT_STEP);
    if (bm !== p.barMult) {
      p.barMult = bm;
      dirty = true;
    }
    if ('dragBar' in p) {
      delete p.dragBar;
      dirty = true;
    }
    // 小字字号四组（20px 档基准）
    if (!p.smallText || typeof p.smallText !== 'object') {
      p.smallText = {};
      dirty = true;
    }
    for (const key of SMALL_TEXT_KEYS) {
      const spec = SMALL_TEXT_SPEC[key];
      const v = snapNum(p.smallText[key], spec.def, SMALL_TEXT_MIN, SMALL_TEXT_MAX, SMALL_TEXT_STEP);
      if (v !== p.smallText[key]) {
        p.smallText[key] = v;
        dirty = true;
      }
    }
    // 人气浮层三部分字号
    if (!p.pop || typeof p.pop !== 'object') {
      p.pop = {};
      dirty = true;
    }
    const clampTier = (v, max) => (typeof v === 'number' && v >= 0 && v <= max ? v : 0);
    const labelTier = clampTier(p.pop.label, POP_LABEL_PX.length - 1);
    const valueTier = clampTier(p.pop.value, POP_VALUE_PX.length - 1);
    const formulaTier = clampTier(p.pop.formula, POP_FORMULA_PX.length - 1);
    if (labelTier !== p.pop.label) { p.pop.label = labelTier; dirty = true; }
    if (valueTier !== p.pop.value) { p.pop.value = valueTier; dirty = true; }
    if (formulaTier !== p.pop.formula) { p.pop.formula = formulaTier; dirty = true; }
    const wPct = Number(p.pop.widthPct);
    if (!(wPct >= POP_WIDTH_MIN && wPct <= POP_WIDTH_MAX)) { p.pop.widthPct = 100; dirty = true; }
    // 小标题从 3 档改成 5 档：旧存档的序号含义变了，升级时统一拨回第 1 档
    if (Number(p.pop.rev) !== POP_REV) { p.pop.label = 0; p.pop.rev = POP_REV; dirty = true; }
    // 缺失名单面板：宽/高倍率 + 分列阈值（F6-4 起宽高是「基准 × 倍率」，不再是按列数算的 %）
    if (!p.miss || typeof p.miss !== 'object') { p.miss = {}; dirty = true; }
    const clampNum = (v, def, lo, hi) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, Number(v))) : def);
    if (p.miss.rev !== MISS_PREF_REV) {
      // 升级到倍率制：重置成 100%（= 基准尺寸），旧存档的 95%/80% 作废
      p.miss.widthPct = 100;
      p.miss.heightPct = 100;
      p.miss.rev = MISS_PREF_REV;
      dirty = true;
    }
    const mw = clampNum(p.miss.widthPct, 100, 50, 200);
    const mh = clampNum(p.miss.heightPct, 100, 50, 200);
    const ms = Math.round(clampNum(p.miss.splitAt, 40, 10, 100) / 5) * 5;
    if (mw !== p.miss.widthPct) { p.miss.widthPct = mw; dirty = true; }
    if (mh !== p.miss.heightPct) { p.miss.heightPct = mh; dirty = true; }
    if (ms !== p.miss.splitAt) { p.miss.splitAt = ms; dirty = true; }
    if (typeof p.numFull !== 'boolean') { p.numFull = false; dirty = true; }
    // 搜索设置（两列表共用）
    if (!p.search || typeof p.search !== 'object') { p.search = {}; dirty = true; }
    if (!['contains', 'prefix', 'exact'].includes(p.search.mode)) { p.search.mode = 'contains'; dirty = true; }
    const pc = Math.round(clampNum(p.search.previewCount, 8, 1, 50));
    const ph = Math.round(clampNum(p.search.previewHeight, 240, 80, 400) / 10) * 10;
    if (pc !== p.search.previewCount) { p.search.previewCount = pc; dirty = true; }
    if (ph !== p.search.previewHeight) { p.search.previewHeight = ph; dirty = true; }
    // 可见性（两列表各自独立）
    if (!p.listVis || typeof p.listVis !== 'object') { p.listVis = {}; dirty = true; }
    for (const m of ['missing', 'owned']) {
      const v = p.listVis[m] || (p.listVis[m] = {});
      if (typeof v.ssr !== 'boolean') { v.ssr = false; dirty = true; }
      if (typeof v.lowOn !== 'boolean') { v.lowOn = false; dirty = true; }
      if (!v.low || typeof v.low !== 'object') { v.low = {}; dirty = true; }
      for (const t of ['SR', 'R', 'UC', 'N']) {
        if (typeof v.low[t] !== 'boolean') { v.low[t] = t === 'SR'; dirty = true; }
      }
    }
    if (dirty) writePrefRaw(p);
    return p;
  }

  const pref = loadPref();

  function winPref(kind) {
    return pref.windows[kind] || (pref.windows[kind] = {});
  }

  function saveWinPref(kind, patch) {
    Object.assign(winPref(kind), patch);
    writePrefRaw(pref);
  }

  function fontPxOf(kind) {
    const w = winPref(kind);
    return Number.isFinite(w.fontPx) ? w.fontPx : FONT_DEFAULT;
  }

  function scaleOf(kind) {
    return fontPxOf(kind) / 12;
  }

  function pxOf(kind, n) {
    return Math.round(n * scaleOf(kind));
  }

  // --- 拖拽条高度（全局一个真实倍率，再乘各窗自己的字号系数） ---
  function barMult() {
    return Number.isFinite(pref.barMult) ? pref.barMult : BAR_DEFAULT;
  }

  function barMultLabel(mult) {
    const v = Number(mult) || BAR_DEFAULT;
    return Number.isInteger(v) ? `${v}×` : `${String(v).replace(/0+$/, '').replace(/\.$/, '')}×`;
  }

  function barHeightOf(kind) {
    // 以「14px 档」为基准：3× = 26 × 3 = 78px，与用户确认的数字一致；
    // 其它字号档按比例同步加粗
    const fontPx = fontPxOf(kind);
    return Math.max(18, Math.round(BAR_BASE * barMult() * (fontPx / 14)));
  }

  function barIconPx(kind) {
    const barH = barHeightOf(kind);
    const lo = Math.round(13 * scaleOf(kind));
    const hi = Math.round(22 * scaleOf(kind));
    return Math.max(lo, Math.min(Math.round(barH * 0.28), hi));
  }

  // 拖拽条换高度：只就地改三条标题栏的高度（不重建窗口，滑条才能跟手）
  function applyBarHeights() {
    for (const kind of WIN_KINDS) {
      const el = winEl(kind);
      const bar = el && el.querySelector('[data-el="dragbar"]');
      if (bar) bar.style.height = barHeightOf(kind) + 'px';
    }
    for (const m of ['missing', 'owned']) {
      const rec = listPanels[m];
      const bar = rec && rec.el ? rec.el.querySelector('[data-el="list-bar"]') : null;
      if (bar) bar.style.height = barHeightOf('own') + 'px';
    }
  }

  function setDragBar(mult, persist = true) {
    const v = snapNum(mult, BAR_DEFAULT, BAR_MULT_MIN, BAR_MULT_MAX, BAR_MULT_STEP);
    pref.barMult = v;
    if (persist) writePrefRaw(pref);
    applyBarHeights();
    return v;
  }

  // --- 小字字号（四组，20px 档基准；实际渲染跟着窗口字号等比缩放） ---

  function smallTextBase(key) {
    const spec = SMALL_TEXT_SPEC[key];
    const v = Number(pref.smallText && pref.smallText[key]);
    return Number.isFinite(v) && v > 0 ? v : spec ? spec.def : 11;
  }

  function smallTextPx(key, kind = 'panel') {
    return Math.max(1, Math.round(smallTextBase(key) * (fontPxOf(kind) / 20)));
  }

  function applySmallText(el) {
    const host = el || winEl('panel');
    if (!host) return;
    for (const node of Array.from(host.querySelectorAll('[data-small]'))) {
      const key = node.getAttribute('data-small');
      if (!SMALL_TEXT_SPEC[key]) continue;
      node.style.fontSize = smallTextPx(key) + 'px';
    }
  }

  function setSmallText(key, px, persist = true) {
    const spec = SMALL_TEXT_SPEC[key];
    if (!spec) return null;
    if (!pref.smallText) pref.smallText = {};
    const v = snapNum(px, spec.def, SMALL_TEXT_MIN, SMALL_TEXT_MAX, SMALL_TEXT_STEP);
    pref.smallText[key] = v;
    if (persist) writePrefRaw(pref);
    applySmallText();
    return v;
  }

  // --- 人气浮层字号 ---
  function popSizes() {
    const p = pref.pop || {};
    return {
      label: POP_LABEL_PX[p.label] ?? POP_LABEL_PX[0],
      value: POP_VALUE_PX[p.value] ?? POP_VALUE_PX[0],
      formula: POP_FORMULA_PX[p.formula] ?? 16,
    };
  }

  function setPopSize(part, idx) {
    if (!pref.pop) pref.pop = {};
    const max = part === 'label' ? POP_LABEL_PX.length - 1 : part === 'formula' ? POP_FORMULA_PX.length - 1 : POP_VALUE_PX.length - 1;
    if (!(idx >= 0 && idx <= max)) return;
    pref.pop[part] = idx;
    writePrefRaw(pref);
    popLastKey = '';
    updateExactPop();
    renderPopSizeMenu();
    const s = popSizes();
    setStatus(`人气字号：小标题 ${s.label}px · 数值 ${s.value}px · 公式 ${s.formula}px`);
  }

  function isWinMinimized(kind) {
    return !!winPref(kind).min;
  }

  function winEl(kind) {
    return document.getElementById(WIN_IDS[kind]);
  }

  function defaultPos(kind) {
    if (kind === 'notices') return { left: 16, top: 16 };
    if (kind === 'own') return { right: 16, top: 16 };
    return { right: 16, bottom: 76 };
  }

  function clampWin(el) {
    const r = el.getBoundingClientRect();
    let x = parseFloat(el.style.left);
    let y = parseFloat(el.style.top);
    const hasLeft = Number.isFinite(x);
    const hasTop = Number.isFinite(y);
    if (!hasLeft || !hasTop) return;
    const maxX = Math.max(0, window.innerWidth - r.width - 4);
    const maxY = Math.max(0, window.innerHeight - 40);
    x = Math.min(Math.max(0, x), maxX);
    y = Math.min(Math.max(0, y), maxY);
    el.style.left = x + 'px';
    el.style.top = y + 'px';
  }

  function setMinimized(kind, el, min, persist = true) {
    const k = (n) => pxOf(kind, n);
    const body = el.querySelector('[data-el="body"]');
    const minBtn = el.querySelector('[data-act="min"]');
    const restoreBtn = el.querySelector('[data-act="restore"]');
    const dot = el.querySelector('[data-el="mini-dot"]');
    if (body) body.style.display = min ? 'none' : 'block';
    if (minBtn) minBtn.style.display = min ? 'none' : 'inline-flex';
    if (restoreBtn) restoreBtn.style.display = min ? 'inline-flex' : 'none';
    // fixed9：不再把窗宽切成 MINI_WIDTH=150 —— 收起后保持原宽，剩下的一条就是拖拽条本身
    if (!min && kind === 'notices') state.miniUnread = false;
    if (dot) dot.style.display = min && kind === 'notices' && state.miniUnread ? 'inline-block' : 'none';
    applyMinVisual(kind, el, min);
    if (persist) saveWinPref(kind, { min: !!min });
    clampWin(el);
  }

  // ---------- 三档最小化：标题栏一条 / 小胶囊 / 图标 ----------
  // 档位由面板上「最小化档」chips 与大按钮互换决定（pref.bigMin：all|title|capsule|icon）
  const MIN_LABELS = { panel: '主面板', notices: '提醒窗', own: '持有窗' };
  const BIG_MIN_TEXT = { title: '缩到标题栏', capsule: '缩到胶囊', icon: '缩到图标' };

  function bigMinOf() {
    const v = pref.bigMin;
    return v === 'title' || v === 'capsule' || v === 'icon' ? v : 'all';
  }

  function minLevelOf() {
    const v = bigMinOf();
    return v === 'all' ? 'title' : v;
  }

  function applyMinVisual(kind, el, min) {
    const lvl = min ? minLevelOf() : 'title';
    const k = (n) => pxOf(kind, n);
    const ratio = fontPxOf(kind) / 16;
    const bar = el.querySelector('[data-el="dragbar"]');
    const body = el.querySelector('[data-el="body"]');
    let tab = el.querySelector('[data-el="mini-tab"]');
    if (lvl === 'title') {
      if (bar) bar.style.display = 'flex';
      if (body) body.style.display = min ? 'none' : 'block';
      if (tab) tab.style.display = 'none';
      el.setAttribute('data-min-mode', 'title');
      if (el.__fullW != null) {
        el.style.width = el.__fullW;
        el.style.height = el.__fullH;
      }
      if (el.__prePos) {
        el.style.left = el.__prePos.left;
        el.style.top = el.__prePos.top;
        el.style.right = el.__prePos.right;
        el.style.bottom = el.__prePos.bottom;
        el.__prePos = null;
      }
      return;
    }
    if (el.__fullW == null) {
      el.__fullW = el.style.width || '';
      el.__fullH = el.style.height || '';
    }
    if (bar) bar.style.display = 'none';
    if (body) body.style.display = 'none';
    if (!tab) {
      tab = document.createElement('button');
      tab.setAttribute('data-el', 'mini-tab');
      tab.style.cssText =
        'display:flex;align-items:center;justify-content:center;gap:6px;width:100%;height:100%;' +
        'border:none;border-radius:inherit;background:none;color:#cfd5e2;cursor:pointer;font-family:inherit;' +
        'font-weight:700;position:relative;';
      tab.innerHTML =
        '<svg width="16" height="16" viewBox="0 0 14 14" fill="#c3c8d4"><rect x="1" y="2.6" width="12" height="1.7" rx="0.85"/><rect x="1" y="6.1" width="12" height="1.7" rx="0.85"/><rect x="1" y="9.6" width="12" height="1.7" rx="0.85"/></svg>' +
        '<span data-el="mini-tab-text"></span>' +
        '<span data-el="mini-tab-dot" style="display:none;position:absolute;top:-5px;right:-5px;width:9px;height:9px;border-radius:50%;background:#ef4444;"></span>';
      tab.addEventListener('click', (ev) => {
        ev.stopPropagation();
        setMinimized(kind, el, false);
        renderUI();
      });
      el.appendChild(tab);
    }
    tab.style.display = 'flex';
    const w = lvl === 'capsule' ? Math.round(132 * ratio) : Math.round(40 * ratio);
    const h = lvl === 'capsule' ? Math.round(78 * ratio) : Math.round(40 * ratio);
    // 贴最近的边（a3）：记下原位，还原时放回去
    if (!el.__prePos) {
      el.__prePos = { left: el.style.left, top: el.style.top, right: el.style.right, bottom: el.style.bottom };
      const r = el.getBoundingClientRect();
      const snapLeft = r.left + r.width / 2 < window.innerWidth / 2;
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      el.style.left = Math.round(snapLeft ? 8 : window.innerWidth - w - 8) + 'px';
      el.style.top = Math.round(Math.max(8, Math.min(r.top, window.innerHeight - h - 8))) + 'px';
    }
    el.style.width = w + 'px';
    el.style.height = h + 'px';
    el.setAttribute('data-min-mode', lvl);
    const text = tab.querySelector('[data-el="mini-tab-text"]');
    if (text) {
      text.textContent = lvl === 'capsule' ? MIN_LABELS[kind] || '' : '';
      text.style.fontSize = k(12) + 'px';
    }
    const tdot = tab.querySelector('[data-el="mini-tab-dot"]');
    if (tdot) tdot.style.display = kind === 'notices' && state.miniUnread ? 'block' : 'none';
  }

  // chips：单击点亮等第二击（<1500ms 与左侧大按钮互换），超时作废
  let minChipKey = '';
  let minChipAt = 0;
  let minChipTimer = null;

  function clearChipLit() {
    if (minChipTimer) {
      clearTimeout(minChipTimer);
      minChipTimer = null;
    }
    minChipKey = '';
    minChipAt = 0;
    const el = winEl('panel');
    if (!el) return;
    for (const c of Array.from(el.querySelectorAll('[data-level]'))) {
      c.style.borderColor = 'rgba(255,255,255,0.16)';
      c.style.background = 'rgba(255,255,255,0.06)';
      c.style.color = '#cbd5e1';
      c.style.opacity = '1';
    }
  }

  function onLevelChip(chip) {
    const key = chip.getAttribute('data-level');
    const now = Date.now();
    if (minChipKey === key && now - minChipAt < 1500) {
      // 第二击：互换
      clearChipLit();
      pref.bigMin = key;
      writePrefRaw(pref);
      rebuildWindow('panel');
      flashSwap(key);
      for (const kind of WIN_KINDS) {
        const el = winEl(kind);
        if (el && isWinMinimized(kind)) applyMinVisual(kind, el, true);
      }
      return;
    }
    clearChipLit();
    minChipKey = key;
    minChipAt = now;
    chip.style.borderColor = 'rgba(96,165,250,0.95)';
    chip.style.background = 'rgba(59,130,246,0.35)';
    chip.style.color = '#dbeafe';
    // 1000ms 常亮 → 500ms 闪烁 → 熄灭作废
    minChipTimer = setTimeout(() => {
      let on = false;
      let ticks = 0;
      const blink = setInterval(() => {
        on = !on;
        chip.style.opacity = on ? '0.45' : '1';
        if (++ticks >= 5) {
          clearInterval(blink);
          clearChipLit();
        }
      }, 100);
    }, 1000);
  }

  function flashSwap(key) {
    const el = winEl('panel');
    if (!el) return;
    const big = el.querySelector('button[data-act="big-min"]');
    const chip = el.querySelector(`[data-level="${key}"]`);
    for (const target of [big, chip]) {
      if (!target) continue;
      target.style.transition = 'transform .18s ease, box-shadow .18s ease';
      target.style.transform = 'scale(.92)';
      target.style.boxShadow = '0 0 0 2px rgba(96,165,250,.75)';
      setTimeout(() => {
        target.style.transform = 'scale(1)';
      }, 120);
      setTimeout(() => {
        target.style.boxShadow = '';
        target.style.transition = '';
      }, 700);
    }
  }

  function markNoticesUnread() {
    if (isWinMinimized('notices')) state.miniUnread = true;
  }

  function applyWindowPref(kind, el) {
    const w = winPref(kind);
    const d = defaultPos(kind);
    el.style.left = 'auto';
    el.style.top = 'auto';
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    if (typeof d.left === 'number') el.style.left = d.left + 'px';
    if (typeof d.right === 'number') el.style.right = d.right + 'px';
    if (typeof d.top === 'number') el.style.top = d.top + 'px';
    if (typeof d.bottom === 'number') el.style.bottom = d.bottom + 'px';
    if (typeof w.x === 'number' && typeof w.y === 'number') {
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      el.style.left = w.x + 'px';
      el.style.top = w.y + 'px';
    }
    setMinimized(kind, el, !!w.min, false);
    clampWin(el);
  }

  // 默认位置互相压住时（短屏常见：右下的大面板顶到右上角的持有窗），
  // 只对「用户没手动拖过」的窗口做一次自动错位：把后到的窗口往左让开。
  function resolveDefaultOverlaps() {
    for (const kind of WIN_KINDS) {
      const el = winEl(kind);
      if (!el) continue;
      const w = winPref(kind);
      if (typeof w.x === 'number' && typeof w.y === 'number') continue;
      const others = WIN_KINDS.filter((k) => k !== kind)
        .map((k) => winEl(k))
        .filter(Boolean);
      for (let guard = 0; guard < 8; guard++) {
        const r = el.getBoundingClientRect();
        if (r.width < 40) break;
        const hit = others.find((o) => {
          const or = o.getBoundingClientRect();
          if (or.width < 40) return false;
          return r.left < or.right - 2 && r.right > or.left + 2 && r.top < or.bottom - 2 && r.bottom > or.top + 2;
        });
        if (!hit) break;
        const or = hit.getBoundingClientRect();
        const target = Math.max(4, or.left - r.width - 12);
        if (Math.abs(target - r.left) < 2) break;
        el.style.right = 'auto';
        el.style.left = target + 'px';
      }
    }
  }

  function initWindowDrag(kind, el) {
    const bar = el.querySelector('[data-el="dragbar"]');
    if (!bar) return;
    let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;

    bar.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      const r = el.getBoundingClientRect();
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      el.style.left = r.left + 'px';
      el.style.top = r.top + 'px';
      dragging = true;
      sx = e.clientX;
      sy = e.clientY;
      ox = r.left;
      oy = r.top;
      if (bar.setPointerCapture) bar.setPointerCapture(e.pointerId);
      bar.style.cursor = 'grabbing';
    });
    bar.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      el.style.left = ox + e.clientX - sx + 'px';
      el.style.top = oy + e.clientY - sy + 'px';
      clampWin(el);
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      bar.style.cursor = 'grab';
      const r = el.getBoundingClientRect();
      saveWinPref(kind, { x: Math.round(r.left), y: Math.round(r.top) });
    };
    bar.addEventListener('pointerup', endDrag);
    bar.addEventListener('pointercancel', endDrag);

    bar.addEventListener('dblclick', (e) => {
      if (e.target.closest('button')) return;
      const d = defaultPos(kind);
      el.style.left = 'auto';
      el.style.top = 'auto';
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      if (typeof d.left === 'number') el.style.left = d.left + 'px';
      if (typeof d.right === 'number') el.style.right = d.right + 'px';
      if (typeof d.top === 'number') el.style.top = d.top + 'px';
      if (typeof d.bottom === 'number') el.style.bottom = d.bottom + 'px';
      saveWinPref(kind, { x: null, y: null });
    });
  }

  // --- 字号菜单（三个杠） ---

  let tierMenuEl = null;
  let tierMenuOff = null;

  // fixed10（用户反馈）：菜单展开后会把母窗口压住，看不清也点不到。
  // 规则：先找“谁的窗口都不压”的空位（母窗口右侧 → 左侧 → 下方 → 上方，每个方向都试多个对齐点）；
  // 退一步只保证不压母窗口；实在没地方才回到“贴着按钮展开”（仍夹进视口）。
  function placeMenuOutsideWindow(menu, anchor, host, gap = 6) {
    const M = 6;
    const VW = window.innerWidth;
    const VH = window.innerHeight;
    const mr = menu.getBoundingClientRect();
    const a = anchor.getBoundingClientRect();
    const h = host && host.getBoundingClientRect ? host.getBoundingClientRect() : null;
    const clampX = (l) => Math.max(M, Math.min(l, VW - mr.width - M));
    const clampY = (t) => Math.max(M, Math.min(t, VH - mr.height - M));
    // 2px 容差：贴边不算“压住”
    const hit = (l, t, r) => !(l >= r.right - 2 || l + mr.width <= r.left + 2 || t >= r.bottom - 2 || t + mr.height <= r.top + 2);
    const others = Array.from(document.querySelectorAll('.' + UI_CLASS + ', [data-list-panel]'))
      .filter((el) => el !== menu && el !== host && el.isConnected && el.getBoundingClientRect().width > 0)
      .map((el) => el.getBoundingClientRect());
    const setPos = (l, t) => {
      menu.style.left = Math.round(l) + 'px';
      menu.style.top = Math.round(t) + 'px';
    };
    const cands = [];
    const push = (l, t) => {
      if (Number.isFinite(l) && Number.isFinite(t)) cands.push([clampX(l), clampY(t)]);
    };
    if (h) {
      const yList = [a.top, h.top, h.bottom - mr.height, M, VH - mr.height - M];
      for (const r of others) yList.push(r.bottom + gap, r.top - mr.height - gap);
      const xList = [a.left, h.left, h.right - mr.width, M, VW - mr.width - M];
      for (const r of others) xList.push(r.right + gap, r.left - mr.width - gap);
      for (const y of yList) {
        push(h.right + gap, y); // 母窗口右侧
        push(h.left - mr.width - gap, y); // 母窗口左侧
      }
      for (const x of xList) {
        push(x, h.bottom + gap); // 母窗口下方
        push(x, h.top - mr.height - gap); // 母窗口上方
      }
    }
    let best = null;
    let bestScore = Infinity;
    let bestOv = Infinity;
    const area = (l, t, r) => Math.max(0, Math.min(l + mr.width, r.right) - Math.max(l, r.left)) * Math.max(0, Math.min(t + mr.height, r.bottom) - Math.max(t, r.top));
    for (const [l, t] of cands) {
      if (h && hit(l, t, h)) continue; // 压母窗口：直接淘汰
      let n = 0;
      let ov = 0;
      for (const r of others) {
        if (!hit(l, t, r)) continue;
        n++;
        ov += area(l, t, r);
      }
      // 先比“压了几个窗口”，再比“压住的面积”，最后才比候选顺序
      if (n < bestScore || (n === bestScore && best && ov < bestOv)) {
        bestScore = n;
        bestOv = ov;
        best = [l, t];
      }
      if (n === 0) break; // 谁都不压 = 最优，收工
    }
    if (best) {
      setPos(best[0], best[1]);
    } else {
      // 退路：原来的“贴按钮 + 夹视口”
      let t = a.bottom + 4;
      if (t + mr.height > VH - M) t = a.top - mr.height - 4;
      setPos(clampX(a.left), clampY(t));
    }
    // 菜单必须压在窗口上面：点别的窗口会把它抬高 z-index
    let maxZ = 0;
    for (const el of document.querySelectorAll('.' + UI_CLASS)) {
      if (el === menu) continue;
      const z = parseInt(el.style.zIndex, 10);
      if (Number.isFinite(z)) maxZ = Math.max(maxZ, z);
    }
    if (maxZ) menu.style.zIndex = String(maxZ + 1);
  }

  // ---------- 侧开小面板：存档管理 / 单项功能 ----------
  let sidePanelEl = null;
  let sidePanelOff = null;
  let sidePanelKey = '';

  function sidePanelEsc(e) {
    if (e.key === 'Escape') closeSidePanel();
  }

  function closeSidePanel() {
    if (sidePanelOff) {
      document.removeEventListener('mousedown', sidePanelOff, true);
      document.removeEventListener('keydown', sidePanelEsc, true);
      sidePanelOff = null;
    }
    if (sidePanelEl) {
      sidePanelEl.remove();
      sidePanelEl = null;
    }
    sidePanelKey = '';
  }

  function openSidePanel(kind, anchor) {
    closeSidePanel();
    const k = (n) => pxOf('panel', n);
    const el = document.createElement('div');
    el.className = UI_CLASS;
    el.setAttribute('data-side-panel', kind);
    Object.assign(el.style, {
      position: 'fixed',
      minWidth: k(196) + 'px',
      padding: k(8) + 'px',
      borderRadius: k(10) + 'px',
      background: 'rgb(32,35,43)',
      border: '1px solid rgba(255,255,255,0.16)',
      boxShadow: '0 12px 30px rgba(0,0,0,0.55)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: k(12) + 'px',
      color: '#f3f4f6',
    });
    const itemCss =
      `flex:1;min-width:0;display:flex;align-items:center;justify-content:center;padding:${k(7)}px 0;border-radius:${k(7)}px;` +
      `cursor:pointer;font-family:inherit;font-size:${k(12)}px;font-weight:600;white-space:nowrap;` +
      `border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.06);color:#e5e7eb;`;
    const head = (text) => `<div style="font-size:${k(10)}px;color:#9ca3af;padding:0 0 ${k(6)}px;">${text}</div>`;
    if (kind === 'archive') {
      el.innerHTML =
        head('存档管理') +
        `<button data-side-act="save-import" style="${itemCss}width:100%;">导入存档</button>` +
        `<button data-side-act="save-export" style="${itemCss}width:100%;margin-top:${k(6)}px;">导出存档</button>` +
        `<div style="margin-top:${k(7)}px;font-size:${k(9)}px;color:#6b7280;line-height:1.5;">导入会覆盖当前进度</div>`;
    } else {
      const row = (label, act, text) =>
        `<div style="display:flex;align-items:center;gap:${k(6)}px;margin-top:${k(6)}px;">
          <span style="flex:none;width:${k(26)}px;font-size:${k(10)}px;color:#9ca3af;">${label}</span>
          <button data-side-act="${act}" style="${itemCss}">${text}</button>
        </div>`;
      el.innerHTML =
        head('单项功能') +
        row('开包', 'packs', '卡包全开') +
        row('领取', 'market', '市场领取') +
        row('宝箱', 'chests', '宝箱全开');
    }
    document.body.appendChild(el);
    sidePanelEl = el;
    sidePanelKey = kind;
    placeMenuOutsideWindow(el, anchor, winEl('panel'));

    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-side-act]');
      if (!b) return;
      const act = b.getAttribute('data-side-act');
      closeSidePanel();
      if (act === 'packs') api.openAllPacks();
      else if (act === 'chests') api.openChests();
      else if (act === 'market') api.claimMarket();
      else if (act === 'save-import') importSave();
      else if (act === 'save-export') {
        exportSave();
        setStatus('存档已导出');
      }
    });
    sidePanelOff = (ev) => {
      if (el.contains(ev.target)) return;
      if (anchor && anchor.contains(ev.target)) return;
      closeSidePanel();
    };
    setTimeout(() => document.addEventListener('mousedown', sidePanelOff, true), 0);
    document.addEventListener('keydown', sidePanelEsc, true);
  }

  // ---------- 网络延迟（B2：统计信息上面一行） ----------
  const NET_TIMEOUT_MS = 2000;
  const NET_TIERS = [
    { max: 150, color: '#4ade80', label: '流畅' },
    { max: 350, color: '#fbbf24', label: '正常' },
    { max: 800, color: '#fb923c', label: '偏慢' },
    { max: Infinity, color: '#ef4444', label: '很差' },
  ];
  let netBusy = false;

  function netTierOf(ms) {
    return NET_TIERS.find((t) => ms <= t.max) || NET_TIERS[NET_TIERS.length - 1];
  }

  function netPingOnce() {
    return new Promise((resolve, reject) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => {
        ctrl.abort();
        reject(new Error('timeout'));
      }, NET_TIMEOUT_MS);
      const t0 = performance.now();
      fetch(location.origin + '/favicon.ico?_net=' + Date.now() + Math.random().toString(36).slice(2), {
        cache: 'no-store',
        signal: ctrl.signal,
      })
        .then(() => {
          clearTimeout(timer);
          resolve(performance.now() - t0);
        })
        .catch((err) => {
          clearTimeout(timer);
          reject(err);
        });
    });
  }

  async function measureLatency() {
    if (netBusy) return;
    netBusy = true;
    state.net = { state: 'busy' };
    renderNet();
    if (navigator.onLine === false) {
      state.net = { state: 'offline' };
      netBusy = false;
      renderNet();
      return;
    }
    const samples = [];
    try {
      for (let i = 0; i < 3; i++) {
        samples.push(await netPingOnce());
        if (i < 2) await new Promise((r) => setTimeout(r, 120));
      }
      samples.sort((a, b) => a - b);
      const ms = Math.round(samples[1]);
      state.net = { state: 'ok', ms, samples: samples.map((x) => Math.round(x)), at: Date.now() };
    } catch (e) {
      state.net = { state: 'timeout', at: Date.now() };
    }
    netBusy = false;
    renderNet();
  }

  function renderNet() {
    const el = winEl('panel');
    if (!el) return;
    const msEl = el.querySelector('[data-el="net-ms"]');
    const tagEl = el.querySelector('[data-el="net-tag"]');
    const btn = el.querySelector('[data-act="net-test"]');
    if (!msEl || !tagEl) return;
    const net = state.net || { state: 'idle' };
    if (btn) {
      btn.textContent = net.state === 'busy' ? '测量中…' : '测一次';
      btn.disabled = net.state === 'busy';
      btn.style.opacity = net.state === 'busy' ? '.6' : '1';
    }
    if (net.state === 'ok') {
      const tier = netTierOf(net.ms);
      msEl.textContent = net.ms + ' ms';
      msEl.style.color = tier.color;
      const s = (net.samples || []).join(' / ');
      tagEl.textContent = `（${tier.label}${s ? ' · ' + s : ''}）`;
      tagEl.style.color = '#6b7280';
    } else if (net.state === 'busy') {
      msEl.textContent = '…';
      msEl.style.color = '#60a5fa';
      tagEl.textContent = '测量中';
    } else if (net.state === 'timeout') {
      msEl.textContent = '超时';
      msEl.style.color = '#f87171';
      tagEl.textContent = '连不上或太慢';
    } else if (net.state === 'offline') {
      msEl.textContent = '离线';
      msEl.style.color = '#9ca3af';
      tagEl.textContent = '网络已断开';
    } else {
      msEl.textContent = '未测';
      msEl.style.color = '#6b7280';
      tagEl.textContent = '点右边测一次';
    }
  }

  function closeTierMenu() {
    if (tierMenuOff) {
      document.removeEventListener('mousedown', tierMenuOff, true);
      tierMenuOff = null;
    }
    if (tierMenuEl) {
      tierMenuEl.remove();
      tierMenuEl = null;
    }
  }

  function openTierMenu(kind, anchor) {
    closeTierMenu();
    // 菜单自己的字号在这里算死：拖动字号滑条时菜单不跟着变，关掉重开才同步（用户要求）
    const k = (n) => pxOf(kind, n);
    const curFont = fontPxOf(kind);
    const curBar = barMult();
    const menu = document.createElement('div');
    menu.className = UI_CLASS;
    menu.setAttribute('data-tier-menu', kind);
    menu.setAttribute('data-menu-font', String(curFont)); // 冻结时的字号，测试/排查用
    Object.assign(menu.style, {
      position: 'fixed',
      zIndex: parentZPlus1(winEl(kind)),
      minWidth: k(196) + 'px',
      padding: k(6) + 'px',
      borderRadius: k(9) + 'px',
      background: 'rgb(32,35,43)',
      border: '1px solid rgba(255,255,255,0.16)',
      boxShadow: '0 12px 30px rgba(0,0,0,0.5)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: k(12) + 'px',
      color: '#f3f4f6',
    });
    const btnStyle = (active) =>
      `display:flex;align-items:center;justify-content:center;padding:${k(5)}px 0;border-radius:${k(6)}px;cursor:pointer;font-family:inherit;font-size:${k(11)}px;` +
      `border:${active ? '1px solid rgba(96,165,250,0.9)' : '1px solid rgba(255,255,255,0.14)'};` +
      `background:${active ? 'rgba(59,130,246,0.28)' : 'rgba(255,255,255,0.05)'};` +
      `color:${active ? '#bfdbfe' : '#e5e7eb'};`;
    const stepBtn = (key, dir, edge) => {
      const icon =
        dir < 0
          ? '<rect x="1.6" y="4.2" width="6.8" height="1.6" rx="0.8" fill="currentColor"/>'
          : '<rect x="1.6" y="4.2" width="6.8" height="1.6" rx="0.8" fill="currentColor"/><rect x="4.2" y="1.6" width="1.6" height="6.8" rx="0.8" fill="currentColor"/>';
      return `<button data-menu-step="${key}" data-dir="${dir}"${edge ? ' disabled' : ''}
        style="flex:none;width:${k(18)}px;height:${k(18)}px;display:inline-flex;align-items:center;justify-content:center;padding:0;border-radius:${k(5)}px;border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.06);color:#e5e7eb;cursor:pointer;${edge ? 'opacity:.35;cursor:not-allowed;' : ''}">
        <svg width="${k(10)}" height="${k(10)}" viewBox="0 0 10 10">${icon}</svg></button>`;
    };
    const sliderRow = (key, label, min, max, step, value, text, title) =>
      `<div data-menu-row="${key}" title="${title}" style="display:flex;align-items:center;gap:${k(4)}px;margin-top:${k(4)}px;">
        <span style="flex:none;width:${k(30)}px;color:#9ca3af;font-size:${k(10)}px;">${label}</span>
        ${stepBtn(key, -1, Number(value) <= Number(min))}
        <input data-menu-range="${key}" type="range" min="${min}" max="${max}" step="${step}" value="${value}"
          style="flex:1;min-width:0;accent-color:#3b82f6;cursor:pointer;" />
        ${stepBtn(key, 1, Number(value) >= Number(max))}
        <span data-menu-readout="${key}" style="flex:none;width:${k(40)}px;text-align:right;color:#bfdbfe;font-size:${k(10)}px;">${text}</span>
      </div>`;
    const section = (text) => `<div style="margin-top:${k(9)}px;font-size:${k(10)}px;color:#9ca3af;padding:0 0 ${k(4)}px;">${text}</div>`;
    const fontRow = sliderRow('fontPx', '字号', FONT_MIN, FONT_MAX, FONT_STEP, curFont, `${curFont}px`, `窗口字号 ${FONT_MIN}~${FONT_MAX}px`);
    const barRow =
      kind === 'panel'
        ? section('拖拽条高度（三窗共用）') +
          sliderRow('barMult', '高度', BAR_MULT_MIN, BAR_MULT_MAX, BAR_MULT_STEP, curBar, barMultLabel(curBar), `${BAR_MULT_MIN}×~${BAR_MULT_MAX}×，步进 ${BAR_MULT_STEP}`)
        : '';
    const smallRows =
      kind === 'panel'
        ? section('小字字号（20px 档基准）') +
          SMALL_TEXT_KEYS.map((key) => {
            const spec = SMALL_TEXT_SPEC[key];
            const v = smallTextPx(key);
            return sliderRow(key, spec.label, SMALL_TEXT_MIN, SMALL_TEXT_MAX, SMALL_TEXT_STEP, v, `${v}px`, spec.title);
          }).join('')
        : '';
    const numRow =
      kind === 'own'
        ? `<div style="margin-top:${k(9)}px;font-size:${k(10)}px;color:#9ca3af;padding:0 0 ${k(4)}px;">人气显示</div>` +
          `<div style="display:grid;grid-template-columns:1fr 1fr;gap:${k(4)}px;">
             <button data-numfmt="0" title="省略，如 96.8万" style="${btnStyle(!pref.numFull)}">省略</button>
             <button data-numfmt="1" title="完整，如 967,546" style="${btnStyle(!!pref.numFull)}">完整</button>
           </div>`
        : '';
    const logRow =
      kind === 'notices'
        ? `<div style="margin-top:${k(9)}px;font-size:${k(10)}px;color:#9ca3af;padding:0 0 ${k(4)}px;">提醒日志（共 ${(state.noticeLog || []).length} 条）</div>` +
          `<button data-export-log="1" style="width:100%;display:flex;align-items:center;justify-content:center;padding:${k(6)}px 0;border-radius:${k(6)}px;cursor:pointer;font-family:inherit;font-size:${k(11)}px;border:1px solid rgba(96,165,250,0.65);background:rgba(59,130,246,0.24);color:#bfdbfe;">导出 .txt</button>`
        : '';
    menu.innerHTML =
      `<div style="font-size:${k(10)}px;color:#9ca3af;padding:0 0 ${k(4)}px;">窗口字号</div>` + fontRow + numRow + barRow + smallRows + logRow;

    document.body.appendChild(menu);
    placeMenuOutsideWindow(menu, anchor, winEl(kind));

    const rangeEl = (key) => menu.querySelector(`input[data-menu-range="${key}"]`);

    // 只刷新读数与 ± 按钮的置灰状态，**绝不重建菜单**（菜单字号必须冻结）
    function syncRow(key, text) {
      const ro = menu.querySelector(`[data-menu-readout="${key}"]`);
      if (ro && text != null) ro.textContent = text;
      const rg = rangeEl(key);
      if (!rg) return;
      const v = Number(rg.value);
      for (const b of Array.from(menu.querySelectorAll(`button[data-menu-step="${key}"]`))) {
        const dir = Number(b.getAttribute('data-dir'));
        const edge = dir < 0 ? v <= Number(rg.min) : v >= Number(rg.max);
        b.disabled = edge;
        b.style.opacity = edge ? '.35' : '1';
        b.style.cursor = edge ? 'not-allowed' : 'pointer';
      }
    }

    // 拖动/点 ± 都走这里：主面板即时变，菜单自身不动
    function applyRow(key, raw) {
      if (key === 'fontPx') {
        const v = snapNum(raw, FONT_DEFAULT, FONT_MIN, FONT_MAX, FONT_STEP);
        queueFontPx(kind, v);
        syncRow(key, `${v}px`);
        return { key, value: v, text: `${v}px` };
      }
      if (key === 'barMult') {
        const v = setDragBar(raw);
        syncRow(key, barMultLabel(v));
        return { key, value: v, text: barMultLabel(v) };
      }
      if (SMALL_TEXT_SPEC[key]) {
        const v = setSmallText(key, raw);
        syncRow(key, `${v}px`);
        return { key, value: v, text: `${v}px` };
      }
      return null;
    }

    menu.addEventListener('input', (e) => {
      const rg = e.target.closest('input[data-menu-range]');
      if (!rg) return;
      const key = rg.getAttribute('data-menu-range');
      applyRow(key, Number(rg.value));
    });

    // 松手（change）时给一句状态提示，并确保最终值已落盘
    menu.addEventListener('change', (e) => {
      const rg = e.target.closest('input[data-menu-range]');
      if (!rg) return;
      const key = rg.getAttribute('data-menu-range');
      if (key === 'fontPx') {
        const v = applyFontPx(kind, Number(rg.value));
        setStatus(`「${WIN_TITLES[kind]}」字号：${v}px`);
      } else if (key === 'barMult') {
        const v = setDragBar(Number(rg.value));
        setStatus(`拖拽条高度：${barMultLabel(v)}（${fontPxOf(kind)}px 档 ${barHeightOf(kind)}px）`);
      } else if (SMALL_TEXT_SPEC[key]) {
        const v = setSmallText(key, Number(rg.value));
        setStatus(`小字字号：${SMALL_TEXT_SPEC[key].label} ${v}px`);
      }
    });

    menu.addEventListener('click', (e) => {
      const sb = e.target.closest('button[data-menu-step]');
      if (sb) {
        e.stopPropagation();
        const key = sb.getAttribute('data-menu-step');
        const rg = rangeEl(key);
        if (!rg) return;
        const step = Number(rg.step) || 1;
        const dir = Number(sb.getAttribute('data-dir')) < 0 ? -1 : 1;
        const next = snapNum(Number(rg.value) + dir * step, Number(rg.value), Number(rg.min), Number(rg.max), step);
        rg.value = String(next);
        applyRow(key, next);
        if (key === 'fontPx') setStatus(`「${WIN_TITLES[kind]}」字号：${next}px`);
        else if (key === 'barMult') setStatus(`拖拽条高度：${barMultLabel(next)}（${fontPxOf(kind)}px 档 ${barHeightOf(kind)}px）`);
        else if (SMALL_TEXT_SPEC[key]) setStatus(`小字字号：${SMALL_TEXT_SPEC[key].label} ${next}px`);
        return;
      }
      const nb = e.target.closest('button[data-numfmt]');
      if (nb) {
        e.stopPropagation();
        pref.numFull = nb.getAttribute('data-numfmt') === '1';
        writePrefRaw(pref);
        closeTierMenu();
        closeAllMissDetails();
        renderUI();
        setStatusNotice(pref.numFull ? '人气改为完整显示' : '人气改为省略显示', 4000);
        return;
      }
      // fixed9：提醒窗三杠菜单里的「导出 .txt」
      const ex = e.target.closest('button[data-export-log]');
      if (ex) {
        e.stopPropagation();
        closeTierMenu();
        exportNoticeLog();
      }
    });
    tierMenuEl = menu;
    tierMenuOff = (e) => {
      if (menu.contains(e.target)) return;
      closeTierMenu();
    };
    setTimeout(() => document.addEventListener('mousedown', tierMenuOff, true), 0);
  }

  // 字号滑条拖动时节流重建（内联尺寸全要重算）；菜单本身不重建，保持冻结
  let fontPxTimer = null;
  let fontPxPending = null;

  function queueFontPx(kind, px) {
    fontPxPending = { kind, px };
    if (fontPxTimer) return;
    fontPxTimer = setTimeout(() => {
      fontPxTimer = null;
      const p = fontPxPending;
      fontPxPending = null;
      if (p) applyFontPx(p.kind, p.px);
    }, 80);
  }

  function applyFontPx(kind, px) {
    const v = snapNum(px, FONT_DEFAULT, FONT_MIN, FONT_MAX, FONT_STEP);
    winPref(kind).fontPx = v;
    writePrefRaw(pref);
    rebuildWindow(kind);
    renderUI();
    // 窗口重建后 z 变高，把冻结的菜单重新抬到它上面（位置不动）
    if (tierMenuEl && tierMenuEl.getAttribute('data-tier-menu') === kind) {
      tierMenuEl.style.zIndex = parentZPlus1(winEl(kind));
    }
    return v;
  }

  function setTier(kind, px) {
    const v = applyFontPx(kind, px);
    setStatus(`「${WIN_TITLES[kind]}」字号：${v}px`);
    return v;
  }

  // --- 人气字号弹出面板（贴主面板右侧，放不下翻左侧） ---

  let popSizeEl = null;
  let popSizeOff = null;

  function closePopSize() {
    if (popSizeOff) {
      document.removeEventListener('mousedown', popSizeOff, true);
      popSizeOff = null;
    }
    if (popSizeEl) {
      popSizeEl.remove();
      popSizeEl = null;
    }
  }

  function popSizeRowHtml(title, part, pxList, cur, k) {
    const buttons = pxList
      .map(
        (px, i) =>
          `<button data-pop="${part}" data-pop-idx="${i}" style="display:flex;align-items:center;justify-content:center;padding:${k(5)}px 0;border-radius:${k(6)}px;cursor:pointer;font-family:inherit;font-size:${k(10)}px;` +
          `border:${i === cur ? '1px solid rgba(96,165,250,0.9)' : '1px solid rgba(255,255,255,0.14)'};` +
          `background:${i === cur ? 'rgba(59,130,246,0.28)' : 'rgba(255,255,255,0.05)'};` +
          `color:${i === cur ? '#bfdbfe' : '#e5e7eb'};">${px}</button>`
      )
      .join('');
    return `<div style="font-size:${k(10)}px;color:#9ca3af;padding:${k(6)}px 0 ${k(4)}px;">${title}</div>
      <div style="display:grid;grid-template-columns:repeat(${pxList.length},1fr);gap:${k(4)}px;">${buttons}</div>`;
  }

  function popSizeHtml(k) {
    const p = pref.pop || {};
    const pct = Math.min(POP_WIDTH_MAX, Math.max(POP_WIDTH_MIN, Number(p.widthPct) || 100));
    return (
      popSizeRowHtml('小标题（px）', 'label', POP_LABEL_PX, p.label || 0, k) +
      popSizeRowHtml('人气数值（px）', 'value', POP_VALUE_PX, p.value || 0, k) +
      popSizeRowHtml('计算公式（px）', 'formula', POP_FORMULA_PX, p.formula || 0, k) +
      `<div style="font-size:${k(10)}px;color:#9ca3af;padding:${k(6)}px 0 ${k(4)}px;">浮层宽度</div>
       <div style="display:flex;align-items:center;gap:${k(8)}px;">
         <input data-pop-width type="range" min="${POP_WIDTH_MIN}" max="${POP_WIDTH_MAX}" step="5" value="${pct}"
           style="flex:1;min-width:0;accent-color:#3b82f6;cursor:pointer;" />
         <span data-pop-width-label style="flex:none;width:${k(40)}px;text-align:right;color:#bfdbfe;font-size:${k(11)}px;">${pct}%</span>
       </div>`
    );
  }

  function renderPopSizeMenu() {
    if (!popSizeEl) return;
    const k = (n) => pxOf('panel', n);
    popSizeEl.innerHTML = popSizeHtml(k);
  }

  // 把浮层贴在某个窗口旁边：优先右侧；右侧会压住别的窗口就翻左侧（哪怕左侧压到别的窗，
  // 也比压住你正在操作的那个窗口好）；两边都放不下才夹回视口。
  function placeBeside(anchorRect, el) {
    const mr = el.getBoundingClientRect();
    const others = Array.from(document.querySelectorAll('.' + UI_CLASS))
      .filter((w) => w !== el)
      .map((w) => w.getBoundingClientRect())
      .filter((r) => r.width >= 40);
    const overlapArea = (left, top, r) => {
      const x = Math.min(left + mr.width, r.right) - Math.max(left, r.left);
      const y = Math.min(top + mr.height, r.bottom) - Math.max(top, r.top);
      return x > 2 && y > 2 ? x * y : 0;
    };
    const fitsViewport = (left) => left >= 6 && left + mr.width <= window.innerWidth - 6;
    let top = anchorRect.top;
    if (top + mr.height > window.innerHeight - 6) top = Math.max(6, window.innerHeight - mr.height - 6);
    const cands = [anchorRect.right + 8, anchorRect.left - mr.width - 8].filter(fitsViewport);
    if (!cands.length) cands.push(Math.max(6, Math.min(anchorRect.right + 8, window.innerWidth - mr.width - 6)));
    let best = cands[0];
    let bestScore = Infinity;
    for (const c of cands) {
      const score = others.reduce((acc, r) => acc + overlapArea(c, top, r), 0);
      if (score < bestScore - 1) { bestScore = score; best = c; }
    }
    el.style.left = Math.round(best) + 'px';
    el.style.top = Math.round(top) + 'px';
  }

  // --- 礼物码弹出面板（与「人气字号」同一套贴边逻辑） ---

  let giftEl = null;
  let giftOff = null;

  function giftHtml(k) {
    return `<div style="font-size:${k(11)}px;color:#d1d5db;margin-bottom:${k(6)}px;font-weight:600;">礼物码生成器（真实主播 UID）</div>
      <div style="display:flex;gap:${k(5)}px;">
        <input data-el="uid-input" type="text" inputmode="numeric" placeholder="输入 B 站 UID" style="flex:1;min-width:0;padding:${k(5)}px ${k(7)}px;border-radius:${k(6)}px;border:1px solid rgba(255,255,255,0.18);background:rgba(0,0,0,0.35);color:#fff;font-size:${k(11)}px;outline:none;" />
        <button data-act="gen-code" style="padding:${k(5)}px ${k(9)}px;border-radius:${k(6)}px;border:1px solid rgba(59,130,246,0.5);background:rgba(59,130,246,0.22);color:#bfdbfe;font-size:${k(12)}px;cursor:pointer;white-space:nowrap;">生成</button>
      </div>
      <div data-el="code-row" style="display:none;margin-top:${k(6)}px;align-items:center;gap:${k(5)}px;">
        <input data-el="code-output" type="text" readonly style="flex:1;min-width:0;padding:${k(4)}px ${k(6)}px;border-radius:${k(6)}px;border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.06);color:#93c5fd;font-family:ui-monospace,monospace;font-size:${k(11)}px;outline:none;" />
        <button data-act="copy-code" style="padding:${k(4)}px ${k(8)}px;border-radius:${k(6)}px;border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.1);color:#fff;font-size:${k(12)}px;cursor:pointer;white-space:nowrap;">复制</button>
      </div>`;
  }

  function closeGift() {
    if (giftOff) {
      document.removeEventListener('mousedown', giftOff, true);
      giftOff = null;
    }
    if (giftEl) {
      giftEl.remove();
      giftEl = null;
    }
  }

  function openGift() {
    closeGift();
    closePopSize();
    closeTierMenu();
    const k = (n) => pxOf('panel', n);
    const el = document.createElement('div');
    el.className = UI_CLASS;
    el.setAttribute('data-gift-panel', '1');
    Object.assign(el.style, {
      position: 'fixed',
      zIndex: parentZPlus1(winEl('panel')),
      minWidth: k(230) + 'px',
      padding: `${k(10)}px ${k(12)}px`,
      borderRadius: k(9) + 'px',
      background: 'rgb(32,35,43)',
      border: '1px solid rgba(255,255,255,0.16)',
      boxShadow: '0 12px 30px rgba(0,0,0,0.5)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: k(12) + 'px',
      color: '#f3f4f6',
    });
    el.innerHTML = giftHtml(k);
    document.body.appendChild(el);

    el.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      const act = b.getAttribute('data-act');
      if (act === 'gen-code') {
        triggerGenerate(el);
      } else if (act === 'copy-code') {
        const out = el.querySelector('[data-el="code-output"]');
        if (out && out.value) {
          copyText(out.value)
            .then(() => setStatusNotice('已复制礼物码到剪贴板', 8000))
            .catch(() => setStatusNotice('复制失败，请手动选中复制', 8000));
        }
      }
    });

    const input = el.querySelector('[data-el="uid-input"]');
    if (input) {
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          triggerGenerate(el);
        }
      });
      input.addEventListener('keyup', (e) => e.stopPropagation());
    }

    const panel = winEl('panel');
    const pr = panel ? panel.getBoundingClientRect() : { right: window.innerWidth - 16, left: window.innerWidth - 280, top: 100 };
    placeBeside(pr, el);

    giftEl = el;
    giftOff = (e) => {
      if (el.contains(e.target)) return;
      if (e.target.closest && e.target.closest('button[data-act="gift"]')) return;
      closeGift();
    };
    setTimeout(() => document.addEventListener('mousedown', giftOff, true), 0);
  }

  function openPopSize() {
    closePopSize();
    closeGift();
    closeTierMenu();
    const k = (n) => pxOf('panel', n);
    const el = document.createElement('div');
    el.className = UI_CLASS;
    el.setAttribute('data-pop-size', '1');
    Object.assign(el.style, {
      position: 'fixed',
      zIndex: parentZPlus1(winEl('panel')),
      minWidth: k(210) + 'px',
      padding: `${k(4)}px ${k(8)}px ${k(8)}px`,
      borderRadius: k(9) + 'px',
      background: 'rgb(32,35,43)',
      border: '1px solid rgba(255,255,255,0.16)',
      boxShadow: '0 12px 30px rgba(0,0,0,0.5)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: k(12) + 'px',
      color: '#f3f4f6',
    });
    el.innerHTML = popSizeHtml(k);
    document.body.appendChild(el);

    // 贴主面板：优先右侧，右侧会压住别的窗口或放不下则翻到左侧
    const panel = winEl('panel');
    const pr = panel ? panel.getBoundingClientRect() : { right: window.innerWidth - 16, left: window.innerWidth - 280, top: 100 };
    placeBeside(pr, el);

    el.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-pop]');
      if (!b) return;
      e.stopPropagation();
      setPopSize(b.getAttribute('data-pop'), parseInt(b.getAttribute('data-pop-idx'), 10));
    });

    // 浮层宽度滑杆：拖动实时生效
    el.addEventListener('input', (e) => {
      const range = e.target.closest('input[data-pop-width]');
      if (!range) return;
      const v = Math.min(POP_WIDTH_MAX, Math.max(POP_WIDTH_MIN, parseInt(range.value, 10) || 100));
      if (!pref.pop) pref.pop = {};
      pref.pop.widthPct = v;
      writePrefRaw(pref);
      const lab = el.querySelector('[data-pop-width-label]');
      if (lab) lab.textContent = v + '%';
      popLastKey = '';
      updateExactPop();
    });

    popSizeEl = el;
    popSizeOff = (e) => {
      if (el.contains(e.target)) return;
      if (e.target.closest && e.target.closest('button[data-act="pop-size"]')) return;
      closePopSize();
    };
    setTimeout(() => document.addEventListener('mousedown', popSizeOff, true), 0);
  }

  // --- 窗口骨架 ---

  function titleBarHtml(kind) {
    const k = (n) => pxOf(kind, n);
    const barH = barHeightOf(kind);
    const icon = barIconPx(kind);
    return `<div data-el="dragbar" style="height:${barH}px;display:flex;align-items:center;gap:${k(6)}px;padding:0 ${k(8)}px;background:rgba(255,255,255,0.05);cursor:grab;user-select:none;">
      <button data-act="menu" title="窗口字号 / 拖拽条" style="flex:none;display:inline-flex;align-items:center;justify-content:center;background:none;border:none;cursor:pointer;padding:${k(4)}px;border-radius:${k(4)}px;">
        <svg width="${icon}" height="${icon}" viewBox="0 0 14 14" fill="#c3c8d4"><rect x="1" y="2.6" width="12" height="1.7" rx="0.85"/><rect x="1" y="6.1" width="12" height="1.7" rx="0.85"/><rect x="1" y="9.6" width="12" height="1.7" rx="0.85"/></svg>
      </button>
      <span data-el="title" style="flex:1;min-width:0;font-size:${k(12)}px;font-weight:600;color:#e5e7eb;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${WIN_TITLES[kind]}</span>
      <span data-el="mini-dot" style="display:none;flex:none;width:${k(6)}px;height:${k(6)}px;border-radius:50%;background:#ef4444;"></span>
      <button data-act="min" title="最小化" style="flex:none;display:inline-flex;align-items:center;justify-content:center;background:none;border:none;cursor:pointer;padding:${k(4)}px ${k(5)}px;">
        <svg width="${icon}" height="${icon}" viewBox="0 0 12 12"><rect x="2" y="5.2" width="8" height="1.6" rx="0.8" fill="#9ca3af"/></svg>
      </button>
      <button data-act="restore" title="还原" style="display:none;flex:none;align-items:center;justify-content:center;background:none;border:none;cursor:pointer;padding:${k(4)}px ${k(5)}px;">
        <svg width="${icon}" height="${icon}" viewBox="0 0 12 12" fill="none" stroke="#9ca3af" stroke-width="1.4"><rect x="2" y="2" width="8" height="8" rx="1.5"/></svg>
      </button>
    </div>`;
  }

  // fixed9：主面板三列重排。左列 148px（20px 档）+ 两个「各占 2 个小按钮高」的大按钮，
  // 中/右两列各 4 行单行小按钮；底部 1px 分隔线 + 统计信息块。
  // 版式数字都是 20px 档 1:1 的实测值，其它字号档用 u() 等比缩放。
  function panelBodyHtml(kind) {
    const k = (n) => pxOf(kind, n);
    const u = (n) => Math.round((n * fontPxOf(kind)) / 20);
    // 小字四组走单独的滑条（20px 档基准），不再写死 10/11/12
    const st = (key) => smallTextPx(key, kind);
    const gap = u(8);
    const rowH = u(44);
    const smallCss =
      `box-sizing:border-box;height:100%;padding:0 ${u(6)}px;border-radius:${u(8)}px;cursor:pointer;font-family:inherit;` +
      `display:flex;align-items:center;justify-content:center;min-width:0;overflow:hidden;white-space:nowrap;` +
      `border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.08);color:#e6e8ef;` +
      `font-size:${u(14)}px;font-weight:600;`;
    const small = (act, label, extra = '') =>
      `<button data-act="${act}" style="${smallCss}${extra}">` +
      `<span data-fit="1" data-fs="${u(14)}" style="display:block;white-space:nowrap;">${label}</span></button>`;
    const bigCss =
      `box-sizing:border-box;height:100%;padding:${u(10)}px ${u(12)}px;border-radius:${u(9)}px;cursor:pointer;font-family:inherit;` +
      `display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:${u(4)}px;` +
      `overflow:hidden;text-align:left;`;
    const statCell = (label, numKey, subKey, suffix) =>
      `<div style="min-width:0;">
        <div data-small="statLabel" style="font-size:${st('statLabel')}px;color:#969baa;white-space:nowrap;">${label}</div>
        <div data-stat="${numKey}" style="font-size:${u(22)}px;font-weight:700;color:#f0f2f8;line-height:1.2;">0</div>
        <div data-stat-sub="${subKey}" data-suffix="${suffix}" data-small="goldSub" style="font-size:${st('goldSub')}px;color:#969baa;white-space:nowrap;">0${suffix}</div>
      </div>`;
    const chipCss =
      `flex:1;min-width:0;height:${u(26)}px;padding:0 ${u(4)}px;border-radius:${u(6)}px;cursor:pointer;font-family:inherit;` +
      `border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.06);color:#cbd5e1;` +
      `font-size:${u(11)}px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`;
    const chip = (key, label) => `<button data-level="${key}" style="${chipCss}">${label}</button>`;
    const CHIP_LABELS = { all: '全部', title: '条', capsule: '胶囊', icon: '图标' };
    const chipList = () =>
      ['all', 'title', 'capsule', 'icon']
        .filter((key) => key !== bigMinOf())
        .map((key) => chip(key, CHIP_LABELS[key]))
        .join('');
    return `<div data-el="body" style="padding:${k(12)}px;">
      <div data-el="notice" style="display:none;margin-bottom:${k(8)}px;padding:${k(6)}px ${k(8)}px;border-radius:${k(8)}px;background:rgba(59,130,246,0.20);border:1px solid rgba(96,165,250,0.55);color:#dbeafe;word-break:break-word;"></div>
      <div data-el="status" style="margin-bottom:${k(8)}px;padding:${k(6)}px ${k(8)}px;border-radius:${k(8)}px;background:rgba(255,255,255,0.07);color:#e5e7eb;word-break:break-word;">就绪</div>
      <div data-el="grid" style="display:grid;grid-template-columns:${u(148)}px minmax(0,1fr) minmax(0,1fr);grid-auto-rows:${rowH}px;gap:${gap}px;">
        <button data-act="auto" style="grid-column:1;grid-row:1 / span 2;${bigCss}border:1px solid rgba(96,165,250,0.85);background:#2563eb;">
          <span data-el="auto-title" style="display:block;font-size:${u(16)}px;font-weight:700;color:#fff;white-space:nowrap;">全自动挂机</span>
          <span data-el="auto-sub" data-small="bigSub" style="display:block;max-width:100%;font-size:${st('bigSub')}px;color:rgba(219,234,254,0.92);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">未运行 · 点击开始</span>
        </button>
        <button data-act="minimize-all" style="grid-column:1;grid-row:3 / span 2;${bigCss}border:1px solid rgba(255,255,255,0.22);background:rgba(255,255,255,0.06);">
          <span data-el="minall-title" style="display:block;font-size:${u(16)}px;font-weight:700;color:#93c5fd;white-space:nowrap;">${bigMinOf() === 'all' ? '全部最小化' : BIG_MIN_TEXT[bigMinOf()]}</span>
          <span data-el="minall-sub" data-small="bigSub" style="display:block;max-width:100%;font-size:${st('bigSub')}px;color:#969baa;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${bigMinOf() === 'all' ? '再点一次全部还原' : '双击档位可换回'}</span>
        </button>
        ${small('single', '单项功能', 'grid-column:2;grid-row:1;')}
        ${small('gift', '礼物码生成', 'grid-column:3;grid-row:1;')}
        ${small('archive', '存档管理', 'grid-column:2;grid-row:2;')}
        ${small('stop', 'STOP', 'grid-column:3;grid-row:2;border:1px solid #ef4444;background:rgba(239,68,68,0.16);color:#fca5a5;')}
        ${small('pop-size', '人气字号', 'grid-column:2 / span 2;grid-row:3;')}
        <div data-el="minlevel-row" style="grid-column:2 / span 2;grid-row:4;display:flex;align-items:center;gap:${u(6)}px;min-width:0;">
          <span data-small="statLabel" style="flex:none;font-size:${st('statLabel')}px;color:#969baa;white-space:nowrap;">最小化档</span>
          ${chipList()}
        </div>
      </div>
      <div data-el="net" style="margin-top:${u(12)}px;border-top:1px solid rgba(255,255,255,0.16);padding-top:${u(9)}px;display:flex;align-items:center;gap:${u(8)}px;">
        <span data-small="statLabel" style="flex:none;font-size:${st('statLabel')}px;font-weight:600;color:#c8ccd6;white-space:nowrap;">网络延迟</span>
        <span data-el="net-val" style="flex:1;min-width:0;display:flex;align-items:baseline;gap:${u(4)}px;white-space:nowrap;overflow:hidden;">
          <span data-el="net-ms" style="font-size:${u(15)}px;font-weight:700;color:#6b7280;">未测</span>
          <span data-el="net-tag" data-small="goldSub" style="font-size:${st('goldSub')}px;color:#6b7280;">点右边测一次</span>
        </span>
        <button data-act="net-test" style="flex:none;padding:${u(4)}px ${u(9)}px;border-radius:${u(7)}px;border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.08);color:#e6e8ef;font-family:inherit;font-size:${u(11)}px;font-weight:600;cursor:pointer;white-space:nowrap;">测一次</button>
      </div>
      <div style="margin-top:${u(14)}px;border-top:1px solid rgba(255,255,255,0.16);padding-top:${u(10)}px;display:flex;align-items:center;gap:${u(8)}px;">
        <div data-small="statTitle" style="flex:none;width:${u(66)}px;font-size:${st('statTitle')}px;font-weight:600;color:#c8ccd6;white-space:nowrap;">统计信息</div>
        <div style="flex:1;min-width:0;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:${u(6)}px;">
          ${statCell('领包', 'marketClaimed', 'marketGold', ' GOLD')}
          ${statCell('宝箱', 'chestsOpened', 'chestGold', ' GOLD')}
          ${statCell('开包', 'packsOpened', 'highRarity', ' High Rarity')}
        </div>
      </div>
    </div>`;
  }

  function noticesBodyHtml(kind) {
    const k = (n) => pxOf(kind, n);
    return `<div data-el="body" style="padding:${k(12)}px;">
      <div data-el="notice-empty" style="color:#9ca3af;font-size:${k(11)}px;padding:${k(6)}px 0;">暂无高罕提醒</div>
      <div data-el="notice-list" style="display:none;flex-direction:column;gap:${k(4)}px;max-height:${k(360)}px;overflow-y:auto;"></div>
      <div style="margin-top:${k(8)}px;color:#6b7280;font-size:${k(10)}px;">双击条目删除 · 右侧按钮跳转</div>
    </div>`;
  }

  function ownBodyHtml(kind) {
    const k = (n) => pxOf(kind, n);
    return `<div data-el="body" style="padding:${k(12)}px;">
      <button data-act="own" style="width:100%;padding:${k(6)}px ${k(8)}px;border-radius:${k(8)}px;border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.08);color:#fff;font-size:${k(12)}px;cursor:pointer;">刷新数据</button>
      <div data-el="own-empty" style="margin-top:${k(8)}px;color:#9ca3af;font-size:${k(11)}px;">尚未查询</div>
      <div data-el="own-box" style="display:none;margin-top:${k(8)}px;">
        <div data-el="own-summary" style="font-size:${k(11)}px;line-height:1.6;"></div>
      </div>
    </div>`;
  }

  function bodyHtml(kind) {
    if (kind === 'notices') return noticesBodyHtml(kind);
    if (kind === 'own') return ownBodyHtml(kind);
    return panelBodyHtml(kind);
  }

  // --- 层级管理：点击哪个窗口，哪个就置顶（Windows 式） ---

  const Z_BASE = 20000;
  let zSeq = Z_BASE;

  function raiseEl(el) {
    if (!el) return;
    zSeq += 1;
    el.style.zIndex = String(zSeq);
  }

  // 弹层：母体层级 + 1（B3）
  function parentZPlus1(hostEl) {
    const z = hostEl ? parseInt(hostEl.style.zIndex, 10) : NaN;
    return String((Number.isFinite(z) ? z : Z_BASE) + 1);
  }

  let raiseBound = false;
  function initRaiseOnClick() {
    if (raiseBound) return;
    raiseBound = true;
    document.addEventListener('pointerdown', (e) => {
      const el = e.target && e.target.closest ? e.target.closest('[data-raisable]') : null;
      if (el) raiseEl(el);
    }, true);
  }

  function createWindow(kind) {
    const k = (n) => pxOf(kind, n);
    const el = document.createElement('div');
    el.id = WIN_IDS[kind];
    el.className = UI_CLASS;
    el.setAttribute('data-win', kind);
    el.setAttribute('data-raisable', '1');
    Object.assign(el.style, {
      position: 'fixed',
      width: k(BASE_WIDTH) + 'px',
      padding: '0',
      overflow: 'hidden',
      borderRadius: k(12) + 'px',
      background: 'rgba(20,22,28,0.94)',
      color: '#f3f4f6',
      border: '1px solid rgba(255,255,255,0.14)',
      boxShadow: '0 10px 28px rgba(0,0,0,0.35)',
      backdropFilter: 'blur(8px)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: k(12) + 'px',
      lineHeight: '1.45',
    });
    el.innerHTML = titleBarHtml(kind) + bodyHtml(kind);

    el.addEventListener('click', (e) => onWindowClick(kind, el, e));
    el.addEventListener('dblclick', (e) => {
      if (kind !== 'notices') return;
      if (e.target.closest('[data-nid-jump]')) return;
      const row = e.target.closest('[data-nid]');
      if (row) deleteNotice(row.getAttribute('data-nid'));
    });
    document.body.appendChild(el);
    raiseEl(el);
    initWindowDrag(kind, el);
    applyWindowPref(kind, el);
    return el;
  }

  // fixed9：全部最小化 / 全部还原——三个主窗 + 两个名单 + 所有详情卡一起收/放。
  // 状态只放内存（不落盘）；位置一律沿用现有的位置记忆，收起时不动任何 left/top。
  function setAllMinimized(min) {
    state.allMin = !!min;
    for (const kind of WIN_KINDS) {
      const el = winEl(kind);
      if (el) setMinimized(kind, el, min, false);
    }
    for (const m of ['missing', 'owned']) {
      const rec = listPanels[m];
      if (rec) setListMinimized(rec, m, min);
    }
    for (const card of missDetailEls.values()) setDetailMinimized(card, min);
    renderUI();
    setStatus(min ? '所有窗口已收起（点标题栏的还原键可展开）' : '所有窗口已还原');
  }

  function onWindowClick(kind, el, e) {
    const chipEl = e.target.closest('[data-level]');
    if (chipEl) {
      onLevelChip(chipEl);
      return;
    }
    const actBtn = e.target.closest('button[data-act]');
    if (actBtn) {
      const act = actBtn.getAttribute('data-act');
      if (act === 'menu') {
        e.stopPropagation();
        openTierMenu(kind, actBtn);
        return;
      }
      if (act === 'min') {
        setMinimized(kind, el, true);
        renderUI();
        return;
      }
      if (act === 'restore') {
        setMinimized(kind, el, false);
        renderUI();
        return;
      }
    }

    if (kind === 'notices') {
      const jumpBtn = e.target.closest('[data-nid-jump]');
      if (jumpBtn) {
        e.stopPropagation();
        openNoticeJumpMenu(jumpBtn);
      }
      return;
    }

    if (kind === 'own') {
      const missEl = e.target.closest('[data-miss]');
      if (missEl) {
        handleMissingClick(missEl);
        return;
      }
      if (actBtn && actBtn.getAttribute('data-act') === 'own') {
        if (actBtn.disabled) return;
        actBtn.disabled = true;
        actBtn.textContent = '查询中...';
        checkOwnership()
          .then((data) => {
            state.ownership = data;
            closeAllMissDetails();
            for (const m of ['missing', 'owned']) if (listPanels[m]) renderListPanel(m, true);
            setStatus('高罕持有度已更新');
          })
          .catch((err) => setStatus(`持有度查询失败: ${err?.message || err}`))
          .finally(() => {
            actBtn.disabled = false;
            actBtn.textContent = '刷新数据';
            renderUI();
          });
        return;
      }
      const ownAct = actBtn ? actBtn.getAttribute('data-act') : '';
      if (ownAct === 'own-missing') {
        toggleListPanel('missing');
        return;
      }
      if (ownAct === 'own-owned') {
        toggleListPanel('owned');
        return;
      }
      return;
    }

    // 控制面板
    if (!actBtn) return;
    const act = actBtn.getAttribute('data-act');
    if (act === 'auto') {
      if (state.running && state.mode === 'auto') api.stop();
      else api.start();
    } else if (act === 'minimize-all') {
      setAllMinimized(!state.allMin);
    } else if (act === 'packs') {
      api.openAllPacks();
    } else if (act === 'single') {
      if (sidePanelKey === 'single') closeSidePanel();
      else openSidePanel('single', actBtn);
    } else if (act === 'archive') {
      if (sidePanelKey === 'archive') closeSidePanel();
      else openSidePanel('archive', actBtn);
    } else if (act === 'net-test') {
      measureLatency();
    } else if (act === 'chests') {
      api.openChests();
    } else if (act === 'market') {
      api.claimMarket();
    } else if (act === 'stop') {
      api.stop();
    } else if (act === 'gen-code') {
      triggerGenerate(el);
    } else if (act === 'copy-code') {
      const out = el.querySelector('[data-el="code-output"]');
      if (out && out.value) {
        copyText(out.value)
          .then(() => setStatusNotice('已复制礼物码到剪贴板', 8000))
          .catch(() => setStatusNotice('复制失败，请手动选中复制', 8000));
      }
    } else if (act === 'save-export') {
      exportSave();
      setStatus('存档已导出');
    } else if (act === 'save-import') {
      importSave();
    } else if (act === 'gift') {
      if (giftEl) closeGift();
      else openGift();
    } else if (act === 'pop-size') {
      if (popSizeEl) closePopSize();
      else openPopSize();
    }
  }

  // --- 未获取主播详情卡（点档位徽章打开，可同时多张，只手动关闭） ---

  const TIER_ORDER = ['N', 'UC', 'R', 'SR', 'SSR', 'UR', 'SP', 'SSP'];
  const TIER_MIN = { N: 0, UC: 100, R: 1000, SR: 10000, SSR: 100000, UR: 500000, SP: 1000000, SSP: 2000000 };
  const missDetailEls = new Map();

  function tierOfPopFull(p) {
    const v = Number(p) || 0;
    if (v >= 2000000) return 'SSP';
    if (v >= 1000000) return 'SP';
    if (v >= 500000) return 'UR';
    if (v >= 100000) return 'SSR';
    if (v >= 10000) return 'SR';
    if (v >= 1000) return 'R';
    if (v >= 100) return 'UC';
    return 'N';
  }

  function fmtNum(n) {
    const v = Math.round(Number(n) || 0);
    if (v >= 100000000) return (v / 100000000).toFixed(1).replace(/\.0$/, '') + '亿';
    if (v >= 10000) return (v / 10000).toFixed(1).replace(/\.0$/, '') + '万';
    return String(v);
  }

  // 八档进度条：当前档占 40%，其余七格平分 60%；当前格两端标阈值，格内竖线表示位置
  function tierBarHtml(pop, k, maxFollowers) {
    const cur = tierOfPopFull(pop);
    const idx = TIER_ORDER.indexOf(cur);
    const lower = TIER_MIN[cur];
    const nextMin = idx < TIER_ORDER.length - 1 ? TIER_MIN[TIER_ORDER[idx + 1]] : 0;
    const upper = cur === 'SSP' ? Math.max(Number(maxFollowers) || 0, pop * 1.05, lower + 1) : nextMin;
    const othersPct = 50 / (TIER_ORDER.length - 1); // 其余七档平分 50%
    const curRatio = (() => {
      const lower0 = TIER_MIN[cur];
      const upper0 = cur === 'SSP' ? Math.max(Number(maxFollowers) || 0, pop * 1.05, lower0 + 1) : nextMin;
      return Math.max(0, Math.min(1, (pop - lower0) / Math.max(1, upper0 - lower0)));
    })();
    const segs = TIER_ORDER.map((t, i) => {
      const bg = TIER_BG[t] || '#8a90a6';
      if (i === idx) return `<div style="flex:0 0 50%;background:${bg};opacity:1;"></div>`;
      return `<div style="flex:1;background:${bg};opacity:.32;"></div>`;
    }).join('');
    const leftPct = idx * othersPct;
    const rightPct = leftPct + 50;
    // 位置线：白底 + 1px 深色描边，上下各伸出条外 6px。
    // 必须画在条容器外面——条容器带 overflow:hidden（为了圆角），画里面会被裁掉。
    const markerPct = leftPct + curRatio * 50;
    const markerH = k(16) + 12;
    const marker = `<div data-marker="1" style="position:absolute;left:${markerPct.toFixed(2)}%;top:-6px;height:${markerH}px;width:5px;box-sizing:border-box;transform:translateX(-50%);background:#fff;border:1px solid rgba(0,0,0,.78);border-radius:2px;box-shadow:0 0 3px rgba(0,0,0,.45);"></div>`;
    const lab = (pct, text, alignRight) => {
      const base = `position:absolute;top:${k(19)}px;font-size:${k(9)}px;color:#9ca3af;white-space:nowrap;`;
      if (pct <= 1) return `<span style="${base}left:0;">${text}</span>`;
      if (pct >= 99) return `<span style="${base}right:0;">${text}</span>`;
      return `<span style="${base}left:${pct}%;transform:translateX(${alignRight ? '-100' : '-50'}%);">${text}</span>`;
    };
    return `<div style="position:relative;padding-bottom:${k(14)}px;">
      <div style="display:flex;height:${k(16)}px;border-radius:${k(4)}px;overflow:hidden;gap:2px;">${segs}</div>
      ${marker}
      ${lab(leftPct, fmtNum(lower), false)}
      ${lab(rightPct, fmtNum(upper), true)}
    </div>`;
  }

  function closeMissDetail(uid) {
    const key = String(uid);
    const el = missDetailEls.get(key);
    if (el) {
      el.remove();
      missDetailEls.delete(key);
    }
  }

  function closeAllMissDetails() {
    for (const el of missDetailEls.values()) el.remove();
    missDetailEls.clear();
  }

  function findMissingEntry(uid) {
    const data = state.ownership;
    if (!data || !data.tiers) return null;
    const key = String(uid);
    for (const t of ['SSR', 'UR', 'SP', 'SSP']) {
      const d = data.tiers[t];
      if (!d) continue;
      for (const field of ['missing', 'owned']) {
        const list = Array.isArray(d[field]) ? d[field] : [];
        for (const m of list) {
          if (m && typeof m === 'object' && String(m.uid) === key) return { entry: m, tier: t };
        }
      }
    }
    return null;
  }

  function faceUrl(f) {
    const s = String(f || '');
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    if (s.startsWith('//')) return 'https:' + s;
    // roster 里是相对路径（/bfs/face/xxx.jpg），要补 B 站 CDN 域名
    return 'https://i0.hdslb.com' + (s.startsWith('/') ? s : '/' + s);
  }

  // fixed9：详情卡收起后只剩 [data-detail-bar]，再点还原键展开
  function setDetailMinimized(card, min) {
    if (!card) return;
    const body = card.querySelector('[data-detail-body]');
    const minBtn = card.querySelector('[data-detail-min]');
    const resBtn = card.querySelector('[data-detail-restore]');
    if (body) body.style.display = min ? 'none' : 'block';
    if (minBtn) minBtn.style.display = min ? 'none' : 'inline-flex';
    if (resBtn) resBtn.style.display = min ? 'inline-flex' : 'none';
    card.setAttribute('data-min', min ? '1' : '0');
  }

  // fixed9：信息卡 → 网页图鉴；失败降级成「继续看信息卡 + 蓝色提示」
  function jumpCardToCodex(uid, name) {
    const key = String(uid);
    if (typeof openCardInCodex !== 'function') {
      setStatusNotice('图鉴跳转未就绪，继续显示信息卡', 8000);
      return;
    }
    setStatusNotice(`正在图鉴里打开「${name || key}」…`, 6000);
    openCardInCodex(uid, name)
      .then(() => setStatusNotice(`已在网页图鉴打开「${name || key}」`, 6000))
      .catch((err) => {
        const card = missDetailEls.get(key);
        if (card) raiseEl(card); // 还留着信息卡，只是抬到最上面
        setStatusNotice(`图鉴里没找到「${name || key}」，继续显示信息卡（${(err && err.message) || '跳转失败'}）`, 9000);
      });
  }

  function openMissDetail(uid, anchorEl, opts) {
    const key = String(uid);
    const o = opts || {};
    if (missDetailEls.has(key)) {
      if (o.noToggle) {
        raiseEl(missDetailEls.get(key));
        return;
      }
      closeMissDetail(key);
      return;
    }
    const k = (n) => pxOf('own', n);
    let found = findMissingEntry(uid);
    // 提醒条里的卡不一定在当前持有度快照里（例如刚抽到还没点刷新），用提醒自带的档位/名字兜底
    if (!found && o.tier) {
      found = {
        tier: o.tier,
        entry: { uid, name: o.name || '', face: '', followers: 0, fanClubs: 0, guards: 0, pop: 0 },
      };
    }
    if (!found) return;
    const e = found.entry;
    const hasData = Number(e.followers) > 0 || Number(e.pop) > 0;
    const pop = Number(e.pop) || 0;
    const maxFollowers = Number(state.ownership && state.ownership.maxFollowers) || 0;
    const score = Math.floor(40 + 20 * Math.log10((Number(e.followers) || 0) + 1));
    const popText = pref.numFull ? pop.toLocaleString('en-US') : fmtNum(pop);

    const card = document.createElement('div');
    card.className = UI_CLASS;
    card.setAttribute('data-miss-detail', key);
    card.setAttribute('data-raisable', '1');
    Object.assign(card.style, {
      position: 'fixed',
      width: k(260) + 'px',
      borderRadius: k(10) + 'px',
      background: 'rgb(26,28,36)',
      border: '1px solid rgba(255,255,255,0.18)',
      boxShadow: '0 14px 34px rgba(0,0,0,0.6)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: k(12) + 'px',
      color: '#f3f4f6',
      overflow: 'hidden',
    });

    const barH = Math.max(k(26), Math.round(barHeightOf('own') * 0.62));
    const cIcon = Math.max(12, Math.round(barH * 0.34));
    // fixed9：跳图鉴（方框+箭头，内联 SVG）+ 最小化 / 还原，一律排在关闭键左边
    const codexBtn =
      '<button data-detail-codex="' + escapeHtml(key) + '" title="在图鉴里打开这张卡" style="flex:none;display:inline-flex;align-items:center;justify-content:center;background:none;border:none;cursor:pointer;padding:' + k(6) + 'px;">' +
      '<svg width="' + cIcon + '" height="' + cIcon + '" viewBox="0 0 14 14" fill="none" stroke="#c3c8d4" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5.6 3.2H3.4a1.4 1.4 0 0 0-1.4 1.4v6a1.4 1.4 0 0 0 1.4 1.4h6a1.4 1.4 0 0 0 1.4-1.4V8.4"/><path d="M8.6 2.2h3.2v3.2"/><path d="M11.6 2.4 6.6 7.4"/></svg></button>';
    const minBtn =
      '<button data-detail-min="' + escapeHtml(key) + '" title="最小化" style="flex:none;display:inline-flex;align-items:center;justify-content:center;background:none;border:none;cursor:pointer;padding:' + k(6) + 'px;">' +
      '<svg width="' + cIcon + '" height="' + cIcon + '" viewBox="0 0 12 12"><rect x="2" y="5.2" width="8" height="1.6" rx="0.8" fill="#9ca3af"/></svg></button>';
    const restoreBtn =
      '<button data-detail-restore="' + escapeHtml(key) + '" title="还原" style="display:none;flex:none;align-items:center;justify-content:center;background:none;border:none;cursor:pointer;padding:' + k(6) + 'px;">' +
      '<svg width="' + cIcon + '" height="' + cIcon + '" viewBox="0 0 12 12" fill="none" stroke="#9ca3af" stroke-width="1.4"><rect x="2" y="2" width="8" height="8" rx="1.5"/></svg></button>';
    const closeBtn =
      '<button data-miss-detail-close="' + escapeHtml(key) + '" title="关闭" style="flex:none;display:inline-flex;align-items:center;justify-content:center;background:none;border:none;cursor:pointer;padding:' + k(6) + 'px;">' +
      '<svg width="' + cIcon + '" height="' + cIcon + '" viewBox="0 0 12 12" fill="none" stroke="#c3c8d4" stroke-width="1.6" stroke-linecap="round"><path d="M2.2 2.2l7.6 7.6M9.8 2.2l-7.6 7.6"/></svg></button>';

    const bar =
      '<div data-detail-bar style="height:' + barH + 'px;display:flex;align-items:center;justify-content:flex-end;gap:' + k(6) + 'px;padding:0 ' + k(8) + 'px;background:rgba(255,255,255,0.05);cursor:grab;user-select:none;">' +
      codexBtn +
      minBtn +
      restoreBtn +
      closeBtn +
      '</div>';

    const avatarHtml = e.face
      ? '<span style="flex:none;width:' + k(40) + 'px;height:' + k(40) + 'px;border-radius:' + k(12) + 'px;overflow:hidden;background:rgba(255,255,255,0.08);display:inline-flex;align-items:center;justify-content:center;">' +
        '<img src="' + escapeHtml(faceUrl(e.face)) + '" referrerpolicy="no-referrer" alt="" style="width:100%;height:100%;object-fit:cover;" ' +
        'onerror="this.style.display=\'none\';this.parentElement.style.background=\'' + (TIER_BG[found.tier] || '#8a90a6') + '\';this.parentElement.style.opacity=\'.35\';" /></span>'
      : '<span style="flex:none;width:' + k(40) + 'px;height:' + k(40) + 'px;border-radius:' + k(12) + 'px;background:' + (TIER_BG[found.tier] || '#8a90a6') + ';opacity:.5;"></span>';

    const nameRow =
      '<div style="display:flex;align-items:center;gap:' + k(7) + 'px;margin-bottom:' + k(7) + 'px;min-width:0;">' +
      avatarHtml + tierBadgeHtml(found.tier, k) +
      '<span style="flex:1;min-width:0;color:#fff;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(e.name || '') + '</span>' +
      '</div>';

    const body = hasData
      ? nameRow +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:' + k(3) + 'px ' + k(10) + 'px;color:#c7c2d3;">' +
          '<span style="color:#9ca3af;">关注</span><span style="text-align:right;">' + Number(e.followers || 0).toLocaleString('en-US') + '</span>' +
          '<span style="color:#9ca3af;">粉丝团</span><span style="text-align:right;">' + Number(e.fanClubs || 0).toLocaleString('en-US') + '</span>' +
          '<span style="color:#9ca3af;">舰长</span><span style="text-align:right;">' + Number(e.guards || 0).toLocaleString('en-US') + '</span>' +
          '<span style="color:#9ca3af;">人气</span><span style="text-align:right;color:#fff;">' + popText + '</span>' +
          '<span style="color:#9ca3af;">评分</span><span style="text-align:right;color:#fff;">' + score + '</span>' +
        '</div>' +
        '<div style="margin-top:' + k(8) + 'px;">' + tierBarHtml(pop, k, maxFollowers) + '</div>' +
        '<div style="margin-top:' + k(2) + 'px;color:#6b7280;font-size:' + k(9) + 'px;">数据来自名单快照，可能比卡片详情略旧</div>'
      : nameRow +
        '<div style="color:#fca5a5;font-size:' + k(11) + 'px;">这条是旧数据，没有粉丝/粉丝团/舰长。请先点「刷新数据」重新查询。</div>';

    card.innerHTML = bar + '<div data-detail-body style="padding:' + k(10) + 'px ' + k(12) + 'px ' + k(12) + 'px;">' + body + '</div>';

    document.body.appendChild(card);
    raiseEl(card);
    missDetailEls.set(key, card);
    card.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-miss-detail-close]')) {
        ev.stopPropagation();
        closeMissDetail(key);
        return;
      }
      // fixed9：跳图鉴键不能顺带把信息卡关掉
      if (ev.target.closest('[data-detail-codex]')) {
        ev.stopPropagation();
        jumpCardToCodex(key, e && e.name ? e.name : '');
        return;
      }
      if (ev.target.closest('[data-detail-min]')) {
        ev.stopPropagation();
        setDetailMinimized(card, true);
        return;
      }
      if (ev.target.closest('[data-detail-restore]')) {
        ev.stopPropagation();
        setDetailMinimized(card, false);
      }
    });

    // 拖动条：拖了不记位置
    const barEl = card.querySelector('[data-detail-bar]');
    if (barEl) {
      let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;
      barEl.addEventListener('pointerdown', (ev) => {
        if (ev.target.closest('button')) return;
        const r = card.getBoundingClientRect();
        dragging = true;
        sx = ev.clientX; sy = ev.clientY; ox = r.left; oy = r.top;
        if (barEl.setPointerCapture) barEl.setPointerCapture(ev.pointerId);
        barEl.style.cursor = 'grabbing';
      });
      barEl.addEventListener('pointermove', (ev) => {
        if (!dragging) return;
        const r = card.getBoundingClientRect();
        const left = Math.max(4, Math.min(ox + ev.clientX - sx, window.innerWidth - r.width - 4));
        const top = Math.max(4, Math.min(oy + ev.clientY - sy, window.innerHeight - 40));
        card.style.left = Math.round(left) + 'px';
        card.style.top = Math.round(top) + 'px';
      });
      const stop = () => { if (!dragging) return; dragging = false; barEl.style.cursor = 'grab'; };
      barEl.addEventListener('pointerup', stop);
      barEl.addEventListener('pointercancel', stop);
    }

    // 贴在徽章旁边：优先右侧，放不下翻左侧
    const rect = anchorEl.getBoundingClientRect();
    const mr = card.getBoundingClientRect();
    let left = rect.right + 10;
    if (left + mr.width > window.innerWidth - 8) left = rect.left - mr.width - 10;
    left = Math.max(8, Math.min(left, window.innerWidth - mr.width - 8));
    let top = rect.top - 8;
    if (top + mr.height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - mr.height - 8);
    card.style.left = Math.round(left) + 'px';
    card.style.top = Math.round(top) + 'px';
  }

  // SP / SSP 条目：1.5 秒内连点 3 次 → 生成并复制礼物码
  const MISS_CLICK_MS = 1500;
  const MISS_CLICK_TIMES = 3;

  function handleMissingClick(itemEl) {
    const tier = itemEl.getAttribute('data-miss');
    const uid = itemEl.getAttribute('data-uid') || '';
    const name = itemEl.getAttribute('data-name') || '';
    if (tier !== 'SP' && tier !== 'SSP') return;
    const now = Date.now();
    const key = uid || name;
    const track = state.missClick;
    if (!track || track.key !== key || now - track.firstAt > MISS_CLICK_MS) {
      state.missClick = { key, count: 1, firstAt: now };
      return;
    }
    track.count += 1;
    if (track.count < MISS_CLICK_TIMES) return;
    state.missClick = null;
    if (!uid) {
      setStatusNotice('该条目还没有 UID，请先点「刷新数据」重新查询', 8000);
      return;
    }
    let code = '';
    try {
      code = generateGiftCode(uid);
    } catch (err) {
      setStatusNotice(`生成失败: ${err?.message || err}`, 8000);
      return;
    }
    copyText(code)
      .then(() => setStatusNotice(`已复制「${name}」的礼物码：${code}`, 10000))
      .catch(() => setStatusNotice(`「${name}」礼物码：${code}（复制失败，请手动选中）`, 12000));
  }

  function triggerGenerate(el) {
    const uidInput = el.querySelector('[data-el="uid-input"]');
    const codeRow = el.querySelector('[data-el="code-row"]');
    const codeOutput = el.querySelector('[data-el="code-output"]');
    if (!uidInput || !codeOutput || !codeRow) return;
    try {
      const code = generateGiftCode(uidInput.value);
      codeOutput.value = code;
      codeRow.style.display = 'flex';
      setStatusNotice(`已生成礼物码: ${code}`, 10000);
    } catch (err) {
      setStatusNotice(`生成失败: ${err?.message || err}`, 8000);
    }
  }

  function bindPanelInputs(el) {
    const uidInput = el.querySelector('[data-el="uid-input"]');
    if (!uidInput) return;
    uidInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        triggerGenerate(el);
      }
    });
    uidInput.addEventListener('keyup', (e) => e.stopPropagation());
  }

  function rebuildWindow(kind) {
    const old = winEl(kind);
    if (old) old.remove();
    const el = createWindow(kind);
    if (kind === 'panel') bindPanelInputs(el);
    renderWindow(kind);
    resolveDefaultOverlaps();
    return el;
  }

  // fixed7：把名单内容区的原生横向滚动条加粗（深色面板上原生那条几乎看不见）
  const UI_STYLE_ID = 'laplace-100bv-helper-style';

  function ensureUiStyle() {
    let st = document.getElementById(UI_STYLE_ID);
    if (!st) {
      st = document.createElement('style');
      st.id = UI_STYLE_ID;
      document.head.appendChild(st);
    }
    st.textContent = `
.${UI_CLASS} [data-pan]{scrollbar-width:thin;scrollbar-color:rgba(203,213,225,.55) rgba(255,255,255,.06);}
.${UI_CLASS} [data-pan]::-webkit-scrollbar{height:12px;width:12px;}
.${UI_CLASS} [data-pan]::-webkit-scrollbar-track{background:rgba(255,255,255,.06);border-radius:6px;}
.${UI_CLASS} [data-pan]::-webkit-scrollbar-thumb{background:rgba(203,213,225,.45);border-radius:6px;}
.${UI_CLASS} [data-pan]::-webkit-scrollbar-thumb:hover{background:rgba(203,213,225,.8);}
`;
  }

  function createUI() {
    for (const kind of WIN_KINDS) {
      const old = winEl(kind);
      if (old) old.remove();
    }
    for (const kind of WIN_KINDS) {
      const el = createWindow(kind);
      if (kind === 'panel') bindPanelInputs(el);
    }
    resolveDefaultOverlaps();
  }

  // --- 数据：持有度 ---

  const OWN_KEY = '100bvHelper.ownership';
  const SEC_UID = 3493260125276695;

  function loadOwnership() {
    try {
      const raw = localStorage.getItem(OWN_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function saveOwnership(data) {
    try {
      localStorage.setItem(OWN_KEY, JSON.stringify(data));
    } catch (e) {
      /* ignore */
    }
  }

  function tierOfPop(p) {
    if (p >= 2000000) return 'SSP';
    if (p >= 1000000) return 'SP';
    if (p >= 500000) return 'UR';
    return null;
  }

  // 点按钮才抓名单，和本地图鉴比对；结果落 localStorage
  async function checkOwnership() {
    const res = await fetch('https://workers.vrp.moe/laplace/vtuber-roster', { cache: 'no-store' });
    if (!res.ok) throw new Error(`名单接口 HTTP ${res.status}`);
    const j = await res.json();
    const rows = Array.isArray(j.rows) ? j.rows : [];
    const buckets = { N: [], UC: [], R: [], SR: [], SSR: [], UR: [], SP: [], SSP: [] };
    for (const r of rows) {
      if (r[0] === SEC_UID) continue;
      const followers = Number(r[3]) || 0;
      const guards = Number(r[4]) || 0;
      const fc = Number(r[8]) || 0;
      const pop = followers + 100 * fc + 1000 * guards;
      const t = tierOfPopFull(pop);
      if (buckets[t]) buckets[t].push({ uid: r[0], name: r[1], face: r[2] || '', followers, fanClubs: fc, guards, pop });
    }
    let save = {};
    try {
      save = JSON.parse(localStorage.getItem('laplace:100bv:v1') || '{}');
    } catch (e) {
      save = {};
    }
    const owned = new Set((save.collection || []).filter((c) => c.kind === 'real').map((c) => c.uid));
    // B1：存档 uid 与 roster uid 可能是字符串/数字两种类型，比较前统一成字符串
    const ownedStr = new Set(Array.from(owned).map((u) => String(u)));
    const out = { time: Date.now(), maxFollowers: 0, tiers: {} };
    for (const r of rows) {
      if (r[0] === SEC_UID) continue;
      const f = Number(r[3]) || 0;
      if (f > out.maxFollowers) out.maxFollowers = f;
    }
    // 全部八档都算出来（3.27.fixed3 起 R/UC/N/SR 也可在列表里显示）
    for (const t of ['UR', 'SP', 'SSP', 'SSR', 'SR', 'R', 'UC', 'N']) {
      const all = buckets[t] || [];
      const haveList = all.filter((x) => ownedStr.has(String(x.uid)));
      const missList = all.filter((x) => !ownedStr.has(String(x.uid)));
      const pick = (x) => ({ uid: x.uid, name: x.name, face: x.face, followers: x.followers, fanClubs: x.fanClubs, guards: x.guards, pop: x.pop });
      out.tiers[t] = {
        total: all.length,
        have: haveList.length,
        missing: missList.map(pick),
        owned: haveList.map(pick),
      };
    }
    saveOwnership(out);
    return out;
  }

  function tierBadgeHtml(tier, k) {
    return `<span style="flex:none;background:${TIER_BG[tier] || '#8a90a6'};color:#1b1727;font-weight:700;border-radius:${k(4)}px;padding:0 ${k(4)}px;font-size:${k(10)}px;">${tier}</span>`;
  }

  function renderOwnershipWindow() {
    const el = winEl('own');
    if (!el) return;
    const k = (n) => pxOf('own', n);
    const box = el.querySelector('[data-el="own-box"]');
    const empty = el.querySelector('[data-el="own-empty"]');
    const sum = el.querySelector('[data-el="own-summary"]');
    if (!box || !sum) return;
    const data = state.ownership;
    if (!data || !data.tiers) {
      box.style.display = 'none';
      if (empty) empty.style.display = 'block';
      return;
    }
    box.style.display = 'block';
    if (empty) empty.style.display = 'none';
    const color = { UR: '#ff9fe0', SP: '#ff8fb1', SSP: '#a9b2ff' };
    let totalAll = 0;
    let haveAll = 0;
    const lines = ['UR', 'SP', 'SSP'].map((t) => {
      const d = data.tiers[t] || { total: 0, have: 0 };
      const total = Number(d.total) || 0;
      const have = Number(d.have) || 0;
      totalAll += total;
      haveAll += have;
      const pct = total ? ((have / total) * 100).toFixed(1) : '0.0';
      return `<div style="display:flex;align-items:center;gap:${k(6)}px;">
        <span style="flex:none;background:${color[t]};color:#1b1727;font-weight:700;border-radius:${k(4)}px;padding:0 ${k(4)}px;font-size:${k(10)}px;">${t}</span>
        <span style="color:#e5e7eb;">${have} / ${total}</span>
        <span style="color:#9ca3af;margin-left:auto;">${pct}%</span>
      </div>`;
    });
    const pctAll = totalAll ? ((haveAll / totalAll) * 100).toFixed(1) : '0.0';
    const time = new Date(data.time || Date.now());
    const hh = String(time.getHours()).padStart(2, '0');
    const mm = String(time.getMinutes()).padStart(2, '0');
    const sbtn = (act, label, active) =>
      `<button data-act="${act}" style="padding:${k(5)}px 0;border-radius:${k(6)}px;cursor:pointer;font-family:inherit;font-size:${k(11)}px;` +
      `border:1px solid ${active ? 'rgba(96,165,250,0.9)' : 'rgba(255,255,255,0.16)'};` +
      `background:${active ? 'rgba(59,130,246,0.28)' : 'rgba(255,255,255,0.08)'};` +
      `color:${active ? '#bfdbfe' : '#fff'};">${label}</button>`;

    sum.innerHTML =
      `<div style="color:#9ca3af;font-size:${k(10)}px;margin-bottom:${k(4)}px;">上次查询 ${hh}:${mm}</div>` +
      lines.join('') +
      `<div style="display:flex;align-items:center;gap:${k(6)}px;margin-top:${k(2)}px;border-top:1px solid rgba(255,255,255,.1);padding-top:${k(3)}px;">
        <span style="color:#9ca3af;font-size:${k(10)}px;">合计</span>
        <span style="color:#fff;">${haveAll} / ${totalAll}</span>
        <span style="color:#9ca3af;margin-left:auto;">${pctAll}%</span>
      </div>
      <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:${k(4)}px;margin-top:${k(6)}px;">
        ${sbtn('own-missing', '缺失卡牌详情', !!listPanels.missing)}
        ${sbtn('own-owned', '已获取卡牌详情', !!listPanels.owned)}
      </div>`;

    for (const m of ['missing','owned']) if (listPanels[m]) renderListPanel(m);
  }

  // --- 名单列表面板（缺失 / 已获取；含放大镜搜索、列表菜单、点击置顶） ---

  const listPanels = { missing: null, owned: null }; // { el, sig, query, hits:Set, previewEl, menuEl }
  let listResizeBound = false;

  const MISS_BASE_COL = 150;
  // fixed7：窗口本体 1050（100% 时），左右内边距 2px、列间距 15px（20px 字号下）
  // → 内容区 1046，四列 4×250 + 3×15 = 1045，刚好装下不裁切
  const MISS_BASE_W = 1050;
  const MISS_BASE_H = 850;
  const MISS_PAD_X = 1; // 左右内边距；加上 1px 边框 = 每侧 2px，内容区正好 1050−4=1046
  const MISS_GAP_UNIT = 9; // k(9) = 15px @20px 字号
  const MISS_MAX_SUB = 3;
  const LIST_TITLES = { missing: '缺失名单', owned: '已获取名单' };
  const LOW_TIERS = ['SR', 'R', 'UC', 'N'];
  const RENDER_CAP = 300; // 单列最多渲染条数，防止上千条卡死

  // ---------- 搜索 / 可见性设置 ----------

  function searchPref() {
    const s = pref.search || (pref.search = {});
    const num = (v, def, lo, hi) => {
      const n = Number(v);
      return Number.isFinite(n) && v !== '' && v !== null ? Math.min(hi, Math.max(lo, n)) : def;
    };
    return {
      mode: ['contains', 'prefix', 'exact'].includes(s.mode) ? s.mode : 'contains',
      previewCount: Math.round(num(s.previewCount, 8, 1, 50)),
      previewHeight: Math.round(num(s.previewHeight, 240, 80, 400) / 10) * 10,
    };
  }

  function searchSave(patch) {
    pref.search = Object.assign(searchPref(), patch);
    writePrefRaw(pref);
  }

  function listVis(mode) {
    const all = pref.listVis || (pref.listVis = {});
    const v = all[mode] || (all[mode] = {});
    if (typeof v.ssr !== 'boolean') v.ssr = false;
    if (typeof v.lowOn !== 'boolean') v.lowOn = false;
    if (!v.low || typeof v.low !== 'object') v.low = {};
    for (const t of LOW_TIERS) if (typeof v.low[t] !== 'boolean') v.low[t] = t === 'SR';
    return v;
  }

  function listVisSave(mode, patch) {
    Object.assign(listVis(mode), patch);
    writePrefRaw(pref);
  }

  function missPref() {
    const m = pref.miss || (pref.miss = {});
    const num = (v, def, lo, hi) => {
      const n = Number(v);
      return Number.isFinite(n) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, n)) : def;
    };
    return {
      widthPct: num(m.widthPct, 100, 50, 200),
      heightPct: num(m.heightPct, 100, 50, 200),
      splitAt: Math.round(num(m.splitAt, 40, 10, 100) / 5) * 5,
      pos: m.pos && typeof m.pos === 'object' ? m.pos : {},
    };
  }

  function missSave(patch) {
    pref.miss = Object.assign(missPref(), patch);
    writePrefRaw(pref);
  }

  function missSubCount(count, splitAt) {
    if (!count) return 1;
    return Math.max(1, Math.min(MISS_MAX_SUB, Math.ceil(count / splitAt)));
  }

  function listTiers(mode) {
    const v = listVis(mode);
    const tiers = ['UR', 'SP', 'SSP'];
    if (v.ssr) tiers.push('SSR');
    if (v.lowOn) for (const t of LOW_TIERS) if (v.low[t]) tiers.push(t);
    return tiers;
  }

  function listEntries(t, mode) {
    const d = state.ownership && state.ownership.tiers && state.ownership.tiers[t];
    if (!d) return [];
    const arr = d[mode === 'owned' ? 'owned' : 'missing'];
    return Array.isArray(arr) ? arr : [];
  }

  // ---------- 搜索匹配 ----------

  function matchText(text, q, mode) {
    const s = String(text == null ? '' : text).toLowerCase();
    const t = q.toLowerCase();
    if (!t) return false;
    if (mode === 'prefix') return s.startsWith(t);
    if (mode === 'exact') return s === t;
    return s.includes(t);
  }

  function searchMatches(mode, query) {
    const text = String(query || '').trim();
    if (!text) return [];
    const how = searchPref().mode;
    const out = [];
    for (const t of listTiers(mode)) {
      for (const e of listEntries(t, mode)) {
        if (!e || typeof e !== 'object') continue;
        if (matchText(e.name, text, how) || matchText(e.uid, text, how)) out.push({ tier: t, e });
      }
    }
    return out;
  }

  // ---------- 渲染 ----------

  function missItemHtml(t, m, k, hit) {
    const isObj = m && typeof m === 'object';
    const uid = isObj && m.uid ? String(m.uid) : '';
    const name = isObj ? String(m.name || '') : String(m);
    const clickable = isObj;
    const hl = hit
      ? `background:rgba(34,211,238,0.22);outline:1px solid rgba(34,211,238,0.85);border-radius:${k(4)}px;`
      : '';
    return `<div data-miss="${t}" data-uid="${escapeHtml(uid)}" data-name="${escapeHtml(name)}"${hit ? ' data-hit="1"' : ''}
      title="${escapeHtml(name)}${clickable ? '（连点 3 次生成礼物码）' : ''}"
      style="display:flex;align-items:center;gap:${k(5)}px;padding:${k(2)}px ${k(2)}px;min-width:0;${hl}${clickable ? 'cursor:pointer;' : ''}">
      <span data-miss-info="1" title="点击查看详情" style="display:inline-flex;flex:none;cursor:pointer;">${tierBadgeHtml(t, k)}</span>
      <span style="color:#d8d3e0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(name)}</span>
    </div>`;
  }

  function missColumnHtml(t, list, k, splitAt, mode, hits) {
    const subs = missSubCount(list.length, splitAt);
    let body;
    if (!list.length) {
      body = `<div style="color:#6b7280;font-size:${k(10)}px;padding:${k(4)}px 0;">没有</div>`;
    } else {
      const shown = list.slice(0, RENDER_CAP);
      const per = Math.ceil(shown.length / subs);
      const chunks = [];
      for (let i = 0; i < subs; i++) {
        const chunk = shown.slice(i * per, (i + 1) * per);
        if (chunk.length) {
          chunks.push(`<div>${chunk.map((m) => missItemHtml(t, m, k, hits && hits.has(String(m && m.uid)))).join('')}</div>`);
        }
      }
      body =
        subs > 1
          ? `<div style="display:grid;grid-template-columns:repeat(${subs},minmax(0,1fr));gap:0 ${k(MISS_GAP_UNIT)}px;">${chunks.join('')}</div>`
          : chunks.join('');
      if (list.length > RENDER_CAP) {
        body += `<div style="color:#6b7280;font-size:${k(9)}px;padding:${k(3)}px 0;">仅显示前 ${RENDER_CAP} 条（共 ${list.length}），可用搜索定位</div>`;
      }
    }
    return {
      subs,
      html: `<div style="display:flex;flex-direction:column;min-width:0;min-height:0;grid-column:span ${subs};">
        <div style="display:flex;align-items:center;gap:${k(5)}px;margin-bottom:${k(4)}px;flex:none;">
          ${tierBadgeHtml(t, k)}
          <span style="color:#9ca3af;font-size:${k(10)}px;">${mode === 'owned' ? '已有' : '缺失'} ${list.length}</span>
        </div>
        <div data-col="${t}" style="flex:1;min-height:0;overflow-y:auto;">${body}</div>
      </div>`,
    };
  }

  function missContentHtml(mode, hits) {
    const k = (n) => pxOf('own', n);
    const data = state.ownership;
    if (!data || !data.tiers) {
      return { cols: 3, html: `<div style="padding:${k(10)}px;color:#9ca3af;font-size:${k(11)}px;">尚未查询</div>` };
    }
    const { splitAt } = missPref();
    const tiers = listTiers(mode);
    const parts = tiers.map((t) => missColumnHtml(t, listEntries(t, mode), k, splitAt, mode, hits));
    const cols = parts.reduce((n, p) => n + p.subs, 0);
    // P1：列宽固定，不再用 fr 压扁；列多了就横向溢出，靠 P2 的拖动/滚动看
    const colW = k(MISS_BASE_COL);
    return {
      cols,
      html: `<div data-pan="1" style="flex:1;min-height:0;display:flex;overflow-x:auto;overflow-y:hidden;">
        <div style="display:grid;grid-template-columns:repeat(${cols}, ${colW}px);gap:${k(MISS_GAP_UNIT)}px;flex:none;height:100%;min-height:0;">
          ${parts.map((p) => p.html).join('')}
        </div>
      </div>
      <div style="flex:none;margin-top:${k(6)}px;font-size:${k(9)}px;color:#6b7280;">点档位徽章看详情 · 连点 3 次名字生成礼物码 · 内容多时可左右滚动</div>`,
    };
  }

  // S1~S5：窗口大小三件套从底部滑条搬进三杠菜单；滑条保留，两侧各加 −/＋ 按钮，一次 5
  const MISS_SIZE_SPEC = {
    width: { min: 50, max: 200, step: 5, suffix: '%', label: '宽度' },
    height: { min: 50, max: 200, step: 5, suffix: '%', label: '高度' },
    split: { min: 10, max: 100, step: 5, suffix: ' 条', label: '分列' },
  };

  function missSizeValue(key) {
    const m = missPref();
    if (key === 'width') return m.widthPct;
    if (key === 'height') return m.heightPct;
    return m.splitAt;
  }

  function setMissSize(key, val) {
    const spec = MISS_SIZE_SPEC[key];
    if (!spec) return null;
    const v = Math.min(spec.max, Math.max(spec.min, Math.round(Number(val) / spec.step) * spec.step));
    if (key === 'width') missSave({ widthPct: v });
    else if (key === 'height') missSave({ heightPct: v });
    else missSave({ splitAt: v });
    for (const m of ['missing', 'owned']) {
      const rec = listPanels[m];
      if (!rec) continue;
      if (key === 'split') renderListPanel(m, true);
      else {
        missApplySize(rec);
        listPlaceBeside(rec, m);
      }
    }
    syncSizeUI(key, v);
    return v;
  }

  function stepMissSize(key, dir) {
    const spec = MISS_SIZE_SPEC[key];
    if (!spec) return null;
    return setMissSize(key, missSizeValue(key) + dir * spec.step);
  }

  function syncSizeUI(key, val) {
    const spec = MISS_SIZE_SPEC[key];
    if (!spec) return;
    for (const box of Array.from(document.querySelectorAll('[data-list-menu]'))) {
      const range = box.querySelector('input[data-size-range="' + key + '"]');
      const lab = box.querySelector('[data-size-label="' + key + '"]');
      const minus = box.querySelector('button[data-size-step="' + key + '"][data-dir="-1"]');
      const plus = box.querySelector('button[data-size-step="' + key + '"][data-dir="1"]');
      if (range && Number(range.value) !== val) range.value = String(val);
      if (lab) lab.textContent = String(val) + spec.suffix;
      if (minus) {
        minus.disabled = val <= spec.min;
        minus.style.opacity = minus.disabled ? '.35' : '1';
        minus.style.cursor = minus.disabled ? 'not-allowed' : 'pointer';
      }
      if (plus) {
        plus.disabled = val >= spec.max;
        plus.style.opacity = plus.disabled ? '.35' : '1';
        plus.style.cursor = plus.disabled ? 'not-allowed' : 'pointer';
      }
    }
  }

  function missApplySize(rec) {
    if (!rec || !rec.el) return;
    const k = (n) => pxOf('own', n);
    const { widthPct, heightPct } = missPref();
    // F6-4：宽度 = 基准 × 倍率，跟列数彻底无关（fixed7 起基准就是窗口本体宽）
    const maxW = Math.max(320, window.innerWidth - 40);
    const wantW = (MISS_BASE_W * widthPct) / 100;
    rec.el.style.width = Math.round(Math.min(Math.max(360, wantW), maxW)) + 'px';
    const content = rec.el.querySelector('[data-el="miss-content"]');
    const bar = rec.el.querySelector('[data-el="list-bar"]');
    // 外框占用（标题栏 + 栏下间距 + 底部内边距 + 边框）实时量，不写死
    const chromeH = (bar ? bar.getBoundingClientRect().height : k(26)) + k(8) + k(10) + 2;
    if (content) {
      const maxH = Math.max(200, window.innerHeight - 16);
      const wantH = Math.min((MISS_BASE_H * heightPct) / 100, maxH);
      content.style.height = Math.max(120, Math.round(wantH - chromeH)) + 'px';
    }
  }

  function listPlaceBeside(rec, mode) {
    if (!rec || !rec.el) return;
    const saved = (missPref().pos || {})[mode];
    if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
      const mr = rec.el.getBoundingClientRect();
      rec.el.style.left = Math.max(4, Math.min(saved.x, window.innerWidth - mr.width - 4)) + 'px';
      rec.el.style.top = Math.max(4, Math.min(saved.y, window.innerHeight - 60)) + 'px';
      return;
    }
    const own = winEl('own');
    const pr = own ? own.getBoundingClientRect() : { right: window.innerWidth - 16, left: window.innerWidth - 280, top: 100 };
    placeBeside(pr, rec.el);
  }

  function renderListPanel(mode, force = false) {
    const rec = listPanels[mode];
    if (!rec || !rec.el) return;
    const content = rec.el.querySelector('[data-el="miss-content"]');
    if (!content) return;
    const k = (n) => pxOf('own', n);
    rec.el.style.fontSize = k(12) + 'px';
    const d = state.ownership;
    const { splitAt } = missPref();
    const vis = listVis(mode);
    const sig = `${mode}|${d && d.time}|${listTiers(mode).map((t) => listEntries(t, mode).length).join(',')}|${splitAt}|${vis.ssr}|${vis.lowOn}|${JSON.stringify(vis.low)}|${fontPxOf('own')}|${rec.hitKey || ''}`;
    if (!force && sig === rec.sig && content.firstChild) return;
    rec.sig = sig;
    const built = missContentHtml(mode, rec.hits);
    content.innerHTML = built.html;
    rec.el.setAttribute('data-cols', String(built.cols));
    missApplySize(rec);
    listPlaceBeside(rec, mode);
    // 命中项滚动到可视区
    const hitEl = content.querySelector('[data-hit="1"]');
    if (hitEl && hitEl.scrollIntoView && force !== 'noscroll') {
      try { hitEl.scrollIntoView({ block: 'center' }); } catch (e) { /* ignore */ }
    }
  }

  // fixed9：名单窗收起——只隐藏内容区 + 底部提示（提示就在内容区里），剩下那条就是 [data-el="list-bar"]
  function setListMinimized(rec, mode, min) {
    if (!rec || !rec.el) return;
    const k = (n) => pxOf('own', n);
    rec.min = !!min;
    const content = rec.el.querySelector('[data-el="miss-content"]');
    const bar = rec.el.querySelector('[data-el="list-bar"]');
    const minBtn = rec.el.querySelector('[data-list-min]');
    const resBtn = rec.el.querySelector('[data-list-restore]');
    if (content) content.style.display = min ? 'none' : 'flex';
    if (bar) bar.style.marginBottom = min ? '0px' : k(8) + 'px';
    if (minBtn) minBtn.style.display = min ? 'none' : 'inline-flex';
    if (resBtn) resBtn.style.display = min ? 'inline-flex' : 'none';
    rec.el.style.paddingBottom = min ? '0px' : k(10) + 'px';
    if (!min) {
      missApplySize(rec);
      listPlaceBeside(rec, mode);
    }
  }

  function closeListPanel(mode) {
    const rec = listPanels[mode];
    if (!rec) return;
    closeListPreview(rec);
    closeListMenu(rec);
    rec.el.remove();
    listPanels[mode] = null;
    state.ownExpanded = !!(listPanels.missing || listPanels.owned);
  }

  function closeAllListPanels() {
    for (const m of ['missing', 'owned']) if (listPanels[m]) closeListPanel(m);
  }

  // ---------- 搜索预览弹层 ----------

  function closeListPreview(rec) {
    if (rec && rec.previewOff) {
      document.removeEventListener('mousedown', rec.previewOff, true);
      rec.previewOff = null;
    }
    if (rec && rec.previewEl) {
      rec.previewEl.remove();
      rec.previewEl = null;
    }
  }

  function renderListPreview(rec, mode) {
    closeListPreview(rec);
    const input = rec.el.querySelector('[data-search-input]');
    const q = rec.query || '';
    if (!input || !q.trim()) return;
    const all = searchMatches(mode, q);
    if (!all.length) return;
    const sp = searchPref();
    const k = (n) => pxOf('own', n);
    const items = all.slice(0, sp.previewCount);
    const box = document.createElement('div');
    box.className = UI_CLASS;
    box.setAttribute('data-search-preview', '1');
    Object.assign(box.style, {
      position: 'fixed',
      zIndex: parentZPlus1(rec.el),
      width: Math.max(k(220), input.getBoundingClientRect().width) + 'px',
      maxHeight: sp.previewHeight + 'px',
      overflowY: 'auto',
      padding: k(4) + 'px',
      borderRadius: k(9) + 'px',
      background: 'rgb(24,27,34)',
      border: '1px solid rgba(255,255,255,0.16)',
      boxShadow: '0 12px 30px rgba(0,0,0,0.55)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: k(11) + 'px',
      color: '#f3f4f6',
    });
    box.innerHTML = items
      .map(({ tier, e }, i) => {
        const sel = rec.previewIndex === i;
        return `<div data-preview-idx="${i}" data-tier="${tier}" data-uid="${escapeHtml(String(e.uid))}"
          style="display:flex;align-items:center;gap:${k(6)}px;padding:${k(4)}px ${k(6)}px;border-radius:${k(6)}px;cursor:pointer;${sel ? 'background:rgba(59,130,246,0.28);outline:1px solid rgba(96,165,250,0.85);' : ''}">
          ${tierBadgeHtml(tier, k)}
          <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(e.name || '')}</span>
          <span style="color:#9ca3af;font-size:${k(9)}px;flex:none;">${escapeHtml(String(e.uid || ''))}</span>
        </div>`;
      })
      .join('') +
      (all.length > items.length
        ? `<div style="color:#6b7280;font-size:${k(9)}px;padding:${k(3)}px ${k(6)}px;">共 ${all.length} 条，显示前 ${items.length} 条</div>`
        : '');
    document.body.appendChild(box);
    rec.previewEl = box;

    // 点外部关闭预览
    if (rec.previewOff) document.removeEventListener('mousedown', rec.previewOff, true);
    rec.previewOff = (ev) => {
      if (!rec.previewEl) return;
      if (box.contains(ev.target)) return;
      const inp = rec.el.querySelector('[data-search-input]');
      if (inp && inp.contains(ev.target)) return;
      closeListPreview(rec);
    };
    setTimeout(() => document.addEventListener('mousedown', rec.previewOff, true), 0);

    const r = input.getBoundingClientRect();
    let left = r.left;
    if (left + box.offsetWidth > window.innerWidth - 8) left = window.innerWidth - box.offsetWidth - 8;
    let top = r.bottom + 4;
    if (top + box.offsetHeight > window.innerHeight - 8) top = Math.max(8, r.top - box.offsetHeight - 4);
    box.style.left = Math.round(left) + 'px';
    box.style.top = Math.round(top) + 'px';

    box.addEventListener('click', (ev) => {
      const row = ev.target.closest('[data-preview-idx]');
      if (!row) return;
      const idx = parseInt(row.getAttribute('data-preview-idx'), 10);
      if (rec.previewIndex !== idx) {
        // 第一次点击：选中
        rec.previewIndex = idx;
        renderListPreview(rec, mode);
        return;
      }
      // 第二次点击：填入并检索
      const uid = row.getAttribute('data-uid');
      const hit = all.find((x) => String(x.e.uid) === uid);
      const name = hit ? hit.e.name : row.textContent;
      rec.query = String(name || '');
      const inp = rec.el.querySelector('[data-search-input]');
      if (inp) inp.value = rec.query;
      runListSearch(rec, mode);
      closeListPreview(rec);
    });
  }

  function runListSearch(rec, mode) {
    const matches = searchMatches(mode, rec.query);
    rec.hits = new Set(matches.map((x) => String(x.e.uid)));
    rec.hitKey = matches.map((x) => x.e.uid).join(',');
    rec.previewIndex = -1;
    renderListPanel(mode, true);
  }

  // ---------- 列表菜单（三个杠） ----------

  function closeListMenu(rec) {
    if (rec && rec.menuOff) {
      document.removeEventListener('mousedown', rec.menuOff, true);
      rec.menuOff = null;
    }
    if (rec && rec.menuEl) {
      rec.menuEl.remove();
      rec.menuEl = null;
    }
  }

  function listMenuHtml(mode, k) {
    const sp = searchPref();
    const vis = listVis(mode);
    const seg = (active) =>
      `border:1px solid ${active ? 'rgba(96,165,250,0.9)' : 'rgba(255,255,255,0.14)'};` +
      `background:${active ? 'rgba(59,130,246,0.28)' : 'rgba(255,255,255,0.05)'};` +
      `color:${active ? '#bfdbfe' : '#e5e7eb'};`;
    const btn = (attr, label, active, extra = '') =>
      `<button ${attr} ${extra} style="padding:${k(5)}px 0;border-radius:${k(6)}px;cursor:pointer;font-family:inherit;font-size:${k(10)}px;${seg(active)}">${label}</button>`;
    const modes = [['contains', '包含'], ['prefix', '前缀'], ['exact', '精确']];
    const lowBtns = LOW_TIERS.map((t) => btn(`data-low="${t}"`, t, vis.low[t], vis.lowOn ? '' : 'disabled')).join('');
    const stepBtn = (key, dir) => {
      const atEdge = dir < 0 ? missSizeValue(key) <= MISS_SIZE_SPEC[key].min : missSizeValue(key) >= MISS_SIZE_SPEC[key].max;
      const icon =
        dir < 0
          ? '<rect x="1.6" y="4.2" width="6.8" height="1.6" rx="0.8" fill="currentColor"/>'
          : '<rect x="1.6" y="4.2" width="6.8" height="1.6" rx="0.8" fill="currentColor"/><rect x="4.2" y="1.6" width="1.6" height="6.8" rx="0.8" fill="currentColor"/>';
      return `<button data-size-step="${key}" data-dir="${dir}" title="${dir < 0 ? '−5' : '+5'}"${atEdge ? ' disabled' : ''}
        style="flex:none;width:${k(18)}px;height:${k(18)}px;display:inline-flex;align-items:center;justify-content:center;padding:0;border-radius:${k(5)}px;border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.06);color:#e5e7eb;cursor:pointer;${atEdge ? 'opacity:.35;cursor:not-allowed;' : ''}">
        <svg width="${k(10)}" height="${k(10)}" viewBox="0 0 10 10">${icon}</svg></button>`;
    };
    const sizeRow = (key) => {
      const spec = MISS_SIZE_SPEC[key];
      const val = missSizeValue(key);
      return `<div data-size-row="${key}" style="display:flex;align-items:center;gap:${k(4)}px;margin-top:${k(4)}px;">
        <span style="flex:none;width:${k(26)}px;color:#9ca3af;font-size:${k(10)}px;">${spec.label}</span>
        ${stepBtn(key, -1)}
        <input data-size-range="${key}" type="range" min="${spec.min}" max="${spec.max}" step="${spec.step}" value="${val}"
          style="flex:1;min-width:0;accent-color:#3b82f6;cursor:pointer;" />
        ${stepBtn(key, 1)}
        <span data-size-label="${key}" style="flex:none;width:${k(34)}px;text-align:right;color:#bfdbfe;font-size:${k(10)}px;">${val}${spec.suffix}</span>
      </div>`;
    };
    return `
      <div style="font-size:${k(10)}px;color:#9ca3af;padding:0 0 ${k(4)}px;">搜索匹配（两列表共用）</div>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:${k(4)}px;">
        ${modes.map(([v, label]) => btn(`data-match="${v}"`, label, sp.mode === v)).join('')}
      </div>
      <div style="font-size:${k(10)}px;color:#9ca3af;padding:${k(8)}px 0 ${k(4)}px;">可见性</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:${k(4)}px;">
        ${btn('data-vis="ssr"', 'SSR', vis.ssr)}
        ${btn('data-vis="low"', 'SR 及以下', vis.lowOn)}
      </div>
      <div style="font-size:${k(9)}px;color:${vis.lowOn ? '#9ca3af' : '#5b6270'};padding:${k(6)}px 0 ${k(4)}px;">选择可见稀有度${vis.lowOn ? '' : '（先开 SR 及以下）'}</div>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:${k(4)}px;${vis.lowOn ? '' : 'opacity:.4;pointer-events:none;'}">
        ${lowBtns}
      </div>
      <div style="font-size:${k(10)}px;color:#9ca3af;padding:${k(9)}px 0 ${k(2)}px;">窗口大小（两列表共用）</div>
      ${sizeRow('width')}
      ${sizeRow('height')}
      ${sizeRow('split')}
      <div style="display:flex;align-items:center;gap:${k(6)}px;margin-top:${k(9)}px;">
        <span style="flex:none;color:#9ca3af;font-size:${k(10)}px;">预览条数（1~50）</span>
        <input data-prev-count type="number" min="1" max="50" step="1" value="${sp.previewCount}"
          style="flex:1;min-width:0;padding:${k(3)}px ${k(6)}px;border-radius:${k(6)}px;border:1px solid rgba(255,255,255,0.18);background:rgba(0,0,0,0.35);color:#fff;font-size:${k(11)}px;outline:none;" />
      </div>
      <div style="display:flex;align-items:center;gap:${k(6)}px;margin-top:${k(6)}px;">
        <span style="flex:none;color:#9ca3af;font-size:${k(10)}px;">预览高度</span>
        <input data-prev-height type="range" min="80" max="400" step="10" value="${sp.previewHeight}"
          style="flex:1;min-width:0;accent-color:#3b82f6;cursor:pointer;" />
        <span data-prev-height-label style="flex:none;width:${k(44)}px;text-align:right;color:#bfdbfe;font-size:${k(10)}px;">${sp.previewHeight}px</span>
      </div>`;
  }

  function openListMenu(rec, mode, anchor) {
    closeListMenu(rec);
    closeListPreview(rec);
    const k = (n) => pxOf('own', n);
    const box = document.createElement('div');
    box.className = UI_CLASS;
    box.setAttribute('data-list-menu', mode);
    Object.assign(box.style, {
      position: 'fixed',
      zIndex: parentZPlus1(rec.el),
      minWidth: k(230) + 'px',
      padding: k(8) + 'px',
      borderRadius: k(9) + 'px',
      background: 'rgb(32,35,43)',
      border: '1px solid rgba(255,255,255,0.16)',
      boxShadow: '0 12px 30px rgba(0,0,0,0.55)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: k(11) + 'px',
      color: '#f3f4f6',
      maxHeight: 'calc(100vh - 12px)',
      overflowY: 'auto',
    });
    box.innerHTML = listMenuHtml(mode, k);
    document.body.appendChild(box);
    rec.menuEl = box;

    placeMenuOutsideWindow(box, anchor, rec.el);

    box.addEventListener('click', (e) => {
      const mb = e.target.closest('button[data-match]');
      if (mb) {
        searchSave({ mode: mb.getAttribute('data-match') });
        openListMenu(rec, mode, anchor);
        return;
      }
      const vb = e.target.closest('button[data-vis]');
      if (vb) {
        const which = vb.getAttribute('data-vis');
        if (which === 'ssr') listVisSave(mode, { ssr: !listVis(mode).ssr });
        else listVisSave(mode, { lowOn: !listVis(mode).lowOn });
        renderListPanel(mode, true);
        openListMenu(rec, mode, anchor);
        return;
      }
      const lb = e.target.closest('button[data-low]');
      if (lb && !lb.disabled) {
        const t = lb.getAttribute('data-low');
        const low = Object.assign({}, listVis(mode).low);
        low[t] = !low[t];
        listVisSave(mode, { low });
        renderListPanel(mode, true);
        openListMenu(rec, mode, anchor);
        return;
      }
      const sb = e.target.closest('button[data-size-step]');
      if (sb && !sb.disabled) {
        stepMissSize(sb.getAttribute('data-size-step'), Number(sb.getAttribute('data-dir')) || 1);
      }
    });

    box.addEventListener('input', (e) => {
      const rg = e.target.closest('input[data-size-range]');
      if (rg) {
        setMissSize(rg.getAttribute('data-size-range'), parseInt(rg.value, 10) || 0);
        return;
      }
      const c = e.target.closest('input[data-prev-count]');
      if (c) {
        const raw = parseInt(c.value, 10);
        const v = Number.isFinite(raw) ? Math.min(50, Math.max(1, raw)) : 8;
        searchSave({ previewCount: v });
        return;
      }
      const h = e.target.closest('input[data-prev-height]');
      if (h) {
        const v = Math.min(400, Math.max(80, Math.round(parseInt(h.value, 10) / 10) * 10 || 240));
        searchSave({ previewHeight: v });
        const lab = box.querySelector('[data-prev-height-label]');
        if (lab) lab.textContent = v + 'px';
      }
    });

    // 点外部关闭菜单
    if (rec.menuOff) document.removeEventListener('mousedown', rec.menuOff, true);
    rec.menuOff = (ev) => {
      if (!rec.menuEl) return;
      if (box.contains(ev.target)) return;
      if (ev.target.closest && ev.target.closest('[data-list-menu-btn]')) return;
      closeListMenu(rec);
    };
    setTimeout(() => document.addEventListener('mousedown', rec.menuOff, true), 0);
    // 条数输入框失焦时把非法值写回
    box.addEventListener('change', (e) => {
      const c = e.target.closest('input[data-prev-count]');
      if (!c) return;
      const raw = parseInt(c.value, 10);
      const v = Number.isFinite(raw) ? Math.min(50, Math.max(1, raw)) : 8;
      c.value = String(v);
      searchSave({ previewCount: v });
    });
  }

  // ---------- 面板骨架 ----------

  function initListDrag(rec, mode) {
    const el = rec.el;
    const bar = el.querySelector('[data-el="list-bar"]');
    if (!bar) return;
    let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;
    bar.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      if (e.target.closest('[data-search-box]')) return;
      const r = el.getBoundingClientRect();
      dragging = true;
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
      if (bar.setPointerCapture) bar.setPointerCapture(e.pointerId);
      bar.style.cursor = 'grabbing';
    });
    bar.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const w = el.getBoundingClientRect().width;
      const left = Math.max(4, Math.min(ox + e.clientX - sx, window.innerWidth - w - 4));
      const top = Math.max(4, Math.min(oy + e.clientY - sy, window.innerHeight - 40));
      el.style.left = Math.round(left) + 'px';
      el.style.top = Math.round(top) + 'px';
    });
    const end = () => {
      if (!dragging) return;
      dragging = false;
      bar.style.cursor = 'grab';
      const r = el.getBoundingClientRect();
      const p = missPref().pos;
      p[mode] = { x: Math.round(r.left), y: Math.round(r.top) };
      missSave({ pos: p });
    };
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', end);
  }

  function searchBoxToggle(rec, mode, open) {
    const box = rec.el.querySelector('[data-search-box]');
    const input = rec.el.querySelector('[data-search-input]');
    if (!box) return;
    const k = (n) => pxOf('own', n);
    box.style.width = open ? k(190) + 'px' : '0px';
    box.style.opacity = open ? '1' : '0';
    box.style.borderColor = open ? 'rgba(96,165,250,0.9)' : 'rgba(255,255,255,0.14)';
    if (open && input) setTimeout(() => input.focus(), 120);
    if (!open) {
      if (input) input.value = '';
      rec.query = '';
      rec.hits = null;
      rec.hitKey = '';
      rec.previewIndex = -1;
      closeListPreview(rec);
      renderListPanel(mode, true);
    }
  }

  function listBarHtml(mode, k) {
    const barH = barHeightOf('own');
    const icon = barIconPx('own');
    const sIcon = Math.max(11, Math.round(icon * 0.8));
    return `<div data-el="list-bar" style="height:${barH}px;display:flex;align-items:center;gap:${k(6)}px;margin:${-k(10)}px ${-MISS_PAD_X}px ${k(8)}px;padding:0 ${k(8)}px;background:rgba(255,255,255,0.05);cursor:grab;user-select:none;">
      <button data-list-menu-btn title="列表选项" style="flex:none;display:inline-flex;align-items:center;justify-content:center;background:none;border:none;cursor:pointer;padding:${k(4)}px;border-radius:${k(4)}px;">
        <svg width="${icon}" height="${icon}" viewBox="0 0 14 14" fill="#c3c8d4"><rect x="1" y="2.6" width="12" height="1.7" rx="0.85"/><rect x="1" y="6.1" width="12" height="1.7" rx="0.85"/><rect x="1" y="9.6" width="12" height="1.7" rx="0.85"/></svg>
      </button>
      <span data-el="list-title" style="flex:1;min-width:0;font-size:${k(12)}px;font-weight:600;color:#e5e7eb;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${LIST_TITLES[mode]}</span>
      <div data-search-box style="flex:none;width:0;opacity:0;overflow:hidden;transition:width .18s ease,opacity .18s ease;display:flex;align-items:center;gap:${k(3)}px;height:${Math.max(24, Math.round(barH * 0.55))}px;border:1px solid rgba(255,255,255,0.14);border-radius:${k(7)}px;background:rgba(0,0,0,0.35);">
        <span style="flex:none;display:inline-flex;padding-left:${k(5)}px;">
          <svg width="${sIcon}" height="${sIcon}" viewBox="0 0 14 14" fill="none" stroke="#9ca3af" stroke-width="1.6"><circle cx="6" cy="6" r="4"/><path d="M9.2 9.2l3 3"/></svg>
        </span>
        <input data-search-input type="text" placeholder="名字 / UID" style="flex:1;min-width:0;background:none;border:none;outline:none;color:#fff;font-size:${k(11)}px;" />
        <button data-search-clear title="取消搜索" style="flex:none;display:inline-flex;align-items:center;justify-content:center;background:none;border:none;cursor:pointer;padding:0 ${k(5)}px;">
          <svg width="${sIcon}" height="${sIcon}" viewBox="0 0 12 12" fill="none" stroke="#9ca3af" stroke-width="1.6" stroke-linecap="round"><path d="M2.2 2.2l7.6 7.6M9.8 2.2l-7.6 7.6"/></svg>
        </button>
      </div>
      <button data-search-toggle title="搜索" style="flex:none;display:inline-flex;align-items:center;justify-content:center;background:none;border:none;cursor:pointer;padding:${k(4)}px;">
        <svg width="${sIcon + 2}" height="${sIcon + 2}" viewBox="0 0 14 14" fill="none" stroke="#c3c8d4" stroke-width="1.7"><circle cx="6" cy="6" r="4"/><path d="M9.2 9.2l3 3"/></svg>
      </button>
      <button data-list-min title="最小化" style="flex:none;display:inline-flex;align-items:center;justify-content:center;background:none;border:none;cursor:pointer;padding:${k(4)}px ${k(5)}px;">
        <svg width="${icon}" height="${icon}" viewBox="0 0 12 12"><rect x="2" y="5.2" width="8" height="1.6" rx="0.8" fill="#9ca3af"/></svg>
      </button>
      <button data-list-restore title="还原" style="display:none;flex:none;align-items:center;justify-content:center;background:none;border:none;cursor:pointer;padding:${k(4)}px ${k(5)}px;">
        <svg width="${icon}" height="${icon}" viewBox="0 0 12 12" fill="none" stroke="#9ca3af" stroke-width="1.4"><rect x="2" y="2" width="8" height="8" rx="1.5"/></svg>
      </button>
      <button data-list-close title="关闭" style="flex:none;display:inline-flex;align-items:center;justify-content:center;background:none;border:none;cursor:pointer;padding:${k(4)}px ${k(5)}px;">
        <svg width="${icon}" height="${icon}" viewBox="0 0 12 12" fill="none" stroke="#9ca3af" stroke-width="1.6" stroke-linecap="round"><path d="M2.2 2.2l7.6 7.6M9.8 2.2l-7.6 7.6"/></svg>
      </button>
    </div>`;
  }

  function openListPanel(mode) {
    if (listPanels[mode]) return;
    const k = (n) => pxOf('own', n);
    const el = document.createElement('div');
    el.className = UI_CLASS;
    el.setAttribute('data-list-panel', '1');
    el.setAttribute('data-mode', mode);
    el.setAttribute('data-raisable', '1');
    Object.assign(el.style, {
      position: 'fixed',
      display: 'flex',
      flexDirection: 'column',
      padding: `${k(10)}px ${MISS_PAD_X}px`,
      borderRadius: k(10) + 'px',
      background: 'rgb(28,30,38)',
      border: '1px solid rgba(255,255,255,0.16)',
      boxShadow: '0 14px 34px rgba(0,0,0,0.55)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: k(12) + 'px',
      color: '#f3f4f6',
      overflow: 'hidden',
      // 尺寸语义写死成 border-box：不依赖宿主页面有没有 Tailwind 的 preflight
      boxSizing: 'border-box',
    });
    el.innerHTML =
      listBarHtml(mode, k) +
      `<div data-el="miss-content" style="display:flex;flex-direction:column;min-height:0;overflow:hidden;"></div>`;
    document.body.appendChild(el);
    raiseEl(el);
    const rec = { el, sig: '', query: '', hits: null, hitKey: '', previewIndex: -1, previewEl: null, menuEl: null };
    listPanels[mode] = rec;
    state.ownExpanded = true;
    initListDrag(rec, mode);
    renderListPanel(mode, true);

    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-list-menu-btn]')) {
        e.stopPropagation();
        openListMenu(rec, mode, e.target.closest('[data-list-menu-btn]'));
        return;
      }
      if (e.target.closest('[data-search-toggle]')) {
        const box = el.querySelector('[data-search-box]');
        const open = !box || box.style.width === '0px' || box.style.width === '';
        searchBoxToggle(rec, mode, open);
        return;
      }
      if (e.target.closest('[data-search-clear]')) {
        searchBoxToggle(rec, mode, false);
        return;
      }
      if (e.target.closest('[data-list-min]')) {
        setListMinimized(rec, mode, true);
        renderUI();
        return;
      }
      if (e.target.closest('[data-list-restore]')) {
        setListMinimized(rec, mode, false);
        renderUI();
        return;
      }
      if (e.target.closest('[data-list-close]')) {
        closeListPanel(mode);
        renderUI();
        return;
      }
      const info = e.target.closest('[data-miss-info]');
      if (info) {
        const row = info.closest('[data-miss]');
        if (row) openMissDetail(row.getAttribute('data-uid'), info);
        return;
      }
      const item = e.target.closest('[data-miss]');
      if (item) handleMissingClick(item);
    });

    el.addEventListener('input', (e) => {
      const inp = e.target.closest('[data-search-input]');
      if (!inp) return;
      rec.query = inp.value;
      rec.previewIndex = -1;
      renderListPreview(rec, mode);
    });

    el.addEventListener('keydown', (e) => {
      const inp = e.target.closest('[data-search-input]');
      if (!inp) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        runListSearch(rec, mode);
        closeListPreview(rec);
      } else if (e.key === 'Escape') {
        searchBoxToggle(rec, mode, false);
      }
    });

    if (!listResizeBound) {
      listResizeBound = true;
      window.addEventListener('resize', () => {
        for (const m of ['missing', 'owned']) if (listPanels[m]) renderListPanel(m, true);
      });
    }
  }


  function toggleListPanel(mode) {
    if (listPanels[mode]) closeListPanel(mode);
    else openListPanel(mode);
    renderUI();
  }

  // --- 精确人气浮层 ---

  const POP_ID = 'laplace-exact-pop';
  let popLastKey = '';

  function toNum(text) {
    const n = parseInt(String(text || '').replace(/,/g, ''), 10);
    return Number.isFinite(n) ? n : 0;
  }

  function readCardDetail() {
    const dlg = document.querySelector('[role="dialog"]');
    if (!dlg) return null;
    const t = dlg.innerText || '';
    if (!/人气/.test(t)) return null;
    const fans = toNum((t.match(/粉丝数\s*([\d,]+)/) || [])[1]);
    if (!fans) return null;
    const fc = toNum((t.match(/粉丝团\s*([\d,]+)/) || [])[1]);
    const guards = toNum((t.match(/(\d+)\s*位舰长/) || [])[1]);
    return { dlg, fans, fc, guards, pop: fans + 100 * fc + 1000 * guards };
  }

  function removePopBox() {
    const box = document.getElementById(POP_ID);
    if (box) box.remove();
    popLastKey = '';
  }

  function updateExactPop() {
    clearExpiredNotice();
    const info = readCardDetail();
    if (!info || info.pop < 10000) {
      removePopBox();
      return;
    }
    const sizes = popSizes();
    const widthPct = Math.min(POP_WIDTH_MAX, Math.max(POP_WIDTH_MIN, Number(pref.pop && pref.pop.widthPct) || 100));
    const key = `${info.fans}|${info.fc}|${info.guards}|${sizes.label}|${sizes.value}|${sizes.formula}|${widthPct}`;
    let box = document.getElementById(POP_ID);
    if (!box) {
      box = document.createElement('div');
      box.id = POP_ID;
      document.body.appendChild(box);
    }
    const maxW = Math.max(250, Math.round(window.innerWidth - POP_EDGE_KEEP));
    if (key !== popLastKey) {
      popLastKey = key;
      box.innerHTML = `<div style="font-family:'Barlow Condensed','Barlow Condensed Fallback',system-ui;color:#f7f4ff;">
        <div style="font-size:${sizes.label}px;letter-spacing:.12em;color:#a5adc6;margin-bottom:3px;">精确人气</div>
        <div data-el="pop-num" style="font-size:${sizes.value}px;line-height:1.05;font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;">${info.pop.toLocaleString('en-US')}</div>
        <div style="font-size:${sizes.formula}px;color:#8a90a6;margin-top:7px;line-height:1.35;">粉丝 ${info.fans.toLocaleString('en-US')} + 粉丝团 ${info.fc.toLocaleString('en-US')}×100 + 舰长 ${info.guards}×1000</div>
      </div>`;
    }
    // 宽度跟随内容：先撑到上限，再用 Range 量数值文本的真实宽度（scrollWidth 会被容器宽撑满）
    box.style.width = maxW + 'px';
    const numEl = box.querySelector('[data-el="pop-num"]');
    let textW = 0;
    if (numEl) {
      const range = document.createRange();
      range.selectNodeContents(numEl);
      textW = range.getBoundingClientRect().width;
    }
    const need = Math.ceil((textW || 222) + 28);
    const width = Math.min(maxW, Math.max(250, Math.round(Math.max(250, need) * (widthPct / 100))));
    box.style.width = width + 'px';

    const r = info.dlg.getBoundingClientRect();
    const row = Array.from(info.dlg.querySelectorAll('*')).find(
      (el) => el.children.length === 0 && el.textContent.trim() === '人气'
    );
    const anchorTop = row ? row.getBoundingClientRect().top - 8 : r.top + 90;
    const wins = Array.from(document.querySelectorAll('.' + UI_CLASS)).filter((w) => !w.hasAttribute('data-tier-menu'));
    const winRects = wins.map((w) => w.getBoundingClientRect()).filter((x) => x.width >= 40);
    const fits = (l, t) =>
      l >= 8 &&
      l + width <= window.innerWidth - 8 &&
      t >= 8 &&
      t + 90 <= window.innerHeight - 8 &&
      !winRects.some((pr) => l < pr.right - 2 && l + width > pr.left + 2 && t < pr.bottom - 2 && t + 110 > pr.top + 2);
    const cands = [
      { left: r.right + 14, top: anchorTop },
      { left: r.left - width - 14, top: anchorTop },
      { left: Math.min(r.right - width, window.innerWidth - width - 8), top: r.bottom + 12 },
      { left: Math.max(8, r.left), top: Math.max(8, r.top - 110 - 12) },
    ];
    const pick =
      cands.find((c) => fits(c.left, c.top)) ||
      { left: Math.max(8, Math.min(cands[0].left, window.innerWidth - width - 8)), top: Math.max(8, anchorTop) };
    Object.assign(box.style, {
      position: 'fixed',
      zIndex: '2147483000',
      left: Math.round(pick.left) + 'px',
      top: Math.round(pick.top) + 'px',
      width: width + 'px',
      background: 'rgba(20,22,28,.94)',
      border: '1px solid rgba(255,255,255,.16)',
      borderRadius: '12px',
      padding: '10px 14px',
      boxShadow: '0 10px 28px rgba(0,0,0,.45)',
      backdropFilter: 'blur(8px)',
      pointerEvents: 'none',
    });
  }

  let popTimer = setInterval(updateExactPop, 500);

  // --- 高罕提醒持久化 ---

  const NOTICE_KEY = '100bvHelper.notices';

  function saveNotices() {
    try {
      localStorage.setItem(NOTICE_KEY, JSON.stringify(state.notices || []));
    } catch (e) {
      /* ignore */
    }
  }

  function loadNotices() {
    try {
      const raw = localStorage.getItem(NOTICE_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.slice(-NOTICE_LIMIT) : [];
    } catch (e) {
      return [];
    }
  }

  // --- fixed9：本地提醒日志（100bvHelper.noticeLog，上限 5000 条，可导出 .txt） ---

  const NOTICE_LOG_KEY = '100bvHelper.noticeLog';
  const NOTICE_LOG_MAX = 5000;

  function saveNoticeLog() {
    try {
      localStorage.setItem(NOTICE_LOG_KEY, JSON.stringify(state.noticeLog || []));
    } catch (e) {
      /* ignore */
    }
  }

  function appendNoticeLog(entries) {
    if (!entries || !entries.length) return 0;
    if (!Array.isArray(state.noticeLog)) state.noticeLog = [];
    for (const e of entries) {
      state.noticeLog.push({
        uid: String(e.uid || ''),
        tier: String(e.tier || ''),
        name: String(e.name || ''),
        time: String(e.time || ''),
      });
    }
    if (state.noticeLog.length > NOTICE_LOG_MAX) state.noticeLog = state.noticeLog.slice(-NOTICE_LOG_MAX);
    saveNoticeLog();
    return entries.length;
  }

  function loadNoticeLog() {
    const hadKey = localStorage.getItem(NOTICE_LOG_KEY) !== null;
    let dirty = !hadKey;
    let arr = [];
    try {
      const raw = localStorage.getItem(NOTICE_LOG_KEY);
      arr = raw ? JSON.parse(raw) : [];
    } catch (e) {
      arr = [];
    }
    if (!Array.isArray(arr)) arr = [];
    const norm = (n) => ({
      uid: String((n && n.uid) || ''),
      tier: String((n && n.tier) || ''),
      name: String((n && n.name) || ''),
      time: String((n && n.time) || ''),
    });
    arr = arr.filter((n) => n && typeof n === 'object').map(norm);
    // 首次升级到 fixed9：把旧 100bvHelper.notices 的内容并入日志（只做一次）
    if (!hadKey) {
      const today = statsDayKey();
      const seen = new Set(arr.map((n) => n.uid + '|' + n.time));
      for (const n of loadNotices()) {
        const item = norm(n);
        // 旧格式只有「时:分:秒」，补上今天的日期，导出时格式才统一
        if (/^\d{2}:\d{2}:\d{2}$/.test(item.time)) item.time = `${today} ${item.time}`;
        const key = item.uid + '|' + item.time;
        if (seen.has(key)) continue;
        seen.add(key);
        arr.push(item);
      }
    }
    if (arr.length > NOTICE_LOG_MAX) {
      arr = arr.slice(-NOTICE_LOG_MAX);
      dirty = true;
    }
    state.noticeLog = arr;
    if (dirty) saveNoticeLog();
    return arr;
  }

  // 导出用：一行 = 时间 / 档位 / 名字 / UID
  function noticeLogLines() {
    return (state.noticeLog || []).map((n) =>
      [n.time || '', n.tier || '', n.name || '', String(n.uid || '')].join('\t')
    );
  }

  function exportNoticeLog() {
    const lines = noticeLogLines();
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const name = `100bv-notice-log-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.txt`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/plain;charset=utf-8' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    setStatusNotice(`已导出提醒日志 ${lines.length} 条（${name}）`, 9000);
  }

  // --- 提醒条跳转（J1~J6）：右侧按钮 → 两项小浮层「网页图鉴 / 信息卡」 ---

  function noticeJumpPref() {
    return pref.noticeJump === 'card' ? 'card' : 'codex';
  }

  function noticeJumpSave(v) {
    pref.noticeJump = v === 'card' ? 'card' : 'codex';
    writePrefRaw(pref);
  }

  function deleteNotice(id) {
    const before = (state.notices || []).length;
    state.notices = (state.notices || []).filter((n) => String(n.uid) !== String(id));
    if (state.notices.length === before) return;
    saveNotices();
    renderUI();
  }

  let noticeJumpEl = null;
  let noticeJumpOff = null;
  let noticeJumpKey = null;

  function closeNoticeJumpMenu() {
    if (noticeJumpOff) {
      document.removeEventListener('mousedown', noticeJumpOff, true);
      noticeJumpOff = null;
    }
    if (noticeJumpKey) {
      document.removeEventListener('keydown', noticeJumpKey, true);
      noticeJumpKey = null;
    }
    if (noticeJumpEl) {
      noticeJumpEl.remove();
      noticeJumpEl = null;
    }
  }

  function openNoticeJumpMenu(anchor) {
    const uid = anchor.getAttribute('data-nid-jump') || '';
    const item = (state.notices || []).find((n) => String(n.uid) === String(uid)) || {};
    const reopen = noticeJumpEl && noticeJumpEl.getAttribute('data-for') === uid;
    closeNoticeJumpMenu();
    if (reopen) return;

    const host = winEl('notices');
    const k = (n) => pxOf('notices', n);
    const box = document.createElement('div');
    box.className = UI_CLASS;
    box.setAttribute('data-notice-jump-menu', uid);
    box.setAttribute('data-for', uid);
    Object.assign(box.style, {
      position: 'fixed',
      zIndex: parentZPlus1(host),
      minWidth: k(92) + 'px',
      padding: k(5) + 'px',
      borderRadius: k(8) + 'px',
      background: 'rgb(32,35,43)',
      border: '1px solid rgba(255,255,255,0.16)',
      boxShadow: '0 12px 30px rgba(0,0,0,0.55)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: k(11) + 'px',
      color: '#f3f4f6',
      display: 'flex',
      flexDirection: 'column',
      gap: k(4) + 'px',
    });
    const last = noticeJumpPref();
    const order = last === 'card' ? ['card', 'codex'] : ['codex', 'card'];
    const label = { codex: '网页图鉴', card: '信息卡' };
    box.innerHTML = order
      .map(
        (v) => `<button data-jump="${v}" style="text-align:left;padding:${k(5)}px ${k(7)}px;border-radius:${k(6)}px;cursor:pointer;font-family:inherit;font-size:${k(11)}px;border:1px solid ${
          v === last ? 'rgba(96,165,250,0.9)' : 'rgba(255,255,255,0.14)'
        };background:${v === last ? 'rgba(59,130,246,0.28)' : 'rgba(255,255,255,0.05)'};color:${
          v === last ? '#bfdbfe' : '#e5e7eb'
        };">${label[v]}</button>`
      )
      .join('');
    document.body.appendChild(box);
    noticeJumpEl = box;

    placeMenuOutsideWindow(box, anchor, host);

    box.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-jump]');
      if (!b) return;
      const which = b.getAttribute('data-jump');
      noticeJumpSave(which);
      closeNoticeJumpMenu();
      if (which === 'card') {
        openMissDetail(uid, anchor, { tier: item.tier, name: item.name, noToggle: true });
        return;
      }
      setStatusNotice('正在图鉴里打开这张卡…', 6000);
      openCardInCodex(uid, item.name)
        .then(() => setStatusNotice(`已在网页图鉴打开「${item.name || uid}」`, 6000))
        .catch(() => {
          setStatusNotice(`图鉴里没找到「${item.name || uid}」，已改用信息卡`, 9000);
          openMissDetail(uid, anchor, { tier: item.tier, name: item.name, noToggle: true });
        });
    });

    noticeJumpOff = (ev) => {
      if (box.contains(ev.target)) return;
      if (anchor.contains(ev.target)) return;
      closeNoticeJumpMenu();
    };
    noticeJumpKey = (ev) => {
      if (ev.key === 'Escape') closeNoticeJumpMenu();
    };
    setTimeout(() => {
      document.addEventListener('mousedown', noticeJumpOff, true);
      document.addEventListener('keydown', noticeJumpKey, true);
    }, 0);
  }

  function renderNoticesWindow() {
    const el = winEl('notices');
    if (!el) return;
    const k = (n) => pxOf('notices', n);
    const listEl = el.querySelector('[data-el="notice-list"]');
    const emptyEl = el.querySelector('[data-el="notice-empty"]');
    if (!listEl || !emptyEl) return;
    const items = state.notices || [];
    if (!items.length) {
      listEl.style.display = 'none';
      emptyEl.style.display = 'block';
      listEl.innerHTML = '';
      return;
    }
    emptyEl.style.display = 'none';
    listEl.style.display = 'flex';

    const rows = Array.from(listEl.querySelectorAll('[data-nid]'));
    const prevIds = rows.map((r) => r.getAttribute('data-nid'));
    const ids = items.map((n) => n.uid);
    const changed = prevIds.length !== ids.length || prevIds.some((id, i) => id !== ids[i]);
    if (!changed) return;

    let ghost = null;
    const removed = prevIds.find((id) => !ids.includes(id));
    if (removed) {
      const old = rows.find((r) => r.getAttribute('data-nid') === removed);
      if (old) {
        ghost = old.cloneNode(true);
        ghost.style.pointerEvents = 'none';
      }
    }

    listEl.innerHTML = items
      .map((n) => {
        // F6-2 兜底：老版本把「真实主播」徽章当名字存进来了，这里换回名单里的名字（或 uid）
        const raw = String(n.name || '').trim();
        const nm = CARD_BADGE_WORDS.has(raw) ? nameFromOwnership(n.uid) || String(n.uid || '?') : raw;
        return `<div data-nid="${n.uid}" style="display:flex;align-items:center;gap:${k(4)}px;padding:${k(4)}px ${k(5)}px;border-radius:${k(6)}px;background:rgba(255,255,255,0.05);">
          <div style="flex:1;min-width:0;">
            <div style="font-size:${k(10)}px;color:#9ca3af;line-height:1.35;">${n.time}</div>
            <div style="display:flex;align-items:center;gap:${k(6)}px;font-size:${k(11)}px;line-height:1.5;min-width:0;">
              <span style="flex:none;background:${TIER_BG[n.tier] || '#8a90a6'};color:#1b1727;font-weight:700;border-radius:${k(4)}px;padding:0 ${k(4)}px;font-size:${k(10)}px;">${n.tier}</span>
              <span style="color:#f3f4f6;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(nm)}</span>
            </div>
          </div>
          <button data-nid-jump="${n.uid}" title="跳转：网页图鉴 / 信息卡" style="flex:none;display:inline-flex;align-items:center;justify-content:center;background:none;border:none;cursor:pointer;padding:${k(3)}px ${k(4)}px;border-radius:${k(5)}px;">
            <svg width="${Math.max(12, Math.round(k(13)))}" height="${Math.max(12, Math.round(k(13)))}" viewBox="0 0 14 14" fill="none" stroke="#c3c8d4" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5.6 3.2H3.4a1.4 1.4 0 0 0-1.4 1.4v6a1.4 1.4 0 0 0 1.4 1.4h6a1.4 1.4 0 0 0 1.4-1.4V8.4"/><path d="M8.6 2.2h3.2v3.2"/><path d="M11.6 2.4 6.6 7.4"/></svg>
          </button>
        </div>`;
      })
      .join('');

    if (ghost) {
      listEl.prepend(ghost);
      ghost.animate(
        [{ transform: 'translateY(0)', opacity: 1 }, { transform: 'translateY(-26px)', opacity: 0 }],
        { duration: 240, easing: 'ease-out', fill: 'forwards' }
      );
      setTimeout(() => ghost.remove(), 260);
    }

    const last = listEl.lastElementChild;
    if (last && !prevIds.includes(last.getAttribute('data-nid'))) {
      last.animate(
        [{ transform: 'translateY(8px)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }],
        { duration: 180, easing: 'ease-out' }
      );
    }
  }

  // --- 存档导出 / 导入 ---

  function exportSave() {
    const data = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      data[k] = localStorage.getItem(k);
    }
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const name = `100bv-save-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  }

  function importSave() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = async () => {
      try {
        const file = input.files && input.files[0];
        if (!file) return;
        const data = JSON.parse(await file.text());
        if (!data || typeof data !== 'object') throw new Error('文件格式不对');
        if (!data['laplace:100bv:v1']) throw new Error('不是 100bv 存档文件');
        for (const [k, v] of Object.entries(data)) {
          if (typeof v === 'string') localStorage.setItem(k, v);
        }
        setStatus('存档已导入，正在刷新...');
        setTimeout(() => location.reload(), 600);
      } catch (e) {
        setStatus(`导入失败: ${e?.message || e}`);
      }
    };
    input.click();
  }

  // --- 渲染 ---

  function renderWindow(kind) {
    if (kind === 'notices') renderNoticesWindow();
    else if (kind === 'own') renderOwnershipWindow();
    else renderPanelWindow();
  }

  // fixed9：小按钮一律单行——文字放不下就缩字号，不换行。
  // 面板宽度只随字号档变化（换档会重建窗口，dataset 缓存自然失效），所以量一次就够。
  function fitPanelLabels(el) {
    const w = el.clientWidth;
    if (!w) return; // 被收起时量不到，等展开后的下一次渲染
    if (el.getAttribute('data-fit-w') === String(w)) return;
    el.setAttribute('data-fit-w', String(w));
    for (const span of Array.from(el.querySelectorAll('[data-fit]'))) {
      const host = span.parentElement;
      if (!host) continue;
      const base = Number(span.getAttribute('data-fs')) || 14;
      const avail = host.clientWidth - 4;
      if (avail <= 0) continue;
      let fs = base;
      span.style.fontSize = fs + 'px';
      while (fs > 8 && span.scrollWidth > avail) {
        fs -= 1;
        span.style.fontSize = fs + 'px';
      }
    }
  }

  function renderPanelWindow() {
    const el = winEl('panel');
    if (!el) return;
    const statusEl = el.querySelector('[data-el="status"]');
    const noticeEl = el.querySelector('[data-el="notice"]');
    const autoTitle = el.querySelector('[data-el="auto-title"]');
    const autoSub = el.querySelector('[data-el="auto-sub"]');
    const autoBtn = el.querySelector('button[data-act="auto"]');
    const minAllTitle = el.querySelector('[data-el="minall-title"]');
    if (noticeEl) {
      const n = state.notice && state.notice.text ? state.notice.text : '';
      noticeEl.textContent = n;
      noticeEl.style.display = n ? 'block' : 'none';
    }
    if (statusEl) statusEl.textContent = state.lastStatus;
    // 统计块：大数字 + 小字副标（GOLD / High Rarity）
    for (const key of ['marketClaimed', 'chestsOpened', 'packsOpened']) {
      const n = el.querySelector(`[data-stat="${key}"]`);
      if (n) n.textContent = String(Number(state.stats[key]) || 0);
    }
    for (const [key, suffix] of [
      ['marketGold', ' GOLD'],
      ['chestGold', ' GOLD'],
      ['highRarity', ' High Rarity'],
    ]) {
      const n = el.querySelector(`[data-stat-sub="${key}"]`);
      if (n) n.textContent = String(Number(state.stats[key]) || 0) + (n.getAttribute('data-suffix') || suffix);
    }
    // 运行中 → 琥珀黄底 + 深灰字（未运行 → 蓝底白字），一眼看出挂机状态
    const running = !!(state.running && state.mode === 'auto');
    if (autoTitle) {
      autoTitle.textContent = '全自动挂机';
      autoTitle.style.color = running ? '#1f2937' : '#fff';
    }
    if (autoSub) {
      autoSub.textContent = running ? '运行中 · 点击停止' : '未运行 · 点击开始';
      autoSub.style.color = running ? '#4b5563' : 'rgba(219,234,254,0.92)';
    }
    if (autoBtn) {
      autoBtn.style.background = running ? '#f59e0b' : '#2563eb';
      autoBtn.style.borderColor = running ? '#fbbf24' : 'rgba(96,165,250,0.85)';
    }
    if (minAllTitle) minAllTitle.textContent = bigMinOf() === 'all' ? (state.allMin ? '全部还原' : '全部最小化') : state.allMin ? '全部还原' : BIG_MIN_TEXT[bigMinOf()];
    const minAllSub = el.querySelector('[data-el="minall-sub"]');
    if (minAllSub) minAllSub.textContent = bigMinOf() === 'all' ? '再点一次全部还原' : '双击档位可换回';
    renderNet();
    // 小屏 + 大字号：面板封顶，超出部分在面板里滚动（标题栏永远可见）
    const barEl = el.querySelector('[data-el="dragbar"]');
    const bodyEl = el.querySelector('[data-el="body"]');
    if (bodyEl) {
      const barH = barEl ? barEl.getBoundingClientRect().height : 0;
      const maxH = Math.max(220, window.innerHeight - barH - 44);
      bodyEl.style.maxHeight = Math.round(maxH) + 'px';
      bodyEl.style.overflowY = 'auto';
    }
    clampWin(el);
    applySmallText(el);
    fitPanelLabels(el);
  }

  function renderUI() {
    for (const kind of WIN_KINDS) {
      const el = winEl(kind);
      if (!el) continue;
      const dot = el.querySelector('[data-el="mini-dot"]');
      if (dot) {
        dot.style.display =
          kind === 'notices' && (winPref(kind).min || state.allMin) && state.miniUnread ? 'inline-block' : 'none';
      }
      renderWindow(kind);
    }
    // 内容渲染完高度才是真的，错位必须放在渲染之后
    resolveDefaultOverlaps();
    for (const m of ['missing', 'owned']) if (listPanels[m]) renderListPanel(m);
  }

  const api = {
    start() {
      return runExclusive('auto', autoLoop);
    },
    stop() {
      if (state.running) {
        state.stopRequested = true;
        setStatus('正在停止...');
      }
    },
    claimMarket() {
      return runExclusive('market', claimMarketOnce);
    },
    dumpMarketButtons,
    openChests() {
      return runExclusive('chests', openAllChests);
    },
    openAllPacks() {
      return runExclusive('packs', openPacksThenChests);
    },
    generateGiftCode,
    decodeGiftCode,
    setTier,
    setAllMinimized,
    windows: WIN_IDS,
    // 只读排查用：不做任何写操作（claimShelfOffers 例外，测试里用来验证黄金包计数）
    __debug: {
      hasOpenablePacks,
      getBulkRemaining,
      isDisabledLike,
      isPackTearing,
      readResultCards,
      dismissInfoDialogs,
      packKeyCounts,
      diffPackKeys,
      noticeLogLines,
      homeTabActive,
      claimShelfOffers,
    },
    show() {
      closeTierMenu();
      closePopSize();
      closeGift();
      for (const kind of WIN_KINDS) {
        if (!winEl(kind)) rebuildWindow(kind);
      }
      if (!popTimer) popTimer = setInterval(updateExactPop, 500);
      renderUI();
    },
    destroy() {
      state.stopRequested = true;
      stopHighRarityWatcher(); // fixed9：常驻高罕检测也要停，否则定时器不清零
      closeTierMenu();
      closePopSize();
      closeGift();
      closeNoticeJumpMenu();
      closeAllListPanels();
      closeAllMissDetails();
      if (popTimer) {
        clearInterval(popTimer);
        popTimer = null;
      }
      removePopBox();
      writeStatsNow(); // 换版本前把统计落盘（fixed7）
      saveNoticeLog(); // fixed9：提醒日志也落盘
      const st = document.getElementById(UI_STYLE_ID);
      if (st) st.remove();
      for (const kind of WIN_KINDS) {
        const el = winEl(kind);
        if (el) el.remove();
      }
    },
    state,
  };

  state.ownership = loadOwnership();
  state.notices = loadNotices();
  state.noticeLog = loadNoticeLog();
  loadStats();

  window[GLOBAL_KEY] = api;
  initRaiseOnClick();
  ensureUiStyle();
  createUI();
  renderUI();
  // fixed9：常驻高罕检测（与挂机无关，每 1.5s 只在主页扫一次）
  startHighRarityWatcher();
  // 页面加载后先关一次公告类弹窗（fixed7）
  setTimeout(dismissInfoDialogs, 900);
  console.log(`[100BV Helper] v${VERSION} 已加载（三窗独立 / 字号与拖拽条滑条 / 图标全 SVG）。`);
  console.log('[100BV Helper] 基于 RickyWW21/laplace-100bv-helper (MIT) 修改；本项目以 LGPLv3 发布，详见仓库 LICENSE / NOTICE。');
})();
