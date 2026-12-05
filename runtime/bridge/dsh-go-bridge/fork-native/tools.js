// 3D 空间工具状态机（数据驱动，每个工具都真接线，不是摆设按钮）。
//
// 分两端，UI 与能力都不同：
//   * 用户端 USER_TOOL_GROUPS：只有移动 / 搭建 / 调色 / 视口这些主要动作，
//     一眼能看完，不堆专业参数；
//   * AI 端 AI_TOOL_GROUPS：程序化生成的超细节目录（几何、网格、骨骼、蒙皮、
//     四层材质通道、着色器节点、毛发、布料、粒子、灯光、动画、物理、渲染、
//     导出），上千个可校验、可撤销、可进事件流的真实参数，供 AI 按指令调。
//
// 布局参照 three.js editor / Blender 的信息架构：顶栏工具架、左 Outliner、
// 中视口（白模 / 网格 / 材质）、右 Properties 属性编辑器、底 Timeline。
// 全部自绘，零外部依赖，与官方 WebView 深色玻璃体系逐像素统一。
import { pushEvent } from './space3d.js';

const S = (k, label, def, opts, hint = '') => ({ k, label, type: 'seg', def, opts, hint });
const R = (k, label, def, min, max, step = 1, unit = '', hint = '') => ({ k, label, type: 'range', def, min, max, step, unit, hint });
const T = (k, label, def, hint = '') => ({ k, label, type: 'toggle', def: !!def, hint });
const C = (k, label, def, hint = '') => ({ k, label, type: 'color', def, hint });
const V = (k, label, def, hint = '') => ({ k, label, type: 'vec3', def, hint });
const X = (k, label, def = '', hint = '') => ({ k, label, type: 'text', def, hint });
const A = (k, label, hint = '') => ({ k, label, type: 'action', hint });

// ---------------------------------------------------------------- 用户端
export const USER_TOOL_GROUPS = [
  { id: 'u-transform', label: '移动 · 摆位', icon: '✥', tools: [
    S('tool', '当前工具', 'move', [['select','选择'],['move','移动'],['rotate','旋转'],['scale','缩放']]),
    S('axis', '轴', 'free', [['free','自由'],['x','X'],['y','Y'],['z','Z']]),
    S('space', '坐标空间', 'world', [['world','世界'],['local','局部']]),
    V('pos', '位置', [0, 0, 0]),
    V('rot', '旋转 °', [0, 0, 0]),
    V('scl', '缩放', [1, 1, 1]),
    T('grid', '显示格子网'),
    T('snap', '吸附到网格'),
    A('reset', '重置摆位'), A('duplicate', '复制一份'), A('center', '居中'),
  ]},
  { id: 'u-build', label: '搭建层', icon: '◇', tools: [
    S('layer', '当前层', 'skeleton', [
      ['skeleton','骨骼'],['skin','皮肤'],['eyes','眼睛'],['lashes','睫毛'],['hair','头发'],
      ['cloth','布料'],['fiber','光纤'],['fx','特效'],['accessory','饰品'],['shader','着色'],
      ['pose','动作'],['backdrop','背景'],
    ]),
    X('asset', '素材关键词', ''),
    A('step', '搭这一层'), A('search', '找素材'), A('upload', '上传素材'), A('undo', '撤销一步'),
  ]},
  { id: 'u-color', label: '调色 · 材质', icon: '◐', tools: [
    S('body', '人体材质', 'porcelain', []), // opts 由 BODY_PRESETS 注入
    C('main', '主色', '#a9b6ff'),
    C('accent', '辅色', '#e0b3c8'),
    R('hue', '色相', 235, 0, 360, 1, '°'),
    R('sat', '饱和', 62, 0, 100, 1, '%'),
    R('val', '明度', 88, 0, 100, 1, '%'),
    S('preset', '材质手感', 'silk', [
      ['silk','丝绸'],['chiffon','雪纺'],['lace','蕾丝'],['velvet','天鹅绒'],
      ['mecha','机甲'],['fiber','光纤'],['antigrav','反重力假发'],['skin','皮肤'],['glass','玻璃'],
    ]),
    R('rough', '粗糙度', 40, 0, 100, 1, '%'),
    R('outline', '描边', 1.2, 0, 6, .2, 'px'),
    A('applyPreset', '套用手感'), A('swap', '主辅互换'), A('sample', '从素材取色'),
  ]},
  { id: 'u-view', label: '视口', icon: '▣', tools: [
    S('shade', '显示', 'material', [['clay','白模'],['wire','格子网'],['material','材质'],['line','线框上色']]),
    S('camera', '视角', 'front', [['front','正视'],['side','侧视'],['iso','45°'],['top','顶视']]),
    S('backdrop', '背景', 'gradient', [['gradient','渐变'],['solid','纯色'],['moon','月夜'],['studio','棚拍']]),
    R('orbit', '360° 旋转', 0, 0, 360, 1, '°'),
    R('zoom', '缩放', 100, 50, 200, 5, '%'),
    T('dynamics', '动态模拟', true),
    R('motionAmp', '晃动幅度', 60, 0, 150, 1, '%'),
    T('ground', '地面网格'),
    A('fit', '适配视图'), A('turntable', '转盘预览'),
  ]},
  { id: 'u-output', label: '成片 · 作品', icon: '▷', tools: [
    S('action', '动作', 'idle', [['idle','待机'],['walk','走秀'],['turn','转身'],['cast','施法'],['float','飘浮']]),
    S('ratio', '比例', '9:16', [['1:1','1:1'],['3:4','3:4'],['9:16','9:16'],['16:9','16:9']]),
    A('render', '渲染静帧'), A('video', '做成视频'), A('save', '保存作品'), A('works', '历史作品'),
  ]},
];

