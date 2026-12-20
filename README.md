# FreePOS Custom Edition（免费收银系统自配版）· 重餐版

Offline-first Windows POS for Chinese restaurants — one program, no cloud, no dependencies.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE) ![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-blue.svg) ![Version](https://img.shields.io/badge/version-2.0.0-brightgreen.svg)

面向中式正餐 / 重餐门店的 **开箱即用** 收银系统：桌台点餐、结账收银、后厨分单打印、顾客扫码点餐、手机员工端、排队叫号大屏、出品看板、储值卡、交班报表，全部装进 **一个 Windows 程序**。

- 下载 → 解压 → 双击运行，**无需安装 Node.js、数据库或任何依赖，无需编译构建**
- 单机即可运行；手机 / 平板 / 大屏通过 **局域网** 连接，无需外网与云服务器
- 营业数据 **全部保存在本机**，不含任何云端同步逻辑（详见下文「数据与隐私」）

> 普通用户请直接阅读根目录的 **[用户操作说明.pdf](用户操作说明.pdf)**（或 [用户操作说明.md](用户操作说明.md)），按步骤即可完成下载、配置与启动。

## 快速开始

1. **系统要求**：Windows 10 / 11（64 位）
2. **下载**：到 [Releases](https://github.com/yoyoandjojo/free-pos-custom/releases) 直接下载安装包（推荐）；或点击本页绿色 **Code → Download ZIP**，解压到任意文件夹
3. **运行**：双击 **`FreePOS-Custom-2.0.0-portable.exe`**（便携版，约 68 MB，免安装；ZIP 用户在 `release` 文件夹内；也可使用 `FreePOS-Custom-2.0.0-setup.exe` 安装到桌面）
4. **首次运行**：Windows 若提示「已保护你的电脑」→ 点击 *更多信息 → 仍要运行*；防火墙提示 → 允许 *专用网络*（仅单机使用可直接取消）
5. **登录**：默认店长 PIN `1234`，登录后按 **开箱向导 · 5 步上线** 填写门店信息、菜单、支付、打印机等配置即可开始收银

首次启动预置演示菜单（25 道菜）、15 张桌台、3 个员工账号与 3 笔演示订单，可在 管理端 中随意修改或「重置演示数据」。

## 功能概览

| 模块 | 功能 |
| --- | --- |
| 桌台点餐 | 开台、点菜、规格 / 做法 / 忌口、加菜、退菜、沽清、转台、并台、挂单取单、预订 |
| 结账收银 | 聚合扫码、现金找零、组合支付、储值卡抵扣、挂账（店长）、折扣 / 优惠券 |
| 打印 | 后厨按出品部门 ESC/POS 直连分单打印；前厅小票走 Windows 驱动静默打印 |
| 扫码点餐 | 每桌独立二维码，顾客微信扫码自助点餐，订单实时进收银并自动下厨单 |
| 手机员工端 | 手机浏览器打开，点餐 / 加菜 / 退菜申请 / 后厨单 / 结账 / 储值卡 |
| 排队叫号 | 取号、叫号（语音播报）、重排、过号、入座，叫号大屏独立显示 |
| 出品看板 | 后厨大屏展示待制作菜品，划菜 / 取消划菜 |
| 储值卡 | 档位规则、开户充值、原子抵扣、退款回充、消费记录、短信通知、专项统计、数据校验修复 |
| 交班与报表 | 班次现金盘点、营业数据看板、订单与退款、储值专项统计 |
| 管理后台 | 商品、桌台、二维码、员工与权限、营销活动、接入配置（支付 / 打印机 / 扫码枪 / 同步）、系统状态、审计日志（哈希链） |
| 离线能力 | 断网点餐 / 结账 / 打印照常可用，恢复后自动补单 |

## 目录结构

```
.
├── release/                       ← 发布产物（普通用户只需要这里的文件）
│   ├── FreePOS-Custom-2.0.0-portable.exe   ← 便携版：免安装，双击即用（推荐）
│   ├── FreePOS-Custom-2.0.0-setup.exe      ← 安装版：Windows 安装向导，创建桌面快捷方式
│   └── selftest-report-2.0.0.json          ← 打包后程序自检结果（41 项）
├── 用户操作说明.pdf / .md          ← 完整的用户操作说明（配置、启动、FAQ、数据说明）
├── LICENSE                        ← MIT 开源许可证
├── index.html                     ← 收银主界面
├── js/                            ← 数据层与业务逻辑（纯原生 JS，无框架）
│   ├── data.js        种子数据（演示菜单 / 桌台 / 员工）
│   ├── shared-ops.js  排队 / 储值等共享业务操作
│   ├── store.js       数据仓库（localStorage + 变更分发）
│   ├── sync.js        终端同步客户端（HTTP + WebSocket）
│   ├── kot.js         后厨分单
│   ├── pos.js         收银端逻辑
│   ├── admin.js       管理端
│   └── boot.js        启动流程
├── electron/                      ← 桌面壳与服务端
│   ├── main.js        Electron 主进程（窗口、打印、IPC、自检）
│   ├── preload.js     渲染进程桥接
│   ├── server.js      HTTP + WebSocket 门店同步服务（局域网）
│   ├── store-server.js 服务端数据仓库（整库提交 / 三方合并 / 持久化）
│   ├── escpos.js      ESC/POS 指令与网口发送
│   └── sms.js         储值短信（模拟网关 / 阿里云）
├── mobile/                        ← 手机员工端（H5）
├── h5/                            ← 顾客扫码点餐（H5）
├── screen/                        ← 排队叫号大屏 / 出品看板
├── assets/                        ← 样式与图标
├── scripts/
│   ├── e2e-sync-test.js   端到端联调测试（95 项）
│   └── export-docs-pdf.js 把 用户操作说明.md 导出为 PDF
├── package.json                   ← 版本、脚本与 electron-builder 打包配置
├── .gitignore
└── README.md
```

## 数据与隐私

- 营业数据只保存在本机：`%APPDATA%\免费收银系统自配版\store-db.json`（菜品、桌台、员工、订单、储值卡、配置、审计日志），另有界面缓存目录 `Local Storage`、`Cache` 等。
- 程序不含云端同步、账号注册、遥测或上报逻辑。门店同步服务仅监听本机 `0.0.0.0:8787`（供局域网终端连接），运行时对外连接数为 0（已通过进程网络连接检测验证）。
- 更换电脑后首次运行会 **重新生成一份独立的本地数据**，不会与旧电脑同步；需要迁移时按说明书 9.4 节「备份 → 拷贝 → 恢复」。
- 从 2.0 之前的旧版本升级：数据目录名随程序名称变化，新版首次运行会生成全新数据；如需沿用旧数据，请把旧数据目录中的 `store-db.json` 复制到新数据目录后再启动（参照说明书 9.4 节）。
- 仅两项用户主动配置的可选功能会访问外部服务：储值短信选择阿里云网关（默认模拟网关不发送）、微信内扫码且配置了小程序 AppID 时加载微信 JS 组件。详见说明书 9.2 节。

## 项目名称

| 用途 | 名称 | 出现位置 |
| --- | --- | --- |
| 产品名（中文） | 免费收银系统自配版 | 界面、安装包文件名、窗口标题、数据目录、本说明书 |
| 项目名（英文） | FreePOS Custom Edition | 仓库短名 `free-pos-custom`、README 标题、徽章、Topics |

约定：仓库地址、`package.json` 的 `name`（`free-pos-custom`）与 `appId`（`com.freepos.custom`）只用 ASCII；`productName` 保持中文，**不要改成英文**，否则数据目录会随之变化（见「数据与隐私」）。

## 开发者指南

### 从源码运行

环境：Node.js ≥ 18、Windows 10 / 11。

```bash
git config --global core.quotePath false   # 可选：让 git 正常显示仓库内的中文文件名
npm install          # 国内网络可先设置 ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
npm start            # 启动桌面版
```

### 测试

```bash
npm run test:e2e     # 端到端联调测试（自带临时服务，95 项）
npm run selftest     # 程序自检（临时数据目录，不触碰正式数据，输出 %TEMP%\freepos-selftest.json）
```

### 打包

```bash
npm run dist         # 产出 dist/FreePOS-Custom-<版本>-portable.exe（便携版）与 -setup.exe（安装版）
npm run pack         # 仅生成 dist/win-unpacked/ 免安装目录
```

发布新版本时：更新 `package.json` 的 `version` → 打包 → 运行自检与 e2e → 把安装包与自检报告复制到 `release/` 并删除旧版本。

### 导出说明文档 PDF

```bash
npm run docs:pdf      # 由 用户操作说明.md 生成根目录 用户操作说明.pdf（A4，含封面与目录）
```

### 技术栈

Electron 31 + 原生 HTML / CSS / JavaScript（无前端框架、无构建步骤）；服务端仅依赖 `ws`、`qrcode`、`iconv-lite`；数据层为 JSON 整库 + 版本号三方合并，WebSocket 广播保证所有终端毫秒级一致。

## 许可证

本项目基于 [MIT License](LICENSE) 开源：可自由使用、修改、分发（含商业用途），唯一要求是保留版权声明与许可声明。第三方依赖（Electron、ws、qrcode、iconv-lite 等）均采用 MIT 等宽松许可证，其版权与许可声明随安装包内的 `LICENSES.chromium.html` 一并提供。

本软件按「原样」提供，不含任何担保；请务必按说明书 9.4 节定期备份营业数据。
