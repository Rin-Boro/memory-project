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
    .nodeLabel((n) => `${n.label}${n.why ? `\n${whyOf(n)}` : ''}`)
    .linkColor((l) => linkColor(l))
    .linkWidth((l) => (isHot(l) ? 1.6 : 0.6))
    .linkDirectionalArrowLength((l) => (DIRECTED.has(l.kind) && l.kind !== 'imports' ? 3.5 : 0))
    .linkDirectionalArrowRelPos(1)
    .nodeCanvasObject(drawNode)
    .nodePointerAreaPaint((n, color, ctx) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(n.x, n.y, radius(n) + 2, 0, 2 * Math.PI);
      ctx.fill();
    })
    .onNodeClick((n) => select(n.id))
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
  graph.warmupTicks(80);
  new ResizeObserver(() => graph.width(el.clientWidth).height(el.clientHeight)).observe(el);

  function radius(n) {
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
    if (l.kind === 'stored-as' || l.kind === 'sends') return 'rgba(134,239,172,0.45)';
    if (l.kind === 'transition') return 'rgba(253,164,175,0.6)';
    if (l.kind === 'navigates') return 'rgba(52,211,153,0.35)';
    return 'rgba(140,146,160,0.22)';
  }

  function drawNode(n, ctx, scale) {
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
    state.selected = id;
    hot = id ? neighborhood(id, state.depth) : new Set();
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
      ['all', T('All', 'Всё'), Object.keys(LAYERS), true],
      ['product', T('Product', 'Продукт'), ['product', 'data', 'states'], false],
      ['data', T('Data map', 'Карта данных'), ['data', 'product'], false],
      ['knowledge', T('Knowledge', 'Знания'), ['knowledge'], true],
      ['architecture', T('Code', 'Код'), ['architecture'], false],
    ];
    controls.innerHTML = `
      <h2>${T('View', 'Вид')}</h2>
      <div class="presets">${presets.map(([k, label]) => `<button data-preset="${k}">${label}</button>`).join('')}</div>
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
    state.layers = new Set(p[2].filter((l) => layersHere.has(l)));
    state.kinds = new Set(Object.keys(KINDS).filter((k) => kindsHere.has(k)));
    // thousands of columns bury the flow; the data map is where they belong, one click away
    if (name === 'product' && nodes.filter((n) => n.kind === 'column').length > 400) state.kinds.delete('column');
    state.linkedFiles = p[3];
    if (!/select=/.test(location.hash)) history.replaceState(null, '', `#view=${name}`);
    refresh();
    setTimeout(() => graph.zoomToFit(400, 40), 600);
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
      <div class="kind"><span class="dot" style="display:inline-block;background:${(KINDS[n.kind] || ['#999'])[0]}"></span> ${esc((KINDS[n.kind] || [0, n.kind])[1])} · ${esc(LAYERS[n.layer] || n.layer)}${n.repo ? ` · ${esc(n.repo)}` : ''}${n.sensitive ? ` · <span style="color:var(--${n.sensitive === 'pii' ? 'pii' : 'bad'})">${n.sensitive === 'pii' ? T('personal data', 'персональные данные') : T('secret', 'секрет')}</span>` : ''}</div>
      ${n.file ? `<div class="file">${esc(n.file)}${n.line ? `:${n.line}` : ''}</div>` : ''}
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
    card.querySelectorAll('li[data-id]').forEach((li) =>
      li.addEventListener('click', () => {
        const m = byId.get(li.dataset.id);
        if (!visibleSet().has(m.id)) {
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
    const hit = graph.graphData().nodes.find(matches);
    if (hit) {
      select(hit.id);
      graph.centerAt(hit.x, hit.y, 500);
      graph.zoom(3, 500);
    }
  });

  refresh();
  const depth = /depth=(\d)/.exec(location.hash);
  if (depth) state.depth = Math.min(4, Math.max(1, Number(depth[1])));
  const fromHash = /view=([\w-]+)/.exec(location.hash);
  if (fromHash) applyPreset(fromHash[1]);
  else if (depth) refresh();
  const pick = /select=([^&]+)/.exec(location.hash);
  if (pick && byId.has(decodeURIComponent(pick[1]))) setTimeout(() => select(decodeURIComponent(pick[1])), 300);
  window.__memoryGraph = graph;
  setTimeout(() => graph.zoomToFit(600, 40), 1500);
})();