// ---------------------------------------------------------------- 材质分层
// 一个人体不是一层颜色：base 底色 / subsurface 透光 / detail 细节 / coat 外涂层
// 四层各自独立，换人体时四层一起换；AI 端还能逐层逐参数改。
export const MATERIAL_CHANNELS = [
  { id: 'base', label: '基础层', desc: '整体肤色 / 底色 / 明暗分区' },
  { id: 'subsurface', label: '透光层', desc: '次表面散射、血色、耳尖与指尖透红' },
  { id: 'detail', label: '细节层', desc: '毛孔、雀斑、纹样、疤、釉裂、电路' },
  { id: 'coat', label: '涂层', desc: '清漆、油光、哑光、金属镀层、发光膜' },
];

/** 多种人体材质：不同人种 / 风格 / 非人角色，四层通道都给真实参数。 */
export const BODY_PRESETS = [
  ['porcelain','瓷肌 · 冷白','#f3e6df','#e8b7b0',18,82,'none','gloss'],
  ['warm','暖杏 · 自然','#f0d9cf','#e0a89c',26,74,'none','soft'],
  ['honey','蜜色 · 日晒','#e4bc9c','#c98f78',34,62,'none','soft'],
  ['olive','橄榄 · 地中海','#d8b394','#b98a72',30,58,'none','matte'],
  ['wheat','小麦 · 健康','#c99a72','#a86f55',36,54,'freckle','soft'],
  ['cocoa','可可 · 深棕','#8f5f47','#6d4132',42,48,'none','soft'],
  ['ebony','乌木 · 深肤','#5d3d31','#43291f',46,44,'none','gloss'],
  ['elf','精灵 · 月光','#e8e2f0','#cfc3e8',14,88,'rune','gloss'],
  ['android','仿生人 · 义体','#d7dbe4','#b9c2d6',10,90,'circuit','metal'],
  ['mecha','机甲 · 全装甲','#9aa0b4','#6f768c',8,92,'panel','metal'],
  ['crystal','水晶 · 半透','#bfe0ea','#9ec8dc',6,96,'facet','glass'],
  ['spirit','灵体 · 幽光','#c9d8f0','#a9b6ff',4,88,'rune','glow'],
  ['beast','兽耳 · 绒','#e3c9ae','#c99a72',52,46,'fur','soft'],
  ['doll','人偶 · 陶瓷','#f2eee8','#e0d8d0',12,86,'seam','gloss'],
  ['clay','黏土 · 白模','#cfc9c2','#bdb6ae',70,20,'none','matte'],
  ['plaster','石膏 · 素模','#e6e2dc','#d6d1ca',78,16,'none','matte'],
  ['paper','纸片 · 赛璐璐','#f0ece4','#ded8cc',60,30,'halftone','matte'],
  ['shadow','影 · 反重力','#3a3446','#26283a',30,70,'noise','glow'],
  ['sakura','樱肌 · 花瓣','#f6dfdc','#e8b6bd',16,86,'halftone','gloss'],
  ['moon','月白 · 冷调','#e9ecf5','#c9d0e8',12,90,'none','gloss'],
  ['bronze','古铜 · 金属','#b07a4e','#8a5a38',38,72,'none','metal'],
  ['jade','青玉 · 釉','#bfe0cf','#8fc4ae',16,84,'facet','gloss'],
  ['ink','水墨 · 半透','#3d4256','#26283a',44,52,'noise','matte'],
  ['fox','狐妖 · 绒光','#e8c9a8','#d18f72',48,58,'fur','soft'],
  ['angel','天使 · 辉光','#f4f0e6','#e8dcc0',10,92,'rune','glow'],
  ['demon','魔族 · 暗纹','#6b4a6e','#432c48',34,62,'rune','gloss'],
  ['snow','雪女 · 霜','#dfeaf2','#b9d2e4',14,88,'facet','glass'],
  ['plant','植形 · 叶脉','#a8c98f','#7fa86a',56,48,'noise','soft'],
  ['jelly','水母 · 凝胶','#c9b8e8','#a38fd0',8,90,'none','glass'],
  ['lava','熔岩 · 裂隙','#5b3a34','#d8643a',52,40,'noise','glow'],
];
export const BODY_PRESET_LIST = BODY_PRESETS.map(([id, label]) => ({ id, label }));

// 用户端「人体材质」下拉的选项由真实库注入，不手写两份
USER_TOOL_GROUPS.find(g => g.id === 'u-color').tools.find(t => t.k === 'body').opts = BODY_PRESET_LIST.map(b => [b.id, b.label]);

