// 3D 空间历史作品：从工具集点「3D 空间」进来就能看历史作品，
// 一键把作品转发到新对话继续生成视频 / 搭建。
// 全部用官方 AppPage.list / ListPageCard / ListPageRow / AppIcons；
// 零浮层、零原生对话框：转发提示词直接内联成页面里的一行，和官方一模一样。
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show Clipboard, ClipboardData;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../common/list_page_row.dart';
import '../../../runtime/runtime_state.dart' show localRuntimeProvider;
import '../../shell/page_frame.dart';
import '../../theme/app_icons.dart';

class Space3dWork {
  const Space3dWork(this.id, this.title, this.savedAt, this.layers, this.motion);
  final String id, title;
  final int savedAt;
  final int layers;
  final String? motion;
}

/// 与官方 LocalWebScreen 一致：本机引擎的请求要带 ?token=<st.token>。
({String base, String token}) _endpoint(WidgetRef ref) {
  final st = ref.read(localRuntimeProvider).status;
  final base = st.baseUrl?.replaceAll(RegExp(r'/+$'), '') ?? '';
  final token = st.token ?? '';
  return (base: base, token: token);
}
String _auth(WidgetRef ref) {
  final e = _endpoint(ref);
  return e.token.isEmpty ? '' : '?token=${Uri.encodeComponent(e.token)}';
}

final space3dWorksProvider = FutureProvider<List<Space3dWork>>((ref) async {
  final e = _endpoint(ref);
  if (e.base.isEmpty || e.token.isEmpty) return const <Space3dWork>[];
  final client = HttpClient()..connectionTimeout = const Duration(seconds: 6);
  try {
    final req = await client.getUrl(Uri.parse('${e.base}/dsh-go/fork/space3d/api/works${_auth(ref)}'));
    final res = await req.close();
    if (res.statusCode != 200) return const <Space3dWork>[];
    final body = await res.transform(utf8.decoder).join();
    final list = (jsonDecode(body) as List).cast<Map<String, Object?>>();
    return [
      for (final w in list)
        Space3dWork(
          w['id'] as String? ?? '',
          w['title'] as String? ?? '未命名',
          (w['savedAt'] as num?)?.toInt() ?? 0,
          (w['layers'] as List?)?.where((l) => (l as Map)['done'] == true).length ?? 0,
          w['motion'] as String?,
        ),
    ];
  } catch (_) {
    return const <Space3dWork>[]; // 引擎未起 / 无历史：如实空态，不伪造
  } finally {
    client.close(force: true);
  }
});

Future<String?> _forward(WidgetRef ref, String id) async {
  final e = _endpoint(ref);
  if (e.base.isEmpty || e.token.isEmpty) return null;
  final client = HttpClient()..connectionTimeout = const Duration(seconds: 6);
  try {
    final req = await client.getUrl(Uri.parse('${e.base}/dsh-go/fork/space3d/api/forward?id=${Uri.encodeComponent(id)}&token=${Uri.encodeComponent(e.token)}'));
    final res = await req.close();
    if (res.statusCode != 200) return null;
    final body = await res.transform(utf8.decoder).join();
    return (jsonDecode(body) as Map<String, Object?>)['prompt'] as String?;
  } catch (_) {
    return null;
  } finally {
    client.close(force: true);
  }
}

class Space3dWorksPage extends ConsumerStatefulWidget {
  const Space3dWorksPage({super.key});

  @override
  ConsumerState<Space3dWorksPage> createState() => _Space3dWorksPageState();
}

class _Space3dWorksPageState extends ConsumerState<Space3dWorksPage> {
  String? _forwardText;
  String? _forwardTitle;

  @override
  Widget build(BuildContext context) {
    final works = ref.watch(space3dWorksProvider);
    return AppPage.list(
      title: '3D 空间 · 历史作品',
      subtitle: const Text('做完随时回来看；转发到新对话接着生成视频或搭建'),
      children: [
        if (_forwardText != null)
          ListPageCard(title: '转发提示词 · 已复制到剪贴板', children: [
            ListPageRow(
              icon: AppIcons.article,
              title: _forwardTitle ?? '历史作品',
              subtitle: _forwardText!,
              subtitleMaxLines: 4,
            ),
            ListPageRow(
              icon: AppIcons.download,
              title: '粘贴到新对话即可',
              subtitle: '不改动当前对话；作品设定会被带过去',
            ),
          ]),
        ListPageCard(
          title: '作品',
          children: [
            if (works.isLoading)
              const ListPageRow(icon: AppIcons.refresh, title: '读取中…'),
            if (works.hasError || (!works.isLoading && (works.value ?? const []).isEmpty))
              const ListPageRow(
                icon: AppIcons.artifacts,
                title: '还没有历史作品',
                subtitle: '在 3D 空间里点「保存为历史作品」后会出现在这里',
              ),
            for (final w in (works.value ?? const <Space3dWork>[]))
              ListPageRow(
                icon: AppIcons.generateMedia,
                title: w.title,
                subtitle: '${w.layers} 层已完成${w.motion != null ? ' · ${w.motion}' : ''}',
                onTap: () async {
                  final text = await _forward(ref, w.id);
                  if (!mounted) return;
                  if (text != null) {
                    await Clipboard.setData(ClipboardData(text: text));
                    setState(() { _forwardText = text; _forwardTitle = w.title; });
                  } else {
                    setState(() { _forwardText = '引擎未就绪，暂时拿不到转发提示词'; _forwardTitle = w.title; });
                  }
                },
              ),
          ],
        ),
        ListPageCard(title: '说明', children: const [
          ListPageRow(
            icon: AppIcons.plugin,
            title: '与「3D 工作台」分开',
            subtitle: '历史作品只属于 3D 空间；工作台处理的是已生成的图片 / 视频产物',
          ),
          ListPageRow(
            icon: AppIcons.cloud,
            title: '不落外部文件',
            subtitle: '作品存在本机运行树里，不压缩、不上传、不转发到别处',
          ),
        ]),
      ],
    );
  }
}
