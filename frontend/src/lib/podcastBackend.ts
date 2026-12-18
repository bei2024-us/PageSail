import { podcastVoices } from './ttsPreferences';

// Production builds always use the device-authenticated business API.
export const isDevicePodcast = import.meta.env?.VITE_PODCAST_BACKEND === 'device';
export const isClientPodcast = isDevicePodcast;
export const podcastOwner = (docId: string) => docId;
function hostName(id: string) {
  const voice = podcastVoices.find(v => v.id === id);
  return voice ? `${voice.name}（${voice.id}）` : id;
}

export function describePodcast(hostA: string, hostB: string) {
  if (isDevicePodcast) return '使用系统中文离线音色，在本机生成本篇对谈。';
  const hosts = `${hostName(hostA)}和${hostName(hostB)}`;
  return `${hosts}将一起为你解读这篇文章。`;
}