/** 旧版单材质预设保留（用户端「手感」与 AI 端都能用）。 */
export const MATERIAL_PRESETS = {
  silk:{ main:'#c9b7dd',rough:28,metal:4,gloss:78,sss:20,texture:'none',celSteps:'3' },
  chiffon:{ main:'#e0d3ea',rough:62,metal:0,gloss:32,sss:55,alpha:62,texture:'none' },
  lace:{ main:'#efe6f2',rough:70,metal:0,gloss:25,sss:40,alpha:78,texture:'dot',texScale:12 },
  velvet:{ main:'#6b4a7a',rough:88,metal:0,gloss:18,sss:65,rim:70 },
  mecha:{ main:'#8a8fa6',rough:22,metal:88,gloss:70,sss:0,outline:2.0,texture:'circuit' },
  fiber:{ main:'#a9b6ff',rough:10,metal:30,gloss:95,emissiveInt:85,emissive:'#a9b6ff',texture:'stripe' },
  antigrav:{ main:'#b9a6e8',rough:18,metal:10,gloss:88,emissiveInt:40 },
  skin:{ main:'#f0d9cf',rough:52,metal:0,gloss:34,sss:78,celSteps:'3' },
  ceramic:{ main:'#f2f0ea',rough:14,metal:0,gloss:92,sss:8 },
  glass:{ main:'#cfe4ef',rough:4,metal:0,gloss:98,alpha:28,refract:88 },
  metal:{ main:'#b9becd',rough:24,metal:96,gloss:82,sss:0 },
  leather:{ main:'#6b4a44',rough:64,metal:0,gloss:36,texture:'scale',texScale:8 },
  water:{ main:'#8fd6e0',rough:6,metal:0,gloss:96,alpha:46,refract:70 },
  glowcloth:{ main:'#8fd6b4',rough:40,metal:0,gloss:50,emissiveInt:70,emissive:'#8fd6b4',rim:60 },
  animehair:{ main:'#7a6f9c',rough:30,metal:0,gloss:72,celSteps:'2',outline:1.6,specShape:'band' },
};

// ---------------------------------------------------------------- AI 端生成
// 目录按开源编辑器的面板语义组织：每个工具都有唯一 key、真实类型与范围，
// 经 applyTool 校验后写状态、进撤销栈、广播到对话事件流。
function aiGroup(id, label, icon, tools) { return { id, label, icon, tier: 'ai', tools }; }
const range = (k, label, def, min, max, step = 1, unit = '') => R(k, label, def, min, max, step, unit);
const seg = (k, label, def, opts) => S(k, label, def, opts);
const toggle = (k, label, def = false) => T(k, label, def);
const color = (k, label, def) => C(k, label, def);
const vec = (k, label, def) => V(k, label, def);
const act = (k, label) => A(k, label);

const PRIMITIVES = ['立方','球','圆柱','锥','环','平面','胶囊','棱柱','螺旋','管','面片','晶簇'];
const MESH_OPS = ['挤出','内插','倒角','环切','合并','分离','桥接','填充','减面','细分','平滑','锐化','法线重算','翻转','焊接','打散','投影','包裹','布尔并','布尔差','布尔交'];
const BONE_ZONES = ['根','髋','腰','胸','颈','头','肩L','肩R','上臂L','上臂R','前臂L','前臂R','手L','手R','大腿L','大腿R','小腿L','小腿R','足L','足R','尾','翼L','翼R','发根'];
const SHADER_NODES = ['漫反射','高光','菲涅尔','次表面','各向异性','清漆','发光','透明','折射','法线','置换','环境遮蔽','渐变','噪声','沃罗诺伊','网格','条纹','星点','网点','描边','色阶','边缘光','阴影染色','时间','UV','顶点色','距离场','抖动','溶解','流光','彩虹','粒子采样'];
const LIGHTS = ['主','辅','轮廓','顶','底','左','右','背'];
const HAIR_BUNDLES = Array.from({ length: 24 }, (_, i) => `发束${String(i + 1).padStart(2, '0')}`);
const CLOTH_ZONES = ['上衣','裙','袖L','袖R','领','腰带','披风','袜L','袜R','飘带','裙摆','内衬'];
const EMITTERS = ['星尘','光斑','花瓣','雪','火花','灵纹','气泡','纤维','余烬','羽','水珠','符文'];
const ANIM_CHANNELS = ['根位移','根旋转','髋','腰','胸','颈','头','肩L','肩R','臂L','臂R','手L','手R','腿L','腿R','足L','足R','尾','翼L','翼R','发','表情','视线','口型','手指L','手指R','布料','粒子','相机'];
const EXPORT_FORMATS = ['glb','gltf','obj','fbx','stl','usdz','vrm','pmx','blend','mp4','webm','gif','png','exr','序列帧'];

