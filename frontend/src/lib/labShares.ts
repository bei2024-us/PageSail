import { v4 as uuidv4 } from 'uuid';
import { getOrCreateDeviceUUID } from '../utils/device';
import type { DocumentItem } from '../types/document';

const key = () => 'pagesail.lab.shares:' + getOrCreateDeviceUUID();
export const shareExample = '分享摘录 · 迟到的请求\n\n如果只允许再补一行日志，应该记录每次回填缓存的时刻和读取到的价格版本。这样可以找到最后一次覆盖缓存的请求。\n\nhttps://example.org/notes/cache';

export function readLabShares(): DocumentItem[] {
  try {
    const docs = JSON.parse(localStorage.getItem(key()) || '[]');
    return Array.isArray(docs) ? docs.filter(doc => doc?.device_uuid === getOrCreateDeviceUUID()) : [];
  } catch {
    return [];
  }
}

export function saveLabShare(draft: { title: string; raw_content: string }) {
  const previous = readLabShares();
  const existing = previous.find(doc => doc.raw_content === draft.raw_content);
  if (existing) return existing.id;
  const id = uuidv4();
  localStorage.setItem(key(), JSON.stringify([{
    ...draft, id, device_uuid: getOrCreateDeviceUUID(),
    document_type: 'text', parse_status: 'ready', created_at: new Date().toISOString(),
  }, ...previous]));
  return id;
}

export function mediaExamples(): DocumentItem[] {
  const base = {device_uuid:getOrCreateDeviceUUID(), created_at:'2026-03-02T09:00:00Z', parse_status:'ready'};
  return [
    {...base,id:'lab-voice',title:'课堂转写示例 · 写作课', document_type:'voice_note',
      raw_content:'【语音速记】\n【ASR转写】\n写节日时，先写一件具体的事。比如，外婆每年把第一只粽子留给谁？再谈传统文化的传承。'},
    {...base,id:'lab-figure',title:'图文示例 · 水的旅行',document_type:'markdown',
      raw_content:'水的旅行\n\n水从地表进入空气，又以雨雪的形式回到地面。请对照图中的箭头，解释每一步。\n\n![水循环示意图 · 蒸发、凝结和降水](/water-cycle.svg)',
      image_assets:[{image_url:'/water-cycle.svg',caption:'水循环示意图 · 蒸发、凝结和降水',page_index:0,index:0}]},
  ];
}
