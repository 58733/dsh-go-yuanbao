
// 风格统一：AI 生成完风格方案之后，这个功能负责「统一套用」。
// 不是用来生成指示词，也不是指示词编辑器。走官方 theme.json 加载器，
// 界面由 App 自己渲染，不改任何官方 UI 文件。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../common/list_page_row.dart';
import '../../shell/page_frame.dart';
import '../../theme/app_icons.dart';
import 'space3d_endpoint.dart';
import '../../web/web_view_page.dart';

class StyleApplyPage extends ConsumerWidget {
  const StyleApplyPage({super.key, this.endpoint});
  final Space3dEndpoint? endpoint;

  void _open(BuildContext context, Space3dEndpoint ep) => Navigator.of(context).push(MaterialPageRoute<void>(
        builder: (_) => WebViewPage(
          url: ep.page('style-apply'),
          title: '风格统一',
          subtitle: 'AI 生成方案后，一键整体套用',
          dshWeb: false,
          allowOpenExternal: false,
          externalDisabledReason: '套用由 App 自己的主题加载器完成',
        ),
      ));

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final ep = endpoint ?? ref.watch(space3dEndpointProvider);
    if (ep == null) return forkEngineOffline('风格统一');
    return AppPage.list(
      title: '风格统一',
      subtitle: const Text('方案已生成后，辅助整体换肤'),
      children: [
        ListPageCard(title: '套用', children: [
          ListPageRow(
            icon: AppIcons.color,
            title: '统一套用当前方案',
            subtitle: 'palette / surfaces / typography / shapes 一次应用',
            onTap: () => _open(context, ep),
          ),
          ListPageRow(
            icon: AppIcons.restart,
            title: '恢复官方默认',
            subtitle: '不动任何官方主题文件',
            onTap: () => _open(context, ep),
          ),
        ]),
        ListPageCard(title: '说明', children: [
          ListPageRow(
            icon: AppIcons.artifacts,
            title: '不生成指示词',
            subtitle: '指示词由 AI 在对话里产出，这里只负责统一换上',
          ),
        ]),
      ],
    );
  }
}