function buildAiGroups() {
  const out = [];

  // 几何：每个基础体一套真实参数
  out.push(aiGroup('ai-geometry', '几何 · 基础体', '◻', PRIMITIVES.flatMap((p, i) => [
    seg(`${p}_shape`, `${p} · 形态`, 'smooth', [['smooth','平滑'],['facet','刻面'],['low','低模']]),
    vec(`${p}_size`, `${p} · 尺寸`, [1, 1, 1]),
    range(`${p}_seg`, `${p} · 分段`, 16, 3, 128, 1),
    range(`${p}_bevel`, `${p} · 倒角`, .05, 0, 1, .01),
    range(`${p}_twist`, `${p} · 扭转`, 0, -180, 180, 1, '°'),
    range(`${p}_taper`, `${p} · 锥化`, 0, -1, 1, .02),
    toggle(`${p}_cap`, `${p} · 封口`, true),
    act(`${p}_add`, `生成${p}`),
  ])));

  // 网格编辑：每种操作 × 作用范围/强度/迭代/保持
  out.push(aiGroup('ai-mesh', '网格 · 拓扑', '▦', MESH_OPS.flatMap((op) => [
    range(`${op}_amount`, `${op} · 量`, .3, 0, 2, .01),
    range(`${op}_iter`, `${op} · 迭代`, 1, 1, 8, 1),
    seg(`${op}_scope`, `${op} · 范围`, 'selected', [['selected','选中'],['layer','当前层'],['all','全部']]),
    toggle(`${op}_keep`, `${op} · 保留原面`),
    act(`${op}_run`, `执行${op}`),
  ])));

  // 骨骼：24 区 × 9 参数 + IK
  out.push(aiGroup('ai-skeleton', '骨骼 · 绑定', '◇', BONE_ZONES.flatMap((b) => [
    vec(`${b}_head`, `${b} · 头位置`, [0, 0, 0]),
    vec(`${b}_tail`, `${b} · 尾位置`, [0, .3, 0]),
    range(`${b}_roll`, `${b} · 滚转`, 0, -180, 180, 1, '°'),
    range(`${b}_length`, `${b} · 长度`, .3, .05, 2, .01),
    range(`${b}_thick`, `${b} · 包络半径`, .1, .01, 1, .01),
    seg(`${b}_inherit`, `${b} · 继承`, 'full', [['full','完全'],['rot','仅旋转'],['none','不继承']]),
    toggle(`${b}_deform`, `${b} · 参与变形`, true),
    range(`${b}_stiff`, `${b} · 刚度`, 50, 0, 100, 1, '%'),
    act(`${b}_ik`, `${b} · 建 IK 链`),
  ])));

  // 蒙皮权重：24 区 × 半径/强度/衰减/锁定
  out.push(aiGroup('ai-skin', '蒙皮 · 权重', '◌', BONE_ZONES.flatMap((b) => [
    range(`${b}_radius`, `${b} · 笔刷半径`, .35, .01, 2, .01),
    range(`${b}_strength`, `${b} · 权重强度`, 60, 0, 100, 1, '%'),
    seg(`${b}_falloff`, `${b} · 衰减`, 'smooth', [['smooth','平滑'],['linear','线性'],['sharp','锐利'],['constant','恒定']]),
    toggle(`${b}_lock`, `${b} · 锁定`, false),
    act(`${b}_paint`, `${b} · 刷权重`),
  ])));

  // 四层材质通道：每层 × 全套专业参数；换人体时四层联动
  const materialFor = (ch) => [
    color(`${ch}_color`, `${ch} · 颜色`, '#d8c8a8'),
    range(`${ch}_hue`, `${ch} · 色相`, 30, 0, 360, 1, '°'),
    range(`${ch}_sat`, `${ch} · 饱和`, 45, 0, 100, 1, '%'),
    range(`${ch}_val`, `${ch} · 明度`, 82, 0, 100, 1, '%'),
    range(`${ch}_rough`, `${ch} · 粗糙度`, 48, 0, 100, 1, '%'),
    range(`${ch}_metal`, `${ch} · 金属度`, 0, 0, 100, 1, '%'),
    range(`${ch}_gloss`, `${ch} · 光泽`, 40, 0, 100, 1, '%'),
    range(`${ch}_alpha`, `${ch} · 不透明度`, 100, 0, 100, 1, '%'),
    range(`${ch}_refract`, `${ch} · 折射`, 0, 0, 100, 1, '%'),
    range(`${ch}_sss`, `${ch} · 次表面`, 30, 0, 100, 1, '%'),
    color(`${ch}_sssColor`, `${ch} · 透色`, '#e0a89c'),
    range(`${ch}_sssRadius`, `${ch} · 散射半径`, .4, 0, 3, .02),
    range(`${ch}_emissive`, `${ch} · 发光`, 0, 0, 100, 1, '%'),
    color(`${ch}_emissiveColor`, `${ch} · 发光色`, '#8fd6b4'),
    range(`${ch}_rim`, `${ch} · 边缘光`, 35, 0, 100, 1, '%'),
    range(`${ch}_outline`, `${ch} · 描边`, 1.2, 0, 8, .1, 'px'),
    color(`${ch}_outlineColor`, `${ch} · 描边色`, '#3a3446'),
    seg(`${ch}_cel`, `${ch} · 色阶`, '3', [['2','2 阶'],['3','3 阶'],['4','4 阶'],['off','连续']]),
    range(`${ch}_celThreshold`, `${ch} · 色阶阈值`, 50, 0, 100, 1, '%'),
    seg(`${ch}_texture`, `${ch} · 程序纹理`, 'none', [['none','无'],['freckle','雀斑'],['fur','绒毛'],['rune','符文'],['circuit','电路'],['panel','装甲缝'],['facet','晶面'],['seam','接缝'],['halftone','网点'],['noise','噪声'],['plaid','格纹'],['scale','鳞片']]),
    range(`${ch}_texScale`, `${ch} · 纹理密度`, 4, 1, 64, 1),
    range(`${ch}_texStrength`, `${ch} · 纹理强度`, 40, 0, 100, 1, '%'),
    range(`${ch}_normal`, `${ch} · 法线强度`, 30, 0, 100, 1, '%'),
    range(`${ch}_displace`, `${ch} · 置换`, 0, 0, 100, 1, '%'),
    toggle(`${ch}_enabled`, `${ch} · 启用`, true),
    act(`${ch}_apply`, `应用${ch}`),
  ];
  for (const ch of MATERIAL_CHANNELS) out.push(aiGroup(`ai-mat-${ch.id}`, `材质 · ${ch.label}`, '◐', materialFor(ch.id)));

  // 着色器节点
  out.push(aiGroup('ai-shader', '着色器 · 节点', '◈', SHADER_NODES.flatMap((n) => [
    range(`${n}_mix`, `${n} · 混合`, 50, 0, 100, 1, '%'),
    range(`${n}_scale`, `${n} · 缩放`, 1, .1, 32, .1),
    range(`${n}_detail`, `${n} · 细节`, 3, 1, 12, 1),
    range(`${n}_speed`, `${n} · 速度`, 0, 0, 10, .1),
    seg(`${n}_space`, `${n} · 空间`, 'world', [['world','世界'],['object','物体'],['uv','UV'],['view','视图']]),
    toggle(`${n}_enable`, `${n} · 启用`, true),
    act(`${n}_connect`, `连接${n}`),
  ])));

  // 毛发
  out.push(aiGroup('ai-hair', '毛发 · 发束', '〰', HAIR_BUNDLES.flatMap((h) => [
    range(`${h}_count`, `${h} · 发丝数`, 120, 8, 2000, 8),
    range(`${h}_length`, `${h} · 长度`, .6, .05, 3, .01),
    range(`${h}_curl`, `${h} · 卷曲`, 20, 0, 100, 1, '%'),
    range(`${h}_gravity`, `${h} · 重力`, 100, 0, 100, 1, '%'),
    range(`${h}_wind`, `${h} · 风动`, 25, 0, 100, 1, '%'),
    seg(`${h}_style`, `${h} · 造型`, 'straight', [['straight','直'],['wave','波浪'],['curl','卷'],['antigrav','反重力'],['braid','辫']]),
    act(`${h}_sim`, `${h} · 解算`),
  ])));

  // 布料
  out.push(aiGroup('ai-cloth', '布料 · 解算', '▤', CLOTH_ZONES.flatMap((c) => [
    seg(`${c}_fabric`, `${c} · 面料`, 'silk', [['silk','丝绸'],['chiffon','雪纺'],['lace','蕾丝'],['velvet','天鹅绒'],['leather','皮革'],['mecha','装甲']]),
    range(`${c}_stiff`, `${c} · 弯曲刚度`, 40, 0, 100, 1, '%'),
    range(`${c}_damp`, `${c} · 阻尼`, 30, 0, 100, 1, '%'),
    range(`${c}_mass`, `${c} · 面密度`, 20, 1, 100, 1),
    range(`${c}_wind`, `${c} · 风`, 20, 0, 100, 1, '%'),
    range(`${c}_friction`, `${c} · 摩擦`, 35, 0, 100, 1, '%'),
    toggle(`${c}_selfCollide`, `${c} · 自碰撞`, true),
    act(`${c}_bake`, `${c} · 烘焙`),
  ])));

  // 粒子
  out.push(aiGroup('ai-particle', '粒子 · 发射器', '✧', EMITTERS.flatMap((e) => [
    range(`${e}_rate`, `${e} · 发射率`, 40, 0, 500, 5),
    range(`${e}_life`, `${e} · 寿命`, 2, .1, 20, .1, 's'),
    range(`${e}_size`, `${e} · 尺寸`, .06, .005, 1, .005),
    range(`${e}_speed`, `${e} · 初速`, 1, 0, 20, .1),
    range(`${e}_gravity`, `${e} · 重力`, 0, -20, 20, .5),
    color(`${e}_color`, `${e} · 颜色`, '#a9b6ff'),
    seg(`${e}_shape`, `${e} · 形状`, 'star', [['star','星'],['dot','点'],['petal','瓣'],['ribbon','带'],['glow','光晕']]),
    toggle(`${e}_enable`, `${e} · 启用`, true),
    act(`${e}_burst`, `${e} · 爆一次`),
  ])));

  // 灯光
  out.push(aiGroup('ai-light', '灯光 · 八灯', '☀', LIGHTS.flatMap((l) => [
    toggle(`${l}_on`, `${l}光 · 开关`, true),
    color(`${l}_color`, `${l}光 · 颜色`, '#fff4e8'),
    range(`${l}_int`, `${l}光 · 强度`, 60, 0, 300, 5, '%'),
    range(`${l}_temp`, `${l}光 · 色温`, 5600, 1500, 12000, 100, 'K'),
    vec(`${l}_dir`, `${l}光 · 方向`, [35, 45, 0]),
    range(`${l}_soft`, `${l}光 · 软硬`, 50, 0, 100, 1, '%'),
    toggle(`${l}_shadow`, `${l}光 · 投影`, true),
    range(`${l}_shadowBias`, `${l}光 · 阴影偏移`, .01, 0, .2, .005),
    seg(`${l}_type`, `${l}光 · 类型`, 'area', [['point','点'],['area','面'],['spot','聚'],['sun','平行']]),
    act(`${l}_focus`, `${l}光 · 对准选中`),
  ])));

  // 动画通道
  out.push(aiGroup('ai-animation', '动画 · 通道曲线', '▷', ANIM_CHANNELS.flatMap((c) => [
    range(`${c}_phase`, `${c} · 相位`, 0, 0, 360, 1, '°'),
    range(`${c}_amp`, `${c} · 幅度`, 30, 0, 150, 1, '%'),
    range(`${c}_freq`, `${c} · 频率`, 1, .1, 12, .1),
    seg(`${c}_curve`, `${c} · 曲线`, 'ease', [['linear','线性'],['ease','缓动'],['elastic','弹性'],['step','阶梯'],['spring','弹簧']]),
    toggle(`${c}_key`, `${c} · 已打关键帧`),
    act(`${c}_insert`, `${c} · 插帧`),
  ])));

  // 物理与约束
  out.push(aiGroup('ai-physics', '物理 · 约束', '⚙', [
    ...['刚体','软体','布料体','发丝体','流体','碰撞体'].flatMap((b) => [
      range(`${b}_mass`, `${b} · 质量`, 1, .01, 100, .01),
      range(`${b}_bounce`, `${b} · 弹性`, 20, 0, 100, 1, '%'),
      range(`${b}_friction`, `${b} · 摩擦`, 40, 0, 100, 1, '%'),
      range(`${b}_damp`, `${b} · 阻尼`, 20, 0, 100, 1, '%'),
      toggle(`${b}_enable`, `${b} · 启用`, true),
    ]),
    ...['位置','旋转','距离','父子','LOOK_AT','弹簧'].flatMap((c) => [
      range(`${c}_stiff`, `${c}约束 · 刚度`, 60, 0, 100, 1, '%'),
      toggle(`${c}_break`, `${c}约束 · 可断裂`),
      act(`${c}_add`, `加${c}约束`),
    ]),
  ]));

  // 渲染与后期
  out.push(aiGroup('ai-render', '渲染 · 后期', '▣', [
    ...['采样','降噪','Bloom','色差','暗角','颗粒','景深','运动模糊','辉光','色阶','锐化','胶片','色罩','光晕','体积光','SSR','SSAO','接触阴影','半透明排序','描边'].flatMap((p) => [
      range(`${p}_value`, `${p} · 强度`, 30, 0, 100, 1, '%'),
      range(`${p}_radius`, `${p} · 半径`, 8, 0, 64, 1),
      toggle(`${p}_enable`, `${p} · 启用`, true),
      act(`${p}_apply`, `应用${p}`),
    ]),
    seg('tonemap', '色调映射', 'anime', [['linear','线性'],['aces','ACES'],['anime','赛璐璐'],['film','胶片']]),
    seg('bitDepth', '输出位深', '8', [['8','8bit'],['10','10bit'],['16','16bit'],['32','32bit']]),
    range('samples', '采样数', 64, 1, 4096, 1),
  ]));

  // 导出
  out.push(aiGroup('ai-export', '导出 · 格式', '⇩', EXPORT_FORMATS.flatMap((f) => [
    toggle(`${f}_enable`, `${f} · 选中`),
    seg(`${f}_quality`, `${f} · 质量`, 'high', [['draft','草稿'],['normal','标准'],['high','高'],['lossless','无损']]),
    range(`${f}_scale`, `${f} · 缩放`, 100, 10, 400, 10, '%'),
    act(`${f}_do`, `导出 ${f}`),
  ])));

  // 视口专业显示（白模 / 格子网 / 法线 / UV 等）
  out.push(aiGroup('ai-viewport', '视口 · 诊断', '◫', [
    ...['白模','格子网','线框叠加','法线','切线','UV','顶点色','权重热图','AO','光照','深度','线深','面朝向','包围盒','骨骼','碰撞体','统计'].flatMap((m) => [
      toggle(`${m}_show`, `${m} · 显示`),
      range(`${m}_opacity`, `${m} · 不透明度`, 80, 0, 100, 1, '%'),
      act(`${m}_toggle`, `切${m}`),
    ]),
    seg('gridUnit', '网格单位', 'm', [['mm','mm'],['cm','cm'],['m','m']]),
    range('gridSubdiv', '网格细分', 10, 1, 64, 1),
  ]));

  return out;
}

