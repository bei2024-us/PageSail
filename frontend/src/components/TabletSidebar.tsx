import { useShallow } from 'zustand/react/shallow';
import { useState } from 'react';
import { Aperture, BookOpen, FileText, Link, Files, Network, Layers, HardDrive, SlidersHorizontal, Info, Moon, Sun, PanelLeft } from 'lucide-react';
import type { AppView } from '../lib/navigation';
import { filterDocumentsByActiveCategory } from '../lib/document-category';
import { readHiddenDocumentIds } from '../offline/hiddenDocuments';
import { useAppStore } from '../store/useAppStore';

const categories = [['全部', BookOpen], ['文本类', FileText], ['链接类', Link], ['文件类', Files]] as const;
const destinations = [['tree', '知识图谱', Network], ['archive', '思想织锦', Layers], ['resources', '资源管理', HardDrive], ['settings', '偏好设置', SlidersHorizontal]] as const;

export function TabletSidebar({ view, navigate, about, collapsed, onCollapse }: {
  collapsed: boolean; onCollapse: (collapsed: boolean) => void; view: AppView; navigate: (view: AppView) => void; about: () => void;
}) {
  const [sliding, setSliding] = useState(false);
  const setCollapsed = (value: boolean) => { setSliding(true); onCollapse(value); };
  const {
    documents,
    activeCategory,
    setCategory,
    toggleTheme,
    theme,
    isDrawerOpen,
    setDrawerOpen,
  } = useAppStore(useShallow((state) => ({
    documents: state.documents,
    activeCategory: state.activeCategory,
    setCategory: state.setCategory,
    toggleTheme: state.toggleTheme,
    theme: state.theme,
    isDrawerOpen: state.isDrawerOpen,
    setDrawerOpen: state.setDrawerOpen,
  })));
  const hidden = new Set(readHiddenDocumentIds());
  const visible = documents.filter(doc => !hidden.has(doc.id));
  const current = view === 'restore' || view === 'audio-resources' ? 'resources' : view;
  const closeDrawer = () => setDrawerOpen(false);
  return <>
    <button data-open={isDrawerOpen} tabIndex={-1} className="tablet-drawer-shade" aria-label="关闭抽屉" onClick={closeDrawer} />
    <button className="sidebar-reopen" data-visible={collapsed && !isDrawerOpen} aria-label="展开侧边栏" onClick={() => setCollapsed(false)}><Aperture size={24}/></button>
    <aside data-sliding={sliding} onTransitionEnd={e => { if (e.target === e.currentTarget && e.propertyName === 'transform') setSliding(false); }} data-open={isDrawerOpen} className="tablet-sidebar" data-collapsed={collapsed && !isDrawerOpen} aria-label="主导航">
    <button aria-expanded={!collapsed || isDrawerOpen} aria-label='收起侧边栏' onClick={() => isDrawerOpen ? closeDrawer() : setCollapsed(!collapsed)}>
      <Aperture size={24}/><span className="nav-brand">页航<small>PageSail</small></span><PanelLeft size={20}/>
    </button>
      <h2>资料库</h2>
      {categories.map(([name, Icon]) => <button key={name} aria-pressed={view === 'home' && name === activeCategory}
        onClick={() => { closeDrawer(); setCategory(name); navigate('home'); }}>
        <Icon size={20}/>{name === '全部' ? '全部文档' : name}<small>{filterDocumentsByActiveCategory(visible, name).length}</small>
      </button>)}
      <h2>探索</h2>
      {destinations.map(([target, label, Icon]) => <div key={target}>
        {target === 'resources' && <h2>管理</h2>}
        <button aria-current={current === target ? 'page' : undefined} onClick={() => { closeDrawer(); navigate(target); }}><Icon size={20}/>{label}</button>
      </div>)}
      <button onClick={() => { closeDrawer(); about(); }}><Info size={20}/>关于页航</button>
      <button className="sidebar-theme" aria-pressed={theme === 'dark'} onClick={toggleTheme}>外观<span className="theme-track"><span>{theme === 'dark' ? <Moon size={13}/> : <Sun size={13}/>}</span></span></button>
  </aside></>;
}
