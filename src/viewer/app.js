// The page reads one graph.json (or the copy baked into an exported file) and only filters and draws it.
(async function () {
  const data = window.__GRAPH__ || (await (await fetch('graph.json')).json());
  const ru = /^ru\b/i.test(navigator.language || '');
  const T = (en, rus) => (ru ? rus : en);

  const LAYERS = {
    architecture: T('Architecture', 'Архитектура'),
    knowledge: T('Knowledge', 'Знания'),
    product: T('Product', 'Продукт'),
    data: T('Data', 'Данные'),
    states: T('States', 'Состояния'),
  };
  const KINDS = {
    repo: ['#ffffff', T('Repository', 'Репозиторий')],
    folder: ['#6b7280', T('Folders', 'Папки')],
    file: ['#9ca3af', T('Files', 'Файлы')],
    package: ['#64748b', T('Packages', 'Пакеты')],
    decision: ['#4aa8ff', T('Decisions', 'Решения')],
    note: ['#38bdf8', 'WHY / HACK'],
    todo: ['#facc15', 'TODO'],
    question: ['#f472b6', T('Questions', 'Вопросы')],
    rejected: ['#fb923c', T('Rejected', 'Отвергнутое')],
    tag: ['#a3e635', T('Tags', 'Теги')],
    page: ['#34d399', T('Pages', 'Страницы')],
    endpoint: ['#2dd4bf', T('Endpoints', 'Эндпоинты')],
    action: ['#22d3ee', T('Actions, flows', 'Действия, потоки')],
    field: ['#86efac', T('Fields', 'Поля')],
    service: ['#f59e0b', T('Services', 'Сервисы')],
    model: ['#a78bfa', T('Tables', 'Таблицы')],
    column: ['#c4b5fd', T('Columns', 'Колонки')],
    state: ['#fda4af', T('States', 'Состояния')],
  };
  const REL = {
    contains: T('contains', 'содержит'),
    imports: T('imports', 'импортирует'),
    uses: T('uses', 'использует'),
    about: T('about', 'про'),
    tagged: T('tag', 'тег'),
    links: T('links', 'ссылка'),
    supersedes: T('supersedes', 'заменяет'),
    affects: T('affects', 'затрагивает'),
    'has-field': T('field', 'поле'),
    calls: T('calls', 'вызывает'),
    navigates: T('leads to', 'ведёт на'),
    sends: T('sends to', 'уходит в'),
    reads: T('reads', 'читает'),
    writes: T('writes', 'пишет'),
    'stored-as': T('stored as', 'хранится в'),
    relation: T('relation', 'связь'),
    value: T('value', 'значение'),
    sets: T('sets', 'ставит'),
    transition: T('→ next', '→ дальше'),
  };
  const DIRECTED = new Set(['navigates', 'calls', 'sends', 'stored-as', 'transition', 'supersedes', 'writes', 'sets', 'imports']);
  const META = {
    commits: T('commits', 'коммитов'),
    lastChange: T('last change', 'последнее изменение'),
    created: T('created', 'создан'),
    authors: T('authors', 'авторы'),
    commit: T('commit', 'коммит'),
    date: T('date', 'дата'),
    author: T('author', 'автор'),
    status: T('status', 'статус'),
    type: T('type', 'тип'),
    default: T('default', 'по умолчанию'),
    framework: T('framework', 'фреймворк'),
    reads: T('reads from body', 'читает из тела'),
    version: T('version', 'версия'),
    package: T('package', 'пакет'),
    marker: T('marker', 'метка'),
    args: T('condition', 'условие'),
    source: T('source', 'источник'),
    initial: T('initial', 'начальное'),
  };

  const nodes = data.nodes;
  const whyOf = (n) => (ru && n.whyRu) || n.why;
  const notes = (ru && data.notesRu) || data.notes;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const links = data.edges.map((e) => ({ ...e }));
  const degree = new Map();
  const adj = new Map();
  for (const l of links) {
    for (const [a, b] of [
      [l.source, l.target],
      [l.target, l.source],
    ]) {
      degree.set(a, (degree.get(a) || 0) + 1);
      if (!adj.has(a)) adj.set(a, []);
      adj.get(a).push({ id: b, edge: l, out: a === l.source });
    }
  }

  const present = (key) => new Set(nodes.map((n) => n[key]));
  const layersHere = present('layer');
  const kindsHere = present('kind');
  const state = {
    layers: new Set(Object.keys(LAYERS).filter((l) => layersHere.has(l))),
    kinds: new Set(Object.keys(KINDS).filter((k) => kindsHere.has(k))),
    linkedFiles: true,
    hideIsolated: true,
    labels: true,
    depth: 1,
    focus: false,
    charge: 60,
    distance: 30,
    gravity: 6,
    selected: null,
    query: '',
    // the overview: groups opened by a click (repo, folder, file, table ids)
    expanded: new Set(),
    // a question asked of the graph: { title, ids, edges? } shows only its answer
    question: null,
    pathFrom: null,
  };
  // a big repo opens on what the tool adds, not on a hairball of files
  const sourceFiles = nodes.filter((n) => n.kind === 'file').length;
  if (sourceFiles > 150 && (layersHere.has('product') || layersHere.has('knowledge'))) state.layers.delete('architecture');

  document.getElementById('title').textContent = data.name;
  document.title = `${data.name} · memory-project`;
  const search = document.getElementById('search');
  search.placeholder = T('Search…', 'Поиск…');

  const el = document.getElementById('graph');
  const graph = ForceGraph()(el)
    .backgroundColor('#16171b')
    .nodeId('id')
    .nodeLabel((n) => (n.kind === 'group' ? groupTip(n) : `${n.label}${n.why ? `\n${whyOf(n)}` : ''}`))
    .linkColor((l) => linkColor(l))
    .linkWidth((l) => (l.count ? 0.6 + Math.log2(l.count + 1) * 0.9 : isHot(l) ? 1.6 : 0.6))
    .linkDirectionalArrowLength((l) => (DIRECTED.has(l.kind) && l.kind !== 'imports' ? 3.5 : 0))
    .linkDirectionalArrowRelPos(1)
    .nodeCanvasObject(drawNode)
    .nodePointerAreaPaint((n, color, ctx) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(n.x, n.y, radius(n) + 2, 0, 2 * Math.PI);
      ctx.fill();
    })
    .onNodeClick((n) => (n.kind === 'group' ? expand(n.id, n) : select(n.id)))
    .onBackgroundClick(() => select(null))
    .autoPauseRedraw(false)
    .cooldownTicks(300);
  graph.d3Force('charge').strength(-state.charge);
  graph.d3Force('link').distance(state.distance);
  // a weak pull to the middle keeps small islands (a note and its file) from drifting to the edges,
  // which is what gives Obsidian's graph its round shape
  function gravity() {
    let ns = [];
    const force = (alpha) => {
      const k = (state.gravity / 100) * alpha;
      for (const n of ns) {
        n.vx -= n.x * k;
        n.vy -= n.y * k;
      }
    };
    force.initialize = (n) => (ns = n);
    return force;
  }
  graph.d3Force('gravity', gravity());
  // folded groups are big circles; without this they sit on top of each other
  function collide() {
    let ns = [];
    const force = () => {
      const big = ns.filter((n) => n.kind === 'group');
      for (let i = 0; i < big.length; i++)
        for (let j = i + 1; j < big.length; j++) {
          const a = big[i];
          const b = big[j];
          const dx = b.x - a.x || 0.1;
          const dy = b.y - a.y || 0.1;
          const d = Math.hypot(dx, dy);
          const min = radius(a) + radius(b) + 24;
          if (d >= min) continue;
          const push = (min - d) / d / 2;
          a.x -= dx * push;
          a.y -= dy * push;
          b.x += dx * push;
          b.y += dy * push;
        }
    };
    force.initialize = (n) => (ns = n);
    return force;
  }
  graph.d3Force('collide', collide());
  graph.warmupTicks(80);
  // fitting two circles to the screen would blow them up to the size of a wall
  function fit(ms, pad = 40) {
    const ns = graph.graphData().nodes.filter((n) => Number.isFinite(n.x));
    if (!ns.length) return;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const n of ns) {
      const r = radius(n) + 6;
      x0 = Math.min(x0, n.x - r);
      y0 = Math.min(y0, n.y - r);
      x1 = Math.max(x1, n.x + r);
      y1 = Math.max(y1, n.y + r);
    }
    const w = Math.max(1, el.clientWidth - 2 * pad);
    const h = Math.max(1, el.clientHeight - 2 * pad);
    graph.centerAt((x0 + x1) / 2, (y0 + y1) / 2, ms);
    graph.zoom(Math.min(2.5, w / (x1 - x0), h / (y1 - y0)), ms);
  }
  new ResizeObserver(() => graph.width(el.clientWidth).height(el.clientHeight)).observe(el);

  function radius(n) {
    if (n.kind === 'group') return Math.min(34, 5 + Math.sqrt(n.members) * 0.8);
    const base =
      { repo: 7, decision: 5, page: 5, model: 5, endpoint: 4, action: 4, service: 4.5, folder: 2.5, column: 2.2, field: 2.6, file: 2.2 }[
        n.kind
      ] || 3;
    return base + Math.min(5, Math.sqrt(degree.get(n.id) || 0) * 0.45);
  }

  let hot = new Set();
  const isHot = (l) => state.selected && hot.has(idOf(l.source)) && hot.has(idOf(l.target));
  const idOf = (x) => (typeof x === 'object' ? x.id : x);
  function linkColor(l) {
    if (state.selected) return isHot(l) ? 'rgba(74,168,255,0.85)' : 'rgba(120,125,140,0.08)';
    if (l.cross) return 'rgba(45,212,191,0.8)';
    if (l.count && ['calls', 'sends', 'writes', 'reads', 'stored-as'].includes(l.kind)) return 'rgba(45,212,191,0.35)';
    if (l.kind === 'stored-as' || l.kind === 'sends') return 'rgba(134,239,172,0.45)';
    if (l.kind === 'transition') return 'rgba(253,164,175,0.6)';
    if (l.kind === 'navigates') return 'rgba(52,211,153,0.35)';
    return 'rgba(140,146,160,0.22)';
  }

  const GROUP_COLORS = {
    repo: '#e5e7eb',
    folder: '#6b7280',
    file: '#9ca3af',
    data: '#a78bfa',
    model: '#a78bfa',
    packages: '#64748b',
    services: '#f59e0b',
  };
  function drawGroup(n, ctx, scale) {
    const r = radius(n);
    const dim = (state.selected && !hot.has(n.id)) || (state.query && !matches(n));
    ctx.globalAlpha = dim ? 0.15 : 1;
    const color = GROUP_COLORS[n.gkind] || (KINDS[n.gkind] || ['#9ca3af'])[0];
    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, 2 * Math.PI);
    ctx.fillStyle = `${color}33`;
    ctx.fill();
    ctx.lineWidth = 1.2 / Math.sqrt(scale);
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(n.x, n.y, Math.max(2, r * 0.32), 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
    // the worst thing inside shows on the outside
    if (n.bad || n.warn) {
      ctx.lineWidth = 2 / Math.sqrt(scale);
      ctx.strokeStyle = n.bad ? '#ff5c5c' : '#ffb547';
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 2, 0, 2 * Math.PI);
      ctx.stroke();
    }
    if (n.pii) {
      ctx.lineWidth = 1.2 / Math.sqrt(scale);
      ctx.strokeStyle = '#c084fc';
      ctx.setLineDash([2, 1.5]);
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + (n.bad || n.warn ? 4.5 : 2.5), 0, 2 * Math.PI);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    const big = n.gkind === 'repo' || n.gkind === 'data' || n.members > 40;
    if (state.labels && !dim && (big || scale > 1.2 || hot.has(n.id))) {
      const size = Math.max((n.gkind === 'repo' ? 12 : 9.5) / scale, 2.6);
      ctx.font = `${n.gkind === 'repo' ? '600 ' : ''}${size}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(214,216,222,0.95)';
      ctx.fillText(`${n.label} · ${n.members}`, n.x, n.y + r + 2);
    }
    ctx.globalAlpha = 1;
  }

  function drawNode(n, ctx, scale) {
    if (n.kind === 'group') return drawGroup(n, ctx, scale);
    const r = radius(n);
    const dim = (state.selected && !hot.has(n.id)) || (state.query && !matches(n));
    ctx.globalAlpha = dim ? 0.15 : 1;
    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, 2 * Math.PI);
    ctx.fillStyle = (KINDS[n.kind] || ['#999'])[0];
    ctx.fill();
    if (n.sensitive) {
      ctx.lineWidth = 1.4 / Math.sqrt(scale);
      ctx.strokeStyle = n.sensitive === 'secret' ? '#ff5c5c' : '#c084fc';
      ctx.setLineDash([2, 1.5]);
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 1.6, 0, 2 * Math.PI);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (n.status === 'bad' || n.status === 'warn') {
      ctx.lineWidth = 1.6 / Math.sqrt(scale);
      ctx.strokeStyle = n.status === 'bad' ? '#ff5c5c' : '#ffb547';
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + (n.sensitive ? 3.2 : 1.6), 0, 2 * Math.PI);
      ctx.stroke();
    }
    if (n.id === state.selected) {
      ctx.lineWidth = 2 / scale;
      ctx.strokeStyle = '#fff';
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 4, 0, 2 * Math.PI);
      ctx.stroke();
    }
    const important = ['repo', 'decision', 'page', 'model', 'service', 'endpoint', 'action', 'tag'].includes(n.kind);
    const minor = ['note', 'todo', 'question', 'rejected', 'file', 'folder', 'column', 'field'].includes(n.kind);
    const show =
      state.labels && !dim && (hot.has(n.id) || n.kind === 'repo' || (important && scale > 0.8) || (!minor && scale > 1.6) || scale > 3.2);
    if (show) {
      const size = Math.max(9 / scale, 2.4);
      ctx.font = `${size}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(214,216,222,0.92)';
      const text = n.label.length > 42 ? `${n.label.slice(0, 40)}…` : n.label;
      ctx.fillText(text, n.x, n.y + r + 1.5);
    }
    ctx.globalAlpha = 1;
  }

  const matches = (n) => {
    const q = state.query.toLowerCase();
    return n.label.toLowerCase().includes(q) || (n.file || '').toLowerCase().includes(q) || (n.text || '').toLowerCase().includes(q);
  };

  function neighborhood(id, depth) {
    const seen = new Set([id]);
    let frontier = [id];
    for (let d = 0; d < depth; d++) {
      const next = [];
      for (const x of frontier)
        for (const a of adj.get(x) || []) {
          if (seen.has(a.id)) continue;
          seen.add(a.id);
          next.push(a.id);
        }
      frontier = next;
    }
    return seen;
  }

  // ---------- overview: the graph folded into repos, folders, files and tables ----------
  const repoNodeOf = new Map(nodes.filter((n) => n.kind === 'repo').map((n) => [n.repo || '', n.id]));
  const pre = (n) => (n.repo ? `${n.repo}:` : '');
  const modelOf = new Map();
  for (const l of links) if (l.kind === 'contains' && byId.get(l.source)?.kind === 'model') modelOf.set(l.target, l.source);
  // reasons found in plain comments: thousands of them; counted on their file, not drawn
  const quiet = (n) => n.kind === 'note' && n.meta?.marker === 'why';
  const synthetic = new Map();
  const parentsOf = new Map();
  const chains = new Map();
  const synth = (id, gkind, label, repo) => {
    if (!synthetic.has(id)) synthetic.set(id, { gkind, label, repo });
    return id;
  };
  function chainOf(n) {
    if (chains.has(n.id)) return chains.get(n.id);
    const repo = n.repo || '';
    const out = [repoNodeOf.get(repo) || synth(`g:repo:${repo}`, 'repo', repo || data.name, repo)];
    if (n.kind !== 'repo') {
      if (n.layer === 'data' || n.layer === 'states') {
        out.push(synth(`g:data:${repo}`, 'data', T('data', 'данные'), repo));
        let model = n.kind === 'model' ? null : modelOf.get(n.id);
        if (!model && n.kind === 'state') {
          const m = `${pre(n)}model:${n.label.split('.')[0]}`;
          if (byId.has(m)) model = m;
        }
        if (model) out.push(model);
      } else if (n.kind === 'package') out.push(synth(`g:pkg:${repo}`, 'packages', T('packages', 'пакеты'), repo));
      else if (n.file) {
        const parts = n.file.split('/');
        for (let i = 1; i < parts.length; i++) {
          const dir = parts.slice(0, i).join('/');
          const real = `${pre(n)}dir:${dir}`;
          out.push(byId.has(real) ? real : synth(`g:dir:${repo}:${dir}`, 'folder', `${parts[i - 1]}/`, repo));
        }
        const file = `${pre(n)}file:${n.file}`;
        if (n.kind !== 'folder' && n.kind !== 'file' && byId.has(file)) out.push(file);
      } else out.push(synth(`g:ext:${repo}`, 'services', T('outside', 'снаружи'), repo));
      if (out[out.length - 1] !== n.id) out.push(n.id);
    }
    out.forEach((id, i) => parentsOf.has(id) || parentsOf.set(id, out.slice(0, i)));
    chains.set(n.id, out);
    return out;
  }
  for (const n of nodes) chainOf(n);
  // a group nobody opened is drawn as one circle; an opened one gives way to what's inside
  function repOf(n) {
    for (const id of chainOf(n)) if (!state.expanded.has(id)) return id;
    return null;
  }
  const kidsOf = (id) => {
    const kids = new Set();
    for (const n of nodes) {
      if (quiet(n)) continue;
      const c = chainOf(n);
      const i = c.indexOf(id);
      if (i >= 0 && i < c.length - 1) kids.add(c[i + 1]);
    }
    return kids;
  };
  let repNow = new Map();
  const groupObjs = new Map();
  let expandAt = null;
  function expand(id, from) {
    if (!kidsOf(id).size) return select(id);
    expandAt = from ? { x: from.x, y: from.y } : null;
    // a folder holding one folder opens through to something worth seeing
    let cur = id;
    for (let guard = 0; guard < 20; guard++) {
      state.expanded.add(cur);
      const kids = [...kidsOf(cur)];
      if (kids.length !== 1 || !kidsOf(kids[0]).size) break;
      cur = kids[0];
    }
    refresh();
  }
  function collapse(id) {
    const at = groupObjs.get(state.selected) || byId.get(state.selected);
    expandAt = at && at.x !== undefined ? { x: at.x, y: at.y } : null;
    for (const e of [...state.expanded]) if (e === id || (parentsOf.get(e) || []).includes(id)) state.expanded.delete(e);
    select(null);
    refresh();
  }
  function expandTo(id) {
    const n = byId.get(id);
    if (n) for (const a of chainOf(n).slice(0, -1)) state.expanded.add(a);
  }
  const labelOf = (id) => (byId.get(id) || synthetic.get(id) || { label: id }).label;
  function groupTip(g) {
    const kinds = Object.entries(g.kinds)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([k, v]) => `${v} ${((KINDS[k] || [0, k])[1] || k).toLowerCase()}`)
      .join(', ');
    const problems = [g.bad ? `${g.bad} ${T('broken', 'сломано')}` : '', g.warn ? `${g.warn} ${T('worth a look', 'стоит посмотреть')}` : '']
      .filter(Boolean)
      .join(', ');
    return `${g.label}\n${kinds}${g.notes ? `\n${g.notes} ${T('reasons in comments', 'пояснений в комментариях')}` : ''}${problems ? `\n${problems}` : ''}\n${T('click to open', 'клик — раскрыть')}`;
  }
  function overviewData() {
    const shown = (n) => state.layers.has(n.layer) && state.kinds.has(n.kind) && (!state.until || !n.born || n.born <= state.until);
    repNow = new Map();
    const stats = new Map();
    const stat = (id) => {
      if (!stats.has(id)) stats.set(id, { members: 0, bad: 0, warn: 0, pii: 0, notes: 0, kinds: {} });
      return stats.get(id);
    };
    for (const n of nodes) {
      if (!shown(n)) continue;
      let r = repOf(n);
      if (quiet(n)) {
        // counted on the file it explains, or the group the file is folded into
        const c = chainOf(n);
        if (r === n.id || r === null) r = c[c.length - 2];
        stat(r).notes++;
        continue;
      }
      if (!r) continue;
      repNow.set(n.id, r);
      if (r === n.id) continue;
      const st = stat(r);
      st.members++;
      st.kinds[n.kind] = (st.kinds[n.kind] || 0) + 1;
      if (n.status === 'bad') st.bad++;
      if (n.status === 'warn') st.warn++;
      if (n.sensitive) st.pii++;
    }
    const shownIds = new Set(repNow.values());
    const objs = [];
    for (const id of shownIds) {
      const st = stats.get(id);
      if (st && st.members) {
        const real = byId.get(id);
        const meta = real ? { gkind: real.kind, label: real.label, repo: real.repo } : synthetic.get(id);
        let g = groupObjs.get(id);
        if (!g) groupObjs.set(id, (g = { id, kind: 'group' }));
        const workspaceLabel =
          repoNodeOf.size > 1 && meta.gkind === 'folder' && meta.repo
            ? `${meta.repo}/${(real ? real.file : id.split(':').pop()) || meta.label}`
            : meta.label;
        Object.assign(g, st, { gkind: meta.gkind, label: workspaceLabel, repo: meta.repo });
        objs.push(g);
      } else objs.push(byId.get(id) || groupObjs.get(id));
    }
    const agg = new Map();
    for (const l of links) {
      if (l.kind === 'contains') continue;
      const a = repNow.get(idOf(l.source));
      const b = repNow.get(idOf(l.target));
      if (!a || !b || a === b) continue;
      const k = `${a}|${b}`;
      let e = agg.get(k);
      if (!e) agg.set(k, (e = { source: a, target: b, count: 0, kinds: {} }));
      e.count++;
      e.kinds[l.kind] = (e.kinds[l.kind] || 0) + 1;
    }
    const repoOf = (id) => (byId.get(id) || synthetic.get(id) || {}).repo;
    const out = [...agg.values()].map((e) => {
      // what the product does matters more than who imports whom
      const kind =
        ['calls', 'sends', 'writes', 'reads', 'stored-as', 'navigates', 'sets'].find((k) => e.kinds[k]) || Object.keys(e.kinds)[0];
      return { ...e, kind, cross: repoOf(e.source) !== repoOf(e.target) && kind !== 'imports' };
    });
    let list = objs.filter(Boolean);
    if (state.hideIsolated) {
      const linked = new Set(out.flatMap((e) => [e.source, e.target]));
      list = list.filter(
        (o) => o.kind === 'group' || linked.has(o.id) || ['decision', 'rejected', 'question', 'todo', 'page'].includes(o.kind),
      );
    }
    // what opens appears where it was folded, not in the middle of the screen
    for (const o of list) {
      if (o.x !== undefined) continue;
      const c = byId.has(o.id) ? chainOf(byId.get(o.id)) : parentsOf.get(o.id) || [];
      const from =
        [...c]
          .reverse()
          .map((x) => groupObjs.get(x) || byId.get(x))
          .find((x) => x && x.x !== undefined) || expandAt;
      if (from) {
        o.x = from.x + (Math.random() - 0.5) * 30;
        o.y = from.y + (Math.random() - 0.5) * 30;
      }
    }
    const ids = new Set(list.map((o) => o.id));
    return { nodes: list, links: out.filter((e) => ids.has(e.source) && ids.has(e.target)), real: new Set(repNow.keys()) };
  }

  // ---------- questions: only the answer on screen ----------
  // "a depends on b" for these: a imports b, a calls b, a writes b, a note is about b…
  const DEP = new Set(['imports', 'calls', 'sends', 'reads', 'writes', 'uses', 'stored-as', 'has-field', 'sets', 'about', 'affects']);
  const HUBS = new Set(['package', 'tag', 'repo', 'folder']);
  function walk(id, forward) {
    const seeds = [id, ...(adj.get(id) || []).filter((a) => a.edge.kind === 'contains' && a.out).map((a) => a.id)];
    const depth = new Map(seeds.map((x) => [x, 0]));
    let frontier = [...seeds];
    while (frontier.length && depth.size < 400) {
      const next = [];
      for (const x of frontier) {
        const d = depth.get(x);
        if (d >= 6) continue;
        for (const a of adj.get(x) || []) {
          if (!DEP.has(a.edge.kind) || a.out !== forward || depth.has(a.id)) continue;
          // a file imported everywhere would pull in the whole codebase
          if (a.edge.kind === 'imports' && d >= 2) continue;
          const m = byId.get(a.id);
          if (!m || HUBS.has(m.kind) || quiet(m)) continue;
          depth.set(a.id, d + 1);
          next.push(a.id);
        }
      }
      frontier = next;
    }
    return new Set(depth.keys());
  }
  function pathBetween(from, to) {
    const prev = new Map([[from, null]]);
    let frontier = [from];
    while (frontier.length && !prev.has(to)) {
      const next = [];
      for (const x of frontier)
        for (const a of adj.get(x) || []) {
          if (prev.has(a.id)) continue;
          const m = byId.get(a.id);
          if (!m || (a.id !== to && (HUBS.has(m.kind) || quiet(m)))) continue;
          prev.set(a.id, { from: x, edge: a.edge });
          next.push(a.id);
        }
      frontier = next;
    }
    if (!prev.has(to)) return null;
    const ids = new Set([to]);
    const edges = new Set();
    for (let x = to; prev.get(x); x = prev.get(x).from) {
      ids.add(prev.get(x).from);
      edges.add(prev.get(x).edge);
    }
    return { ids, edges };
  }
  const askBox = document.getElementById('ask');
  function ask(kind, a, b) {
    const name = (id) => `«${labelOf(id)}»`;
    if (kind === 'path') {
      const p = pathBetween(a, b);
      state.question = p
        ? { title: `${T('Path', 'Путь')}: ${name(a)} → ${name(b)}`, ids: p.ids, edges: p.edges }
        : { title: `${T('No path between', 'Нет пути между')} ${name(a)} ${T('and', 'и')} ${name(b)}`, ids: new Set([a, b]) };
    } else {
      const ids = walk(a, kind === 'deps');
      state.question = {
        title: `${kind === 'deps' ? T('What it depends on', 'От чего зависит') : T('What depends on it', 'Что от этого зависит')}: ${name(a)}`,
        ids,
      };
    }
    state.question.hash = kind === 'path' ? `path=${encodeURIComponent(a)}|${encodeURIComponent(b)}` : `${kind}=${encodeURIComponent(a)}`;
    history.replaceState(null, '', `#${state.question.hash}`);
    document.getElementById('ask-title').textContent = `${state.question.title} · ${state.question.ids.size}`;
    askBox.hidden = false;
    state.pathFrom = null;
    refresh();
    setTimeout(() => fit(500, 60), 500);
  }
  document.getElementById('ask-close').addEventListener('click', () => {
    state.question = null;
    askBox.hidden = true;
    history.replaceState(null, '', `#view=${state.preset || 'overview'}`);
    refresh();
    setTimeout(() => fit(500, 40), 500);
  });

  function visibleSet() {
    const base = new Set(nodes.filter((n) => state.layers.has(n.layer) && state.kinds.has(n.kind)).map((n) => n.id));
    if (state.linkedFiles) {
      // a note without its file, a page without its code, says little: pull in the one hop
      for (const id of [...base])
        for (const a of adj.get(id) || []) {
          const m = byId.get(a.id);
          if (
            m &&
            m.kind === 'file' &&
            !base.has(m.id) &&
            ['about', 'affects'].includes(a.edge.kind) &&
            byId.get(id).layer !== 'architecture'
          )
            base.add(m.id);
        }
    }
    let ids = base;
    if (state.until) ids = new Set([...ids].filter((x) => !byId.get(x).born || byId.get(x).born <= state.until));
    if (state.focus && state.selected)
      ids = new Set([...neighborhood(state.selected, state.depth)].filter((x) => base.has(x) || x === state.selected));
    if (state.hideIsolated) {
      const linked = new Set();
      for (const l of links) {
        const s = idOf(l.source);
        const t = idOf(l.target);
        if (ids.has(s) && ids.has(t)) {
          linked.add(s);
          linked.add(t);
        }
      }
      ids = new Set(
        [...ids].filter(
          (x) => linked.has(x) || ['decision', 'rejected', 'question', 'todo', 'page'].includes(byId.get(x).kind) || x === state.selected,
        ),
      );
    }
    return ids;
  }

  function refresh() {
    if (state.question) {
      const q = state.question;
      const qLinks = links.filter((l) => q.ids.has(idOf(l.source)) && q.ids.has(idOf(l.target)) && (!q.edges || q.edges.has(l)));
      graph.graphData({ nodes: nodes.filter((n) => q.ids.has(n.id)), links: qLinks });
      renderControls(q.ids);
      return;
    }
    if (state.preset === 'overview') {
      const d = overviewData();
      graph.graphData({ nodes: d.nodes, links: d.links });
      renderControls(d.real);
      return;
    }
    const ids = visibleSet();
    // a node that appears grows out of a neighbour already on screen, not out of the middle
    for (const id of ids) {
      const n = byId.get(id);
      if (n.x !== undefined) continue;
      const near = (adj.get(id) || []).map((a) => byId.get(a.id)).find((m) => m.x !== undefined && ids.has(m.id));
      if (near) {
        n.x = near.x + (Math.random() - 0.5) * 20;
        n.y = near.y + (Math.random() - 0.5) * 20;
      }
    }
    graph.graphData({
      nodes: nodes.filter((n) => ids.has(n.id)),
      links: links.filter((l) => ids.has(idOf(l.source)) && ids.has(idOf(l.target))),
    });
    renderControls(ids);
  }

  function select(id) {
    if (id && state.pathFrom && id !== state.pathFrom) return ask('path', state.pathFrom, id);
    state.selected = id;
    hot = id ? neighborhood(id, state.depth) : new Set();
    // folded neighbours light up as the groups that hold them
    if (id && state.preset === 'overview' && !state.question) hot = new Set([...hot].map((x) => repNow.get(x) || x));
    renderCard();
    if (state.focus) refresh();
  }

  // ---------- controls ----------
  const controls = document.getElementById('controls');
  function renderControls(ids) {
    const visibleBy = (key) => {
      const m = new Map();
      for (const id of ids) {
        const n = byId.get(id);
        m.set(n[key], (m.get(n[key]) || 0) + 1);
      }
      return m;
    };
    const total = (key, v) => nodes.filter((n) => n[key] === v).length;
    const vLayer = visibleBy('layer');
    const vKind = visibleBy('kind');
    presets = [
      ['overview', T('Overview', 'Обзор'), Object.keys(LAYERS), false],
      ['all', T('All', 'Всё'), Object.keys(LAYERS), true],
      ['product', T('Product', 'Продукт'), ['product', 'data', 'states'], false],
      ['data', T('Data map', 'Карта данных'), ['data', 'product'], false],
      ['knowledge', T('Knowledge', 'Знания'), ['knowledge'], true],
      ['architecture', T('Code', 'Код'), ['architecture'], false],
    ];
    controls.innerHTML = `
      <h2>${T('View', 'Вид')}</h2>
      <div class="presets">${presets.map(([k, label]) => `<button data-preset="${k}">${label}</button>`).join('')}</div>
      ${
        state.preset === 'overview' && !state.question
          ? `<div class="hint">${T('Click a circle to open it. Lines between repos are calls from one to another.', 'Клик по кругу раскрывает его. Линии между репозиториями — вызовы одного другим.')}</div>${state.expanded.size ? `<button data-collapse-all>${T('Fold everything', 'Свернуть всё')}</button>` : ''}`
          : ''
      }
      <h2>${T('Layers', 'Слои')}</h2>
      ${Object.entries(LAYERS)
        .filter(([l]) => layersHere.has(l))
        .map(
          ([l, name]) =>
            `<label class="row"><input type="checkbox" data-layer="${l}" ${state.layers.has(l) ? 'checked' : ''}/>${name}<span class="count">${vLayer.get(l) || 0} / ${total('layer', l)}</span></label>`,
        )
        .join('')}
      <h2>${T('Groups', 'Группы')}</h2>
      ${Object.entries(KINDS)
        .filter(([k]) => kindsHere.has(k))
        .map(
          ([k, [color, name]]) =>
            `<label class="row"><input type="checkbox" data-kind="${k}" ${state.kinds.has(k) ? 'checked' : ''}/><span class="dot" style="background:${color}"></span>${name}<span class="count">${vKind.get(k) || 0}</span></label>`,
        )
        .join('')}
      <label class="row"><input type="checkbox" data-opt="linkedFiles" ${state.linkedFiles ? 'checked' : ''}/>${T('Show linked files', 'Показывать связанные файлы')}</label>
      <label class="row"><input type="checkbox" data-opt="hideIsolated" ${state.hideIsolated ? 'checked' : ''}/>${T('Hide lone nodes', 'Скрывать одиночные узлы')}</label>
      <label class="row"><input type="checkbox" data-opt="labels" ${state.labels ? 'checked' : ''}/>${T('Labels', 'Подписи')}</label>
      <h2>${T('Forces', 'Силы')}</h2>
      <div class="slider"><span>${T('Repel', 'Отталкивание')}</span><input type="range" min="5" max="300" value="${state.charge}" data-force="charge"/><span>${state.charge}</span></div>
      <div class="slider"><span>${T('Gravity', 'Притяжение')}</span><input type="range" min="0" max="30" value="${state.gravity}" data-force="gravity"/><span>${state.gravity}</span></div>
      <div class="slider"><span>${T('Link distance', 'Длина связи')}</span><input type="range" min="5" max="150" value="${state.distance}" data-force="link"/><span>${state.distance}</span></div>
      <h2>${T('Selection', 'Выделение')}</h2>
      <div class="slider"><span>${T('Depth', 'Глубина')}</span><input type="range" min="1" max="4" value="${state.depth}" data-depth/><span>${state.depth}</span></div>
      <label class="row"><input type="checkbox" data-opt="focus" ${state.focus ? 'checked' : ''}/>${T('Focus on selection', 'Фокус на выделенном')}</label>
      <h2>${T('Legend', 'Обозначения')}</h2>
      <div class="muted"><span style="color:var(--bad)">●</span> ${T('broken or expired', 'сломано или просрочено')}<br/><span style="color:var(--warn)">●</span> ${T('worth a look', 'стоит посмотреть')}<br/><span style="color:var(--pii)">◌</span> ${T('personal data', 'персональные данные')} <span style="color:var(--bad)">◌</span> ${T('secret', 'секрет')}</div>
      ${notes.length ? `<h2>${T('Not found / limits', 'Не найдено / ограничения')}</h2><div id="notes">${notes.map((n) => `<div>${esc(n)}</div>`).join('')}</div>` : ''}
    `;
    controls
      .querySelectorAll('[data-layer]')
      .forEach((i) => i.addEventListener('change', () => (toggle(state.layers, i.dataset.layer, i.checked), refresh())));
    controls
      .querySelectorAll('[data-kind]')
      .forEach((i) => i.addEventListener('change', () => (toggle(state.kinds, i.dataset.kind, i.checked), refresh())));
    controls.querySelectorAll('[data-opt]').forEach((i) =>
      i.addEventListener('change', () => {
        state[i.dataset.opt] = i.checked;
        if (i.dataset.opt !== 'labels') refresh();
      }),
    );
    controls.querySelectorAll('[data-force]').forEach((i) =>
      i.addEventListener('input', () => {
        const v = Number(i.value);
        if (i.dataset.force === 'charge') graph.d3Force('charge').strength(-(state.charge = v));
        else if (i.dataset.force === 'gravity') state.gravity = v;
        else graph.d3Force('link').distance((state.distance = v));
        i.nextElementSibling.textContent = v;
        graph.d3ReheatSimulation();
      }),
    );
    const depth = controls.querySelector('[data-depth]');
    depth.addEventListener('input', () => {
      state.depth = Number(depth.value);
      depth.nextElementSibling.textContent = depth.value;
      select(state.selected);
    });
    controls.querySelector('[data-collapse-all]')?.addEventListener('click', () => {
      state.expanded = new Set(initialExpanded);
      select(null);
      refresh();
      setTimeout(() => fit(500, 40), 600);
    });
    controls.querySelectorAll('[data-preset]').forEach((b) => {
      b.classList.toggle('on', b.dataset.preset === state.preset);
      b.addEventListener('click', () => applyPreset(b.dataset.preset));
    });
  }
  let presets = [];
  function applyPreset(name) {
    const p = presets.find((x) => x[0] === name);
    if (!p) return;
    state.preset = name;
    if (state.question) {
      state.question = null;
      askBox.hidden = true;
    }
    state.layers = new Set(p[2].filter((l) => layersHere.has(l)));
    state.kinds = new Set(Object.keys(KINDS).filter((k) => kindsHere.has(k)));
    // thousands of columns bury the flow; the data map is where they belong, one click away
    if (name === 'product' && nodes.filter((n) => n.kind === 'column').length > 400) state.kinds.delete('column');
    state.linkedFiles = p[3];
    if (!/(select|impact|deps|path)=/.test(location.hash)) history.replaceState(null, '', `#view=${name}`);
    refresh();
    setTimeout(() => fit(400, 40), 600);
  }
  const toggle = (set, v, on) => (on ? set.add(v) : set.delete(v));

  // ---------- card ----------
  const card = document.getElementById('card');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  function renderCard() {
    const n = state.selected && byId.get(state.selected);
    if (!n) {
      card.style.display = 'none';
      return;
    }
    const near = (adj.get(n.id) || []).slice(0, 80);
    const meta = Object.entries(n.meta || {}).filter(([k]) => k !== 'marker');
    card.style.display = 'block';
    card.innerHTML = `
      <button id="close">✕</button>
      <h3>${esc(n.label)}</h3>
      ${
        state.preset === 'overview' && !state.question && chainOf(n).length > 1
          ? `<div class="crumbs">${T('fold into', 'свернуть в')}: ${chainOf(n)
              .slice(0, -1)
              .filter((id) => state.expanded.has(id))
              .map((id) => `<a data-fold="${esc(id)}">${esc(labelOf(id))}</a>`)
              .join(' / ')}</div>`
          : ''
      }
      <div class="kind"><span class="dot" style="display:inline-block;background:${(KINDS[n.kind] || ['#999'])[0]}"></span> ${esc((KINDS[n.kind] || [0, n.kind])[1])} · ${esc(LAYERS[n.layer] || n.layer)}${n.repo ? ` · ${esc(n.repo)}` : ''}${n.sensitive ? ` · <span style="color:var(--${n.sensitive === 'pii' ? 'pii' : 'bad'})">${n.sensitive === 'pii' ? T('personal data', 'персональные данные') : T('secret', 'секрет')}</span>` : ''}</div>
      ${n.file ? `<div class="file">${esc(n.file)}${n.line ? `:${n.line}` : ''}</div>` : ''}
      <div class="asks">
        <button data-ask="impact">${T('What depends on it', 'Что от этого зависит')}</button>
        <button data-ask="deps">${T('What it depends on', 'От чего зависит')}</button>
        <button data-ask="path" class="${state.pathFrom === n.id ? 'on' : ''}">${state.pathFrom === n.id ? T('Now pick the other end…', 'Теперь выберите второй узел…') : T('Path to…', 'Путь до…')}</button>
      </div>
      ${n.why ? `<div class="why ${n.status === 'bad' ? 'bad' : ''}">${esc(whyOf(n))}</div>` : ''}
      ${n.text && n.text !== n.label ? `<div class="text">${esc(n.text)}</div>` : ''}
      ${
        n.checks
          ? `<h2>${T('Assumptions', 'Допущения')}</h2><ul>${n.checks
              .map(
                (c) =>
                  `<li style="cursor:default"><span style="color:${c.ok === false ? 'var(--bad)' : c.ok ? '#34d399' : 'var(--dim)'}">${c.ok === false ? '✗' : c.ok ? '✓' : '?'}</span>${esc(c.text)}<span class="muted">${c.actual ? ` · ${esc(c.actual)}` : c.ok === null ? ` · ${T('check by hand', 'проверить вручную')}` : ''}</span></li>`,
              )
              .join('')}</ul>`
          : ''
      }
      ${n.file ? `<div class="muted" style="margin-top:6px;font-family:ui-monospace,Consolas,monospace;font-size:11px">npx memory-project why ${esc(n.file)}${n.line ? `:${n.line}` : ''}</div>` : ''}
      ${meta.length ? `<table>${meta.map(([k, v]) => `<tr><td>${esc(META[k] || k)}</td><td>${esc(k === 'reads' ? String(v).replace(/,/g, ', ') : v)}</td></tr>`).join('')}</table>` : ''}
      ${
        near.length
          ? `<h2>${T('Connections', 'Связи')} (${(adj.get(n.id) || []).length})</h2><ul>${near
              .map((a) => {
                const m = byId.get(a.id);
                return `<li data-id="${esc(a.id)}"><span class="rel">${a.out ? '' : '← '}${esc(REL[a.edge.kind] || a.edge.kind)}${a.edge.label ? ` (${esc(a.edge.label)})` : ''}</span><span class="dot" style="background:${(KINDS[m.kind] || ['#999'])[0]}"></span>${esc(m.label)}</li>`;
              })
              .join('')}</ul>`
          : ''
      }
    `;
    card.querySelector('#close').addEventListener('click', () => select(null));
    card.querySelectorAll('[data-fold]').forEach((a) => a.addEventListener('click', () => collapse(a.dataset.fold)));
    card.querySelectorAll('[data-ask]').forEach((b) =>
      b.addEventListener('click', () => {
        if (b.dataset.ask !== 'path') return ask(b.dataset.ask, n.id);
        state.pathFrom = state.pathFrom === n.id ? null : n.id;
        renderCard();
      }),
    );
    card.querySelectorAll('li[data-id]').forEach((li) =>
      li.addEventListener('click', () => {
        const m = byId.get(li.dataset.id);
        if (state.pathFrom) return select(m.id);
        if (state.question && !state.question.ids.has(m.id)) {
          state.question = null;
          askBox.hidden = true;
        }
        if (state.preset === 'overview' && !state.question) {
          expandTo(m.id);
          refresh();
        } else if (!state.question && !visibleSet().has(m.id)) {
          state.layers.add(m.layer);
          state.kinds.add(m.kind);
          refresh();
        }
        select(m.id);
        setTimeout(() => m.x !== undefined && graph.centerAt(m.x, m.y, 500), 50);
      }),
    );
  }

  // ---------- timeline ----------
  const days = [...new Set(nodes.map((n) => n.born).filter(Boolean))].sort();
  if (days.length > 1) {
    const box = document.getElementById('timeline');
    const until = document.getElementById('until');
    const when = document.getElementById('when');
    const play = document.getElementById('play');
    box.hidden = false;
    until.max = String(days.length - 1);
    until.value = until.max;
    const fmt = (d) =>
      new Date(`${d}T00:00:00`).toLocaleDateString(ru ? 'ru-RU' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    const show = () => {
      const i = Number(until.value);
      state.until = i >= days.length - 1 ? null : days[i];
      const shown = nodes.filter((n) => !state.until || !n.born || n.born <= state.until).length;
      when.textContent = `${fmt(days[i])} · ${shown}`;
      refresh();
    };
    until.addEventListener('input', show);
    let timer = null;
    const stop = () => {
      clearInterval(timer);
      timer = null;
      play.textContent = '▶';
    };
    play.title = T('Play the history', 'Проиграть историю');
    play.addEventListener('click', () => {
      if (timer) return stop();
      if (Number(until.value) >= days.length - 1) until.value = '0';
      play.textContent = '❚❚';
      // about fifteen seconds whatever the length of the history
      const step = Math.max(1, Math.round(days.length / 90));
      timer = setInterval(() => {
        until.value = String(Math.min(days.length - 1, Number(until.value) + step));
        show();
        if (Number(until.value) >= days.length - 1) stop();
      }, 160);
    });
    when.textContent = `${fmt(days[days.length - 1])} · ${nodes.length}`;
    const at = /until=([\d-]+)/.exec(location.hash);
    if (at) {
      const i = days.findIndex((d) => d > at[1]);
      until.value = String(i < 0 ? days.length - 1 : Math.max(0, i - 1));
      setTimeout(show, 100);
    }
  }

  search.addEventListener('input', () => {
    state.query = search.value.trim();
  });
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !state.query) return;
    // in the overview the match may be folded away: open the way to it
    if (state.preset === 'overview' && !state.question) {
      const order = ['repo', 'page', 'endpoint', 'model', 'decision', 'service', 'action', 'file', 'column', 'field'];
      const real = nodes
        .filter((n) => !quiet(n) && matches(n))
        .sort((a, b) => (order.indexOf(a.kind) + 1 || 99) - (order.indexOf(b.kind) + 1 || 99))[0];
      if (real) {
        expandTo(real.id);
        refresh();
        if (state.pathFrom) return select(real.id);
        setTimeout(() => {
          select(real.id);
          if (real.x !== undefined) {
            graph.centerAt(real.x, real.y, 500);
            graph.zoom(3, 500);
          }
        }, 700);
        return;
      }
    }
    const hit = graph.graphData().nodes.find(matches);
    if (hit) {
      if (hit.kind === 'group') return expand(hit.id, hit);
      select(hit.id);
      graph.centerAt(hit.x, hit.y, 500);
      graph.zoom(3, 500);
    }
  });

  // one repo opens on its folders; a workspace opens on its repos and the calls between them
  const initialExpanded = repoNodeOf.size <= 1 ? [...repoNodeOf.values()] : [];
  state.expanded = new Set(initialExpanded);
  if (initialExpanded.length === 1) {
    const kids = [...kidsOf(initialExpanded[0])];
    if (kids.length === 1) state.expanded.add(kids[0]);
  }
  const depth = /depth=(\d)/.exec(location.hash);
  if (depth) state.depth = Math.min(4, Math.max(1, Number(depth[1])));
  const fromHash = /view=([\w-]+)/.exec(location.hash);
  renderControls(new Set());
  applyPreset(fromHash && presets.some((p) => p[0] === fromHash[1]) ? fromHash[1] : 'overview');
  const asked = /(impact|deps|path)=([^&]+)/.exec(location.hash);
  if (asked) {
    const [a, b] = asked[2].split('|').map(decodeURIComponent);
    if (byId.has(a) && (asked[1] !== 'path' || byId.has(b))) setTimeout(() => ask(asked[1], a, b), 200);
  }
  const pick = /select=([^&]+)/.exec(location.hash);
  if (pick && byId.has(decodeURIComponent(pick[1]))) {
    const id = decodeURIComponent(pick[1]);
    if (state.preset === 'overview') {
      expandTo(id);
      refresh();
    }
    setTimeout(() => select(id), 300);
  }
  window.__memoryGraph = graph;
  setTimeout(() => fit(600, 40), 1500);
  // the layout settles later on a big graph; frame it once more when it does
  let framed = false;
  graph.onEngineStop(() => framed || ((framed = true), fit(400, 40)));
})();
