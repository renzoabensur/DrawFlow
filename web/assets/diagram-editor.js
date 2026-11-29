(() => {
  const api = new URL('./api/projects', location.href).href;
  const ns = 'http://www.w3.org/2000/svg';
  const $ = id => document.getElementById('studio-' + id);
  const board = $('board'), viewport = $('viewport'), title = $('title'), prompt = $('prompt');
  const inspector = $('inspector'), status = $('status'), generate = $('generate');
  const shapes = [...document.querySelectorAll('[data-shape]')];
  const commands = Object.fromEntries([...document.querySelectorAll('[data-command]')].map(button => [button.dataset.command, button]));
  const tabs = [$('editor-tab'), $('projects-tab')];
  const defaults = {
    process: ['Processo', 'blue', 174, 66],
    decision: ['Decisão', 'amber', 164, 96],
    database: ['Banco de dados', 'violet', 164, 76],
    terminal: ['Início / fim', 'green', 164, 60],
  };
  const textDate = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  const copy = value => structuredClone(value);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  let graph = { nodes: [], edges: [] };
  let project = null, dirty = false, busy = false, selected = null;
  let connecting = false, source = null, drag = null, zoom = 1;
  let past = [], future = [], pollTimer;

  window.addEventListener('beforeunload', event => {
    if (dirty) {
      event.preventDefault();
      event.returnValue = '';
    }
  });

  function say(message, error = false) {
    status.textContent = message;
    status.dataset.error = String(error);
  }

  function svg(tag, attributes, text) {
    const node = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attributes || {})) node.setAttribute(key, value);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function element(tag, text) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  async function request(options, id) {
    const url = id ? api + '?id=' + encodeURIComponent(id) : api;
    const response = await fetch(url, { cache: 'no-store', ...options });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Não foi possível acessar os projetos.');
    return payload;
  }

  function post(payload) {
    return request({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  function controls() {
    const locked = busy || project?.state === 'running';
    for (const button of [...shapes, commands.save, commands.connect, commands.delete]) button.disabled = locked;
    for (const input of inspector.querySelectorAll('input, select, textarea')) input.disabled = locked;
    title.disabled = locked;
    prompt.disabled = locked;
    generate.disabled = locked;
    commands.new.disabled = busy;
    commands.undo.disabled = locked || !past.length;
    commands.redo.disabled = locked || !future.length;
    generate.textContent = graph.nodes.length ? 'Revisar com IA' : 'Gerar diagrama';
    board.dataset.locked = String(Boolean(locked));
  }

  function currentItem() {
    return selected && graph[selected.kind].find(item => item.id === selected.id);
  }

  function select(kind, id) {
    selected = id ? { kind, id } : null;
    updateInspector();
    draw();
  }

  function updateInspector() {
    const item = currentItem();
    inspector.hidden = !item;
    $('no-selection').hidden = Boolean(item);
    if (!item) return;
    $('label').value = item.label;
    $('node-fields').hidden = selected.kind !== 'nodes';
    if (selected.kind === 'nodes') {
      for (const name of ['shape', 'color', 'width', 'height']) $(name).value = item[name];
    }
  }

  function checkpoint(previous = copy(graph)) {
    past.push(previous);
    if (past.length > 50) past.shift();
    future = [];
  }

  function markDirty() {
    dirty = true;
    say('Alterações pendentes.');
    controls();
  }

  function commit(change) {
    checkpoint();
    change();
    markDirty();
    updateInspector();
    draw();
  }

  function travel(from, to) {
    if (!from.length) return;
    to.push(copy(graph));
    graph = from.pop();
    selected = null;
    stopConnecting();
    markDirty();
    updateInspector();
    draw();
  }

  function stopConnecting() {
    connecting = false;
    source = null;
    commands.connect.setAttribute('aria-pressed', 'false');
  }

  function shapeGeometry(node) {
    const { width: w, height: h, shape } = node;
    if (shape === 'decision') {
      return [svg('polygon', { class: 'block', points: `${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}` })];
    }
    if (shape === 'database') {
      const rim = Math.min(14, h * .2);
      return [
        svg('path', { class: 'block', d: `M0 ${rim} A${w / 2} ${rim} 0 0 1 ${w} ${rim} V${h - rim} A${w / 2} ${rim} 0 0 1 0 ${h - rim}Z` }),
        svg('path', { class: 'block-detail', d: `M0 ${rim} A${w / 2} ${rim} 0 0 0 ${w} ${rim}` }),
      ];
    }
    return [svg('rect', { class: 'block', width: w, height: h, rx: shape === 'terminal' ? h / 2 : 10 })];
  }

  function blockLines(node) {
    const max = Math.max(5, Math.floor(node.width * (node.shape === 'decision' ? .58 : .84) / 8));
    const lineCount = Math.max(1, Math.floor((node.height - 15) / 16));
    const lines = [];
    for (const paragraph of (node.label || 'Sem rótulo').split('\n')) {
      let remaining = paragraph.trim();
      while (remaining.length > max) {
        const breakAt = remaining.lastIndexOf(' ', max);
        const end = breakAt > 0 ? breakAt : max;
        lines.push(remaining.slice(0, end));
        remaining = remaining.slice(end).trimStart();
      }
      lines.push(remaining);
    }
    if (lines.length > lineCount) lines[lineCount - 1] = lines[lineCount - 1].slice(0, max - 1) + '…';
    return lines.slice(0, lineCount);
  }

  function renderNode(node) {
    const group = svg('g', {
      class: 'studio-node' + ((selected?.kind === 'nodes' && selected.id === node.id) || source === node.id ? ' is-selected' : ''),
      'data-node': node.id, 'data-color': node.color, transform: `translate(${node.x} ${node.y})`,
      tabindex: 0, role: 'button', 'aria-label': node.label || 'Bloco sem rótulo',
    });
    group.append(svg('title', {}, node.label), ...shapeGeometry(node));
    const lines = blockLines(node);
    const text = svg('text', { 'text-anchor': 'middle', 'dominant-baseline': 'middle' });
    for (const [index, line] of lines.entries()) {
      text.append(svg('tspan', {
        x: node.width / 2,
        y: node.height / 2 + (node.shape === 'database' ? 5 : 0) + (index - (lines.length - 1) / 2) * 16,
      }, line));
    }
    group.append(text);
    return group;
  }

  function center(node) {
    return [node.x + node.width / 2, node.y + node.height / 2];
  }

  function port(node, toward) {
    const [x, y] = center(node);
    const dx = (toward[0] - x) || (toward[1] === y ? 1 : 0);
    const dy = toward[1] - y;
    const u = Math.abs(dx) / (node.width / 2), v = Math.abs(dy) / (node.height / 2);
    const factor = node.shape === 'decision' ? u + v : Math.max(u, v);
    return [x + dx / factor, y + dy / factor];
  }

  function renderEdge(edge, byId) {
    const a = byId.get(edge.source), b = byId.get(edge.target);
    const group = svg('g', {
      class: 'studio-edge' + (selected?.kind === 'edges' && selected.id === edge.id ? ' is-selected' : ''),
      'data-edge': edge.id, tabindex: 0, role: 'button',
      'aria-label': edge.label || `Conexão de ${a.label} para ${b.label}`,
    });
    let d, x, y;
    if (a === b) {
      const [cx, cy] = center(a);
      d = `M ${a.x + a.width} ${cy} C ${a.x + a.width + 88} ${cy - 5}, ${cx + 85} ${a.y - 80}, ${cx} ${a.y}`;
      x = a.x + a.width + 30;
      y = a.y - 10;
    } else {
      const [x1, y1] = port(a, center(b)), [x2, y2] = port(b, center(a));
      d = `M ${x1} ${y1} L ${x2} ${y2}`;
      x = (x1 + x2) / 2;
      y = (y1 + y2) / 2 - 6;
    }
    group.append(svg('path', { class: 'studio-edge-hit', d }),
      svg('path', { class: 'studio-stroke', d, 'marker-end': 'url(#studio-arrow)' }));
    if (edge.label) group.append(svg('text', { x, y, 'text-anchor': 'middle' }, edge.label));
    return group;
  }

  function draw() {
    const width = Math.max(850, ...graph.nodes.map(node => node.x + node.width + 140));
    const height = Math.max(650, ...graph.nodes.map(node => node.y + node.height + 120));
    board.setAttribute('viewBox', `0 0 ${width} ${height}`);
    sizeBoard(width, height);
    const byId = new Map(graph.nodes.map(node => [node.id, node]));
    $('edges').replaceChildren(...graph.edges.map(edge => renderEdge(edge, byId)));
    $('nodes').replaceChildren(...graph.nodes.map(renderNode));
    $('empty').hidden = graph.nodes.length > 0;
  }

  function sizeBoard(width, height) {
    board.setAttribute('width', width * zoom);
    board.setAttribute('height', height * zoom);
    $('zoom').textContent = Math.round(zoom * 100) + '%';
  }

  function world(clientX, clientY) {
    return new DOMPoint(clientX, clientY).matrixTransform(board.getScreenCTM().inverse());
  }

  function changeZoom(value, pointer) {
    const previous = zoom;
    zoom = clamp(value, .12, 2.4);
    if (previous === zoom) return;
    const rect = viewport.getBoundingClientRect();
    const x = pointer ? pointer.clientX - rect.left : viewport.clientWidth / 2;
    const y = pointer ? pointer.clientY - rect.top : viewport.clientHeight / 2;
    const targetX = (viewport.scrollLeft + x) * zoom / previous - x;
    const targetY = (viewport.scrollTop + y) * zoom / previous - y;
    const { width, height } = board.viewBox.baseVal;
    sizeBoard(width, height);
    viewport.scrollTo(targetX, targetY);
  }

  let gestureZoom;
  viewport.addEventListener('wheel', event => {
    const mode = event.deltaMode;
    const vertical = event.deltaY;
    // A pinch is a modified wheel event in Chromium. Fine pixel steps also
    // support a vertical two-finger slide on precision trackpads.
    const fineScroll = mode === 0 && Math.abs(vertical) < 45 && Math.abs(vertical) > Math.abs(event.deltaX);
    if (!event.ctrlKey && !event.metaKey && !fineScroll) return;
    if (!vertical) return;
    event.preventDefault();
    if (gestureZoom !== undefined) return;
    const pixels = vertical * (mode === 1 ? 16 : mode === 2 ? viewport.clientHeight : 1);
    changeZoom(zoom * Math.exp(-clamp(pixels, -160, 160) / 360), event);
  }, { passive: false });
  viewport.addEventListener('gesturestart', event => {
    event.preventDefault();
    gestureZoom = zoom;
  }, { passive: false });
  viewport.addEventListener('gesturechange', event => {
    if (gestureZoom === undefined || !Number.isFinite(event.scale)) return;
    event.preventDefault();
    changeZoom(gestureZoom * event.scale, event);
  }, { passive: false });
  viewport.addEventListener('gestureend', () => { gestureZoom = undefined; });

  function fit() {
    if (!graph.nodes.length) {
      changeZoom(1);
      return;
    }
    const left = Math.min(...graph.nodes.map(node => node.x));
    const top = Math.min(...graph.nodes.map(node => node.y));
    const right = Math.max(...graph.nodes.map(node => node.x + node.width));
    const bottom = Math.max(...graph.nodes.map(node => node.y + node.height));
    if (!viewport.clientWidth || !viewport.clientHeight) return;
    zoom = clamp(Math.min(1, (viewport.clientWidth - 70) / (right - left), (viewport.clientHeight - 80) / (bottom - top)), .12, 1);
    draw();
    viewport.scrollTo(left * zoom - 30, top * zoom - 30);
  }

  function activateNode(id) {
    if (!connecting) {
      select('nodes', id);
      return;
    }
    if (!source) {
      source = id;
      say('Selecione o bloco de destino.');
      draw();
      return;
    }
    const from = source;
    stopConnecting();
    if (graph.edges.some(edge => edge.source === from && edge.target === id)) {
      say('Esses blocos já têm uma conexão.');
      draw();
      return;
    }
    const edge = { id: crypto.randomUUID(), source: from, target: id, label: '' };
    commit(() => {
      graph.edges.push(edge);
      selected = { kind: 'edges', id: edge.id };
    });
  }

  board.addEventListener('pointerdown', event => {
    if (event.button !== 0 || board.dataset.locked === 'true') return;
    const node = event.target.closest('[data-node]');
    const edge = event.target.closest('[data-edge]');
    if (!node) {
      if (!connecting) select(edge ? 'edges' : null, edge?.dataset.edge);
      return;
    }
    const id = node.dataset.node;
    activateNode(id);
    if (selected?.kind !== 'nodes' || selected.id !== id || connecting) return;
    const point = world(event.clientX, event.clientY);
    const item = currentItem();
    drag = { pointer: event.pointerId, point, x: item.x, y: item.y, before: copy(graph), moved: false };
    board.setPointerCapture(event.pointerId);
    viewport.focus({ preventScroll: true });
    event.preventDefault();
  });

  board.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const point = world(event.clientX, event.clientY);
    const item = currentItem();
    const x = clamp(Math.round(drag.x + point.x - drag.point.x), 0, 5000);
    const y = clamp(Math.round(drag.y + point.y - drag.point.y), 0, 5000);
    if (item.x === x && item.y === y) return;
    drag.moved = true;
    item.x = x;
    item.y = y;
    draw();
  });

  function endDrag(event) {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (drag.moved) {
      checkpoint(drag.before);
      markDirty();
    }
    drag = null;
  }

  board.addEventListener('pointerup', endDrag);
  board.addEventListener('pointercancel', endDrag);
  board.addEventListener('lostpointercapture', endDrag);
  board.addEventListener('keydown', event => {
    if (board.dataset.locked === 'true' || !['Enter', ' '].includes(event.key)) return;
    const node = event.target.closest('[data-node]');
    const edge = event.target.closest('[data-edge]');
    if (node) activateNode(node.dataset.node);
    else if (edge && !connecting) select('edges', edge.dataset.edge);
    else return;
    event.preventDefault();
    viewport.focus({ preventScroll: true });
  });

  function deleteSelection() {
    if (!currentItem() || commands.delete.disabled) return;
    const { kind, id } = selected;
    commit(() => {
      graph[kind] = graph[kind].filter(item => item.id !== id);
      if (kind === 'nodes') graph.edges = graph.edges.filter(edge => edge.source !== id && edge.target !== id);
      selected = null;
      stopConnecting();
    });
  }

  for (const button of shapes) {
    button.addEventListener('click', () => {
      stopConnecting();
      const shape = button.dataset.shape;
      const [label, color, width, height] = defaults[shape];
      const x = clamp(Math.round((viewport.scrollLeft + 34) / zoom + (graph.nodes.length % 6) * 22), 0, 5000);
      const y = clamp(Math.round((viewport.scrollTop + 30) / zoom + (graph.nodes.length % 6) * 34), 0, 5000);
      const item = { id: crypto.randomUUID(), label, color, shape, width, height, x, y };
      commit(() => {
        graph.nodes.push(item);
        selected = { kind: 'nodes', id: item.id };
      });
    });
  }

  commands.connect.addEventListener('click', () => {
    if (connecting) {
      stopConnecting();
      say(dirty ? 'Alterações pendentes.' : '');
    } else {
      connecting = true;
      source = selected?.kind === 'nodes' ? selected.id : null;
      commands.connect.setAttribute('aria-pressed', 'true');
      say(source ? 'Selecione o bloco de destino.' : 'Selecione o bloco de origem.');
    }
    draw();
  });

  function changeField(name) {
    const item = currentItem();
    if (!item) return;
    const field = $(name);
    if (field.type === 'number' && !field.value.trim()) {
      updateInspector();
      return;
    }
    const value = field.type === 'number'
      ? clamp(Math.round(Number(field.value)), Number(field.min), Number(field.max)) : field.value;
    if (item[name] !== value) commit(() => { item[name] = value; });
  }

  for (const name of ['label', 'shape', 'color', 'width', 'height']) {
    $(name).addEventListener('change', () => changeField(name));
  }

  inspector.addEventListener('submit', event => event.preventDefault());
  title.addEventListener('input', markDirty);
  commands.delete.addEventListener('click', deleteSelection);
  commands.undo.addEventListener('click', () => travel(past, future));
  commands.redo.addEventListener('click', () => travel(future, past));
  commands['zoom-in'].addEventListener('click', () => changeZoom(zoom * 1.2));
  commands['zoom-out'].addEventListener('click', () => changeZoom(zoom / 1.2));
  commands.fit.addEventListener('click', fit);
  commands['focus-ai'].addEventListener('click', () => prompt.focus());
  document.addEventListener('keydown', event => {
    if ($('editor').hidden) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      commands.save.click();
      return;
    }
    if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (currentItem()) {
        event.preventDefault();
        deleteSelection();
      }
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      (event.shiftKey ? commands.redo : commands.undo).click();
    }
  });

  function syncUrl(tab) {
    const url = new URL(location.href);
    if (project) url.searchParams.set('projeto', project.id);
    else url.searchParams.delete('projeto');
    url.hash = tab ? 'projetos' : '';
    history.replaceState(history.state, '', url);
  }

  async function save() {
    document.activeElement?.blur();
    if (project && !dirty) return project;
    const { project: saved } = await post({
      action: 'save', id: project?.id, revision: project?.revision, title: title.value, graph,
    });
    project = saved;
    title.value = saved.title;
    dirty = false;
    syncUrl($('editor').hidden);
    return saved;
  }

  commands.save.addEventListener('click', async () => {
    busy = true;
    try {
      const saving = save();
      controls();
      await saving;
      say('Projeto salvo.');
    } catch (error) {
      say(error.message, true);
    } finally {
      busy = false;
      controls();
    }
  });

  function poll(id) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => {
      if (project?.id !== id) return;
      try {
        const { project: result } = await request(undefined, id);
        if (project?.id !== id) return;
        if (result.state === 'running') {
          poll(id);
          return;
        }
        if (result.state === 'succeeded') {
          checkpoint();
          graph = copy(result.graph);
          title.value = result.title;
          selected = null;
          stopConnecting();
          dirty = false;
          prompt.value = '';
          say('Diagrama atualizado e salvo.');
          draw();
          fit();
          updateInspector();
        } else {
          say(result.message || 'A geração terminou sem alterar o diagrama.', result.state === 'failed');
        }
        project = result;
        controls();
        if (!$('projects').hidden) listing();
      } catch {
        if (project?.id !== id) return;
        say('Reconectando para consultar a geração…');
        poll(id);
      }
    }, 1300);
  }

  $('ai-form').addEventListener('submit', async event => {
    event.preventDefault();
    const instruction = prompt.value.trim();
    if (!instruction || generate.disabled) return;
    busy = true;
    try {
      const saving = save();
      controls();
      const current = await saving;
      await post({ action: 'generate', id: current.id, revision: current.revision, instruction });
      project.state = 'running';
      say('A IA está trabalhando no diagrama…');
      poll(project.id);
    } catch (error) {
      say(error.message, true);
    } finally {
      busy = false;
      controls();
    }
  });

  function canLeave() {
    return !busy && (!dirty || window.confirm('Descartar as alterações ainda não salvas?'));
  }

  function reset(loaded = null) {
    clearTimeout(pollTimer);
    project = loaded;
    graph = loaded ? copy(loaded.graph) : { nodes: [], edges: [] };
    title.value = loaded?.title || 'Sem título';
    prompt.value = '';
    selected = null;
    dirty = false;
    drag = null;
    past = [];
    future = [];
    zoom = 1;
    viewport.scrollTo(0, 0);
    stopConnecting();
    updateInspector();
    controls();
    draw();
    if (loaded?.state === 'running') {
      say('A IA está trabalhando no diagrama…');
      poll(loaded.id);
    } else if (loaded?.state === 'failed') {
      say(loaded.message, true);
    } else {
      say(loaded ? 'Projeto salvo.' : '');
    }
  }

  async function open(id, switchToEditor = true) {
    if (!canLeave()) return;
    busy = true;
    controls();
    try {
      const { project: loaded } = await request(undefined, id);
      if (switchToEditor) showTab(0);
      reset(loaded);
      syncUrl(!$('projects').hidden);
      fit();
    } catch (error) {
      say(error.message, true);
    } finally {
      busy = false;
      controls();
    }
  }

  async function listing() {
    const list = $('project-list');
    try {
      const { projects } = await request();
      if (!projects.length) {
        list.replaceChildren(element('p', 'Nenhum projeto salvo.'));
        return;
      }
      list.replaceChildren(...projects.map(item => {
        const card = element('article');
        const details = element('p', item.state === 'running' ? 'Geração em andamento' : textDate.format(item.updated * 1000));
        details.className = 'studio-help';
        const button = element('button', 'Abrir no editor');
        button.type = 'button';
        button.className = 'studio-button';
        button.addEventListener('click', () => {
          if (project?.id === item.id) showTab(0);
          else open(item.id);
        });
        card.append(element('h3', item.title), details, button);
        return card;
      }));
    } catch (error) {
      list.replaceChildren(element('p', error.message));
    }
  }

  function showTab(index, updateUrl = true) {
    for (const [position, tab] of tabs.entries()) {
      tab.setAttribute('aria-selected', String(position === index));
      tab.tabIndex = position === index ? 0 : -1;
      document.getElementById(tab.getAttribute('aria-controls')).hidden = position !== index;
    }
    if (updateUrl) syncUrl(index);
    if (index === 1) listing();
  }

  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener('click', () => showTab(index));
    tab.addEventListener('keydown', event => {
      const next = { ArrowRight: 1 - index, ArrowLeft: 1 - index, Home: 0, End: 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      showTab(next);
      tabs[next].focus();
    });
  }

  commands.new.addEventListener('click', () => {
    if (!canLeave()) return;
    reset();
    showTab(0);
    title.focus();
    title.select();
  });

  const initialId = new URLSearchParams(location.search).get('projeto');
  reset();
  showTab(location.hash === '#projetos' ? 1 : 0, false);
  if (initialId) open(initialId, false);
})();
