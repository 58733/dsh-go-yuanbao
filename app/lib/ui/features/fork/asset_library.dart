
// 3D 空间素材库：读取 app/assets/space3d/catalog.json（紧凑索引），
// 运行时展开为参数化动漫素材。AI 搜索与用户上传的素材以同一 schema 并入。
// 不存二进制贴图、不打包转发、实拍素材默认不收录。
import 'dart:convert';
import 'package:flutter/services.dart' show rootBundle;

class Space3dAsset {
  const Space3dAsset({
    required this.id, required this.layer, required this.name,
    required this.base, required this.qualifier, required this.palette,
    required this.axes, required this.params, required this.source,
  });
  final String id, layer, name, base, qualifier, palette;
  final List<String> axes;
  final Map<String, Object?> params;
  final String source; // builtin | ai-search | user-upload

  bool get emissive => params['emissive'] == true;
  bool get translucent => (params['opacity'] as num? ?? 1) < 1;
  bool get zeroGravity => (params['gravity'] as num? ?? 1) == 0;
  bool get physics => params['physics'] == true;
}

class Space3dCatalog {
  Space3dCatalog._(this.layers, this.layerLabels, this.layerAxes,
      this.bases, this.qualifiers, this.palettes, this.rows);

  final List<String> layers;
  final Map<String, Map<String, String>> layerLabels;
  final Map<String, List<String>> layerAxes;
  final List<String> bases, qualifiers, palettes;
  final List<List<int>> rows;

  static Space3dCatalog? _cache;
  static Future<Space3dCatalog> load() async {
    final c = _cache;
    if (c != null) return c;
    final raw = await rootBundle.loadString('assets/space3d/catalog.json');
    final j = jsonDecode(raw) as Map<String, Object?>;
    final d = j['dict'] as Map<String, Object?>;
    Space3dCatalog cat(d);
    _cache = cat;
    return cat;
  }

  Space3dCatalog(Map<String, Object?> d)
      : layers = (d['layers'] as List).cast<String>(),
        layerLabels = (d['layerLabels'] as Map).map(
            (k, v) => MapEntry(k as String, (v as Map).cast<String, String>())),
        layerAxes = (d['layerAxes'] as Map).map(
            (k, v) => MapEntry(k as String, (v as List).cast<String>())),
        bases = (d['bases'] as List).cast<String>(),
        qualifiers = (d['qualifiers'] as List).cast<String>(),
        palettes = (d['palettes'] as List).cast<String>(),
        rows = <List<int>>[];

  int get count => rows.length;

  /// 把一行紧凑索引展开成完整素材定义。
  Space3dAsset expand(List<int> r) {
    final layer = layers[r[0]], base = bases[r[1]], q = qualifiers[r[2]], pal = palettes[r[3]];
    final f = r[4];
    final layerZh = layerLabels[layer]?['zh'] ?? layer;
    return Space3dAsset(
      id: '$layer-${r[1]}-${r[2]}-${r[3]}',
      layer: layer,
      name: '$layerZh · $pal · $q · $base',
      base: base, qualifier: q, palette: pal,
      axes: layerAxes[layer] ?? const <String>[],
      params: <String, Object?>{
        'tint': pal, 'finish': q,
        'roughness': (r[1] * 7 % 100) / 100,
        'gloss': (base.length * 11 % 100) / 100,
        'opacity': (f & 2) != 0 ? 0.62 : 1.0,
        'emissive': (f & 1) != 0,
        'gravity': (f & 4) != 0 ? 0.0 : 1.0,
        'physics': (f & 8) != 0,
        'celShaded': (f & 16) != 0,
        'style': 'anime', 'realistic': false,
        'source': 'builtin', 'gen': 'procedural',
      },
      source: 'builtin',
    );
  }

  /// 按层 / 关键词检索；全库动漫向。
  List<Space3dAsset> search({String? layer, String? query, int limit = 60}) {
    final q = query?.trim() ?? '';
    final out = <Space3dAsset>[];
    for (final r in rows) {
      if (layer != null && layers[r[0]] != layer) continue;
      if (q.isNotEmpty) {
        final a = expand(r);
        if (!a.name.contains(q) && !a.base.contains(q) && !a.qualifier.contains(q) && !a.palette.contains(q)) continue;
        out.add(a);
      } else {
        out.add(expand(r));
      }
      if (out.length >= limit) break;
    }
    return out;
  }
}
