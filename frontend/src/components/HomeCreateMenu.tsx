import { useState } from 'react';
import { Edit3, FileText, Link, Mic, Plus } from 'lucide-react';

const entries = [
  { panel: 'text', label: '文本速记', Icon: Edit3 },
  { panel: 'link', label: '粘贴网页链接', Icon: Link },
  { panel: 'file', label: '导入本地文档', Icon: FileText },
  { panel: 'voice', label: '闪录灵感', Icon: Mic },
] as const;

type Panel = typeof entries[number]['panel'];

export function HomeCreateMenu({ isDarkMode, onSelect }: { isDarkMode: boolean; onSelect: (panel: Panel) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="fixed bottom-8 right-6 z-50">
      <div id="home-create-menu" data-open={open} inert={!open}
        className={`create-menu absolute bottom-full right-0 mb-4 flex flex-col gap-2 rounded-[28px] border p-2.5 shadow-xl ${isDarkMode ? 'border-[#2C2C2E] bg-[#1C1C1E] text-gray-200' : 'border-white bg-white text-gray-700'}`}>
        {entries.map(({ panel, label, Icon }) => (
          <button key={panel} type="button" onClick={() => { setOpen(false); onSelect(panel); }}
            className={`flex items-center gap-3 rounded-2xl px-4 py-3.5 text-left transition-colors ${panel === 'voice'
              ? (isDarkMode ? 'mt-1 bg-[#2D1B4E]/50 text-[#D6BCFA] shadow-sm' : 'mt-1 bg-[#F4F0FF] text-[#6B46C1] shadow-sm')
              : (isDarkMode ? 'hover:bg-white/5' : 'hover:bg-black/5')}`}>
            <Icon className="h-4 w-4 shrink-0" />
            <span className="text-[13px] font-medium">{label}</span>
            {panel === 'link' && <span className={`ml-auto rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-gray-400 ${isDarkMode ? 'bg-gray-800' : 'bg-gray-100'}`}>Clip</span>}
          </button>
        ))}
      </div>
      <button type="button" aria-label="新建" aria-expanded={open} aria-controls="home-create-menu"
        onClick={() => setOpen(value => !value)}
        className={`create-trigger relative flex h-14 w-14 items-center justify-center rounded-full border transition-colors ${isDarkMode ? 'border-white/20 bg-[#E5E5EA] text-[#1C1C1E] shadow-[0_12px_30px_rgba(255,255,255,0.08)]' : 'border-gray-700/50 bg-[#2C2C2E] text-white shadow-[0_12px_30px_rgba(0,0,0,0.15)]'}`}>
        <Plus className="h-6 w-6 stroke-[1.5]" />
      </button>
    </div>
  );
}
