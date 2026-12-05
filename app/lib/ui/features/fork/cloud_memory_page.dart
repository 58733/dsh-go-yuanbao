
// 云端：不是面板、不是自填 endpoint / bucket。
// 本机部署可操作内存小 -> 用外部技术能力注入可观虚拟内存 -> 系统拿这块内存做调度编辑。
// 下方自动列出可「扩展内存 / 稳定性」的官方向插件作为可选项（不是本 fork 的包）。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../common/list_page_row.dart';
import '../../shell/page_frame.dart';
import '../../theme/app_icons.dart';
import 'space3d_endpoint.dart';
import '../../web/web_view_page.dart';

class CloudMemoryPage extends ConsumerWidget {
  const CloudMemoryPage({super.key, this.endpoint});
  final Space3dEndpoint? endpoint;

  void _open(BuildContext context, Space3dEndpoint ep) => Navigator.of(context).push(MaterialPageRoute<void>(
        builder: (_) => WebViewPage(
          url: ep.page('cloud-memory'),
          title: '云端',
          subtitle: '虚拟内存注入 · 调度编辑',
          dshWeb: false,
          allowOpenExternal: false,
          externalDisabledReason: '调度在本机引擎内完成',
        ),
      ));

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final ep = endpoint ?? ref.watch(space3dEndpointProvider);
    if (ep == null) return forkEngineOffline('云端');
    return AppPage.list(
      title: '云端',
      subtitle: const Text('为本地部署注入可观的虚拟内存'),
      children: [
        ListPageCard(title: '虚拟内存', children: [
          ListPageRow(
            icon: AppIcons.chart,
            title: '查看与调度',
            subtitle: '外部能力注入 · 系统用这块内存做编辑，不让用户填配置',
            onTap: () => _open(context, ep),
          ),
          ListPageRow(
            icon: AppIcons.refresh,
            title: '自动分配',
            subtitle: '按任务规模动态调整，稳定性优先',
            onTap: () => _open(context, ep),
          ),
        ]),
        ListPageCard(
          title: '自动找出的扩展插件',
          children: [
            ListPageRow(
              icon: AppIcons.pluginInventory,
              title: '内存 / 稳定性向官方向插件',
              subtitle: '点进去列出可选项，按需启用；不是本 fork 自造的包',
              onTap: () => _open(context, ep),
            ),
          ],
        ),
      ],
    );
  }
}
