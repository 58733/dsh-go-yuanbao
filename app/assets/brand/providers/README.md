# Provider brand marks（Yuanbao fork / 方案 B）

渠道页 `Monogram` 命中已知厂商时，在**同一个中性圆盘、同一尺寸**里显示该厂商官方品牌标记；未命中或用户自定义渠道名，回退上游首字母圆盘，行为逐字节不变。

## 来源

- 32 个 `*.svg` 来自 [simple-icons](https://simpleicons.org) v15/v14/v13（CC0 1.0），经 `cdn.jsdelivr.net/npm/simple-icons@v15/icons/<slug>.svg` 拉取，保留原始路径数据。
- 其余 20 个（DeepSeek、Qwen、Moonshot/Kimi、Zhipu/GLM、xAI/Grok、SiliconFlow、Volcengine/豆包、Cohere、Azure、Bedrock、Groq、StepFun、Baichuan、Yi、Together AI、Fireworks AI、Microsoft、Tencent、Custom 等）simple-icons 未收录，为**品牌色圆角块 + 官方名称缩写**的占位矢量。换成厂商官方 Logo 时，覆盖同名 `.svg` 后重跑转换即可，Dart 侧无需改动。
- `*.png` / `*_dark.png` 由同目录 `.svg` 用 cairosvg 渲染为 96×96；单色 simple-icons 图标分别注入 `#20242B`（浅色底）与 `#F2F4F9`（深色底），自带品牌色的占位矢量不改填充。

## 零新增依赖

仓库 `app/pubspec.yaml` 没有 `flutter_svg`，因此**不引入任何新包**：`Image.asset` 直接读 PNG。`app/pubspec.yaml` 只多两行（一行注释、一行 assets 目录声明）。

## 映射

见 `app/lib/ui/providers/provider_widgets.dart` 的 `Monogram._brandMarks`：显示名片段 → 资产 slug，长匹配优先，≤2 字符要求全等以免误命中。自定义渠道（如「我的中转」）不匹配，仍是官方原样。

## 商标

各品牌标记的权利归各自所有者；本项目为 AGPL-3.0 社区客户端，DSH Go 名称 / 标识 / 吉祥物不在开源授权内，未做任何替换。商用前请自行核对各厂商商标使用条款。
