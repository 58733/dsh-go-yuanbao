// 二创版本更新：界面与官方「设置 → 关于 → 检查更新」完全同一套组件，
// 不是另画一套 UI。检查源在 update/update_config.dart 已指向二创仓库。
//
// 这一页做三件真实的事：
//   ① 探索最新版本：真调 GitHub releases/latest，逐项真检测（tag 能否被官方
//      版本解析器认、APK 名能否被官方识别、SHA256SUMS 在不在、是否比当前新）；
//   ② 直接在 App 内更新下载：走官方 checkForUpdates → 官方 UpdateSheet →
//      官方 startDownload / install，进度、校验、安装流程与官方一字不差；
//   ③ 真检测结论：任何一项不成立都明写，不显示假版本号、不假装能升级。
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../common/list_page_row.dart';
import '../../shell/page_frame.dart';
import '../../../state/update_state.dart';
import '../../theme/app_icons.dart';
import '../../update/update_sheet.dart' show checkForUpdates;
import '../../update/update_tiles.dart' show AppUpdateTiles;
import '../../../update/release.dart' show parseGithubRelease;
import '../../../update/update_config.dart'
    show githubLatestApi, githubReleasesPage, updateRepo, checksumsName;
import '../../../update/version.dart' show AppVersion;

/// 官方 release.dart 里 _apkAssetPattern 的等价式；这里只用来「真检测」，
/// 不改官方解析器。名字不匹配 → 官方 checker 拿不到 APK，App 内更新就不可用。
final _apkNamePattern = RegExp(r'^dsh-go-(.+)-(arm64|x64)\.apk$');

class ForkReleaseProbe {
  const ForkReleaseProbe({
    required this.tag,
    required this.name,
    required this.publishedAt,
    required this.apkName,
    required this.apkMb,
    required this.tagOk,
    required this.parsed,
    required this.officialParseOk,
    required this.apkNameOk,
    required this.checksumsOk,
    required this.signingNoteOk,
    required this.fixedSigning,
    required this.newerThanInstalled,
    required this.installedText,
    required this.checks,
  });

  final String tag, name, publishedAt, apkName, installedText;
  final double apkMb;
  final bool tagOk, officialParseOk, apkNameOk, checksumsOk, signingNoteOk, fixedSigning, newerThanInstalled;
  final AppVersion? parsed;
  final List<String> checks;

  bool get updateable => tagOk && officialParseOk && apkNameOk && checksumsOk && newerThanInstalled;
}

