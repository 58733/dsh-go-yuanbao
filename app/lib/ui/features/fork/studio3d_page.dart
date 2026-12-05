
// 3D 工作台：基于 AI 已经生成好的图片 / 视频产物进入。
// 与「3D 空间」是两个独立模块，这里不从零搭建、不生成骨骼。
// 交互（拖人形 / 换背景 / 360° 旋转）在本机引擎提供的本地画布里完成，
// App 内 WebView 直接预览，不压缩成文件再发到别处。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../common/list_page_row.dart';
import '../../shell/page_frame.dart';
import '../../theme/app_icons.dart';
import '../../web/web_view_page.dart';
import 'space3d_endpoint.dart';

class Studio3dPage extends ConsumerWidget {
  const Studio3dPage({super.key, this.endpoint, this.artifactRef});

  final Space3dEndpoint? endpoint;
  /// 已生成产物（图片或视频）的工作区引用；为空时列出最近产物让用户挑。
  final String? artifactRef;

  void _open(BuildContext context, Space3dEndpoint ep) {
    Navigator.of(context).push(MaterialPageRoute<void>(
      builder: (_) => WebViewPage(
        url: ep.page('studio3d', query: {
          if (artifactRef != null) 'artifact': artifactRef!,
        }),
        title: '3D 工作台',
        subtitle: '基于已生成产物 · 拖人形 / 换背景 / 360°',
        dshWeb: false,
        allowOpenExternal: false,
        externalDisabledReason: '画布在本机引擎内，不需要外部浏览器',
      ),
    ));
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final ep = endpoint ?? ref.watch(space3dEndpointProvider);
    if (ep == null) return forkEngineOffline('3D 工作台');
    return AppPage.list(
      title: '3D 工作台',
      subtitle: const Text('基于 AI 已生成的图片或视频'),
      children: [
        ListPageCard(title: '当前产物', children: [
          ListPageRow(
            icon: AppIcons.generateImage,
            title: artifactRef ?? '未指定产物',
            subtitle: 'AI 生成完成后从对话里直接进入这里',
          ),
        ]),
        ListPageCard(title: '编辑', children: [
          ListPageRow(
            icon: AppIcons.playVideo,
            title: '打开工作台',
            subtitle: '在 App 内预览 · 拖人形 / 换背景 / 360° 旋转',
            onTap: () => _open(context, ep),
          ),
          ListPageRow(
            icon: AppIcons.refresh,
            title: '换背景',
            subtitle: '纯色 / 场景 / 用刚生成的图片',
            onTap: () => _open(context, ep),
          ),
          ListPageRow(
            icon: AppIcons.video,
            title: '导出动作或视频',
            subtitle: '在当前画布里成片，不打包转发',
            onTap: () => _open(context, ep),
          ),
        ]),
        ListPageCard(title: '说明', children: [
          ListPageRow(
            icon: AppIcons.artifacts,
            title: '与「3D 空间」互不相通',
            subtitle: '这里只编辑已有产物；从零搭建请去 3D 空间',
          ),
        ]),
      ],
    );
  }
}
