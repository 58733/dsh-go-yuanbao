// 3D 空间的「素材扩展 / 社区推荐」清单。
//
// 全部是联网查证到的真实项目，状态一律 recommended（推荐下载），
// **没有任何一项标成已内置** —— 不伪造下载、不自动从 CDN 加载、
// 不进「插件」页。用户点「让 AI 去取」时，只把一条指令写进对话的
// hints 队列，由 AI 用会话自己的网页 / 文件工具去下载，再以同一 schema
// 并入本地素材库（走 uploadAsset），不落外部链接、不压缩转发。
//
// DSH 插件目录：38144 条记录 / 35712 个公开仓库（2026-11-18 更新）。
// 这里的条目按「和 3D 空间最接近」筛过，名称与命令照抄目录原文。

export const COMMUNITY = [
  {
    id: 'dsh-blender-plugin', name: 'dsh-blender-plugin', author: 'sixtysevenlf',
    kind: 'DSH 插件', stars: '2408', license: 'BSD-3-Clause',
    why: '白模与视频参考包、参考图量测、转台 MP4、导出 GLB/FBX/OBJ；和 3D 空间的白模/格子网/成片最贴',
    cmd: 'dsh plugin add github:sixtysevenlf/dsh-blender-plugin',
    status: 'recommended',
  },
  {
    id: 'dsh-model-gen', name: 'dsh-model-gen', author: 'OMEN111111',
    kind: 'DSH 插件', stars: '10', license: '开源',
    why: 'Tripo / Meshy / Hyper3D / Hunyuan3D 多后端 3D 生成，带 in-chat 预览与 3D workshop',
    cmd: 'dsh plugin --profile web add github:omen111111/dsh-model-gen',
    status: 'recommended',
  },
  {
    id: 'dsh-plugin-vrmpet3d', name: 'dsh-plugin-vrmpet3d', author: 'drliuhuan',
    kind: 'DSH 插件', stars: '—', license: '开源',
    why: 'VRM 1.0 人形骨骼 + spring-bone 弹簧骨骼物理，正好对应头发/布料随身体晃动',
    cmd: 'dsh plugin add github:drliuhuan/dsh-plugin-vrmpet3d',
    status: 'recommended',
  },
  {
    id: 'deep-blend', name: 'deep-blend', author: 'pearjelly',
    kind: 'DSH 插件', stars: '102', license: '开源',
    why: '可编辑 Blender 场景配方、模型导入、实时预览、PNG/MP4 交付',
    cmd: 'dsh plugin add github:pearjelly/deep-blend',
    status: 'recommended',
  },
  {
    id: 'dsh-3d-viewer', name: 'dsh-3d-viewer', author: 'ybniaobu',
    kind: 'DSH 插件', stars: '10', license: '开源',
    why: '侧栏预览 FBX/OBJ/glTF/GLB/DAE/STL，可作外部素材入库前的查看器',
    cmd: 'dsh plugin add github:ybniaobu/dsh-3d-viewer',
    status: 'recommended',
  },
  {
    id: 'dsh-plugin-3d-viewer', name: 'dsh-plugin-3d-viewer', author: 'guiyidu-ui',
    kind: 'DSH 插件', stars: '—', license: '开源',
    why: '消息里的 3D 代码块原地渲染 Three.js 视图，常驻右侧预览面板',
    cmd: 'dsh plugin add github:guiyidu-ui/dsh-plugin-3d-viewer',
    status: 'recommended',
  },
  {
    id: 'dsh-gen3d', name: 'dsh-gen3d', author: 'LuZhouheng',
    kind: 'DSH 插件', stars: '1', license: '开源',
    why: 'Meshy 等后端的 3D 生成，可作人形/道具素材来源',
    cmd: 'dsh plugin --profile web add github:luzhouheng/dsh-gen3d',
    status: 'recommended',
  },
  {
    id: 'dsh-3d', name: 'dsh-3d', author: 'OOOHS',
    kind: 'DSH 插件', stars: '1', license: '开源',
    why: 'Blender 驱动的 3D 建模与图像重建（基于 CheshireJCat/blender）',
    cmd: 'dsh plugin add github:OOOHS/dsh-3d',
    status: 'recommended',
  },
  {
    id: 'rigid-body-bones', name: 'Rigid Body Bones', author: '开源社区',
    kind: 'Blender 插件', stars: '—', license: 'CC BY-SA',
    why: '骨骼物理：动态毛发、翅膀/尾巴弹性、ragdoll、快速布料、烘焙导出',
    cmd: 'Blender 扩展市场搜索 Rigid Body Bones',
    status: 'recommended',
  },
  {
    id: 'simply-cloth', name: 'Simply Cloth Studio 2', author: 'VjaceslavT',
    kind: 'Blender 插件', stars: '—', license: '商业',
    why: '186 条社区评分，布料/缝线/褶皱贴图/撕裂工具；二次元裙摆参考',
    cmd: 'Blender 扩展市场搜索 Simply Cloth',
    status: 'recommended',
  },
  {
    id: 'hiphyengine', name: 'HiPhyEngine', author: 'HiPhyEngine LLC',
    kind: 'Blender 插件', stars: '—', license: '免费',
    why: '统一耦合求解器：刚体 / 头发 / 布料 / 软体 + 连续碰撞，无穿插',
    cmd: 'Blender 扩展市场搜索 HiPhyEngine',
    status: 'recommended',
  },
  {
    id: 'strandkit', name: 'StrandKit', author: 'Nino DefoQ',
    kind: '毛发资产库', stars: '—', license: '商业',
    why: '24 种程序化发型 + 15 种动物皮毛 + 1000+ 烘焙发片，自带毛发物理与风场',
    cmd: '资产平台搜索 StrandKit（约 33 GB）',
    status: 'recommended',
  },
  {
    id: 'cannon-es', name: 'cannon-es', author: 'community',
    kind: 'JS 物理库', stars: '—', license: 'MIT',
    why: '纯 JS 刚体 ~55KB，无 WASM；本机同源可直接落进运行树',
    cmd: 'npm install cannon-es',
    status: 'recommended',
  },
  {
    id: 'oxygen-verlet', name: 'VerletWorld / createCloth', author: '@tunakite03/oxygen',
    kind: 'JS 物理库', stars: '—', license: '开源',
    why: '固定 1/120s Verlet 绳索/布料、约束松弛迭代、球形碰撞；本空间解算器的方法参考',
    cmd: 'npm install @tunakite03/oxygen',
    status: 'recommended',
  },
  {
    id: 'threejs-cloth', name: 'three.js webgpu_compute_cloth', author: 'three.js',
    kind: '官方示例', stars: '—', license: 'MIT',
    why: '官方 Verlet 布料示例，带球体碰撞与风；本项目白模/布料解算的对照源',
    cmd: 'threejs.org/examples/#webgpu_compute_cloth',
    status: 'recommended',
  },
  {
    id: 'rapier', name: 'Rapier / RapierPhysics', author: 'dimforge',
    kind: 'JS 物理库', stars: '—', license: 'Apache-2.0',
    why: 'Rust/WASM 确定性刚体，three.js 官方 Addon；需 WASM 离线副本才能内置',
    cmd: 'npm install @dimforge/rapier3d-compat',
    status: 'recommended',
  },
];

export function communityList() {
  return { ok: true, total: COMMUNITY.length, installed: 0, recommended: COMMUNITY.length,
           items: COMMUNITY, note: '全部为推荐下载，未内置、未下载；不进插件页、不从 CDN 自动加载' };
}

export function communityRequest(id) {
  const item = COMMUNITY.find(x => x.id === id);
  if (!item) return { ok: false, error: 'unknown-item' };
  // 只生成一句交给 AI 的指令，不自己发网络请求、不伪造下载结果。
  return {
    ok: true, status: 'requested', item: item.name,
    instruction: `请调取下载「${item.name}」（${item.author}）并并入 3D 空间的本地素材库：${item.why}。参考命令：${item.cmd}。下载后按同一 schema 入库，不落外部链接、不压缩转发。`,
  };
}
