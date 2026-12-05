---
name: yuanbao-style
description: 把用户的一句自然语言风格描述，变成 DSH Go 官方 theme.json 主题包（schema 1）。用户说「换个风格」「整体 UI 改成赛博」「暗色墨绿」「把配色换成 #xxxxxx」时用本技能。不要改 app/lib/themes/、不要写 ui.json 的 theme.accent / density / drawer（这些键当前只校验未接线）、不要写任何 Dart / Flutter 代码。
---

# 整体风格 → 官方 theme.json

DSH Go 的整体外观由 **theme.json 主题包** 控制，`app/lib/themes/theme_pack.dart` 解析，`app/lib/ui/theme/` 渲染。App 自己画，插件不画。

## 先确认

1. 载体是 **DSH Go 手机原生界面**（不是 Harness 网页版、不是桌面端）。若用户其实要改网页版，用官方 `cordis-plugin-development` 技能，别用本技能。
2. `ui.json`（`$DSH_HOME/dsh-go/ui.json`）里只有 `theme.mode`、`composer.quickActions`、`hide.pluginCapsule`、`plugins.seats` 真接线。**配色不要写 ui.json**，写了也不会生效。
3. 明暗切换走 App 官方设置 / `ui.json` 的 `theme.mode`，不要塞进 theme.json（schema 没有这个键，写了整包会被拒）。

## 怎么做

1. 读 `$DSH_HOME/dsh-go/themes/last-generated.json`（若存在），拿到已生成的 `theme.json` 路径与 `modeHint`。
2. 或直接写一份严格的 `theme.json`：

```json
{
  "schema": 1,
  "id": "ink-scroll",
  "name": "水墨极简",
  "title": {"zh": "水墨极简", "en": "Ink minimal"},
  "description": "低饱和墨色",
  "tags": ["yuanbao", "generated"],
  "author": "Yuanbao fork",
  "license": "MIT",
  "source": "https://github.com/ccch1mneyyy/dsh-Go",
  "extends": "graphite",
  "palette": {"seed": "#2F3640"}
}
```

- 只有 `schema` / `id` / `name` 必填，其它可省；**写错字段整包会被拒绝**，不认识的键不要加。
- `extends` 只能取内置主题：`mist` `daiqing` `dusk` `turquoise` `amber` `graphite`。
- `palette.seed` 是 `#RRGGBB`；更细的 `light` / `dark` 颜色令牌、`surfaces` / `typography` / `shapes` / `components` / `emptyState` 见 `docs/design/theme-packs.md`。
- 图片 / 字体素材与 `theme.json` 平铺，合计 ≤32MB，`theme.json` ≤128KB，文件名只含字母数字 `.` `_` `-`。

3. 用 `present` 把主题包（zip，顶层 `theme.json`）交付给用户，告诉他从「设置 → 外观 → 主题包」导入。
4. 若描述里带「暗色 / 浅色」，另外提醒他切换官方外观模式，或写 `ui.json` 的 `theme.mode`（只改这一项，保留其它键）。

## 如实说

- 主题包需要**用户手动导入**，App 不会自动套用。不要说「已经生效」。
- 素材没带齐、字段越界、id 不合法，都要直接说，不要删掉用户原有配置去凑。
- 用户之前的主题不要覆盖；新主题用新 `id`。

## 边界

- 不改任何官方文件，不重绘任何控件，不新增原生 widget。
- 需要交互逻辑或数据（而不是配色）时，用 `dsh-go-plugin` 写原生插件，不用主题包。
