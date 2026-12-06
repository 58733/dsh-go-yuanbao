// 全部功能里的增量分组：全部以官方 FeatureItem / FeatureSection 形式内嵌，
// 不注册 dshGo 插件、不出现在「插件」页、不改任何官方 UI 文件。
//
// 口径：
//  - 3D 工作台（基于已生成产物）与 3D 空间（从零搭建）是两个独立模块，绝不合并。
//  - 云端 = 本机部署 -> 外部能力注入虚拟内存 -> 系统调度编辑；不是自填配置的面板。
//  - 风格统一 = AI 出方案后统一套用，不是生成指示词。
//  - 连续文本输出 = 单轮到限 1~3 秒接下一轮，带记忆续写。
//  - 之前以插件形式新增的能力全部保留，统一收进「扩展与归位」。
import 'package:flutter/material.dart';

import '../../common/list_page_row.dart';
import '../../../l10n/l10n.dart' show L10n;
import '../../shell/page_frame.dart';
import '../../theme/app_icons.dart';
import '../feature_catalog.dart' show FeatureItem, FeatureSection;
import 'cloud_memory_page.dart';
import 'continuous_output_page.dart';
import 'fork_update_page.dart';
import 'generate_page.dart';
import 'lora_library_page.dart';
import 'space3d_endpoint.dart';
import 'space3d_page.dart';
import 'space3d_works_page.dart';
import 'studio3d_page.dart';
import 'style_apply_page.dart';

String _t(String s) => s;

/// 之前新增能力的统一归位页：官方壳、官方行组件，不另起一套界面。
class ForkExtrasPage extends StatelessWidget {
  const ForkExtrasPage({super.key});

  @override
  Widget build(BuildContext context) {
    return AppPage.list(
      title: '扩展与归位',
      subtitle: const Text('之前的新增能力全部保留，不再以插件形式出现'),
      children: [
        ListPageCard(title: '一键装好 / 一键运行', children: [
          ListPageRow(
            icon: AppIcons.download,
            title: '应用扩展',
            subtitle: '自动列出可「扩展内存 / 稳定性」的官方向插件，按需启用',
          ),
          ListPageRow(
            icon: AppIcons.pluginInventory,
            title: '一条合并指令交给 AI',
            subtitle: '装完自检，不用逐个找、逐个发；不依赖未发布的包',
          ),
        ]),
        ListPageCard(title: '原有能力（官方原样保留）', children: [
          for (final r in const [
            ('模型与 API · 8 家 Provider', AppIcons.settings, '官方渠道页 · 含品牌图标（B 方案）'),
            ('工作区 / 文件 / Git', AppIcons.folder, '官方工作区页，未改'),
            ('终端 / 工具链', AppIcons.terminal, '官方终端页，未改'),
            ('Skills / 工具链 Prompt', AppIcons.code, '官方技能页，未改'),
            ('搜索 / 免费检索', AppIcons.search, '官方搜索，未改'),
            ('状态监听与诊断', AppIcons.chart, '官方诊断，未改'),
            ('通知栏应答', AppIcons.play, '官方通知，未改'),
            ('会话备份 / 分享链接', AppIcons.cloud, '官方端到端加密分享，未改'),
            ('日常 / 专家模式', AppIcons.expand, '官方 app_mode_state，未改'),
            ('实时网页预览', AppIcons.video, '官方预览 WebView，3D 画布就跑在这里'),
            ('插件市场（24 个官方）', AppIcons.plugin, '插件页恢复官方原样，本 fork 不占用'),
          ])
            ListPageRow(icon: r.$2, title: r.$1, subtitle: r.$3),
        ]),
      ],
    );
  }
}

/// 追加到官方 featureSections 末尾的分组。
final forkSections = <FeatureSection>[
  FeatureSection('3D', [
    FeatureItem.localized(
      id: 'fork-studio3d',
      title: (L10n _) => _t('3D 工作台'),
      summary: (L10n _) => _t('基于 AI 已生成的图片 / 视频 · 拖人形 / 换背景 / 360°'),
      icon: AppIcons.generateImage,
      native: (id) => const Studio3dPage(),
    ),
    FeatureItem.localized(
      id: 'fork-space3d',
      title: (L10n _) => _t('3D 空间'),
      summary: (L10n _) => _t('从骨骼开始逐层搭建 · 动漫素材库 · App 内预览'),
      icon: AppIcons.generateMedia,
      // pageForId 把当前对话的 sessionId 传进来：从对话里的
      // dshgo://open/fork-space3d 点进来就能实时看 AI 搭建、直接改思路。
      native: (id) => Space3dPage(sessionId: id),
    ),
    FeatureItem.localized(
      id: 'fork-space3d-resume',
      title: (L10n _) => _t('继续当前进度'),
      summary: (L10n _) => _t('对话中断 / 到限后从自动快照接着做 · 不重来'),
      icon: AppIcons.artifacts,
      native: (id) => Space3dPage(sessionId: id, resume: true),
    ),
    FeatureItem.localized(
      id: 'fork-space3d-works',
      title: (L10n _) => _t('3D 空间 · 历史作品'),
      summary: (L10n _) => _t('看历史作品 · 转发到新对话继续生成视频或搭建'),
      icon: AppIcons.artifacts,
      native: (id) => const Space3dWorksPage(),
    ),
  ]),
  FeatureSection('系统与输出', [
    FeatureItem.localized(
      id: 'fork-cloud-memory',
      title: (L10n _) => _t('云端'),
      summary: (L10n _) => _t('注入可观虚拟内存，供本地系统调度编辑'),
      icon: AppIcons.cloud,
      native: (id) => const CloudMemoryPage(),
    ),
    FeatureItem.localized(
      id: 'fork-style-apply',
      title: (L10n _) => _t('风格统一'),
      summary: (L10n _) => _t('AI 出方案后整体套用 · 不生成指示词'),
      icon: AppIcons.color,
      native: (id) => const StyleApplyPage(),
    ),
    FeatureItem.localized(
      id: 'fork-continuous-output',
      title: (L10n _) => _t('连续文本输出'),
      summary: (L10n _) => _t('单轮到限 1~3 秒接下一轮，带记忆续写'),
      icon: AppIcons.regenerate,
      native: (id) => const ContinuousOutputPage(),
    ),
    FeatureItem.localized(
      id: 'fork-update',
      title: (L10n _) => _t('二创版本更新'),
      summary: (L10n _) => _t('官方同款界面 · 探索最新版本 · App 内下载安装'),
      icon: AppIcons.download,
      native: (id) => const ForkUpdatePage(),
    ),
  ]),
  FeatureSection('图像与风格', [
    FeatureItem.localized(
      id: 'fork-lora-library',
      title: (L10n _) => _t('风格库'),
      summary: (L10n _) => _t('大量免费风格 · 下载后真识别 · 多选挂载'),
      icon: AppIcons.color,
      native: (id) => const LoraLibraryPage(),
    ),
    FeatureItem.localized(
      id: 'fork-generate-image',
      title: (L10n _) => _t('生成图片'),
      summary: (L10n _) => _t('指示词 + 选中风格 · 实时状态 · 软件内直接预览'),
      icon: AppIcons.generateImage,
      native: (id) => const GenerateImagePage(),
    ),
  ]),
  FeatureSection('扩展与归位', [
    FeatureItem.localized(
      id: 'fork-extras',
      title: (L10n _) => _t('扩展与归位'),
      summary: (L10n _) => _t('一键装好 / 原有 11 项能力，全部保留'),
      icon: AppIcons.download,
      native: (id) => const ForkExtrasPage(),
    ),
  ]),
];
