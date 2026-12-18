const extensions: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'text/markdown': 'md',
  'text/html': 'html',
};

export type Chunk = {chunk?: string; done: boolean};
export const sharedExtension = (mime = '') => Object.hasOwn(extensions, mime) ? extensions[mime] : '';

const aliases: Record<string,string> = {
  'application/x-pdf':'application/pdf',
  'application/mspowerpoint':'application/vnd.ms-powerpoint',
  'application/ppt':'application/vnd.ms-powerpoint',
};
const generic = new Set(['', '*/*','application/octet-stream','application/zip','application/x-zip-compressed']);
function canonical(value = '') {
  const type = (value || '').split(';')[0].trim().toLowerCase();
  return Object.hasOwn(aliases,type) ? aliases[type] : type;
}

export function describeShare({mime,providerMime,name}: {mime?:string; providerMime?:string; name?:string}) {
  const label = (name || '').split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069:*?"<>|]/g,'').trim().replace(/^\.+/,'');
  const suffix = label.match(/\.([^.]+)$/)?.[1].toLowerCase();
  const ext = suffix === 'jpeg' ? 'jpg' : suffix === 'markdown' ? 'md' : suffix;
  const declared = canonical(mime);
  const type = generic.has(declared) ? canonical(providerMime) : declared;
  if ([declared,type].some(t => t === 'application/zip' || t === 'application/x-zip-compressed')
      && ext !== 'pptx' && ext !== 'docx') return null;
  const resolved = generic.has(type)
    ? Object.keys(extensions).find(key => extensions[key] === ext) || ''
    : type;
  const expected = sharedExtension(resolved);
  if (!expected || (ext && ext !== expected)) return null;
  const stem = (suffix ? label.slice(0,-suffix.length-1) : label).trim();
  const safeName = stem ? Array.from(stem).slice(0,75).join('') + '.' + (suffix || expected) : '';
  return {mime:resolved, name:safeName, extension:expected};
}

export async function readShareFile(mime: string, read: () => Promise<Chunk>, name = '') {
  const ext = sharedExtension(mime);
  if (!ext) throw new Error('unsupported');
  const parts: BlobPart[] = [];
  let size = 0;
  for (;;) {
    const {chunk, done} = await read();
    if (done) break;
    if (!chunk) throw new Error('unreadable');
    const bytes = Uint8Array.from(atob(chunk), ch => ch.charCodeAt(0));
    size += bytes.length;
    if (size > 25 * 1024 * 1024) throw new Error('oversize');
    parts.push(bytes);
  }
  if (!size) throw new Error('empty');
  return new File(parts, name || '分享文件-' + Date.now() + '.' + ext, {type: mime});
}