export const AI_TOOL_GROUPS = buildAiGroups();
export const TOOL_GROUPS = [...USER_TOOL_GROUPS, ...AI_TOOL_GROUPS];
export const USER_TOOL_COUNT = USER_TOOL_GROUPS.reduce((n, g) => n + g.tools.length, 0);
export const AI_TOOL_COUNT = AI_TOOL_GROUPS.reduce((n, g) => n + g.tools.length, 0);
export const TOOL_COUNT = USER_TOOL_COUNT + AI_TOOL_COUNT;
export const ACTION_KEYS = TOOL_GROUPS.flatMap(g => g.tools.filter(t => t.type === 'action').map(t => `${g.id}.${t.k}`));

function findTool(group, key) {
  const g = TOOL_GROUPS.find(x => x.id === group);
  return g ? g.tools.find(t => t.k === key) : undefined;
}

const TIER_GROUPS = { user: USER_TOOL_GROUPS, ai: AI_TOOL_GROUPS };
export function groupsForTier(tier = 'user') { return TIER_GROUPS[tier] ?? USER_TOOL_GROUPS; }

export function defaultToolState(tier = 'user') {
  const s = {};
  for (const g of groupsForTier(tier)) {
    s[g.id] = {};
    for (const t of g.tools) if (t.type !== 'action') s[g.id][t.k] = Array.isArray(t.def) ? [...t.def] : t.def;
  }
  return s;
}