/// 真探索：不做缓存造假，拿不到就返回 null，页面显示如实空态。
final forkReleaseProbeProvider = FutureProvider<ForkReleaseProbe?>((ref) async {
  final installed = ref.watch(appUpdateProvider).current;
  final client = HttpClient()..connectionTimeout = const Duration(seconds: 8);
  try {
    final req = await client.getUrl(githubLatestApi);
    req.headers.set(HttpHeaders.userAgentHeader, 'dsh-go-yuanbao');
    req.headers.set(HttpHeaders.acceptHeader, 'application/vnd.github+json');
    final res = await req.close();
    if (res.statusCode != 200) return null;
    final body = await res.transform(utf8.decoder).join();
    final j = jsonDecode(body) as Map<String, Object?>;
    if (j['draft'] == true) return null;

    final tag = j['tag_name'] as String? ?? '';
    final parsed = AppVersion.tryParse(tag);
    final tagOk = parsed != null;
    // 真跑官方解析器：它认不认这个 release，决定 App 内下载到底能不能出现。
    var officialParseOk = false;
    try {
      final r = parseGithubRelease(j);
      officialParseOk = r.apks.isNotEmpty;
    } catch (_) {
      officialParseOk = false;
    }

    final assets = (j['assets'] as List? ?? const []).cast<Map<String, Object?>>();
    String apkName = '（暂无 APK）';
    double apkMb = 0;
    for (final a in assets) {
      final n = a['name'] as String? ?? '';
      if (n.endsWith('.apk')) {
        apkName = n;
        apkMb = ((a['size'] as num?)?.toDouble() ?? 0) / 1048576;
        break;
      }
    }
    final apkNameOk = _apkNamePattern.hasMatch(apkName);
    final checksumsOk = assets.any((a) => a['name'] == checksumsName);
    // 精确找公钥指纹文件；SHA256SUMS 只是 APK 校验和，不能替代签名指纹。
    final signingNoteOk = assets.any((a) => (a['name'] as String? ?? '') == 'SIGNING-SHA256.txt');
    // release 正文由 CI 如实写明本次用固定 keystore 还是现场密钥。
    // 固定签名 = 与后续版本同一证书，App 内可直接覆盖安装；现场密钥必须先卸载。
    final notes = j['body'] as String? ?? '';
    final fixedSigning = notes.contains('fixed release keystore');
    // 官方比较器：预发布 tag（-fork-N）会排在正式版前面，导致永远「已是最新」。
    // 这里真算一遍，把这条硬限制显示给用户，不靠猜。
    // current 是非空 AppVersion（来自 AppInfo.version 或默认 0.0.0）。
    final newer = parsed != null && parsed.isNewerThan(installed);

    final checks = <String>[
      tagOk ? '✓ tag 能被官方版本解析器识别：$tag' : '✗ tag 无法解析：$tag',
      officialParseOk ? '✓ 官方 release 解析器能读出可下载 APK' : '✗ 官方解析器读不到 APK，App 内下载不会出现',
      apkNameOk ? '✓ APK 名符合官方匹配规则：$apkName' : '✗ APK 名不符合官方规则：$apkName',
      checksumsOk ? '✓ $checksumsName 已附上，下载后会校验' : '✗ 缺少 $checksumsName，下载校验会失败',
      newer
          ? '✓ 比当前安装版本新，官方检查会提示可更新'
          : '✗ 未判为比当前版本新（预发布 tag 会被排在正式版前面）：当前 ${installed.name}，远端 ${parsed?.name ?? tag}',
      signingNoteOk
          ? '✓ release 附了签名证书指纹（公钥）；覆盖安装仍要求与本机同一签名'
          : '! 未附 SIGNING-SHA256.txt：系统安装器仍会校验收，签名不一致会拒装',
      fixedSigning
          ? '✓ 本次用仓库固定 keystore 签名：同签名版本之后可在 App 内直接覆盖安装'
          : '! 本次是 CI 现场密钥：与上一版证书不同，覆盖安装会被系统拒绝，需先卸载旧包',
    ];

    return ForkReleaseProbe(
      tag: tag,
      name: j['name'] as String? ?? '',
      publishedAt: j['published_at'] as String? ?? '',
      apkName: apkName,
      apkMb: apkMb,
      tagOk: tagOk,
      parsed: parsed,
      officialParseOk: officialParseOk,
      apkNameOk: apkNameOk,
      checksumsOk: checksumsOk,
      signingNoteOk: signingNoteOk,
      fixedSigning: fixedSigning,
      newerThanInstalled: newer,
      installedText: installed.name,
      checks: checks,
    );
  } catch (_) {
    return null; // 无网 / 限流 / 仓库无 release：如实空态，不伪造版本
  } finally {
    client.close(force: true);
  }
});

