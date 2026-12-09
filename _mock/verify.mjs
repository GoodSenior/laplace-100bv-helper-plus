// 100bv 助手 本地 fixture 回归（真实 Chrome + CDP）
// 1.0.0-stable 重写版：覆盖 1.0.0 的滑条化字号/拖拽条、小字字号、运行态配色，
// 以及 fixed9 的 A~I（面板三列/跳图鉴/常驻检测/最小化/日志/统计/开箱循环）。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT_HTTP = 8123;
const PORT_CDP = 9333;
const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');
const SCRIPT = fs.readFileSync(path.join(ROOT, '100bv-auto-helper.js'), 'utf8');

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass: !!pass, detail: detail === undefined ? '' : String(detail) });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  -> ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = () => rej(new Error('ws connect failed'));
    });
    return new CDP(ws);
  }
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.cbs = new Map();
    this.handlers = new Map();
    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.id && this.cbs.has(msg.id)) {
        const { res, rej } = this.cbs.get(msg.id);
        this.cbs.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      } else if (msg.method) for (const fn of this.handlers.get(msg.method) || []) fn(msg.params);
    };
  }
  on(m, fn) {
    if (!this.handlers.has(m)) this.handlers.set(m, []);
    this.handlers.get(m).push(fn);
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => {
      this.cbs.set(id, { res, rej });
      setTimeout(() => {
        if (this.cbs.has(id)) {
          this.cbs.delete(id);
          rej(new Error('CDP timeout: ' + method));
        }
      }, 30000);
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  }
  async shot(name) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(HERE, name), Buffer.from(data, 'base64'));
    console.log('  screenshot', name);
  }
}

