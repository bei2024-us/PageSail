export type Mode = 'stock' | 'bound';
export const strategies = {
  stock: ['读完再覆盖', '条件扣减，直接下单', '按更新结果下单'],
  bound: ['相等立即返回', '保留 mid 在左侧', '相等继续向左'],
};
export const code = {
  stock: [
    ['int seen = stock.read(id);','if (seen > 0) {','    stock.set(id, seen - 1);','    orders.insert(id);','}'],
    ['int seen = stock.read(id);','if (seen > 0) {','    stock.takeIfAvailable(id);','    orders.insert(id);','}'],
    ['int seen = stock.read(id);','if (seen > 0) {','    int rows = stock.takeIfAvailable(id);','    if (rows == 1) orders.insert(id);','}'],
  ],
  bound: [0,1,2].map(i => [
    'int lo = 0, hi = a.length;', 'while (lo < hi) {', '    int mid = lo + (hi - lo) / 2;',
    ...(i === 0 ? ['    if (a[mid] == x) return mid;'] : []),
    '    if (a[mid] < x) lo = mid' + (i === 1 ? ';' : ' + 1;'),
    '    else hi = mid;', '}', 'return lo;',
  ]),
};
export const schedules = ['ABAB','AABB','ABBA','BAAB','BABA','BBAA'];
export type Frame = {
  line: number; event: string; detail: string;
  stock?: number; orders?: number; reads?: Record<string,number>; actor?: string;
  lo?: number; hi?: number; mid?: number;
};
export type Trace = { frames: Frame[]; ok: boolean; outcome: string; why: string; clue: number; actual: number | null; expected: number };

export function runStock(initial: number, schedule: string, strategy: number): Trace {
  let stock = initial, orders = 0;
  const reads: Record<string, number> = {};
  const frames: Frame[] = [];
  function append(actor: string, line: number, event: string, detail: string) {
    frames.push({ actor, line, event, detail, stock, orders, reads: {...reads} });
  }
  append('', -1, '等待请求', '每个请求先读取一次，随后完成扣减与下单。');
  for (const actor of schedule) {
    if (!(actor in reads)) {
      reads[actor] = stock;
      append(actor, 0, actor + ' 读取库存', '局部变量 seen = ' + stock + '。此时还没有预留商品。');
      continue;
    }
    if (reads[actor] <= 0) {
      append(actor, 1, actor + ' 结束', '读取时已经售罄，不生成订单。');
      continue;
    }
    const before = stock;
    if (strategy === 0) stock = reads[actor] - 1;
    else if (stock > 0) stock--;
    const changed = before !== stock;
    append(actor, 2, actor + ' 尝试扣减', strategy === 0
      ? '按快照写回 ' + reads[actor] + ' − 1，库存从 ' + before + ' 变为 ' + stock + '。'
      : 'WHERE stock > 0，受影响行数为 ' + Number(changed) + '。');
    if (strategy !== 2 || changed) {
      orders++;
      append(actor, 3, actor + ' 创建订单', '订单总数变为 ' + orders + (changed ? '。' : '，但这次并没有扣掉库存。'));
    } else append(actor, 3, actor + ' 拒绝下单', '没有扣到库存，不创建订单。');
  }
  const ok = stock + orders === initial && stock >= 0;
  return { frames, ok, actual: orders, expected: Math.min(initial,2), clue: strategy === 1 ? 2 : 0,
    outcome: orders + ' 张订单 · 剩余 ' + stock + ' 件',
    why: ok ? '本次账实相符。换一种请求顺序，还能成立吗？'
      : strategy === 1 ? '扣减失败后仍然创建了订单。后端需要检查受影响行数。'
      : '两个请求读到了相同的旧值，第二次写入覆盖了第一次的结果。只检查库存是否非负会漏掉这个问题。' };
}