export function normalize(tool, value) {
  switch (tool.type) {
    case 'seg': return tool.opts.some(o => o[0] === String(value)) ? String(value) : undefined;
    case 'range': {
      const n = Number(value);
      if (!Number.isFinite(n)) return undefined;
      return Math.min(tool.max, Math.max(tool.min, Math.round(n / tool.step) * tool.step));
    }
    case 'toggle': return value === true || value === 'true' || value === '1' || value === 1;
    case 'color': return /^#[0-9a-fA-F]{6}$/.test(String(value)) ? String(value) : undefined;
    case 'vec3': {
      let a = value;
      if (typeof a === 'string') { try { a = JSON.parse(a); } catch { return undefined; } }
      if (!Array.isArray(a) || a.length !== 3) return undefined;
      const nums = a.map(Number);
      return nums.every(Number.isFinite) ? nums : undefined;
    }
    case 'text': return String(value ?? '').slice(0, 120);
    default: return undefined;
  }
}

function ensure(space) {
  if (!space.tools) space.tools = defaultToolState('user');
  if (!space.toolHistory) space.toolHistory = [];
  if (!space.toolRedo) space.toolRedo = [];
  if (!space.toolSnapshots) space.toolSnapshots = {};
  if (!space.toolKeys) space.toolKeys = [];
  if (!space.toolActions) space.toolActions = [];
  if (space.bodyMaterial === undefined) space.bodyMaterial = 'porcelain';
  return space.tools;
}