const FIXTURE = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>fixture</title>
<style>body{margin:0;font-family:system-ui;background:#e9ecf1;height:100vh}main{padding:18px}</style></head>
<body><nav data-vt-dock><button aria-current="page">主页</button><button>市场</button></nav>
<main><button class="group/pouch" id="pouch" aria-label="打开卡包" disabled>打开卡包</button><div id="bulk-holder"></div></main>
</body></html>`;

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(FIXTURE);
    });
    srv.listen(PORT_HTTP, '127.0.0.1', () => resolve(srv));
  });
}

const UR_MISSING = Array.from({ length: 44 }, (_, i) => {
  const followers = 600000 + i * 1000;
  const fanClubs = 100;
  const guards = 5;
  return { uid: String(9000 + i), name: 'UR主播' + (i + 1), followers, fanClubs, guards, pop: followers + 100 * fanClubs + 1000 * guards };
});
const OWNED_UR = { uid: '8001', name: 'UR已有A', face: '', followers: 700000, fanClubs: 200, guards: 6, pop: 726000 };
const OWNED_SSR = [
  { uid: '8101', name: 'SSR已有A', face: '', followers: 200000, fanClubs: 50, guards: 2, pop: 207000 },
  { uid: '8102', name: 'SSR已有B', face: '', followers: 150000, fanClubs: 30, guards: 1, pop: 154000 },
];
const OWN_SEED = {
  time: Date.now(),
  maxFollowers: 5200000,
  tiers: {
    UR: { total: 45, have: 1, missing: UR_MISSING, owned: [OWNED_UR] },
    SP: {
      total: 2,
      have: 0,
      missing: [
        { uid: '333', name: 'SP丙', followers: 1100000, fanClubs: 500, guards: 20, pop: 1170000 },
        { uid: '444', name: 'SP丁', followers: 1050000, fanClubs: 400, guards: 12, pop: 1090000 },
      ],
      owned: [],
    },
    SSP: { total: 2, have: 0, missing: ['旧格式SSP'], owned: [] },
    SSR: { total: 5, have: 2, missing: [], owned: OWNED_SSR },
    SR: {
      total: 3,
      have: 0,
      missing: [
        { uid: '7771', name: 'SR甲', followers: 50000, fanClubs: 10, guards: 0, pop: 51000 },
        { uid: '7772', name: 'SR乙', followers: 30000, fanClubs: 5, guards: 0, pop: 30500 },
      ],
      owned: [],
    },
    R: { total: 1, have: 0, missing: [{ uid: '6661', name: 'R甲', followers: 5000, fanClubs: 1, guards: 0, pop: 5100 }], owned: [] },
    UC: { total: 1, have: 0, missing: [{ uid: '5551', name: 'UC甲', followers: 500, fanClubs: 0, guards: 0, pop: 500 }], owned: [] },
    N: { total: 1, have: 0, missing: [{ uid: '4441', name: 'N甲', followers: 50, fanClubs: 0, guards: 0, pop: 50 }], owned: [] },
  },
};

async function main() {
  const server = await startServer();
  const profile = path.join(tmpdir(), 'dsh-100bv-verify-' + Date.now());
  const chrome = spawn(
    CHROME,
    [
      `--remote-debugging-port=${PORT_CDP}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=2000,1250',
      '--window-position=40,40',
      'about:blank',
    ],
    { stdio: 'ignore', detached: false }
  );

  let cdp;
  try {
    for (let i = 0; i < 60; i++) {
      await sleep(300);
      try {
        const r = await fetch(`http://127.0.0.1:${PORT_CDP}/json/version`);
        if (r.ok) break;
      } catch {}
    }
    const target = await (await fetch(`http://127.0.0.1:${PORT_CDP}/json/new?about:blank`, { method: 'PUT' })).json();
    cdp = await CDP.connect(target.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    // 固定视口，尺寸/位置断言不随本机 DPR 漂移
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });

    const loaded = new Promise((r) => cdp.on('Page.loadEventFired', r));
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT_HTTP}/` });
    await Promise.race([loaded, sleep(8000)]);
    await sleep(300);

    await cdp.eval(`(() => {
      localStorage.setItem('100bvHelper.panelPref', JSON.stringify({ pop: { label: 2, value: 0, formula: 0, widthPct: 100 } }));
      localStorage.setItem('100bvHelper.notices', JSON.stringify([
        { uid: '9001', tier: 'SSP', name: '测试主播甲', time: '22:01:03' },
        { uid: '9002', tier: 'UR', name: '真实主播', time: '22:02:11' },
      ]));
      localStorage.setItem('100bvHelper.ownership', ${JSON.stringify(JSON.stringify(OWN_SEED))});
      localStorage.removeItem('100bvHelper.noticeLog');
      window.__copied = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: (t) => { window.__copied.push(t); return Promise.resolve(); } },
      });
      window.__liveTimers = 0;
      const _si = window.setInterval, _ci = window.clearInterval;
      window.setInterval = function (...a) { const id = _si.apply(window, a); window.__liveTimers++; return id; };
      window.clearInterval = function (id) { try { _ci.call(window, id); } finally { window.__liveTimers = Math.max(0, window.__liveTimers - 1); } };
      return true;
    })()`);

    await cdp.eval(SCRIPT);
    await sleep(600);

    // ============ 0. 基础骨架 ============
    check(
      '三窗口都已创建',
      await cdp.eval(`['panel','notices','own'].every(k=>!!document.getElementById('laplace-100bv-helper-'+k))`)
    );
    // 许可与来源声明必须随副本走（LGPLv3 显眼度要求）
    check('脚本头带 LGPLv3 与上游来源声明', /Copyright \(c\) 2026 GoodSenior/.test(SCRIPT) && /GNU Lesser General Public License v3\.0/.test(SCRIPT) && /laplace-100bv-helper/.test(SCRIPT));
    check('VERSION = 1.0.1-stable', /const VERSION = '1\.0\.1-stable'/.test(SCRIPT), (SCRIPT.match(/const VERSION = '([^']+)'/) || [])[1]);
    check('加载时打印 attribution 横幅', /本项目以 LGPLv3 发布，详见仓库 LICENSE \/ NOTICE/.test(SCRIPT));
    check('没有关闭键（只保留最小化）', (await cdp.eval(`document.querySelectorAll('[data-act="destroy"]').length`)) === 0);
    check('默认字号 14px', (await cdp.eval(`document.getElementById('laplace-100bv-helper-panel').style.fontSize`)) === '14px');
    check(
      '默认拖拽条 3× = 78px',
      (await cdp.eval(`document.querySelector('#laplace-100bv-helper-panel [data-el="dragbar"]').style.height`)) === '78px',
      await cdp.eval(`document.querySelector('#laplace-100bv-helper-panel [data-el="dragbar"]').style.height`)
    );
    check('面板宽度按字号换算（14px → 308px）', (await cdp.eval(`document.getElementById('laplace-100bv-helper-panel').style.width`)) === '308px');

    // 旧存档迁移：{tier 索引, dragBar 索引} → {fontPx, barMult}
    const migrated = await cdp.eval(`(() => {
      const p = JSON.parse(localStorage.getItem('100bvHelper.panelPref'));
      return { panel: p.windows.panel.fontPx, notices: p.windows.notices.fontPx, own: p.windows.own.fontPx, bar: p.barMult,
        hasTier: 'tier' in p.windows.panel, hasDragBar: 'dragBar' in p };
    })()`);
    check('迁移：tier 索引 → fontPx（默认 14）', migrated && migrated.panel === 14 && migrated.notices === 14 && migrated.own === 14, JSON.stringify(migrated));
    check('迁移：dragBar 索引 → barMult（默认 3）', migrated && migrated.bar === 3, JSON.stringify(migrated));
    check('迁移：旧字段已删除', migrated && migrated.hasTier === false && migrated.hasDragBar === false, JSON.stringify(migrated));

    // ============ 1. 三杠菜单：字号滑条 ============
    const openMenu = async (kind) => {
      await cdp.eval(`document.querySelector('#laplace-100bv-helper-${kind} [data-act="menu"]').click(), true`);
      await sleep(220);
    };
    const closeMenu = async () => {
      await cdp.eval(`document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true})), true`);
      await sleep(150);
    };
    const setSlider = async (key, value, fireChange = true) =>
      cdp.eval(`(() => {
        const r = document.querySelector('[data-tier-menu] input[data-menu-range="${key}"]');
        if (!r) return false;
        r.value = String(${JSON.stringify(value)});
        r.dispatchEvent(new Event('input', { bubbles: true }));
        ${fireChange ? "r.dispatchEvent(new Event('change', { bubbles: true }));" : ''}
        return true;
      })()`);

    await openMenu('panel');
    const spec = await cdp.eval(`(() => {
      const g = (k) => document.querySelector('[data-tier-menu] input[data-menu-range="' + k + '"]');
      const f = g('fontPx'), b = g('barMult');
      return {
        font: f && { min: f.min, max: f.max, step: f.step, type: f.type },
        bar: b && { min: b.min, max: b.max, step: b.step, type: b.type },
        ranges: document.querySelectorAll('[data-tier-menu] input[data-menu-range]').length,
        steps: document.querySelectorAll('[data-tier-menu] button[data-menu-step]').length,
        menuFont: document.querySelector('[data-tier-menu]').style.fontSize,
        frozen: document.querySelector('[data-tier-menu]').getAttribute('data-menu-font'),
      };
    })()`);
    check('字号滑条 12~24 步进 2（原生 range）', spec && spec.font && spec.font.type === 'range' && spec.font.min === '12' && spec.font.max === '24' && spec.font.step === '2', JSON.stringify(spec && spec.font));
    check('拖拽条滑条 1~6 步进 0.25（原生 range）', spec && spec.bar && spec.bar.type === 'range' && spec.bar.min === '1' && spec.bar.max === '6' && spec.bar.step === '0.25', JSON.stringify(spec && spec.bar));
    check('主面板菜单共 6 条滑条（字号/高度/4 组小字）', spec && spec.ranges === 6, spec && spec.ranges);
    check('每条滑条左右各一个 ± 按钮（6×2=12）', spec && spec.steps === 12, spec && spec.steps);
    check('菜单打开时已冻结字号（data-menu-font=14）', spec && spec.frozen === '14', spec && spec.frozen);

    await setSlider('fontPx', 20);
    await sleep(450);
    check('滑到 20px：面板字号 20px', (await cdp.eval(`document.getElementById('laplace-100bv-helper-panel').style.fontSize`)) === '20px');
    check('滑到 20px：面板宽 440px', (await cdp.eval(`document.getElementById('laplace-100bv-helper-panel').style.width`)) === '440px',
      await cdp.eval(`document.getElementById('laplace-100bv-helper-panel').style.width`));
    check('20px 档拖拽条 = 26×3×20/14 ≈ 111px', (await cdp.eval(`document.querySelector('#laplace-100bv-helper-panel [data-el="dragbar"]').style.height`)) === '111px',
      await cdp.eval(`document.querySelector('#laplace-100bv-helper-panel [data-el="dragbar"]').style.height`));
    check('拖字号时菜单自身字号不变（冻结 14px）', (await cdp.eval(`document.querySelector('[data-tier-menu]').style.fontSize`)) === '14px',
      await cdp.eval(`document.querySelector('[data-tier-menu]').style.fontSize`));
    check('拖字号时菜单没被关掉', (await cdp.eval(`!!document.querySelector('[data-tier-menu]')`)) === true);
    await closeMenu();
    await openMenu('panel');
    check('关掉重开后菜单字号同步成 20px', (await cdp.eval(`document.querySelector('[data-tier-menu]').style.fontSize`)) === '20px',
      await cdp.eval(`document.querySelector('[data-tier-menu]').style.fontSize`));
    await closeMenu();

    // 24px 上限
    await cdp.eval(`__100bvHelper.setTier('panel', 24), true`);
    await sleep(400);
    check('24px 档：面板宽 528px', (await cdp.eval(`document.getElementById('laplace-100bv-helper-panel').style.width`)) === '528px',
      await cdp.eval(`document.getElementById('laplace-100bv-helper-panel').style.width`));
    check('24px 档：面板字号 24px', (await cdp.eval(`document.getElementById('laplace-100bv-helper-panel').style.fontSize`)) === '24px');
    await cdp.eval(`__100bvHelper.setTier('panel', 20), true`);
    await sleep(350);

    // ============ 2. 拖拽条滑条 ============
    await openMenu('panel');
    await setSlider('barMult', 1);
    await sleep(350);
    check('1× 拖拽条（20px 档）= 26×1×20/14 ≈ 37px', (await cdp.eval(`document.querySelector('#laplace-100bv-helper-panel [data-el="dragbar"]').style.height`)) === '37px',
      await cdp.eval(`document.querySelector('#laplace-100bv-helper-panel [data-el="dragbar"]').style.height`));
    check('拖拽条三窗共用（提醒窗 14px 档同步 26px）', (await cdp.eval(`document.querySelector('#laplace-100bv-helper-notices [data-el="dragbar"]').style.height`)) === '26px',
      await cdp.eval(`document.querySelector('#laplace-100bv-helper-notices [data-el="dragbar"]').style.height`));
    check('拖拽条高度已持久化（barMult=1）', (await cdp.eval(`JSON.parse(localStorage.getItem('100bvHelper.panelPref')).barMult`)) === 1);
    await setSlider('barMult', 6);
    await sleep(350);
    check('6× 拖拽条（20px 档）= 26×6×20/14 ≈ 223px', (await cdp.eval(`document.querySelector('#laplace-100bv-helper-panel [data-el="dragbar"]').style.height`)) === '223px',
      await cdp.eval(`document.querySelector('#laplace-100bv-helper-panel [data-el="dragbar"]').style.height`));
    check('± 按钮到上限后置灰', (await cdp.eval(`document.querySelector('[data-tier-menu] button[data-menu-step="barMult"][data-dir="1"]').disabled`)) === true);
    await setSlider('barMult', 3);
    await sleep(300);
    await closeMenu();

    // 提醒窗菜单只有字号一条滑条
    await openMenu('notices');
    check('提醒窗菜单只有 1 条滑条（无高度/小字）', (await cdp.eval(`document.querySelectorAll('[data-tier-menu] input[data-menu-range]').length`)) === 1);
    check('提醒窗菜单没有拖拽条滑条', (await cdp.eval(`!document.querySelector('[data-tier-menu] input[data-menu-range="barMult"]')`)) === true);
    await closeMenu();

    // ============ 3. 小字字号四组 ============
    const smallDefaults = await cdp.eval(`JSON.parse(localStorage.getItem('100bvHelper.panelPref')).smallText`);
    check('小字四组默认 11/11/10/12', smallDefaults && smallDefaults.bigSub === 11 && smallDefaults.statLabel === 11 && smallDefaults.goldSub === 10 && smallDefaults.statTitle === 12,
      JSON.stringify(smallDefaults));
    const smallApplied = await cdp.eval(`(() => {
      const p = document.getElementById('laplace-100bv-helper-panel');
      const px = (sel) => parseFloat((p.querySelector(sel) || {}).style ? p.querySelector(sel).style.fontSize : '0');
      return {
        sub: px('[data-el="auto-sub"]'),
        label: px('[data-stat="marketClaimed"]').toString(),
        gold: px('[data-stat-sub="marketGold"]'),
        title: px('[data-small="statTitle"]'),
      };
    })()`);
    check('小字默认按 20px 档折算（20px 档 = 11/11/10/12）', smallApplied && smallApplied.sub === 11 && smallApplied.gold === 10 && smallApplied.title === 12, JSON.stringify(smallApplied));

    await openMenu('panel');
    await setSlider('goldSub', 16);
    await sleep(250);
    check('GOLD 副标滑到 16px 立即生效', (await cdp.eval(`parseFloat(document.querySelector('#laplace-100bv-helper-panel [data-stat-sub="marketGold"]').style.fontSize)`)) === 16,
      await cdp.eval(`document.querySelector('#laplace-100bv-helper-panel [data-stat-sub="marketGold"]').style.fontSize`));
    check('改小字时菜单没重建（也没关）', (await cdp.eval(`!!document.querySelector('[data-tier-menu]')`)) === true);
    await setSlider('bigSub', 6);
    await sleep(250);
    check('副标可缩到 6px（下限）', (await cdp.eval(`parseFloat(document.querySelector('#laplace-100bv-helper-panel [data-el="auto-sub"]').style.fontSize)`)) === 6,
      await cdp.eval(`document.querySelector('#laplace-100bv-helper-panel [data-el="auto-sub"]').style.fontSize`));
    check('小字设置已持久化', (await cdp.eval(`(() => { const s = JSON.parse(localStorage.getItem('100bvHelper.panelPref')).smallText; return s.goldSub === 16 && s.bigSub === 6; })()`)) === true);
    // 复原，免影响后面断言
    await setSlider('goldSub', 10);
    await setSlider('bigSub', 11);
    await sleep(200);
    await closeMenu();

    // ============ 4. 运行态配色（a2：琥珀黄 + 深灰字） ============
    const colorOn = await cdp.eval(`(() => {
      __100bvHelper.state.running = true;
      __100bvHelper.state.mode = 'auto';
      __100bvHelper.setAllMinimized(false); // 触发一次 renderUI
      const b = document.querySelector('#laplace-100bv-helper-panel [data-act="auto"]');
      const t = document.querySelector('[data-el="auto-title"]');
      const s = document.querySelector('[data-el="auto-sub"]');
      return { bg: b.style.background, border: b.style.borderColor, title: t.style.color, sub: s.style.color, text: s.textContent };
    })()`);
    check('运行中：底色琥珀黄 #f59e0b', colorOn && colorOn.bg === 'rgb(245, 158, 11)', colorOn && colorOn.bg);
    check('运行中：边框 #fbbf24', colorOn && colorOn.border === 'rgb(251, 191, 36)', colorOn && colorOn.border);
    check('运行中：主标题/副标改深灰', colorOn && colorOn.title === 'rgb(31, 41, 55)' && colorOn.sub === 'rgb(75, 85, 99)', JSON.stringify(colorOn));
    check('运行中：副标文案「运行中 · 点击停止」', colorOn && colorOn.text === '运行中 · 点击停止', colorOn && colorOn.text);
    const colorOff = await cdp.eval(`(() => {
      __100bvHelper.state.running = false;
      __100bvHelper.state.mode = 'idle';
      __100bvHelper.setAllMinimized(false);
      const b = document.querySelector('#laplace-100bv-helper-panel [data-act="auto"]');
      const t = document.querySelector('[data-el="auto-title"]');
      const s = document.querySelector('[data-el="auto-sub"]');
      return { bg: b.style.background, title: t.style.color, sub: s.style.color, text: s.textContent };
    })()`);
    check('未运行：恢复蓝底 #2563eb + 白字', colorOff && colorOff.bg === 'rgb(37, 99, 235)' && colorOff.title === 'rgb(255, 255, 255)', JSON.stringify(colorOff));
    check('未运行：副标文案「未运行 · 点击开始」', colorOff && colorOff.text === '未运行 · 点击开始', colorOff && colorOff.text);

    // ============ 5. 主面板三列版式 ============
    await cdp.eval(`__100bvHelper.setTier('panel', 20), true`);
    await sleep(400);
    const layout = await cdp.eval(`(() => {
      const p = document.getElementById('laplace-100bv-helper-panel');
      const g = p.querySelector('[data-el="grid"]');
      const cs = getComputedStyle(g);
      const rect = (sel) => p.querySelector(sel).getBoundingClientRect();
      const autoR = rect('button[data-act="auto"]');
      const packsR = rect('button[data-act="packs"]');
      const chestsR = rect('button[data-act="chests"]');
      const btns = Array.from(p.querySelectorAll('[data-el="grid"] button[data-act]'));
      const smallBtns = btns.filter((b) => b.querySelector('[data-fit]'));
      return {
        styleW: p.style.width,
        leftW: Math.round(autoR.width), midW: Math.round(packsR.width), rightW: Math.round(chestsR.width),
        gap1: Math.round(packsR.left - autoR.right), gap2: Math.round(chestsR.left - packsR.right),
        rowH: cs.gridAutoRows, gap: cs.rowGap,
        autoH: autoR.height, smallH: packsR.height,
        acts: btns.map((b) => b.getAttribute('data-act')),
        nowrap: smallBtns.length === 8 && smallBtns.every((b) => getComputedStyle(b).whiteSpace === 'nowrap'),
        stopBorder: getComputedStyle(p.querySelector('button[data-act="stop"]')).borderTopColor,
        stats: Array.from(p.querySelectorAll('[data-stat]')).map((e) => e.getAttribute('data-stat')),
        subs: Array.from(p.querySelectorAll('[data-stat-sub]')).map((e) => e.getAttribute('data-stat-sub')),
        oldHint: /减少动态效果/.test(p.textContent),
      };
    })()`);
    check('20px 档面板宽 440', layout && layout.styleW === '440px', layout && layout.styleW);
    check('左列 148 / 中右等分', layout && layout.leftW === 148 && Math.abs(layout.midW - layout.rightW) <= 1, layout && `${layout.leftW}/${layout.midW}/${layout.rightW}`);
    check('列间距 8', layout && layout.gap1 === 8 && layout.gap2 === 8, layout && `${layout.gap1}/${layout.gap2}`);
    check('小按钮高 44、大按钮 96', layout && layout.rowH === '44px' && layout.autoH === 96 && layout.smallH === 44, layout && `${layout.rowH} ${layout.autoH} ${layout.smallH}`);
    check('10 个 data-act（含 minimize-all）', layout && layout.acts.length === 10 && layout.acts.includes('minimize-all'), layout && layout.acts.join(','));
    check('小按钮单行不换行', layout && layout.nowrap === true);
    check('STOP 红框', layout && layout.stopBorder === 'rgb(239, 68, 68)', layout && layout.stopBorder);
    check('已删掉「减少动态效果」提示', layout && layout.oldHint === false);
    check('统计块三项 + 三副标', layout && layout.stats.join(',') === 'marketClaimed,chestsOpened,packsOpened' && layout.subs.join(',') === 'marketGold,chestGold,highRarity',
      layout && `${layout.stats.join(',')} / ${layout.subs.join(',')}`);

    const statView = await cdp.eval(`(() => {
      Object.assign(__100bvHelper.state.stats, { marketClaimed: 325, marketGold: 6, chestsOpened: 325, chestGold: 6, packsOpened: 799, highRarity: 325 });
      __100bvHelper.setAllMinimized(false);
      const p = document.getElementById('laplace-100bv-helper-panel');
      const t = (sel) => (p.querySelector(sel) || {}).textContent;
      return { m: t('[data-stat="marketClaimed"]'), mg: t('[data-stat-sub="marketGold"]'), cg: t('[data-stat-sub="chestGold"]'), hr: t('[data-stat-sub="highRarity"]') };
    })()`);
    check('统计块显示 325 / 6 GOLD', statView && statView.m === '325' && statView.mg === '6 GOLD', JSON.stringify(statView));
    check('统计块显示 6 GOLD / 325 High Rarity', statView && statView.cg === '6 GOLD' && statView.hr === '325 High Rarity', JSON.stringify(statView));

    // ============ 6. 单窗最小化（保持原宽） ============
    const winMin = await cdp.eval(`(() => {
      const p = document.getElementById('laplace-100bv-helper-panel');
      const w0 = p.getBoundingClientRect().width, s0 = p.style.width;
      p.querySelector('button[data-act="min"]').click();
      const body = p.querySelector('[data-el="body"]');
      const bar = p.querySelector('[data-el="dragbar"]');
      const out = { w0, w1: p.getBoundingClientRect().width, s0, s1: p.style.width,
        h: p.getBoundingClientRect().height, barH: bar.getBoundingClientRect().height, body: getComputedStyle(body).display };
      p.querySelector('button[data-act="restore"]').click();
      out.restored = getComputedStyle(body).display;
      return out;
    })()`);
    check('收起后不改窗宽', winMin && winMin.w1 === winMin.w0 && winMin.s0 === winMin.s1 && winMin.s0 === '440px', `${winMin.s0} -> ${winMin.s1}`);
    check('收起后只剩拖拽条一条', winMin && winMin.body === 'none' && Math.abs(winMin.h - winMin.barH) <= 2, `${winMin.h} / ${winMin.barH}`);
    check('还原键恢复内容区', winMin && winMin.restored === 'block', winMin && winMin.restored);

    // ============ 7. 名单面板 ============
    await cdp.eval(`document.querySelector('#laplace-100bv-helper-own [data-act="own-missing"]').click(), true`);
    await sleep(450);
    check('缺失面板已弹出', (await cdp.eval(`!!document.querySelector('[data-list-panel][data-mode="missing"]')`)) === true);
    check('默认三列（UR/SP/SSP）', (await cdp.eval(`document.querySelectorAll('[data-list-panel] [data-col]').length`)) === 3);
    check('UR 列 44 条', (await cdp.eval(`document.querySelectorAll('[data-list-panel] [data-col="UR"] [data-miss]').length`)) === 44);
    const listBox = await cdp.eval(`(() => { const r = document.querySelector('[data-list-panel]').getBoundingClientRect(); return { w: r.width, h: r.height }; })()`);
    check('名单窗 100% = 1050 宽', Math.abs(listBox.w - 1050) <= 2, Math.round(listBox.w));
    check('名单窗 100% = 850 高', Math.abs(listBox.h - 850) <= 3, Math.round(listBox.h));
    const listMin = await cdp.eval(`(() => {
      const el = document.querySelector('[data-list-panel][data-mode="missing"]');
      const content = el.querySelector('[data-el="miss-content"]');
      const bar = el.querySelector('[data-el="list-bar"]');
      el.querySelector('[data-list-min]').click();
      const out = { content: getComputedStyle(content).display, h: el.getBoundingClientRect().height, barH: bar.getBoundingClientRect().height };
      el.querySelector('[data-list-restore]').click();
      out.restored = getComputedStyle(content).display;
      return out;
    })()`);
    check('名单窗可最小化（只留标题栏）', listMin && listMin.content === 'none' && Math.abs(listMin.h - listMin.barH) <= 3 && listMin.restored === 'flex', JSON.stringify(listMin));

    const detail = await cdp.eval(`(() => {
      document.querySelector('[data-list-panel][data-mode="missing"] [data-col="UR"] [data-miss-info]').click();
      const c = document.querySelector('[data-miss-detail]');
      if (!c) return null;
      const bar = c.querySelector('[data-detail-bar]');
      const body = c.querySelector('[data-detail-body]');
      const out = {
        hasBar: !!bar,
        hasCodex: !!c.querySelector('[data-detail-codex] svg'),
        codexLeftOfClose: c.querySelector('[data-detail-codex]').getBoundingClientRect().left < c.querySelector('[data-miss-detail-close]').getBoundingClientRect().left,
        textHasName: !/UR主播/.test(bar.textContent),
        fields: ['关注', '粉丝团', '舰长', '人气', '评分'].every((t) => c.textContent.includes(t)),
        segs: c.querySelectorAll('[data-marker]').length,
        markerStyle: (c.querySelector('[data-marker]') || {}).getAttribute ? c.querySelector('[data-marker]').getAttribute('style') : '',
      };
      c.querySelector('[data-detail-min]').click();
      out.minBody = getComputedStyle(body).display;
      out.minH = c.getBoundingClientRect().height;
      out.barH = bar.getBoundingClientRect().height;
      c.querySelector('[data-detail-restore]').click();
      out.restored = getComputedStyle(body).display;
      return out;
    })()`);
    check('详情卡五项齐全', detail && detail.fields === true, detail && detail.fields);
    check('详情卡进度条有位置线', detail && detail.segs === 1);
    check('进度条位置线白底黑边、上下伸出 6px', detail && /background:\s*(#fff|rgb\(255, 255, 255\))/.test(detail.markerStyle) && /top:\s*-6px/.test(detail.markerStyle), detail && detail.markerStyle);
    check('详情卡拖动条里不放主播名字', detail && detail.textHasName === true);
    check('详情卡有跳图鉴键（✕ 左边、内联 SVG）', detail && detail.hasCodex === true && detail.codexLeftOfClose === true);
    check('详情卡可最小化（只留拖动条）', detail && detail.minBody === 'none' && Math.abs(detail.minH - detail.barH) <= 3 && detail.restored === 'block', JSON.stringify(detail));

    // 跳图鉴失败降级（fixture 没有图鉴页签）
    const codexJump = await cdp.eval(`(async () => {
      const c = document.querySelector('[data-miss-detail]');
      c.querySelector('[data-detail-codex]').click();
      await new Promise((r) => setTimeout(r, 500));
      return {
        stillOpen: !!document.querySelector('[data-miss-detail]'),
        notice: (document.querySelector('#laplace-100bv-helper-panel [data-el="notice"]') || {}).textContent || '',
      };
    })()`);
    check('点跳图鉴键不关信息卡', codexJump && codexJump.stillOpen === true, JSON.stringify(codexJump));
    check('图鉴跳不过去时降级提示', /图鉴/.test(codexJump.notice), codexJump.notice);
    await cdp.eval(`document.querySelectorAll('[data-miss-detail] [data-miss-detail-close]').forEach((b) => b.click()), true`);
    await sleep(200);

    // 已获取名单
    await cdp.eval(`document.querySelector('#laplace-100bv-helper-own [data-act="own-owned"]').click(), true`);
    await sleep(400);
    check('两个名单可同时打开', (await cdp.eval(`document.querySelectorAll('[data-list-panel]').length`)) === 2);
    check('已获取名单有 UR已有A', (await cdp.eval(`document.querySelector('[data-list-panel][data-mode="owned"]').textContent.includes('UR已有A')`)) === true);
    // SSR 开关（三杠菜单里）
    await cdp.eval(`document.querySelector('[data-list-panel][data-mode="owned"] [data-list-menu-btn]').click(), true`);
    await sleep(260);
    await cdp.eval(`document.querySelector('[data-list-menu] [data-vis="ssr"]').click(), true`);
    await sleep(400);
    check('打开 SSR 后出现 SSR 列', (await cdp.eval(`!!document.querySelector('[data-list-panel][data-mode="owned"] [data-col="SSR"]')`)) === true);
    check('SSR 列 2 条', (await cdp.eval(`document.querySelectorAll('[data-list-panel][data-mode="owned"] [data-col="SSR"] [data-miss]').length`)) === 2);
    await cdp.eval(`document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true})), true`);
    await sleep(150);
    await cdp.eval(`document.querySelector('#laplace-100bv-helper-own [data-act="own-owned"]').click(), true`);
    await sleep(300);
    check('可单独关闭已获取名单', (await cdp.eval(`!document.querySelector('[data-list-panel][data-mode="owned"]')`)) === true);

    // ============ 8. 搜索 ============
    const ms = `[data-list-panel][data-mode="missing"]`;
    await cdp.eval(`document.querySelector('${ms} [data-search-toggle]').click(), true`);
    await sleep(400);
    check('放大镜展开搜索框', (await cdp.eval(`document.querySelector('${ms} [data-search-box]').getBoundingClientRect().width`)) > 100);
    await cdp.eval(`(() => { const i = document.querySelector('${ms} [data-search-input]'); i.value = 'UR主播1'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await sleep(350);
    check('输入后出现实时预览', (await cdp.eval(`!!document.querySelector('[data-search-preview]')`)) === true);
    await cdp.eval(`(() => { const b = document.querySelector('[data-search-preview] [data-preview-idx="1"]'); if (b) b.click(); return true; })()`);
    await sleep(250);
    await cdp.eval(`(() => { const b = document.querySelector('[data-search-preview] [data-preview-idx="1"]'); if (b) b.click(); return true; })()`);
    await sleep(400);
    check('二次点击命中并高亮', (await cdp.eval(`document.querySelectorAll('${ms} [data-hit="1"]').length`)) >= 1);
    await cdp.eval(`document.querySelector('${ms} [data-search-clear]').click(), true`);
    await sleep(300);
    check('点叉收回搜索框并清高亮', (await cdp.eval(`document.querySelectorAll('${ms} [data-hit="1"]').length`)) === 0);

    // ============ 9. 全部最小化 ============
    await cdp.eval(`document.querySelector('${ms} [data-col="UR"] [data-miss-info]').click(), true`);
    await sleep(300);
    const allMin = await cdp.eval(`(() => {
      const disp = (sel) => { const e = document.querySelector(sel); return e ? getComputedStyle(e).display : 'missing'; };
      document.querySelector('#laplace-100bv-helper-panel button[data-act="minimize-all"]').click();
      const out = {
        panel: disp('#laplace-100bv-helper-panel [data-el="body"]'),
        notices: disp('#laplace-100bv-helper-notices [data-el="body"]'),
        own: disp('#laplace-100bv-helper-own [data-el="body"]'),
        list: disp('[data-list-panel] [data-el="miss-content"]'),
        detail: disp('[data-miss-detail] [data-detail-body]'),
        title: (document.querySelector('#laplace-100bv-helper-panel [data-el="minall-title"]') || {}).textContent,
        flag: __100bvHelper.state.allMin,
        persisted: JSON.parse(localStorage.getItem('100bvHelper.panelPref')).windows.panel.min,
      };
      return out;
    })()`);
    check('一次收起全部（三主窗+名单+详情卡）',
      allMin && [allMin.panel, allMin.notices, allMin.own, allMin.list, allMin.detail].every((d) => d === 'none'), JSON.stringify(allMin));
    check('按钮文字变「全部还原」', allMin && allMin.title === '全部还原', allMin && allMin.title);
    check('全部最小化状态不落盘', allMin && allMin.flag === true && allMin.persisted !== true, JSON.stringify({ flag: allMin && allMin.flag, p: allMin && allMin.persisted }));
    const allBack = await cdp.eval(`(() => {
      const p = document.getElementById('laplace-100bv-helper-panel');
      const disp = (sel) => { const e = document.querySelector(sel); return e ? getComputedStyle(e).display : 'missing'; };
      p.querySelector('button[data-act="restore"]').click();
      const bodyVisible = disp('#laplace-100bv-helper-panel [data-el="body"]');
      const titleBefore = (p.querySelector('[data-el="minall-title"]') || {}).textContent;
      p.querySelector('button[data-act="minimize-all"]').click();
      return {
        bodyVisible, titleBefore,
        panel: disp('#laplace-100bv-helper-panel [data-el="body"]'),
        notices: disp('#laplace-100bv-helper-notices [data-el="body"]'),
        own: disp('#laplace-100bv-helper-own [data-el="body"]'),
        list: disp('[data-list-panel] [data-el="miss-content"]'),
        detail: disp('[data-miss-detail] [data-detail-body]'),
        titleAfter: (p.querySelector('[data-el="minall-title"]') || {}).textContent,
      };
    })()`);
    check('先展开面板再点一次 → 全部还原', allBack && allBack.bodyVisible === 'block' && allBack.titleBefore === '全部还原' &&
      [allBack.panel, allBack.notices, allBack.own, allBack.list, allBack.detail].every((d) => d !== 'none'), JSON.stringify(allBack));
    check('按钮文字回到「全部最小化」', allBack && allBack.titleAfter === '全部最小化', allBack && allBack.titleAfter);
    await cdp.eval(`document.querySelectorAll('[data-miss-detail] [data-miss-detail-close]').forEach((b) => b.click()), true`);
    await cdp.eval(`document.querySelector('${ms} [data-list-close]').click(), true`);
    await sleep(250);
    check('关闭名单后 ownExpanded 复位', (await cdp.eval(`__100bvHelper.state.ownExpanded`)) === false);

    // ============ 10. 提醒窗：跳转菜单 / 日志 ============
    const nw = `#laplace-100bv-helper-notices`;
    check('提醒窗有 2 条', (await cdp.eval(`document.querySelectorAll('${nw} [data-nid]').length`)) === 2);
    check('每条右侧有跳转按钮', (await cdp.eval(`document.querySelectorAll('${nw} [data-nid-jump]').length`)) === 2);
    check('跳转按钮是内联 SVG', await cdp.eval(`Array.from(document.querySelectorAll('${nw} [data-nid-jump]')).every((b) => !!b.querySelector('svg'))`));
    await cdp.eval(`document.querySelector('${nw} [data-nid-jump]').click(), true`);
    await sleep(250);
    check('弹出两项跳转菜单', (await cdp.eval(`document.querySelectorAll('[data-notice-jump-menu] button[data-jump]').length`)) === 2);
    const jumpItems = await cdp.eval(`Array.from(document.querySelectorAll('[data-notice-jump-menu] button[data-jump]')).map((b) => b.textContent.trim()).sort().join('|')`);
    check('两项是「信息卡 / 网页图鉴」', jumpItems === '信息卡|网页图鉴', jumpItems);
    check('菜单层级 = 提醒窗 +1', (await cdp.eval(`(() => { const m = parseInt(document.querySelector('[data-notice-jump-menu]').style.zIndex, 10); const w = parseInt(document.getElementById('laplace-100bv-helper-notices').style.zIndex, 10); return m === w + 1; })()`)) === true);
    await cdp.eval(`document.querySelector('[data-notice-jump-menu] button[data-jump="card"]').click(), true`);
    await sleep(350);
    check('选「信息卡」弹出详情卡', (await cdp.eval(`!!document.querySelector('[data-miss-detail]')`)) === true);
    check('点跳转不删提醒条目', (await cdp.eval(`JSON.parse(localStorage.getItem('100bvHelper.notices')).length`)) === 2);
    check('记住上次选择（pref.noticeJump=card）', (await cdp.eval(`JSON.parse(localStorage.getItem('100bvHelper.panelPref')).noticeJump`)) === 'card');
    await cdp.eval(`document.querySelectorAll('[data-miss-detail] [data-miss-detail-close]').forEach((b) => b.click()), true`);
    // 双击删除
    await cdp.eval(`document.querySelector('${nw} [data-nid="9002"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), true`);
    await sleep(300);
    check('双击删除该条', (await cdp.eval(`JSON.parse(localStorage.getItem('100bvHelper.notices')).length`)) === 1);
    check('删掉的正是 9002', (await cdp.eval(`!JSON.parse(localStorage.getItem('100bvHelper.notices')).some((n) => String(n.uid) === '9002')`)) === true);
    // 日志导出入口
    await cdp.eval(`document.querySelector('${nw} [data-act="menu"]').click(), true`);
    await sleep(220);
    check('三杠菜单里有导出 .txt', (await cdp.eval(`!!document.querySelector('[data-tier-menu] [data-export-log]')`)) === true);
    await closeMenu();
    const logState = await cdp.eval(`(() => {
      const log = JSON.parse(localStorage.getItem('100bvHelper.noticeLog') || '[]');
      const lines = __100bvHelper.__debug.noticeLogLines();
      return { count: log.length, lines, first: lines[0] || '' };
    })()`);
    check('首次加载把旧提醒并入日志（2 条）', logState && logState.count === 2, JSON.stringify(logState && logState.count));
    check('日志时间是完整日期时间', logState && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\t/.test(logState.first), logState && logState.first);
    check('导出每行 = 时间/档位/名字/UID', logState && logState.lines.every((l) => l.split('\t').length === 4), JSON.stringify(logState && logState.lines));

    // ============ 11. F7-5 只读弹窗自动关闭 ============
    await cdp.eval(`(() => {
      const mk = (text, buttons) => {
        const d = document.createElement('div');
        d.setAttribute('role', 'dialog');
        d.setAttribute('data-mock-dialog', '1');
        d.style.cssText = 'position:fixed;left:0;top:0;width:420px;padding:20px;background:#222;z-index:99999;';
        const p = document.createElement('div');
        p.textContent = text;
        d.appendChild(p);
        buttons.forEach((b) => { const el = document.createElement('button'); el.textContent = b; el.setAttribute('data-mock-btn', b); d.appendChild(el); });
        d.addEventListener('click', (e) => { const b = e.target.closest('[data-mock-btn]'); if (b) d.remove(); });
        document.body.appendChild(d);
      };
      window.__mockClicks = [];
      document.addEventListener('click', (e) => { const b = e.target.closest('[data-mock-btn]'); if (b) window.__mockClicks.push(b.textContent); }, true);
      mk('稀有度变动：有 3 张卡因为人气变化调整了稀有度', ['知道了']);
      mk('游戏公告：新版本上线，送 10 包！', ['领取', '关闭']);
      return true;
    })()`);
    const dismissed = await cdp.eval(`__100bvHelper.__debug.dismissInfoDialogs(true)`);
    await sleep(300);
    check('公告与稀有度变动弹窗都被关掉', dismissed > 0 && (await cdp.eval(`document.querySelectorAll('[data-mock-dialog]').length`)) === 0, `closed ${dismissed}`);
    check('只点关闭类按钮，不点「领取」', (await cdp.eval(`window.__mockClicks.includes('领取')`)) === false, await cdp.eval(`JSON.stringify(window.__mockClicks)`));
    await cdp.eval(`document.querySelectorAll('[data-mock-dialog]').forEach((e) => e.remove()), true`);

    // ============ 12. 结果卡解析 / 常驻高罕检测 ============
    const mkCards = async (list) => cdp.eval(`(() => {
      document.querySelectorAll('[data-mock-card]').forEach((e) => e.remove());
      const mk = (tier, real, lines) => {
        const el = document.createElement('div');
        el.setAttribute('data-tier', tier);
        el.setAttribute('data-real', real ? 'true' : 'false');
        el.setAttribute('data-mock-card', '1');
        el.style.cssText = 'position:fixed;left:0;top:0;width:200px;z-index:1;';
        el.innerHTML = lines.map((t) => '<div>' + t + '</div>').join('');
        document.body.appendChild(el);
      };
      ${JSON.stringify(list)}.forEach((c) => mk(c[0], c[1], c[2]));
      return true;
    })()`);
    const cards = await cdp.eval(`(() => {
      document.querySelectorAll('[data-mock-card]').forEach((e) => e.remove());
      const mk = (tier, real, lines) => {
        const el = document.createElement('div');
        el.setAttribute('data-tier', tier);
        el.setAttribute('data-real', real ? 'true' : 'false');
        el.setAttribute('data-mock-card', '1');
        el.style.cssText = 'position:fixed;left:0;top:0;width:200px;z-index:1;';
        el.innerHTML = lines.map((t) => '<div>' + t + '</div>').join('');
        document.body.appendChild(el);
      };
      mk('SSP', true, ['100B VTubers', 'B900001', 'SSP', '真实主播', '真名甲', '174']);
      mk('SP', true, ['100B VTubers', 'B900002', 'SP', '真名乙', '160']);
      mk('SSP', true, ['100B VTubers', '#222111', 'SSP', '虚构主播', '假名丙', '150']);
      mk('UR', false, ['100B VTubers', '#333111', 'UR', '虚构主播', '假名丁', '140']);
      const all = __100bvHelper.__debug.readResultCards();
      const pick = (uid) => all.find((c) => String(c.uid) === uid) || null;
      return { real1: pick('900001'), real2: pick('900002'), fake1: pick('222111'), fake2: pick('333111') };
    })()`);
    check('伪人（#编号）判为假', cards && cards.fake1 && cards.fake1.real === false);
    check('data-real=false 判为假', cards && cards.fake2 && cards.fake2.real === false);
    check('真卡判为真', cards && cards.real1 && cards.real1.real === true);
    check('跳过「真实主播」徽章行取到真名', cards && cards.real1 && cards.real1.name === '真名甲', cards && cards.real1 && cards.real1.name);
    check('没有徽章行也能取到名字', cards && cards.real2 && cards.real2.name === '真名乙', cards && cards.real2 && cards.real2.name);

    const hr0 = await cdp.eval(`__100bvHelper.state.stats.highRarity`);
    await sleep(2100);
    const hr1 = await cdp.eval(`({
      hr: __100bvHelper.state.stats.highRarity,
      running: __100bvHelper.state.running,
      hits: __100bvHelper.state.notices.filter((n) => /90000/.test(String(n.uid))).map((n) => ({ uid: String(n.uid), time: n.time })),
    })`);
    check('常驻检测：没开挂机也在扫（+2 命中）', hr1 && hr1.hr - hr0 === 2 && hr1.running === false, `${hr0} -> ${hr1 && hr1.hr}, running=${hr1 && hr1.running}`);
    check('常驻检测：1.5s 内记入提醒（按 uid 去重）', hr1 && hr1.hits.length === 2, JSON.stringify(hr1 && hr1.hits));
    check('提醒时间 = 完整日期时间', hr1 && hr1.hits.every((n) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(n.time)), JSON.stringify(hr1 && hr1.hits.map((n) => n.time)));
    const offHome = await cdp.eval(`(() => {
      document.querySelector('nav[data-vt-dock] button').removeAttribute('aria-current');
      const el = document.createElement('div');
      el.setAttribute('data-tier', 'SSP');
      el.setAttribute('data-real', 'true');
      el.setAttribute('data-mock-card', '1');
      el.style.cssText = 'position:fixed;left:0;top:0;width:200px;z-index:1;';
      el.innerHTML = ['100B VTubers', 'B900003', 'SSP', '真实主播', '常驻丙'].map((t) => '<div>' + t + '</div>').join('');
      document.body.appendChild(el);
      return { hr: __100bvHelper.state.stats.highRarity, home: __100bvHelper.__debug.homeTabActive() };
    })()`);
    await sleep(1800);
    check('不在主页页签时不扫', offHome && offHome.home === false && (await cdp.eval(`__100bvHelper.state.stats.highRarity`)) === offHome.hr, `${offHome && offHome.hr}`);
    await cdp.eval(`document.querySelector('nav[data-vt-dock] button').setAttribute('aria-current', 'page'), true`);
    await sleep(1800);
    check('回到主页后继续扫', (await cdp.eval(`__100bvHelper.state.stats.highRarity`)) === offHome.hr + 1, `${offHome.hr} -> ${await cdp.eval(`__100bvHelper.state.stats.highRarity`)}`);
    await cdp.eval(`document.querySelectorAll('[data-mock-card]').forEach((e) => e.remove()), true`);

    // ============ 13. 开箱快照 / 黄金包计数 ============
    const diffRes = await cdp.eval(`(() => {
      const b = new Map([['basic:1', 1], ['rare+persona/7:3', 2]]);
      const a = new Map([['basic:1', 2], ['rare+persona/7:3', 2], ['goldReal:1', 1], ['model3d:3', 2]]);
      return __100bvHelper.__debug.diffPackKeys(b, a);
    })()`);
    check('快照对比：新增 4 / goldReal 1', diffRes && diffRes.total === 4 && diffRes.gold === 1, JSON.stringify(diffRes));
    const packKeys = await cdp.eval(`(() => {
      const mk = (key) => {
        const b = document.createElement('button');
        b.setAttribute('data-pack-key', key);
        b.setAttribute('data-mock-pack', '1');
        b.textContent = '×1';
        document.querySelector('main').appendChild(b);
      };
      mk('basic:1'); mk('goldReal:1'); mk('goldReal:1');
      const out = Array.from(__100bvHelper.__debug.packKeyCounts().entries());
      document.querySelectorAll('[data-mock-pack]').forEach((e) => e.remove());
      return out;
    })()`);
    check('卡包区快照按 key 计数', JSON.stringify(packKeys) === JSON.stringify([['basic:1', 1], ['goldReal:1', 2]]), JSON.stringify(packKeys));

    const goldRes = await cdp.eval(`(async () => {
      const mk = (shelf) => {
        const a = document.createElement('article');
        a.setAttribute('data-shelf', shelf);
        a.setAttribute('data-taken', 'false');
        a.setAttribute('data-ready', 'true');
        a.setAttribute('data-mock-shelf', '1');
        const b = document.createElement('button');
        b.textContent = '领取';
        a.appendChild(b);
        a.addEventListener('click', () => a.setAttribute('data-taken', 'true'));
        document.querySelector('main').appendChild(a);
      };
      mk('gold'); mk('normal');
      const before = { m: __100bvHelper.state.stats.marketClaimed, g: __100bvHelper.state.stats.marketGold };
      const claimed = await __100bvHelper.__debug.claimShelfOffers();
      const after = { m: __100bvHelper.state.stats.marketClaimed, g: __100bvHelper.state.stats.marketGold };
      document.querySelectorAll('[data-mock-shelf]').forEach((e) => e.remove());
      return { claimed, before, after };
    })()`);
    check('市场领取：2 张货架卡都领到', goldRes && goldRes.claimed === 2 && goldRes.after.m - goldRes.before.m === 2, JSON.stringify(goldRes));
    check('市场领取：黄金包额外 +1 GOLD', goldRes && goldRes.after.g - goldRes.before.g === 1, JSON.stringify(goldRes));

    // ============ 14. 统计持久化 / 跨天清零 ============
    await cdp.eval(`(() => {
      __100bvHelper.state.stats.packsOpened = 42;
      __100bvHelper.state.stats.chestsOpened = 7;
      __100bvHelper.state.stats.marketClaimed = 3;
      __100bvHelper.state.stats.chestGold = 4;
      __100bvHelper.destroy();
      return true;
    })()`);
    await sleep(300);
    const stored = await cdp.eval(`JSON.parse(localStorage.getItem('100bvHelper.stats') || 'null')`);
    check('destroy 时统计落盘（含 chestGold）', stored && stored.packs === 42 && stored.chests === 7 && stored.market === 3 && stored.chestGold === 4, JSON.stringify(stored));
    await cdp.eval(`delete window.__100bvHelper; true`);
    await cdp.eval(SCRIPT);
    await sleep(700);
    const kept = await cdp.eval(`({ p: __100bvHelper.state.stats.packsOpened, c: __100bvHelper.state.stats.chestsOpened, g: __100bvHelper.state.stats.chestGold })`);
    check('重新注入后统计保留', kept && kept.p === 42 && kept.c === 7 && kept.g === 4, JSON.stringify(kept));
    await cdp.eval(`__100bvHelper.destroy(), true`);
    await sleep(250);
    await cdp.eval(`delete window.__100bvHelper; true`);
    await cdp.eval(`(() => { const o = JSON.parse(localStorage.getItem('100bvHelper.stats')); o.day = '2000-01-01'; localStorage.setItem('100bvHelper.stats', JSON.stringify(o)); return true; })()`);
    await cdp.eval(SCRIPT);
    await sleep(700);
    check('跨天后自动清零', (await cdp.eval(`__100bvHelper.state.stats.packsOpened`)) === 0);

    // ============ 15. 旧存档迁移（tier/dragBar → fontPx/barMult） ============
    await cdp.eval(`__100bvHelper.destroy(), true`);
    await sleep(250);
    await cdp.eval(`(() => {
      delete window.__100bvHelper;
      const p = JSON.parse(localStorage.getItem('100bvHelper.panelPref'));
      p.windows = { panel: { tier: 4 }, notices: { tier: 0 }, own: { tier: 2 } };
      p.dragBar = 5;
      delete p.barMult;
      delete p.smallText;
      localStorage.setItem('100bvHelper.panelPref', JSON.stringify(p));
      return true;
    })()`);
    await cdp.eval(SCRIPT);
    await sleep(700);
    const mig = await cdp.eval(`(() => {
      const p = JSON.parse(localStorage.getItem('100bvHelper.panelPref'));
      return { panel: p.windows.panel.fontPx, notices: p.windows.notices.fontPx, own: p.windows.own.fontPx, bar: p.barMult,
        tierGone: !('tier' in p.windows.panel), dragGone: !('dragBar' in p), small: p.smallText };
    })()`);
    check('旧 tier 索引 4/0/2 → 20/12/16px', mig && mig.panel === 20 && mig.notices === 12 && mig.own === 16, JSON.stringify(mig));
    check('旧 dragBar 索引 5 → 3×（外观不变）', mig && mig.bar === 3, mig && mig.bar);
    check('迁移后旧字段清理干净 + 补上小字默认值',
      mig && mig.tierGone === true && mig.dragGone === true && mig.small && mig.small.bigSub === 11 && mig.small.goldSub === 10, JSON.stringify(mig && mig.small));
    check('迁移后面板按 20px 排版（宽 440）', (await cdp.eval(`document.getElementById('laplace-100bv-helper-panel').style.width`)) === '440px',
      await cdp.eval(`document.getElementById('laplace-100bv-helper-panel').style.width`));

    await cdp.shot('shot_1000_panel.png');

    // ============ 16. 礼物码 / 人气字号 弹出面板 ============
    await cdp.eval(`document.querySelector('#laplace-100bv-helper-panel [data-act="gift"]').click(), true`);
    await sleep(250);
    check('礼物码面板已打开', (await cdp.eval(`!!document.querySelector('[data-gift-panel]')`)) === true);
    const giftCode = await cdp.eval(`(() => {
      const el = document.querySelector('[data-gift-panel]');
      el.querySelector('[data-el="uid-input"]').value = '333';
      el.querySelector('[data-act="gen-code"]').click();
      return el.querySelector('[data-el="code-output"]').value;
    })()`);
    const expectCode = await cdp.eval(`__100bvHelper.generateGiftCode('333')`);
    check('生成按钮产出正确礼物码', giftCode === expectCode, `${giftCode}`);
    await cdp.eval(`document.querySelector('[data-gift-panel] [data-act="copy-code"]').click(), true`);
    await sleep(250);
    check('复制按钮把码写进剪贴板', (await cdp.eval(`window.__copied[window.__copied.length - 1]`)) === expectCode);
    await cdp.eval(`document.querySelector('#laplace-100bv-helper-panel [data-act="pop-size"]').click(), true`);
    await sleep(300);
    check('开人气字号时礼物码面板自动关闭', (await cdp.eval(`!document.querySelector('[data-gift-panel]')`)) === true);
    check('人气字号面板已打开', (await cdp.eval(`!!document.querySelector('[data-pop-size]')`)) === true);
    check('小标题五档 = 20,25,30,35,40', (await cdp.eval(`Array.from(document.querySelectorAll('[data-pop="label"]')).map((b) => b.textContent).join(',')`)) === '20,25,30,35,40');
    check('数值五档 = 34,48,62,76,90', (await cdp.eval(`Array.from(document.querySelectorAll('[data-pop="value"]')).map((b) => b.textContent).join(',')`)) === '34,48,62,76,90');
    check('公式五档 = 16,20,24,28,32', (await cdp.eval(`Array.from(document.querySelectorAll('[data-pop="formula"]')).map((b) => b.textContent).join(',')`)) === '16,20,24,28,32');
    await cdp.eval(`document.querySelectorAll('[data-pop="value"]')[4].click(), true`);
    await sleep(300);
    check('数值切到第 5 档（90px）已持久化', (await cdp.eval(`JSON.parse(localStorage.getItem('100bvHelper.panelPref')).pop.value`)) === 4);
    await cdp.eval(`(() => { const r = document.querySelector('input[data-pop-width]'); r.value = '160'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await sleep(250);
    check('浮层宽度滑杆生效并持久化', (await cdp.eval(`JSON.parse(localStorage.getItem('100bvHelper.panelPref')).pop.widthPct`)) === 160);
    check('滑杆读数同步 160%', (await cdp.eval(`document.querySelector('[data-pop-width-label]').textContent`)) === '160%');
    await cdp.eval(`document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true})), true`);
    await sleep(200);

    // ============ 17. 点击置顶 / 弹层层级 ============
    const zPair = await cdp.eval(`(() => {
      const p = document.getElementById('laplace-100bv-helper-panel');
      const n = document.getElementById('laplace-100bv-helper-notices');
      const before = { p: parseInt(p.style.zIndex, 10), n: parseInt(n.style.zIndex, 10) };
      n.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      const after = { p: parseInt(p.style.zIndex, 10), n: parseInt(n.style.zIndex, 10) };
      return { before, after };
    })()`);
    check('点击哪个窗口哪个置顶', zPair && zPair.after.n > zPair.before.p, JSON.stringify(zPair));
    await cdp.eval(`document.querySelector('#laplace-100bv-helper-panel [data-act="menu"]').click(), true`);
    await sleep(220);
    const zMenu = await cdp.eval(`(() => {
      const m = parseInt(document.querySelector('[data-tier-menu]').style.zIndex, 10);
      const p = parseInt(document.getElementById('laplace-100bv-helper-panel').style.zIndex, 10);
      return { m, p };
    })()`);
    check('三杠菜单层级 = 母体 +1', zMenu && zMenu.m === zMenu.p + 1, JSON.stringify(zMenu));
    await closeMenu();

    // ============ 18. 名单菜单：大小三件套 ============
    await cdp.eval(`document.querySelector('#laplace-100bv-helper-own [data-act="own-missing"]').click(), true`);
    await sleep(400);
    await cdp.eval(`document.querySelector('[data-list-panel] [data-list-menu-btn]').click(), true`);
    await sleep(260);
    check('菜单里有三排大小控件', (await cdp.eval(`document.querySelectorAll('[data-list-menu] [data-size-row]').length`)) === 3);
    check('三排都是步进 5 的 range', await cdp.eval(`Array.from(document.querySelectorAll('[data-list-menu] input[data-size-range]')).every((i) => i.type === 'range' && i.step === '5')`));
    check('每排左右各一个 ± 按钮（6 个）', (await cdp.eval(`document.querySelectorAll('[data-list-menu] button[data-size-step]').length`)) === 6);
    const setSizeRange = async (key, value) =>
      cdp.eval(`(() => {
        const r = document.querySelector('[data-list-menu] input[data-size-range="${key}"]');
        if (!r) return false;
        r.value = String(${JSON.stringify(value)});
        r.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
    const prefWidth0 = await cdp.eval(`JSON.parse(localStorage.getItem('100bvHelper.panelPref')).miss.widthPct`);
    await cdp.eval(`document.querySelector('[data-list-menu] button[data-size-step="width"][data-dir="-1"]').click(), true`);
    await sleep(250);
    check('宽度 − 一次 −5%', (await cdp.eval(`JSON.parse(localStorage.getItem('100bvHelper.panelPref')).miss.widthPct`)) === prefWidth0 - 5,
      await cdp.eval(`JSON.parse(localStorage.getItem('100bvHelper.panelPref')).miss.widthPct`));
    await cdp.eval(`document.querySelector('[data-list-menu] button[data-size-step="width"][data-dir="1"]').click(), true`);
    await sleep(250);
    check('宽度 ＋ 一次回原值', (await cdp.eval(`JSON.parse(localStorage.getItem('100bvHelper.panelPref')).miss.widthPct`)) === prefWidth0);
    await cdp.eval(`document.querySelector('[data-list-panel] [data-list-menu-btn]').click(), true`);
    await sleep(260);
    await setSizeRange('split', 20);
    await sleep(400);
    check('分列阈值 20 → UR 拆 3 子列（共 5 列）', (await cdp.eval(`document.querySelector('[data-list-panel]').getAttribute('data-cols')`)) === '5',
      await cdp.eval(`document.querySelector('[data-list-panel]').getAttribute('data-cols')`));
    await setSizeRange('split', 100);
    await sleep(400);
    check('分列阈值 100 → 不拆列（共 3 列）', (await cdp.eval(`document.querySelector('[data-list-panel]').getAttribute('data-cols')`)) === '3');
    await cdp.eval(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })), true`);
    await sleep(200);
    check('名单菜单已关闭', (await cdp.eval(`!document.querySelector('[data-list-menu]')`)) === true);

    // ============ 19. 多张详情卡 ============
    await cdp.eval(`document.querySelector('[data-list-panel] [data-col="UR"] [data-miss-info]').click(), true`);
    await sleep(250);
    await cdp.eval(`document.querySelector('[data-list-panel] [data-col="SP"] [data-miss-info]').click(), true`);
    await sleep(250);
    check('可同时开两张详情卡', (await cdp.eval(`document.querySelectorAll('[data-miss-detail]').length`)) === 2);
    await cdp.eval(`document.querySelector('[data-list-panel] [data-col="UR"] [data-miss-info]').click(), true`);
    await sleep(250);
    check('再点同一徽章关掉该卡', (await cdp.eval(`document.querySelectorAll('[data-miss-detail]').length`)) === 1);
    await cdp.eval(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })), true`);
    await sleep(250);
    check('点外部不会自动关详情卡', (await cdp.eval(`document.querySelectorAll('[data-miss-detail]').length`)) === 1);
    await cdp.eval(`document.querySelectorAll('[data-miss-detail] [data-miss-detail-close]').forEach((b) => b.click()), true`);
    await sleep(200);
    check('✕ 能关掉详情卡', (await cdp.eval(`document.querySelectorAll('[data-miss-detail]').length`)) === 0);

    // ============ 20. 状态两层 + 提醒/日志上限 ============
    const noticeLayer = await cdp.eval(`(() => {
      __100bvHelper.state.notice = { text: '重要消息甲', until: Date.now() + 5000 };
      __100bvHelper.setTier('panel', 20);
      const el = document.querySelector('#laplace-100bv-helper-panel [data-el="notice"]');
      return { text: el.textContent, display: el.style.display };
    })()`);
    check('重要消息不被挂机状态顶掉', noticeLayer && noticeLayer.text === '重要消息甲' && noticeLayer.display === 'block', JSON.stringify(noticeLayer));
    // 到期由 updateExactPop 的 500ms 定时器调 clearExpiredNotice() 清掉，等它一转
    await cdp.eval(`__100bvHelper.state.notice = { text: '重要消息乙', until: Date.now() - 1 }, true`);
    await sleep(900);
    const noticeExpired = await cdp.eval(`(() => {
      const el = document.querySelector('#laplace-100bv-helper-panel [data-el="notice"]');
      return { text: el.textContent, display: el.style.display };
    })()`);
    check('重要消息到期自动隐藏', noticeExpired && noticeExpired.display === 'none', JSON.stringify(noticeExpired));

    // 提醒窗最多 20 条：塞 25 张高罕卡让常驻检测扫一遍
    await cdp.eval(`(() => {
      document.querySelectorAll('[data-mock-card]').forEach((e) => e.remove());
      for (let i = 0; i < 25; i++) {
        const el = document.createElement('div');
        el.setAttribute('data-tier', i % 2 ? 'UR' : 'SP');
        el.setAttribute('data-real', 'true');
        el.setAttribute('data-mock-card', '1');
        el.style.cssText = 'position:fixed;left:0;top:0;width:200px;z-index:1;';
        el.innerHTML = ['100B VTubers', 'B97' + String(i).padStart(4, '0'), i % 2 ? 'UR' : 'SP', '批量' + i].map((t) => '<div>' + t + '</div>').join('');
        document.body.appendChild(el);
      }
      return true;
    })()`);
    await sleep(2000);
    check('提醒窗最多保留 20 条', (await cdp.eval(`__100bvHelper.state.notices.length`)) === 20, await cdp.eval(`__100bvHelper.state.notices.length`));
    check('日志记下全部 25 条（不截断）', (await cdp.eval(`__100bvHelper.state.noticeLog.filter((n) => /^97/.test(String(n.uid))).length`)) === 25);
    await cdp.eval(`document.querySelectorAll('[data-mock-card]').forEach((e) => e.remove()), true`);

    // 日志上限 5000：塞 5003 条重新加载
    await cdp.eval(`__100bvHelper.destroy(), true`);
    await sleep(250);
    await cdp.eval(`(() => {
      delete window.__100bvHelper;
      const many = Array.from({ length: 5003 }, (_, i) => ({ uid: String(i), tier: 'UR', name: '日志' + i, time: '2026-12-09 00:00:00' }));
      localStorage.setItem('100bvHelper.noticeLog', JSON.stringify(many));
      return true;
    })()`);
    await cdp.eval(SCRIPT);
    await sleep(700);
    const trimmed = await cdp.eval(`JSON.parse(localStorage.getItem('100bvHelper.noticeLog'))`);
    check('日志上限 5000（超了丢最旧）', Array.isArray(trimmed) && trimmed.length === 5000 && String(trimmed[trimmed.length - 1].uid) === '5002',
      Array.isArray(trimmed) ? `${trimmed.length} / last ${trimmed[trimmed.length - 1].uid}` : String(trimmed));

    // ============ 21. 清理 ============
    await cdp.eval(`__100bvHelper.destroy(), true`);
    await sleep(250);
    check('destroy 后窗口清空', (await cdp.eval(`document.querySelectorAll('.laplace-100bv-helper-ui').length`)) === 0);
    check('destroy 后定时器归零', (await cdp.eval(`window.__liveTimers`)) === 0, await cdp.eval(`window.__liveTimers`));
  } catch (err) {
    check('harness', false, err.message + '\n' + (err.stack || ''));
  } finally {
    try {
      cdp && (await cdp.send('Browser.close'));
    } catch {}
    try {
      chrome.kill();
    } catch {}
    server.close();
  }

  const failed = results.filter((r) => !r.pass);
  fs.writeFileSync(path.join(HERE, 'verify-result.json'), JSON.stringify(results, null, 2));
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main();
