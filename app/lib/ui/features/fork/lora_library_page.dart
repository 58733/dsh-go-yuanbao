// 风格库：官方「全部功能」里的实体入口，不是插件、不需要市场下载。
// 大量免费风格 → 下载并真识别 → 挂载 → 多选 → 固定到对话。
// 页面由引擎 WebView 渲染，全部自绘，不动任何官方 UI 文件与图标。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../common/list_page_row.dart';
import '../../shell/page_frame.dart';
import '../../theme/app_icons.dart';
import 'space3d_endpoint.dart';
import '../../web/web_view_page.dart';

class LoraLibraryPage extends ConsumerWidget {
  const LoraLibraryPage({super.key, this.endpoint});
  final Space3dEndpoint? endpoint;

  void _open(BuildContext context, Space3dEndpoint ep, String page, String title) =>
      Navigator.of(context).push(MaterialPageRoute<void>(
        builder: (_) => WebViewPage(
          url: ep.page(page),
          title: title,
          subtitle: '免费风格 · 真识别 · 多选挂载',
          dshWeb: false,
          allowOpenExternal: false,
          externalDisabledReason: '下载与识别在本机引擎内完成',
        ),
      ));

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final ep = endpoint ?? ref.watch(space3dEndpointProvider);
    if (ep == null) return forkEngineOffline('风格库');
    return AppPage.list(
      title: '风格库',
      subtitle: const Text('大量免费风格 · 下载后自动识别并挂载'),
      children: [
        ListPageCard(title: '风格', children: [
          ListPageRow(
            icon: AppIcons.color,
            title: '浏览与选择风格',
            subtitle: '按基座 / 画风 / 材质筛选，下载进度与识别结果实时可见',
            onTap: () => _open(context, ep, 'lora', '风格库'),
          ),
          ListPageRow(
            icon: AppIcons.download,
            title: '已挂载与多选',
            subtitle: '最多 3 个、总强度 ≤ 1.5、同基座硬校验；识别失败会明确提示',
            onTap: () => _open(context, ep, 'lora', '风格库'),
          ),
        ]),
        ListPageCard(title: '生成', children: [
          ListPageRow(
            icon: AppIcons.generateImage,
            title: '生成图片',
            subtitle: '指示词 + 选中风格 · 实时状态 · 结果在软件内直接预览',
            onTap: () => _open(context, ep, 'generate', '生成图片'),
          ),
          ListPageRow(
            icon: AppIcons.cloud,
            title: '固定到对话',
            subtitle: '开启后对话里直接发提示词，服务端自动带风格，不依赖模型工具调用',
            onTap: () => _open(context, ep, 'lora', '风格库'),
          ),
        ]),
      ],
    );
  }
}
