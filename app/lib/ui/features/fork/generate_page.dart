// 生成图片：不依赖官方 dsh-media 插件是否装得上、不依赖模型是否支持工具调用。
// 指示词 + 已选风格 → 引擎按请求传 loras → 工作区落图 → App 内 WebView 直接看。
// 端点由环境注入；缺端点或端点不支持 loras 时显式提示，绝不假装出图成功。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../common/list_page_row.dart';
import '../../shell/page_frame.dart';
import '../../theme/app_icons.dart';
import 'space3d_endpoint.dart';
import '../../web/web_view_page.dart';

class GenerateImagePage extends ConsumerWidget {
  const GenerateImagePage({super.key, this.endpoint});
  final Space3dEndpoint? endpoint;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final ep = endpoint ?? ref.watch(space3dEndpointProvider);
    if (ep == null) return forkEngineOffline('生成图片');
    void open() => Navigator.of(context).push(MaterialPageRoute<void>(
          builder: (_) => WebViewPage(
            url: ep.page('generate'),
            title: '生成图片',
            subtitle: '指示词 + 风格 · 实时状态',
            dshWeb: false,
            allowOpenExternal: false,
            externalDisabledReason: '生成与预览在本机引擎内完成',
          ),
        ));
    return AppPage.list(
      title: '生成图片',
      subtitle: const Text('指示词与风格一起交给图像服务'),
      children: [
        ListPageCard(title: '生成', children: [
          ListPageRow(
            icon: AppIcons.generateImage,
            title: '打开生成页',
            subtitle: '写指示词、看已选风格、实时状态、结果直接预览',
            onTap: open,
          ),
          ListPageRow(
            icon: AppIcons.color,
            title: '去风格库',
            subtitle: '先挑风格再回来；也可把 /image 风格=… 指令直接粘进对话',
            onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(
              builder: (_) => WebViewPage(
                url: ep.page('lora'),
                title: '风格库',
                subtitle: '免费风格 · 真识别 · 多选挂载',
                dshWeb: false,
                allowOpenExternal: false,
                externalDisabledReason: '下载与识别在本机引擎内完成',
              ),
            )),
          ),
        ]),
        ListPageCard(title: '如实说明', children: [
          ListPageRow(
            icon: AppIcons.cloud,
            title: '端点由环境注入',
            subtitle: '不让用户手填 endpoint / Key；缺少端点时会明确提示，不假装出图',
          ),
          ListPageRow(
            icon: AppIcons.color,
            title: '权重真生效才叫生效',
            subtitle: '不支持 loras 时不静默拼触发词；「仅提示词」会标注权重未生效',
          ),
        ]),
      ],
    );
  }
}
