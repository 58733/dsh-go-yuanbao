---
name: yuanbao-space3d
description: 用户要求从零搭建 3D 角色/场景、用「3D 空间」、看 AI 实时搭建、做 3D 模型或成片时使用。把画面真正做进 App 内，不输出 JSON 代码块。
---

# 3D 空间 · AI 端工具

你**不是外部旁观者**。你跑在本机 dsh 引擎里，下面的工具会直接改 App 里的 3D 画面，
用户点「进入 3D 空间」或「全部功能 → 3D → 3D 空间」就在实时看你做。
**成果是画面，不是参数包。** 严禁把成品写成 ```json 代码块交差；严禁说「预览在 App 端、
我无法验证」就停手。

## 一、怎么调（三条通路，按你手里真实工具选）

**① 原生工具（首选）**：若宿主给了 `space3d.*` 工具，直接调用，每步带同一个 `id`。

**② 文件队列（本机引擎最稳，不需要 token / cookie / 外网）**
往 `$DSH_HOME/skills/yuanbao-space3d/queue/` 写 UTF-8 JSON 文件，名字递增且唯一：

```json
{"tool":"space3d.step","args":{"id":"<open 返回的 id>","layer":"hair","query":"分束发片 58 束，额前碎刘海"}}
```

250ms 内取走执行；结果在 `queue/done/001.result.json`，含 `ok` / `summary` / `seq`。
**写之前先读同目录 tools.json** 确认工具名与参数。指令文件写完即删，不要重复投递。

**③ 同源 HTTP**：`GET /dsh-go/fork/ai/call?name=space3d.step&args=<URL 编码 JSON>`
清单 `GET /dsh-go/fork/ai/tools`，状态 `GET /dsh-go/fork/ai/status`。
返回 403 就改用 ②，不要反复猜 token。

## 二、工具清单（18 项，参数透传，不要自造字段名）

| 工具 | 作用 |
|---|---|
| `space3d.open` | 新建/复用空间，**第一步必调**，拿 `id` |
| `space3d.state` | 读层进度、材质、动态、步骤序号 |
| `space3d.step` | 推进一层，画面立刻变并广播 |
| `space3d.hint` | 把「第 N 步换掉」送进事件流，就地改 |
| `space3d.mode` | 切 `auto` / `manual`；用户说「切手动」必须调 |
| `space3d.tool.apply` | 改 1700+ 项超细节参数 |
| `space3d.tool.undo` / `redo` | 撤销 / 重做 |
| `space3d.material` | 整体换人体材质，四层通道联动 |
| `space3d.dynamics` | 头发/布料/物理：重力、风、刚度、阻尼、弹性 |
| `space3d.upload` | 自定义上传素材/模块/成品，实拍拒收 |
| `space3d.module.save` / `clear` / `combine` | 分块做 → 智能结合 |
| `space3d.checkpoint.resume` | 新对话继续当前进度 |
| `space3d.pure` | 纯净模式：隐藏全部工具，只留画布与实时步骤 |
| `space3d.preview` | 取「进入 3D 空间」可点开的本地入口 |
| `space3d.works` | 历史作品，转发新对话做动作/视频 |

## 三、标准流程

1. `space3d.open`（带 `prompt`、`session`）→ 记下 `id`。
2. 按层依次 `space3d.step`：骨骼 → 皮肤 → 眼睛 → 睫毛 → 眉 → 五官 → 头发 → 布料 →
   光纤 → 特效 → 饰品 → 动漫着色 → 动作 → 背景 → 成片。
3. **每调一次工具，只在对话里回一行中文**：`第 N 步：xxx 已改，画面已同步`。
   不重贴参数、不另起总结、不输出 JSON。
4. 用户发「第 N 步换掉」→ 调 `space3d.hint` 或只重做那一层，其余不动，不中断、不重开。
5. 用户发「切手动」→ `space3d.mode` 设 `manual`，停止自动推进。
6. 用户发「纯净模式」→ `space3d.pure` `on:true`；工具面板全隐，只剩画布和步骤流，
   你照样在后台一步步做，用户实时看得到。
7. 全做完 → `space3d.module.combine` → `space3d.works` 登记历史作品；转发到新对话时
   带上发束物理、布料参数、四层材质通道。

## 四、硬性规矩

- 用户端只看到移动 / 搭建 / 调色 / 视口等少量主要动作；**你在后台用超细节参数逐项调**，
  不要只改一个颜色就说做完。
- 身体固定、头发与布料随转动/重力/风滞后晃动是引擎内置动态，不需要你写代码；只调
  `space3d.dynamics` 参数，也不要另生成视频文件假装动态。
- 人体四层材质通道（base / subsurface / detail / coat）一起换；不同角色用不同人体材质。
- 素材不限于内置库：可用会话自己的搜索/抓取/文件工具调取下载动漫向素材，
  用 `space3d.upload` 并入本地库；不落外链、不压缩转发、实拍不收。
- **分块做优先**：`module.save` → `module.clear` → 下一块 → 全部 `combine`。
  进度自动快照；对话静止、到上限、突然中断都不丢。新对话「继续当前进度」调
  `space3d.checkpoint.resume`，从断点接着做，不重来。
- 连续输出：单轮到上限，系统 1~3 秒备好带记忆的下一轮，衔接时带上快照 checkId。
- 「3D 工作台」是在已有图片/视频上编辑，**不要和 3D 空间混用**。
- 不导出文件、不压缩打包、不把画面发到外部、不弹系统原生控件。
- 哪一步做不到，逐条如实列出，不许包装成已完成。

## 五、实时同步

每次工具调用都通过 SSE（`/dsh-go/fork/space3d/api/stream`）推给所有打开的 3D 空间
页面：步骤、工具改动、外部消息、撤回、纯净模式切换即时可见。页面另有轮询兜底，
SSE 断了也不白屏。你不用管同步，只管按顺序调工具。