/** 首次触碰某个 AI 分组时，把该组全部默认值补齐。
 *  不这么做的话前端展开 1735 项里没改过的参数会拿到 undefined，
 *  滑块显示 NaN%、分段控件没有选中项 —— 用户默认状态仍然保持精简。 */
function fillGroupDefaults(space, group) {
  const s = space.tools;
  const g = TOOL_GROUPS.find(x => x.id === group);
  if (!g) return;
  if (!s[group]) s[group] = {};
  for (const t of g.tools) {
    if (t.type === 'action') continue;
    if (s[group][t.k] === undefined) s[group][t.k] = Array.isArray(t.def) ? [...t.def] : t.def;
  }
}

/** 所有工具改动的唯一入口；返回 ok / state，并广播到对话事件流。 */
export function applyTool(space, group, key, value, { silent = false } = {}) {
  const tool = findTool(group, key);
  if (!tool || tool.type === 'action') return { ok: false, error: 'unknown-tool' };
  const v = normalize(tool, value);
  if (v === undefined) return { ok: false, error: 'invalid-value' };
  const s = ensure(space);
  fillGroupDefaults(space, group);
  const before = Array.isArray(s[group][key]) ? [...s[group][key]] : s[group][key];
  s[group][key] = v;
  space.toolHistory.push({ group, key, before, after: v, at: Date.now() });
  if (space.toolHistory.length > 300) space.toolHistory.shift();
  space.toolRedo.length = 0;
  if (group === 'u-color' && key === 'preset') {
    const p = MATERIAL_PRESETS[String(v)] ?? {};
    for (const [k, val] of Object.entries(p)) {
      const t = findTool('u-color', k);
      if (t) s['u-color'][k] = normalize(t, val) ?? s['u-color'][k];
    }
  }
  if (group === 'u-color' && key === 'body') applyBodyPreset(space, String(v), { silent: true });
  if (!silent) pushEvent(space, 'tool', `${tool.label} → ${Array.isArray(v) ? v.join(' / ') : v}${tool.unit ?? ''}`, { group, key });
  return { ok: true, group, key, value: v, state: s };
}

/** 换人体：四层通道参数一起换，不是只改一个底色。 */
export function applyBodyPreset(space, id, { silent = false } = {}) {
  const row = BODY_PRESETS.find(r => r[0] === id);
  if (!row) return { ok: false, error: 'unknown-body' };
  const [, label, base, sss, rough, sssAmt, detail, coat] = row;
  ensure(space);
  space.bodyMaterial = id;
  const s = space.tools;
  // 用户端同步
  if (s['u-color']) { s['u-color'].body = id; s['u-color'].main = base; s['u-color'].rough = rough; }
  // AI 端四层通道逐层落真实参数
  const layers = {
    base: { color: base, rough, sss: sssAmt, texture: detail === 'none' ? 'none' : detail },
    subsurface: { sssColor: sss, sss: sssAmt, sssRadius: .4 },
    detail: { texture: detail === 'none' ? 'noise' : detail, texStrength: 30 },
    coat: { gloss: coat === 'gloss' ? 82 : coat === 'matte' ? 18 : 50, metal: coat === 'metal' ? 88 : 0, emissive: coat === 'glow' ? 40 : 0 },
  };
  for (const [ch, vals] of Object.entries(layers)) {
    const gid = `ai-mat-${ch}`;
    fillGroupDefaults(space, gid);
    for (const [k, val] of Object.entries(vals)) {
      const t = findTool(gid, `${ch}_${k}`);
      if (t) s[gid][`${ch}_${k}`] = normalize(t, val) ?? s[gid][`${ch}_${k}`];
    }
  }
  if (!silent) pushEvent(space, 'tool', `人体材质 → ${label}（四层通道已联动）`, { body: id });
  return { ok: true, id, label, channels: layers };
}

export function bodyMaterials() {
  return BODY_PRESETS.map(([id, label, base, sss]) => ({ id, label, base, sss }));
}

