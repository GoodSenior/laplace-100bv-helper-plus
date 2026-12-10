<div align="center">

# 100B VTubers 助手

laplace.live/100bv 的控制台助手 —— 自动开包 · 高罕提醒 · 持有度 · 存档管理

<img src="https://img.shields.io/badge/version-1.0.3--stable-2ea44f?style=for-the-badge" alt="version">
<img src="https://img.shields.io/badge/platform-Edge%20%7C%20Chrome-0969da?style=for-the-badge" alt="platform">
<img src="https://img.shields.io/badge/tests-156%20passed-8250df?style=for-the-badge" alt="tests">
<img src="https://img.shields.io/badge/license-LGPL--3.0-bf8700?style=for-the-badge" alt="license">

<a href="https://github.com/GoodSenior/laplace-100bv-helper-plus/releases/latest">
  <img src="https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD%E6%9C%80%E6%96%B0%E7%89%88-1.0.3--stable-2ea44f?style=for-the-badge&logo=github" alt="下载最新版">
</a>
<a href="./docs/%E4%BD%BF%E7%94%A8%E6%89%8B%E5%86%8C.md">
  <img src="https://img.shields.io/badge/%E6%96%B0%E6%89%8B%E6%95%99%E7%A8%8B-%E4%BD%BF%E7%94%A8%E6%89%8B%E5%86%8C-0969da?style=for-the-badge&logo=readthedocs" alt="新手教程">
</a>

