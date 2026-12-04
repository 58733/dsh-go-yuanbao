# Yuanbao fork — DSH Go 原生增量

底座：`ccch1mneyyy/dsh-Go` main `99311c4`（2026-12-04），发布线 `v1.6.1` / `1.6.1+1`。
**这是 Flutter 原生 App 的增量，不是网页版、不是自写 Host、不是替代实现。**

## 三条铁律

1. **官方已有的功能一行不改。** 自定义模型渠道、主题、`ui.json`、网页预览、分享链接、会话备份、通知、插件市场、安装队列、后台任务、skills 全部沿用。
2. **可见界面零重绘。** 所有新增只走 `package.json` 的 `dshGo` 清单 + 引擎侧 `ctx.dshGo` 宿主半侧；界面由 App 自己的 `dsh_ui` 渲染器画，插件不执行任何 UI 代码。协议原文：无插件时 `contributions` 返回 `plugins: []`，**App 界面零变化**。新面板只挂 `features` / `session.tab` / `chat.panel`，不占首屏像素，状态条默认不注册。
3. **App 自己的图标、启动动画、加载/搜索动画一律原样。** 见 `00_保全与差异审计.md`。B 方案只把**厂商渠道标记**填进渠道页 `Monogram`，不碰 DSH Go 的任何品牌资产。

## 全仓只有三处官方文件被改动

| 文件 | 改动 | 性质 |
|---|---|---|
| `app/pubspec.yaml` | +2 行（注释 + `- assets/brand/providers/`） | 资产声明 |
| `app/lib/ui/providers/provider_widgets.dart` | `Monogram` 内部：命中已知厂商时显示品牌标记，否则逐字节回退首字母圆盘 | 唯一可见差异（用户选 B） |
| `runtime/bridge/dsh-go-bridge/cordis.patch.yml` | 文件**末尾追加**一个 `- insert:` 块 | 装配，原有行一字未动 |

其余全部为新增文件。

## 新增内容

```
packages/yuanbao-fork/
├── README.md                  本文件
├── 00_保全与差异审计.md        逐文件零改动证明 + 11 项功能归位 + 已知边界
├── LICENSE                     MIT（与仓库 examples/、sdk/ 一致）
├── verify.mjs                  自检：清单/视图/schema/品牌资产/官方文件 diff
├── assembly/
│   ├── cordis.insert.yml       追加到官方 patch 的块（留档，便于核对）
│   ├── ui.seats.example.json   可选座位模板，默认全部 hidden；不预置 ui.json
│   └── market/*.json           四个市场投稿条目（每包一文件）
└── plugins/
    ├── dshgo-fork-apps/        一键安装 / 一键运行：一条合并指令交给 AI
    ├── dshgo-fork-style/       AI 指令 → theme.json（独立 skill，不动官方受管 SKILL.md）
    ├── dshgo-fork-studio3d/    点图 → 3D 工作台（工作区网页产物 + 官方预览 WebView）
    └── dshgo-fork-cloud/       云端面板（只读复用 hosted_* / 工坊，不手填凭据）
```

## 为什么不写「第二套」

- 模型渠道：官方 `provider_backend.dart` 已支持目录提供方 + OpenAI/Anthropic/Responses 自定义渠道 + 自动发现模型 + secure storage；8 家海内外常见厂商由引擎目录给名称和端点。
- 实时预览框：官方 `app/lib/ui/chat/preview/page_server.dart` 已经把工作区网页从 `127.0.0.1` 带 token 喂给 WebView，MIME 表含 `wasm`，真网页在动。
- 生成图片：市场已有 `@ccch1mneyyy/dsh-media@0.2.1`。
- 云端存储：`services/share-worker/src/env.ts` 的 `BUCKET` / `DL` / `QUOTA` 由环境绑定注入，App 侧端到端加密分享链接、会话备份、创意工坊全有；**没有让用户填 endpoint / bucket / S3 凭据的地方**。

## 装配与构建

- 装配：`cordis.patch.yml` 末尾 insert 四个包；本地调试用 `examples/plugins/*` 的本地 bundle 方式，发布到 npm 后由市场条目收录。
- **本轮不打包、不推仓库、不留任何构建工具链。** 明早按构建要求直接把这份源码树交给 CI。

## 许可与商标

DSH Go 是 AGPL-3.0，名称、标识、Deepy / 鲸娘吉祥物不在开源授权内，**未做任何替换**。新增插件代码为 MIT。厂商品牌标记权利归各自所有者，`app/assets/brand/providers/README.md` 写明来源与替换方法。