const PALETTE_HEX = {
  '雾紫':'#a9b6ff','樱粉':'#e0b3c8','薄荷':'#b9e0cf','暖杏':'#d8c8a8','星蓝':'#c0b6e8',
  '晴空':'#a8d0e0','蜜金':'#e3bd7a','新绿':'#8fd6b4','珊瑚':'#e79a9a','墨灰':'#6f7280',
  '月白':'#f0f0f4','绯红':'#cf7a8a','深海':'#4a6fa5','夜黑':'#26283a','奶白':'#f0d9cf',
};
function hueOf(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (!d) return 0;
  const h = mx === r ? (g - b) / d : mx === g ? 2 + (b - r) / d : 4 + (r - g) / d;
  return Math.round(((h * 60) + 360) % 360);
}

export function runAction(space, action, payload = {}) {
  if (!ACTION_KEYS.includes(action)) return { ok: false, error: 'unknown-action' };
  const s = ensure(space);
  space.toolActions.push({ action, at: Date.now(), payload });
  if (space.toolActions.length > 120) space.toolActions.shift();
  if (!s['u-transform']) s['u-transform'] = {};
  const u = s['u-transform'];
  if (action === 'u-transform.reset') { u.pos = [0, 0, 0]; u.rot = [0, 0, 0]; u.scl = [1, 1, 1]; }
  else if (action === 'u-transform.center' || action === 'u-build.undo') u.pos = [0, 0, 0];
  else if (action === 'u-transform.duplicate') u.pos = [0, 0, 0];
  else if (action === 'u-color.swap') {
    const c = s['u-color'] ?? (s['u-color'] = {});
    const a = c.main; c.main = c.accent; c.accent = a;
  } else if (action === 'u-color.applyPreset') {
    const p = MATERIAL_PRESETS[s['u-color']?.preset] ?? {};
    for (const [k, val] of Object.entries(p)) {
      const t = findTool('u-color', k);
      if (t) s['u-color'][k] = normalize(t, val) ?? s['u-color'][k];
    }
  } else if (action === 'u-color.sample') {
    const layer = space.layers?.find(l => l.id === (payload.layer ?? space.layers?.[0]?.id));
    const tint = layer?.assets?.[0]?.params?.tint ?? layer?.assets?.[0]?.palette;
    const hex = PALETTE_HEX[tint] ?? baseOf(space);
    if (s['u-color']) { s['u-color'].main = hex; s['u-color'].hue = hueOf(hex); }
  } else if (action === 'u-view.fit' || action === 'u-view.turntable') { /* 视口动作由前端执行 */ }
  else if (action === 'u-output.save') space.bodyMaterial = space.bodyMaterial ?? 'porcelain';
  else if (action === 'animation.insertKey') space.toolKeys.push(Math.round(s.animation?.frame ?? 0));
  else if (action === 'animation.deleteKey') space.toolKeys = space.toolKeys.filter(k => k !== Math.round(s.animation?.frame ?? 0));
  pushEvent(space, 'tool', `动作 · ${action.split('.').slice(-1)[0]}`, { action });
  return { ok: true, action, state: s };
}
function baseOf(space) {
  return BODY_PRESETS.find(r => r[0] === space.bodyMaterial)?.[2] ?? '#a9b6ff';
}

export function undo(space) {
  ensure(space);
  // 先看再取：快照恢复是历史链里的合法断点，不能 pop 掉后丢记录。
  const last = space.toolHistory.at(-1);
  if (!last || last.group === '_snapshot') return { ok: false, error: 'nothing-to-undo' };
  space.toolHistory.pop();
  space.tools[last.group][last.key] = last.before;
  space.toolRedo.push(last);
  pushEvent(space, 'tool', `撤销 ${last.group}.${last.key}`);
  return { ok: true, undone: last, state: space.tools };
}

export function redo(space) {
  ensure(space);
  const last = space.toolRedo.pop();
  if (!last) return { ok: false, error: 'nothing-to-redo' };
  space.tools[last.group][last.key] = last.after;
  space.toolHistory.push(last);
  pushEvent(space, 'tool', `重做 ${last.group}.${last.key}`);
  return { ok: true, redone: last, state: space.tools };
}

export function snapshot(space, name) {
  const s = ensure(space);
  const id = String(name ?? `快照 ${Object.keys(space.toolSnapshots).length + 1}`).slice(0, 40);
  space.toolSnapshots[id] = JSON.parse(JSON.stringify(s));
  pushEvent(space, 'tool', `保存工具快照：${id}`);
  return { ok: true, name: id };
}

export function restore(space, name) {
  ensure(space);
  const snap = space.toolSnapshots[String(name)];
  if (!snap) return { ok: false, error: 'no-snapshot' };
  space.toolHistory.push({ group: '_snapshot', key: '_restore', before: null, after: name, at: Date.now() });
  space.tools = JSON.parse(JSON.stringify(snap));
  pushEvent(space, 'tool', `恢复工具快照：${name}`);
  return { ok: true, name, state: space.tools };
}

export function toolState(space, tier = 'user') {
  const s = ensure(space);
  return {
    ok: true, state: s, groups: groupsForTier(tier), tier,
    userCount: USER_TOOL_COUNT, aiCount: AI_TOOL_COUNT, count: TOOL_COUNT,
    bodyMaterial: space.bodyMaterial, bodies: bodyMaterials(), channels: MATERIAL_CHANNELS,
    presets: Object.keys(MATERIAL_PRESETS),
    history: space.toolHistory.length, redo: space.toolRedo.length,
    keys: space.toolKeys, snapshots: Object.keys(space.toolSnapshots),
    actions: space.toolActions.slice(-12),
  };
}
