# 四个原生插件

全部按 `docs/design/native-plugins-protocol.md`（v1 冻结稿）+ `docs/plugins/slots.md` 写：

- 只在 `package.json` 声明 `dshGo` 清单；
- 宿主半侧 `ctx.inject(['dshGo'], ...)` + `ctx.dshGo.panel(...)`（**不是** `dshGo?`，也不放进顶层 inject）；
- 视图只用官方 16 种组件，App 自己的 `dsh_ui` 渲染器画；
- 点按只返回白名单效果 `insert` / `toast` / `refresh` / `open`，**不执行任何 UI 代码**；
- 面板只挂 `features` / `session.tab` / `chat.panel`，不注册胶囊、不注册状态条 → 首屏零像素。

| 包 | 干什么 | 不干什么 |
|---|---|---|
| `dshgo-fork-apps` | 一次点按生成合并指令，让 AI 用官方 `plugin_manager` 装完、启用、自检、回报 `fork-apps.status.json`；面板轮询显示每项真实状态 | 不自己装、不谎报成功、不逐条让用户发 |
| `dshgo-fork-style` | 一句风格描述 → 官方 `theme.json`（schema 1，`extends` 内置主题 + `palette.seed`）；装独立 skill `yuanbao-style` | 不改 `app/lib/themes/**`、不写 ui.json 未接线的 accent 键、不重绘控件 |
| `dshgo-fork-studio3d` | 把自包含 WebGL 页面写进工作区 `dshgo-studio3d/index.html`，交给官方预览 WebView：拖人物、换背景、360° 旋转、程序化人形 / 载入 .glb / AI 生成 3D | 不在原生面板里做 WebGL（v1 视图没有 canvas / gltf / drag 组件）、不承诺一步点图直达、不承诺光影融合 |
| `dshgo-fork-cloud` | 只读汇总官方分享链接、会话备份、创意工坊、密钥状态 | 不新增配置入口、不手填 endpoint / bucket / S3 凭据、不造第二套云端记忆 |

## 如实边界

- 「一键装好」是**把一条合并指令交给 AI**，安装由 App 已有的 `plugins_state.dart` + 市场 + `plugin_manager` 完成。插件不伪造安装结果。
- 「3D 工作台」是工作区网页，走 `app/lib/ui/chat/preview/page_server.dart` 的 `127.0.0.1` token 服务 + `rich_previews.dart` 的 WebView。整页 Web 岛是另一条更重的路（约 200MB 首岛、要求占用表/路由守卫），故不优先。
- 「点图片进工作台」官方没有 `dsh-go://panel/…` 深链，实际是**两步**：图片 → 本插件面板 → 打开工作台。已写进面板提示。
- AI 造 3D 优先程序化几何（three.js 基本体）；人形网格需外部 3D 服务写 `.glb`，用 `ctx.jobs` 挂后台。不承诺影视级人形。
- 官方记忆是手机本地 SQLite，设计稿明写「没有云端记忆服务、向量库」。

## 自检

```
node packages/yuanbao-fork/verify.mjs
```

校验清单体积、id 正则、图标名、placement、视图组件与体积、真实模块加载、品牌资产配对、市场条目与座位示例合法性。