看不懂下面的文字？→ 直接下 [**全套.zip**](https://github.com/GoodSenior/laplace-100bv-helper-plus/releases/latest)，
里面有一份 [**Word / PDF 手把手教程**](./docs/%E4%BD%BF%E7%94%A8%E6%89%8B%E5%86%8C.md)

</div>

> **来源与许可**：本项目基于 [RickyWW21/laplace-100bv-helper](https://github.com/RickyWW21/laplace-100bv-helper)（**MIT**）修改而来，
> 本项目以 **LGPLv3** 发布。上游版权声明与改动说明见 [NOTICE](./NOTICE)，许可全文见 [LICENSE](./LICENSE) 与 [COPYING](./COPYING)。

![界面总览](./docs/img/01-overview.png)

## 三步上手

1. 打开 <https://laplace.live/100bv>，等页面加载完
2. 按 `F12`（或 `Ctrl+Shift+I`）→ 切到 **Console / 控制台**
3. 把 [`100bv-auto-helper-v1.0.3-stable.txt`](./100bv-auto-helper-v1.0.3-stable.txt) 的内容**全选复制**，粘进控制台 → 回车

看到右下角出现三个窗口（第四个「名单窗」要点持有窗里的按钮才出来），就是成功了。控制台会打印：

```
[100BV Helper] v1.0.3-stable 已加载（三窗独立 / 字号与拖拽条滑条 / 图标全 SVG）。
[100BV Helper] 基于 RickyWW21/laplace-100bv-helper (MIT) 修改；本项目以 LGPLv3 发布，详见仓库 LICENSE / NOTICE。
```

> 第一次粘贴可能被浏览器拦住，按提示在控制台输入 `allow pasting` 回车再粘。

## 功能总览

完整清单见 **[docs/功能索引.md](./docs/功能索引.md)**（112 条，编号 `章.节.条`，和手册一一对应）。

| 编号 | 功能 | 入口 | 一句话 |
|---|---|---|---|
| 2.1.3 | 全自动挂机 | 面板左列大按钮 | 蓝=没运行，黄=运行中；自动领包 / 开包 / 开箱 |
| 2.1.4 | 全部最小化 | 面板左列下按钮 | 一次收起四个窗口 + 所有详情卡（这个位置可被“最小化档”换走） |
| 2.1.5–2.1.12 | 卡包全开 / 市场领取 / 存档导入 / 礼物码生成 / 宝箱全开 / STOP / 存档导出 / 人气字号 | 面板中列、右列 | 手动触发一次性操作 |
| 2.6.1–2.6.4 | 最小化四档 | 主面板 ☰ 菜单 | 条 / 胶囊 132×78 / 细条 120×40 / 图标 40×40，全局生效 |
| 2.7.1 | 网络延迟 | 统计信息上一行 | 测 3 次取中位，四档配色 + 超时 / 离线 |
| 2.2.1 | 高罕提醒 | 左上角提醒窗 | 抽到 UR/SP/SSP 自动记一条，可跳网页图鉴 |
| 2.3.1 | 高罕持有度 | 右上角持有窗 | 查缺失 / 已获取，点徽章看详情 |
| 2.4.2 | 名单搜索 | 名单窗放大镜 | 包含 / 前缀 / 精确，边打边预览 |
| 2.4.8 | 连点出礼物码 | 条目名字连点 3 次 | 仅 SP / SSP 档 |
| 2.5.3 | 八档进度条 | 详情卡 | 当前档 + 位置线，一眼看还差多少人气 |
| 4.1.5 | 统计 | 面板底部 | 领包 / 宝箱 / 开包 + GOLD / High Rarity |
| 5.1.2 | 导出提醒日志 | 提醒窗三杠菜单 | 时间 / 档位 / 名字 / UID，Tab 分隔 |
| 6.1.1 | 窗口字号 | 三杠菜单滑条 | 12~24px，步进 2 |
| 6.2.1 | 拖拽条高度 | 面板三杠菜单滑条 | 1×~6×，步进 0.25，三窗共用 |

<details>
<summary><b>展开：主要条目</b>（完整 112 条见 docs/功能索引.md）</summary>

- **1 安装与更新**：1.1.1 支持范围 / 1.1.2 打开网站 / 1.1.3 打开控制台 / 1.2.1 拿到脚本 / 1.2.2 allow pasting / 1.2.3 粘贴运行 / 1.2.4 判断成功 / 1.3.1 更新 / 1.3.2 卸载 / 1.3.3 清除设置
- **2 界面总览**：2.1.x 控制面板 12 项 / 2.2.x 提醒窗 4 项 / 2.3.x 持有窗 4 项 / 2.4.x 名单窗 9 项 / 2.5.x 详情卡 5 项 / 2.6.x 最小化四档 6 项 / 2.7.x 网络延迟 4 项
- **3 自动挂机**：3.1.x 开始停止 / 3.2.x 主循环与先包后箱 / 3.3.1 市场领取 / 3.4.1 常驻高罕检测 / 3.5.1 公告自动关闭 / 3.6.x 后台与提速
- **4 统计**：4.1.x 五个计数 / 4.2.x 跨天清零与持久化
- **5 日志与存档**：5.1.x 提醒日志与导出 / 5.2.x 存档导出导入
- **6 个性化**：6.1.x 字号滑条 / 6.2.1 拖拽条 / 6.3.1 小字四组 / 6.4.x 人气浮层 / 6.5.1 数字格式 / 6.6.x 位置与置顶
- **7 控制台 API**：7.1.x 运行控制 / 7.2.1 礼物码 / 7.3.x 字号与最小化 / 7.4.1 调试出口
- **8 数据与隐私**：8.1.x 网站存档 / 8.2.x 助手自己的键 / 8.3.1 第三方声明
- **9 常见问题**：9.1.x 粘贴 / 9.2.x 窗口 / 9.3.1 重复粘贴 / 9.4.1 统计 / 9.5.x 稀有度变动 / 9.6.1 卡住 / 9.7.x 更新卸载

</details>

## 界面速览

| 三杠菜单（字号 / 拖拽条 / 小字三组滑条） |
|---|
| ![菜单](./docs/img/02-menu.png) |

## 常见问题

<details>
<summary><b>粘贴没反应 / 提示 allow pasting</b></summary>

Edge/Chrome 有防粘贴保护：在控制台输入 `allow pasting` 回车，再粘贴。
</details>

<details>
<summary><b>三个窗口不见了</b></summary>

控制台执行 `__100bvHelper.show()`。如果是点了「全部最小化」，点面板标题栏的还原键即可。
</details>

<details>
<summary><b>贴了两次会冲突吗</b></summary>

不会。新版会接管同一个 `__100bvHelper` 并重建窗口；想彻底清掉用 `__100bvHelper.destroy()`。
</details>

<details>
<summary><b>我的 UR 数量怎么变少了</b></summary>

档位是按**实时人气**算的，不是抽到就固定。人气 = 关注 + 100×粉丝团 + 1000×舰长：

```
N <100 │ UC <1000 │ R <1万 │ SR <10万 │ SSR <50万 │ UR <100万 │ SP <200万 │ SSP ≥200万
```

UR 区间是 50 万 ~ 100 万，人气跌破 50 万就变成 SSR —— 卡还在，只是被归到 SSR 那一栏。
</details>

## 下载

- **最新版脚本**：<https://github.com/GoodSenior/laplace-100bv-helper-plus/releases/latest>
- **全套（脚本 + 手册 + 截图）**：Releases 里的 `100bv-helper-v1.0.3-stable.zip`
- **手册单独下**：[Word 版](./docs/使用手册.docx) ／ [PDF 版](./docs/使用手册.pdf)（也在 Releases 附件里）
- **仓库内直接拿脚本**：[`100bv-auto-helper-v1.0.3-stable.txt`](./100bv-auto-helper-v1.0.3-stable.txt)

## AI 参与说明

> **本内容开发时依赖 AI 进行修改与创作。**

- 代码、文档（本 README、使用手册、功能索引）与测试脚本，**绝大部分由 AI 编程助手（DeepSeek Harness）生成并迭代**
- 需求提出、功能取舍、验收与发布决定由**项目作者**负责
- AI 生成的部分经过 **156 条自动化测试 + 真存档/真站点回归**，但**不保证没有缺陷**，使用风险自负

## 来源与许可

- 上游：[RickyWW21/laplace-100bv-helper](https://github.com/RickyWW21/laplace-100bv-helper)，**MIT License**，版权声明 `Copyright (c) 2026`
  （本仓库基于其 `main @ 9b7913a`，2026-12-07）
- 本项目：**GNU Lesser General Public License v3.0**，`Copyright (c) 2026 GoodSenior`
- 许可关系：MIT 允许再许可（sublicense），因此本衍生项目以 LGPLv3 发布；**上游的 MIT 声明与许可全文已原样保留**在 [NOTICE](./NOTICE) 里
- 相对上游的改动（LGPLv3 要求的 state changes）见 [NOTICE](./NOTICE) 第 3 节与 [CHANGELOG.md](./CHANGELOG.md)

## 免责声明

个人学习与自用目的，与网站官方及上游作者均无关联。使用前请自行确认符合网站的服务条款；因使用造成的任何后果由使用者自行承担。
