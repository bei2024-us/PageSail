export type Folder = {id:string; name:string};
export type Filing = {folders:Folder[]; locations:Record<string,string>};

export function loadFiling(key:string, initial:Filing): Filing {
  const saved = localStorage.getItem(key);
  if (!saved) return initial;
  const value = JSON.parse(saved);
  if (!Array.isArray(value.folders) || value.folders.some((f:Folder) =>
    !f || typeof f.id !== 'string' || typeof f.name !== 'string') ||
    !value.locations || typeof value.locations !== 'object') throw Error('文件夹数据不可用');
  return value;
}

export function fileItems(state:Filing, ids:string[], target:string): Filing {
  if (target && !state.folders.some(f=>f.id===target)) throw Error('找不到该文件夹');
  const locations = {...state.locations};
  for (const id of ids) {
    if (target) locations[id] = target;
    else delete locations[id];
  }
  return {...state, locations};
}

export function removeFolder(state:Filing, id:string): Filing {
  return {
    folders:state.folders.filter(f=>f.id!==id),
    locations:Object.fromEntries(Object.entries(state.locations).filter(([,folder])=>folder!==id)),
  };
}

export function nameFolder(state:Filing, id:string, input:string): Filing {
  const name = input.trim();
  if (!name) throw Error('请输入文件夹名称');
  if (['待整理','全部资料'].includes(name) || state.folders.some(f =>
    f.id!==id && f.name.toLocaleLowerCase()===name.toLocaleLowerCase())) throw Error('这个名称已经使用了');
  const folders = state.folders.some(f=>f.id===id)
    ? state.folders.map(f=>f.id===id ? {id,name} : f) : [...state.folders,{id,name}];
  return {...state,folders};
}