class ForkUpdatePage extends ConsumerWidget {
  const ForkUpdatePage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final probe = ref.watch(forkReleaseProbeProvider);
    return AppPage.list(
      title: '二创版本更新',
      subtitle: const Text('界面与官方同款 · 检查源指向二创仓库 · 真检测不造假'),
      children: [
        // 官方同款两行：检查更新 + 每日自动检查开关，一行 UI 没改。
        // 点它走的就是官方 checkForUpdates → 官方 UpdateSheet → App 内下载安装。
        ListPageCard(title: '检查与安装（官方同款）', children: const [
          Padding(
            padding: EdgeInsets.symmetric(vertical: 2),
            child: AppUpdateTiles(),
          ),
        ]),
        ListPageCard(title: '探索最新版本', children: [
          ListPageRow(
            icon: AppIcons.refresh,
            title: '探索最新版本',
            subtitle: '真调 GitHub 发布接口并逐项检测，不显示假版本号',
            chevron: true,
            onTap: () {
              ref.invalidate(forkReleaseProbeProvider);
              unawaited(checkForUpdates(context, ref));
            },
          ),
          ListPageRow(
            icon: AppIcons.cloud,
            title: updateRepo,
            subtitle: '官方检查源已指向这里，不会更新回官方包',
          ),
          ListPageRow(
            icon: AppIcons.artifacts,
            title: githubReleasesPage.host,
            subtitle: 'GitHub Releases · 公开发布页',
          ),
        ]),
        ListPageCard(title: '最新发布（真实读取）', children: [
          if (probe.isLoading)
            const ListPageRow(icon: AppIcons.refresh, title: '探索中…'),
          if (!probe.isLoading && probe.value == null)
            const ListPageRow(
              icon: AppIcons.cloud,
              title: '暂时探索不到',
              subtitle: '无网络、仓库无 release 或 API 限流；不编造版本',
            ),
          if (probe.value case final r?) ...[
            ListPageRow(
              icon: AppIcons.download,
              title: r.tag.isEmpty ? '（无标签）' : r.tag,
              subtitle: r.name.isEmpty ? r.publishedAt : '${r.name} · ${r.publishedAt}',
            ),
            ListPageRow(
              icon: AppIcons.archive,
              title: r.apkName,
              subtitle: '${r.apkMb.toStringAsFixed(1)} MB · 当前安装 ${r.installedText}',
            ),
            ListPageRow(
              icon: r.updateable ? AppIcons.checkUpdate : AppIcons.refresh,
              title: r.updateable ? '官方检查会提示可更新并可在 App 内下载' : '目前还不能直接在 App 内覆盖更新',
              subtitle: r.updateable
                  ? '点上面的官方「检查更新」即可下载安装'
                  : '下面逐条列出未通过项，不假装能用',
            ),
          ],
        ]),
        if (probe.value case final r?)
          ListPageCard(title: '真检测（逐项）', children: [
            for (final c in r.checks)
              ListPageRow(
                icon: c.startsWith('✗') ? AppIcons.refresh : c.startsWith('!') ? AppIcons.settings : AppIcons.checkUpdate,
                title: c,
                subtitleMaxLines: 3,
              ),
          ]),
        ListPageCard(title: '在 App 内更新下载', children: [
          ListPageRow(
            icon: AppIcons.download,
            title: '点官方「检查更新」→ 官方面板里直接下载安装',
            subtitle: '进度、SHA-256 校验、系统安装器全部官方原样',
            chevron: true,
            onTap: () => unawaited(checkForUpdates(context, ref)),
          ),
          ListPageRow(
            icon: AppIcons.settings,
            title: '覆盖安装要求同一签名',
            // 这块 ListPageCard 在 `if (probe.value case final r?)` 之外，不能引用 r。
            // 用 probe.value 直接取，未探索到时如实显示「现场密钥」口径。
            subtitle: (probe.value?.fixedSigning ?? false)
                ? '这个版本及之后都是固定签名：官方「检查更新」里可直接覆盖安装，不用卸载'
                : '探索到固定签名版后才可覆盖；现场密钥与旧包证书不同，安装前需先卸载旧包',
          ),
          ListPageRow(
            icon: AppIcons.code,
            title: '二创 tag 要带递增 build number',
            subtitle: 'v1.6.1+<build> 才会被官方比较器认作更新；-fork-N 是预发布，会显示「已是最新」',
          ),
        ]),
      ],
    );
  }
}
