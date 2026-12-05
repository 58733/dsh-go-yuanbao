
// 3D 工作台（独立模块）：只处理 AI 已经生成好的图片 / 视频产物。
// 不从零搭建、不做骨骼；拖人形 / 换背景 / 360° 都在这个产物之上。
import { searchAssets } from './space3d.js';

export function openStudio({ artifact = null, host = null } = {}) {
  return {
    id: `studio-${Date.now().toString(36)}`, artifact, host,
    figure: null, backdrop: { kind: 'solid' }, orbit: 0,
  };
}

export function setBackdrop(studio, { kind = 'solid', ref = null } = {}) {
  studio.backdrop = { kind, ref };
  const presets = searchAssets({ layer: 'backdrop', query: kind === 'solid' ? '纯色' : '', limit: 8 });
  return { ok: true, backdrop: studio.backdrop, presets };
}

export function placeFigure(studio, { x = 0.5, y = 0.5, assetId = null } = {}) {
  studio.figure = { x, y, assetId };
  return { ok: true, figure: studio.figure };
}

export function orbit(studio, deg) { studio.orbit = deg % 360; return { ok: true, orbit: studio.orbit }; }

export function exportMotion(studio, template = '360° 展示') {
  return { ok: true, template, source: 'studio', note: '成片在 App 内预览，不打包外发' };
}
