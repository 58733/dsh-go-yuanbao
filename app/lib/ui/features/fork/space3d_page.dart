// 3D 空间：用户给一句指令，AI 直接进空间，从骨骼开始逐层搭建。
// 不生成中间文件、不压缩转发；素材全动漫向，实拍不收录。App 内预览。
// 与「3D 工作台」是两个独立模块，绝不合并。
//
// 对话内实时协作：AI 用了这个工具时，回复里会出现 dshgo://open/fork-space3d，
// 点开就把当前 sessionId 带进空间；画布里实时镜像对话消息/撤回，
// 用户可直接发修正指令改 AI 的思路，不终止也不打断对话。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../common/list_page_row.dart';
import '../../shell/page_frame.dart';
import '../../theme/app_icons.dart';
import '../../web/web_view_page.dart';
import 'space3d_endpoint.dart';
import 'space3d_works_page.dart';

class Space3dPage extends ConsumerWidget {
  const Space3dPage({super.key, this.endpoint, this.prompt, this.sessionId, this.resume = false});

  final Space3dEndpoint? endpoint;
  final String? prompt;   // 用户那句指令；交给 AI 在空间里自主执行
  final String? sessionId; // 来自官方 pageForId 传入的当前对话
  final bool resume;       // 从自动快照继续，不重新开始

  void _open(BuildContext context, Space3dEndpoint ep) {
    Navigator.of(context).push(MaterialPageRoute<void>(
      builder: (_) => WebViewPage(
        url: ep.page('space3d', query: {
          if (prompt != null && prompt!.isNotEmpty) 'prompt': prompt!,
          if (sessionId != null && sessionId!.isNotEmpty) 'session': sessionId!,
          if (resume) 'resume': '1',
        }),
        title: resume ? '继续当前进度' : '3D 空间',
        subtitle: resume ? '加载自动快照 · 从断点接着做' : '从骨骼开始 · 动漫向 · 全在 App 内',
        dshWeb: false,
        allowOpenExternal: false,
        externalDisabledReason: '空间在本机引擎内，不需要外部浏览器',
      ),
    ));
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final ep = endpoint ?? ref.watch(space3dEndpointProvider);
    if (ep == null) return forkEngineOffline('3D 空间');
    return AppPage.list(
      title: resume ? '继续当前进度' : '3D 空间',
      subtitle: Text(resume ? '加载自动快照 · 从断点接着做' : '从零搭建 · 不生成文件 · 直接进空间'),
      children: [
        ListPageCard(title: resume ? '恢复进度' : '开始', children: [
          ListPageRow(
            icon: AppIcons.generateMedia,
            title: resume ? '加载快照并继续' : '进入 3D 空间',
            subtitle: resume
                ? '读取上次自动保存的层 / 模块 / 动态设定，不重来'
                : prompt?.isNotEmpty == true
                    ? '指令：$prompt'
                    : sessionId != null
                        ? '已绑定当前对话 · 可实时看 AI 一步步搭'
                        : '给 AI 一句指令，它自己从骨骼开始搭',
            onTap: () => _open(context, ep),
          ),
        ]),
        ListPageCard(title: '实时协作', children: const [
          ListPageRow(
            icon: AppIcons.chat,
            title: '对话里直接改思路',
            subtitle: '在画布里发修正指令，AI 当前层重做；不终止、不打断对话',
          ),
          ListPageRow(
            icon: AppIcons.refresh,
            title: '外部消息 / 撤回实时可见',
            subtitle: '折叠成半透明悬浮板，随时展开看步骤，随时进出',
          ),
          ListPageRow(
            icon: AppIcons.settings,
            title: '自动 / 手动随时切',
            subtitle: '思路不对就切手动，自己逐层选素材',
          ),
        ]),
        ListPageCard(title: '搭建层', children: [
          for (final l in const [
            ('骨骼', AppIcons.code, '比例 / 骨节 / 翼骨 / 尾骨 / 义体接口'),
            ('皮肤', AppIcons.color, '底色 / 次表面散射 / 纹样 / 透光'),
            ('眼睛', AppIcons.image, '虹膜层 / 高光 / 异色 / 星瞳'),
            ('睫毛 · 眉', AppIcons.generateImage, '浓密 / 羽状 / 反重力浮睫'),
            ('头发', AppIcons.gallery, '反重力假发 / 光纤发丝 / 渐变挑染'),
            ('布料', AppIcons.archive, '丝绸 / 雪纺 / 蕾丝 / 天鹅绒 / 机甲外壳'),
            ('光纤 · 特效', AppIcons.cloud, '流光 / 粒子 / 浮空件 / 重力反转场'),
            ('饰品', AppIcons.plugin, '猫耳 / 角 / 翅膀 / 武器 / 义肢'),
            ('动漫着色', AppIcons.color, '赛璐璐 / 描边 / 边缘光 / 网点'),
            ('动作 · 成片', AppIcons.playVideo, '骨骼动画 / 360° / 走秀 / 施法连段'),
          ])
            ListPageRow(icon: l.$2, title: l.$1, subtitle: l.$3),
        ]),
        ListPageCard(title: '素材', children: [
          ListPageRow(
            icon: AppIcons.downloads,
            title: '内置动漫素材库',
            subtitle: '19 万条参数化素材 · 全动漫向 · 实拍不收录',
            onTap: () => _open(context, ep),
          ),
          ListPageRow(
            icon: AppIcons.search,
            title: 'AI 自主搜索素材 / 抠图',
            subtitle: '以同一 schema 并入本地库，不落外部文件',
            onTap: () => _open(context, ep),
          ),
          ListPageRow(
            icon: AppIcons.uploadToHost,
            title: '上传我的素材',
            subtitle: '用户给素材，AI 抠图后直接进空间',
            onTap: () => _open(context, ep),
          ),
        ]),
        ListPageCard(title: '作品', children: [
          ListPageRow(
            icon: AppIcons.artifacts,
            title: '历史作品',
            subtitle: '做完随时回来看；转发到新对话接着生成视频或搭建',
            onTap: () => Navigator.of(context).push(
              MaterialPageRoute<void>(builder: (_) => const Space3dWorksPage()),
            ),
          ),
        ]),
      ],
    );
  }
}
