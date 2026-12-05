// 二创版本更新：官方那个「检查更新」按钮原样不动，只是它的检查源已经
// 指向 58733/dsh-go-yuanbao（见 update/update_config.dart）。这页只做
// 只读展示，让旧版二创能确认自己会升到哪个版本，不会再被拉回官方包。
// 全部官方组件，零浮层、零原生对话框、零新增依赖。
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../common/list_page_row.dart';
import '../../shell/page_frame.dart';
import '../../theme/app_icons.dart';
import '../../../update/update_config.dart' show githubLatestApi, githubReleasesPage, updateRepo;

class ForkReleaseInfo {
  const ForkReleaseInfo(this.tag, this.name, this.publishedAt, this.apkName, this.apkMb);
  final String tag, name, publishedAt, apkName;
  final double apkMb;
}

final forkReleaseProvider = FutureProvider<ForkReleaseInfo?>((ref) async {
  final client = HttpClient()..connectionTimeout = const Duration(seconds: 8);
  try {
    final req = await client.getUrl(githubLatestApi);
    req.headers.set(HttpHeaders.userAgentHeader, 'dsh-go-yuanbao');
    final res = await req.close();
    if (res.statusCode != 200) return null;
    final body = await res.transform(utf8.decoder).join();
    final j = jsonDecode(body) as Map<String, Object?>;
    final assets = (j['assets'] as List? ?? const []).cast<Map<String, Object?>>();
    final apk = assets.where((a) => (a['name'] as String? ?? '').endsWith('.apk')).firstOrNull;
    return ForkReleaseInfo(
      j['tag_name'] as String? ?? '',
      j['name'] as String? ?? '',
      j['published_at'] as String? ?? '',
      apk?['name'] as String? ?? '（暂无 APK）',
      ((apk?['size'] as num?)?.toDouble() ?? 0) / 1048576,
    );
  } catch (_) {
    return null; // 无网 / 限流：如实空态，不伪造版本
  } finally {
    client.close(force: true);
  }
});

class ForkUpdatePage extends ConsumerWidget {
  const ForkUpdatePage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final info = ref.watch(forkReleaseProvider);
    return AppPage.list(
      title: '二创版本更新',
      subtitle: const Text('检查与下载都指向二创仓库，不回官方版本'),
      children: [
        ListPageCard(title: '检查源', children: [
          ListPageRow(icon: AppIcons.cloud, title: updateRepo, subtitle: '官方更新按钮已改查这里'),
          ListPageRow(icon: AppIcons.artifacts, title: githubReleasesPage.host, subtitle: 'GitHub Releases · 公开发布页'),
          const ListPageRow(
            icon: AppIcons.pluginInventory,
            title: '官方自托管 feed 已默认关闭',
            subtitle: '避免官方版本号压过二创 release，把人"更新"回官方包',
          ),
        ]),
        ListPageCard(title: '最新版本', children: [
          if (info.isLoading) const ListPageRow(icon: AppIcons.refresh, title: '检查中…'),
          if (!info.isLoading && info.value == null)
            const ListPageRow(
              icon: AppIcons.cloud,
              title: '暂时检查不了',
              subtitle: '无网络、仓库无 release 或 API 限流；不显示假版本号',
            ),
          if (info.value case final r?)
            ...[
              ListPageRow(icon: AppIcons.download, title: r.tag.isEmpty ? '（无标签）' : r.tag, subtitle: r.name),
              ListPageRow(icon: AppIcons.archive, title: r.apkName, subtitle: '${r.apkMb.toStringAsFixed(1)} MB · ${r.publishedAt}'),
            ],
        ]),
        ListPageCard(title: '怎么升级', children: const [
          ListPageRow(
            icon: AppIcons.settings,
            title: '用官方原来的「检查更新」',
            subtitle: '按钮、文案、进度、安装流程全部官方原样，一行 UI 没改',
          ),
          ListPageRow(
            icon: AppIcons.generateMedia,
            title: '跨版本覆盖需要固定签名',
            subtitle: '打包时用同一个 release keystore；每次现场生成 key 会装不上',
          ),
          ListPageRow(
            icon: AppIcons.code,
            title: '二创 tag 用 v1.6.1+<buildNumber>',
            subtitle: '官方版本解析器认 build number；-fork-N 会被当成预发布排后面',
          ),
        ]),
      ],
    );
  }
}
