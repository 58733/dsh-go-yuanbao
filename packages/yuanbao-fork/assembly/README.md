# 装配说明

## 1. cordis.insert.yml

`runtime/bridge/dsh-go-bridge/cordis.patch.yml` 是官方 149+ 行的装配文件。本次**只在文件末尾追加** `cordis.insert.yml` 的内容，原有任何一行都不改。

本地调试：把四个 `name` 换成 `packages/yuanbao-fork/plugins/<包名>` 的相对/绝对路径（参考 `examples/plugins/*` 的本地 bundle 用法）。发布到 npm 后保留纯包名。

## 2. ui.seats.example.json

**默认不预置 `ui.json`。** 理由（协议原文）：无插件时 `contributions` 返回 `plugins: []`，App 界面零变化；四个插件又都没注册 `composer.actions` / `composer.strip`，首屏一个像素都不会多。

`ui.seats.example.json` 只是给「想把面板钉住」的人用的合并片段。用法：读现有 `$DSH_HOME/dsh-go/ui.json`，把 `plugins.seats` 合并进去，**其它键原样保留**，跑官方 `check.mjs`。注意 `plugins.seats` 是已接线键，写错会真的改变界面，所以默认全部 `hidden`。

`ui.json` 里 `theme.accent` / `density` / `drawer` 目前只校验未接线，别拿来配风格；整体配色走 `dshgo-fork-style` 生成的官方 `theme.json` 主题包。

## 3. market/*.json

四个投稿条目，按 `docs/plugins/market.md` 的格式：每包一文件，钉精确版本，`tier` / `risk` / `integrity` 由 `ccch1mneyyy/dsh-go-market` 的 CI 生成，作者不自设。

发布顺序：

1. `npm publish --access public --ignore-scripts`（四个包都没有构建脚本）
2. `npm view <包名> name version repository dist.integrity --json` 核对
3. 给公开仓库加 `dsh-plugin` topic，等 dshfind 刷新（「全部」分区）
4. 把 `market/*.json` 提到 `dsh-go-market` 的 `plugins/`，自动检查合并（「官方 / 适配 DSH Go」分区）

**本地一键装好不依赖发布**：`dshgo-fork-apps` 面板点一下，把合并指令交给 AI，AI 用当前主机已有的 `plugin_manager` 从本地 bundle 路径装完并自检。

## 4. 不打包

本轮不产生 APK、不推仓库、不留任何构建工具链（JDK / Gradle / Android SDK / aapt2 / 签名件都不在源码树里）。CI 用仓库自带的 `.github/workflows/release-apk.yml` 与 `tooling/build-apk.sh` 即可。