export function runBound(a: number[], x: number, strategy: number): Trace {
  let lo = 0, hi = a.length, actual: number | null = null;
  const found = a.findIndex(v => v >= x);
  const expected = found < 0 ? a.length : found;
  const frames: Frame[] = [{ line: 0, event: '初始化', detail: '候选区间是 [0, ' + hi + ')。', lo, hi }];
  const shift = strategy === 0 ? 1 : 0;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    const v = a[mid];
    frames.push({line:2, lo, hi, mid, event:'取中点 ' + mid, detail:'a[' + mid + '] = ' + v + '，目标值为 ' + x + '。'});
    if (!strategy && v === x) {
      actual = mid;
      frames.push({line:3, lo, hi, mid, event:'命中即返回 ' + mid, detail:'相等只能说明找到了一个匹配位置。'});
      break;
    }
    if (v < x) {
      if (strategy === 1 && mid === lo) {
        frames.push({line:3, lo, hi, mid, event:'区间不再缩小', detail:'lo 和 mid 相同。继续运行只会重复这一步，已暂停。'});
        break;
      }
      lo = mid + (strategy === 1 ? 0 : 1);
      frames.push({line:3+shift, lo, hi, mid, event:'移动左边界', detail:v + ' < ' + x + '，新的 lo 为 ' + lo + '。'});
    } else {
      hi = mid;
      frames.push({line:4+shift, lo, hi, mid, event:'移动右边界', detail:v + ' ≥ ' + x + '，把 hi 收到 ' + mid + '，继续检查左侧。'});
    }
  }
  if (lo === hi) {
    actual = lo;
    frames.push({line:6+shift, lo, hi, event:'返回 ' + lo, detail:'区间为空，返回左边界。'});
  }
  const ok = actual === expected;
  return {frames, ok, actual, expected, clue: actual === null ? 2 : 1,
    outcome: (actual === null ? '死循环' : '返回 ' + actual) + ' · 应为 ' + expected,
    why: ok ? '这一组与顺序扫描的答案一致。继续检查空数组、重复值和越界目标。'
      : actual === null ? '最后一个元素还在区间里，左边界原地踏步。' : '第一个满足条件的下标是 ' + expected + '。相等时过早返回，漏掉了左边的候选。' };
}

export type Example = { initial: number; schedule: string; a: number[]; x: number };
export const defaults: Example = {initial:1, schedule:'ABAB', a:[1,2,4,4,4,7,9], x:4};
export function simulate(mode: Mode, example: Example, strategy: number) {
  return mode === 'stock' ? runStock(example.initial,example.schedule,strategy) : runBound(example.a,example.x,strategy);
}
export function audit(mode: Mode, strategy: number) {
  const inputs: Example[] = [];
  if (mode === 'stock') {
    for (let initial = 0; initial <= 3; initial++)
      for (const schedule of schedules) inputs.push({...defaults,initial,schedule});
  } else {
    // Breadth first: the first failure has minimum length within this domain.
    let arrays: number[][] = [[]];
    for (let n = 0; n <= 6; n++) {
      for (const a of arrays) for (let x = -1; x <= 4; x++) inputs.push({...defaults,a,x});
      arrays = arrays.flatMap(a => [0,1,2,3].filter(v => !a.length || v >= a[a.length-1]).map(v => [...a,v]));
    }
  }
  const failures = inputs.filter(input => !simulate(mode,input,strategy).ok);
  return {total:inputs.length, failed:failures.length, first:failures[0]};
}

// Look for a contrasting outcome with one edit, not just a different test.
export function contrast(mode: Mode, input: Example, strategy: number) {
  const baseline = simulate(mode, input, strategy);
  const candidates: {example: Example; change: string}[] = [];
  if (mode === 'stock') {
    for (let i=0; i<3; i++) {
      const order = [...input.schedule];
      if (order[i] === order[i+1]) continue;
      [order[i], order[i+1]] = [order[i+1], order[i]];
      candidates.push({example:{...input, schedule:order.join('')}, change:'交换第 ' + (i+1) + '、' + (i+2) + ' 个操作'});
    }
    for (const initial of [input.initial-1,input.initial+1]) {
      if (initial >= 0 && initial <= 3) candidates.push({example:{...input,initial},change:'初始库存改为 ' + initial});
    }
  } else {
    const {a,x} = input;
    for (const target of [x-1,x+1]) {
      if (Math.abs(target) <= 999) candidates.push({example:{...input,x:target},change:'目标值改为 ' + target});
    }
    for (const [i,v] of a.entries()) {
      for (const val of new Set([v-1,v+1,x])) {
        if (val === v || Math.abs(val)>999 || val < a[i-1] || val > a[i+1]) continue;
        const copy = [...a];
        copy[i] = val;
        candidates.push({example:{...input,a:copy},change:'把下标 ' + i + ' 的值改为 ' + val});
      }
      candidates.push({example:{...input,a:a.filter((_,j)=>j!==i)},change:'删除下标 ' + i + ' 的元素'});
    }
    if (a.length < 10) candidates.push({example:{...input,a:[...a,x].sort((u,v)=>u-v)},change:'有序插入一个 ' + x});
  }
  return candidates.find(c => simulate(mode,c.example,strategy).ok !== baseline.ok);
}
