// App ↔ 本机引擎的接线点。3D 画布、素材与编排都跑在 App 自带的本机引擎里，
// 页面用 App 内 WebView 直接打开本地地址：不生成文件、不压缩、不外发。
//
// 认证与官方 LocalWebScreen 完全一致：URL 里带 ?token=<st.token>，由官方
// connection.requestRejection 认。端口、token 都来自官方运行时状态，不写死。
// 页面内同源 fetch 由每个 HTML 顶部的 boot 脚本自动补同一个 token。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../runtime/runtime_state.dart' show localRuntimeProvider;
import '../../common/list_page_row.dart';
import '../../shell/page_frame.dart';
import '../../theme/app_icons.dart';

class Space3dEndpoint {
  const Space3dEndpoint(this.baseUrl, this.token);
  final String baseUrl; // 由 st.baseUrl 给出，例 http://127.0.0.1:<动态端口>
  final String token;   // 由 st.token 给出，与官方 DSH Web 同一凭据

  Uri page(String path, {Map<String, String>? query}) => Uri.parse(
      '${baseUrl.replaceAll(RegExp(r'/+$'), '')}/dsh-go/fork/$path').replace(
      queryParameters: <String, String>{
        ...?query,
        if (token.isNotEmpty) 'token': token,
      });

  Uri get studio => page('studio3d');
  Uri get space => page('space3d');
  Uri asset(String id) => page('asset', query: {'id': id});
}

/// 官方 WebViewPage 的统一打开方式（由页面调用，保持 App 内预览）。
typedef OpenLocalPage = void Function(BuildContext context, Uri url, String title);

/// 从官方本机运行时状态解析端点；引擎没起来 / 还没发 token 就是 null，
/// 页面显示官方风空态，不回退到任何写死地址、不伪造画面。
final space3dEndpointProvider = Provider<Space3dEndpoint?>((ref) {
  final st = ref.watch(localRuntimeProvider).status;
  final base = st.baseUrl;
  final token = st.token;
  return (base == null || base.isEmpty || token == null || token.isEmpty)
      ? null
      : Space3dEndpoint(base, token);
});

/// 5 个增量页共用的「引擎未就绪」空态：纯官方组件，零浮层、零原生控件。
Widget forkEngineOffline(String title) => AppPage.list(
      title: title,
      subtitle: const Text('本机引擎未就绪'),
      children: const [
        ListPageCard(children: [
          ListPageRow(
            icon: AppIcons.engineStarting,
            title: '启动本机引擎后再进来',
            subtitle: '页面与接口同源，用官方运行时给的地址和凭据；不连写死端口、不显示假画面',
          ),
          ListPageRow(
            icon: AppIcons.refresh,
            title: '官方功能不受影响',
            subtitle: '这一项只是新增能力，原有工具与界面全部保留',
          ),
        ]),
      ],
    );
