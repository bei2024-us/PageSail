import type { AestheticId, ArtworkSetId, ArtworkSlotId } from '../types/models';

export interface ArtworkMeta {
  slot: ArtworkSlotId;
  label: string;
  usage: string;
  aspect: string;
}

export interface ArtworkSetMeta {
  id: ArtworkSetId;
  name: string;
  subtitle: string;
  description: string;
  accentSwatch: string;
}

export const AESTHETIC_PRESETS: {
  id: AestheticId;
  name: string;
  enName: string;
  desc: string;
  lightSwatch: string;
  accentSwatch: string;
  warmSwatch: string;
}[] = [
  {
    id: 'editorial',
    name: '温润纸感编辑风',
    enName: 'Editorial Paper & Ink',
    desc: '暖米书页底色 · 深海墨青主色 · 赭石微点缀',
    lightSwatch: '#FAF7F2',
    accentSwatch: '#1B4D5C',
    warmSwatch: '#B4693E',
  },
  {
    id: 'swiss',
    name: '极简瑞士工具风',
    enName: 'Swiss Precision',
    desc: '冷白精密层级 · 钴蓝强调色 · 清晰网格秩序',
    lightSwatch: '#F7F8FA',
    accentSwatch: '#1D4ED8',
    warmSwatch: '#0F766E',
  },
  {
    id: 'maritime',
    name: '海图博物东方风',
    enName: 'Maritime Cartography',
    desc: '羊皮纸米底 · 经纬靛蓝 · 朱砂印章式点缀',
    lightSwatch: '#F4EFE4',
    accentSwatch: '#1E3A5F',
    warmSwatch: '#B84336',
  },
];

export const ARTWORK_SETS: ArtworkSetMeta[] = [
  {
    id: 'editorial',
    name: '套图 A · 版画水彩',
    subtitle: 'Editorial Print',
    description: '温润棉纸质感、深海墨青与暖琥珀水彩航行意象',
    accentSwatch: '#1B4D5C',
  },
  {
    id: 'swiss',
    name: '套图 B · 几何纸艺',
    subtitle: 'Swiss Paper Craft',
    description: '建筑感折叠白纸、冷静光影与精准钴蓝微边',
    accentSwatch: '#1D4ED8',
  },
  {
    id: 'maritime',
    name: '套图 C · 墨韵海图',
    subtitle: 'Ink Cartography',
    description: '古海图羊皮纸、靛蓝淡墨海浪与朱砂航标',
    accentSwatch: '#1E3A5F',
  },
];

export const ARTWORK_SLOTS: ArtworkMeta[] = [
  { slot: 'heroBanner', label: '首页领读横幅', usage: '书架首页顶部继续阅读主卡片', aspect: '16:9 宽幅' },
  { slot: 'audioCover', label: '伴读播客封面', usage: '播放器 & 音频资源管理封面', aspect: '1:1 方形' },
  { slot: 'mindsyncCover', label: '思想织锦封面', usage: '周期复盘归档 & 织锦播放封面', aspect: '1:1 方形' },
  { slot: 'emptyState', label: '空状态插画', usage: '空文件夹 / 无搜索命中 / 首次引导', aspect: '3:2 矩形' },
  { slot: 'exploreHeader', label: '探索氛围头图', usage: '知识探索 & 临时阅读顶部横幅', aspect: '16:9 宽幅' },
];

export const ARTWORK_PATHS: Record<ArtworkSetId, Record<ArtworkSlotId, string>> = {
  editorial: {
    heroBanner: '/artworks/editorial/hero-banner.png',
    audioCover: '/artworks/editorial/audio-cover.png',
    mindsyncCover: '/artworks/editorial/mindsync-cover.png',
    emptyState: '/artworks/editorial/empty-state.png',
    exploreHeader: '/artworks/editorial/explore-header.png',
  },
  swiss: {
    heroBanner: '/artworks/swiss/hero-banner.png',
    audioCover: '/artworks/swiss/audio-cover.png',
    mindsyncCover: '/artworks/swiss/mindsync-cover.png',
    emptyState: '/artworks/swiss/empty-state.png',
    exploreHeader: '/artworks/swiss/explore-header.png',
  },
  maritime: {
    heroBanner: '/artworks/maritime/hero-banner.png',
    audioCover: '/artworks/maritime/audio-cover.png',
    mindsyncCover: '/artworks/maritime/mindsync-cover.png',
    emptyState: '/artworks/maritime/empty-state.png',
    exploreHeader: '/artworks/maritime/explore-header.png',
  },
};

export const HANDWRITTEN_SCAN_PATH = '/artworks/shared/handwritten-note-scan.png';
