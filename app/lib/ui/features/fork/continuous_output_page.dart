// 连续文本输出：模型单轮有输出上限，到限后 1~3 秒内自动准备好下一轮，
// 带着上轮记忆无缝续写。这里只做只读状态与「取回续写指令」，
// 不硬调未经确认的自动投递 API（避免运行时报错、也避免伪造「已自动发送」）。
// 全部官方组件，零浮层、零原生对话框。
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show Clipboard, ClipboardData;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../common/list_page_row.dart';
import '../../shell/page_frame.dart';
import '../../theme/app_icons.dart';
import '../../web/web_view_page.dart' show WebViewPage;
import 'space3d_endpoint.dart';

class ContinuousOutputPage extends ConsumerStatefulWidget {
  const ContinuousOutputPage({super.key, this.endpoint});

  final Space3dEndpoint? endpoint;

  @override
  ConsumerState<ContinuousOutputPage> createState() => _ContinuousOutputPageState();
}

class _ContinuousOutputPageState extends ConsumerState<ContinuousOutputPage> {
  bool _on = true;
  String? _instruction;
  String? _status;

  Uri _api(Space3dEndpoint ep, String path, {Map<String, String>? extra}) =>
      ep.page('continuous-output/api/$path', query: extra);

  Future<Map<String, Object?>?> _get(Space3dEndpoint ep, String path, {Map<String, String>? extra}) async {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 6);
    try {
      final req = await client.getUrl(_api(ep, path, extra: extra));
      final res = await req.close();
      if (res.statusCode != 200) return null;
      return jsonDecode(await res.transform(utf8.decoder).join()) as Map<String, Object?>;
    } catch (_) {
      return null;
    } finally {
      client.close(force: true);
    }
  }

  void _open(BuildContext context, Space3dEndpoint ep) {
    Navigator.of(context).push(MaterialPageRoute<void>(
      builder: (_) => WebViewPage(
        url: ep.page('continuous-output'),
        title: '连续文本输出',
        subtitle: '到限 1~3 秒接下一轮，带记忆续写',
        dshWeb: false,
        allowOpenExternal: false,
        externalDisabledReason: '轮次调度在本机引擎内完成',
      ),
    ));
  }

  @override
  Widget build(BuildContext context) {
    final ep = widget.endpoint ?? ref.watch(space3dEndpointProvider);
    if (ep == null) return forkEngineOffline('连续文本输出');
    return AppPage.list(
      title: '连续文本输出',
      subtitle: const Text('单轮到限自动续写'),
      children: [
        if (_instruction != null)
          ListPageCard(title: '续写指令 · 已复制到剪贴板', children: [
            ListPageRow(
              icon: AppIcons.article,
              title: '粘贴到当前对话即可无缝接上',
              subtitle: _instruction!,
              subtitleMaxLines: 4,
            ),
            ListPageRow(
              icon: AppIcons.refresh,
              title: '带上轮记忆',
              subtitle: '不重复已写内容、不另起总结、不丢未完结结构',
            ),
          ]),
        if (_status != null)
          ListPageCard(title: '状态', children: [
            ListPageRow(icon: AppIcons.chart, title: _status!, subtitle: '如实回报，不伪造自动发送'),
          ]),
        ListPageCard(title: '续写', children: [
          ListPageRow(
            icon: AppIcons.regenerate,
            title: '开启 / 查看状态',
            subtitle: '到限 1~3 秒生成续接计划，衔接上轮记忆',
            onTap: () => _open(context, ep),
          ),
          ListPageRow(
            icon: AppIcons.download,
            title: '取回续写指令并复制',
            subtitle: '引擎已备好时一键取回，粘贴到当前对话即接上下一轮',
            onTap: () async {
              final d = await _get(ep, 'plan');
              final text = d?['instruction'] as String?;
              if (!mounted) return;
              if (text == null) {
                setState(() => _status = '引擎未就绪，暂时拿不到续接计划');
                return;
              }
              await Clipboard.setData(ClipboardData(text: text));
              setState(() { _instruction = text; _status = '已取回并复制，粘贴到当前对话即可'; });
            },
          ),
          ListPageRow(
            icon: AppIcons.terminal,
            title: '轮次与衔接记录',
            subtitle: '每轮的记忆摘要、续写位置，可追溯',
            onTap: () => _open(context, ep),
          ),
        ]),
        ListPageCard(title: '说明', children: [
          ListPageRow(
            icon: AppIcons.pluginInventory,
            title: _on ? '自动准备：开' : '自动准备：关',
            subtitle: '开关只影响是否自动准备计划，不会把本页锁死',
            onTap: () async {
              final next = !_on;
              await _get(ep, 'toggle', extra: {'on': next ? '1' : '0'});
              if (mounted) setState(() => _on = next);
            },
          ),
          ListPageRow(
            icon: AppIcons.artifacts,
            title: '写在官方轮次调度之上',
            subtitle: '不改官方已有对话行为，只补到限后的续接计划',
          ),
        ]),
      ],
    );
  }
}
