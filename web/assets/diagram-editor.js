(() => {
  const api = new URL('./api/projects', location.href).href;
  const ns = 'http://www.w3.org/2000/svg';
  const $ = id => document.getElementById('studio-' + id);
  const board = $('board'), viewport = $('viewport'), title = $('title'), prompt = $('prompt');
  const surface = $('surface'), marquee = $('marquee');
  const inspector = $('inspector'), status = $('status'), generate = $('generate');
  const shapes = [...document.querySelectorAll('[data-shape]')];
  const commands = Object.fromEntries([...document.querySelectorAll('[data-command]')].map(button => [button.dataset.command, button]));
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
  let flowConfiguring = false, flowPlaying = false, flowCurrent = null, flowFrame = 0, flowStarted = 0, flowRenderedIndex = -1;
  let insetX = 0, insetY = 0;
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
    $('ai-running').hidden = project?.state !== 'running';
    updateFlowPanel();
  }

  function currentItem() {
    if (selected?.ids.size === 1) return graph[selected.kind].find(item => selected.ids.has(item.id));
  }

  function select(kind, id) {
    selected = id ? { kind, ids: new Set([id]) } : null;
    updateInspector();
    draw();
  }

  function updateFlowPanel() {
    const list = $('flow-steps');
    const byId = new Map(graph.nodes.map(node => [node.id, node]));
    list.replaceChildren(...(graph.flow || []).map((id, index) => {
      const row = element('li');
      row.className = id === flowCurrent ? 'is-current' : '';
      const label = element('span', `${index + 1}. ${byId.get(id)?.label || 'Bloco removido'}`);
      const actions = element('span');
      actions.className = 'studio-flow-step-actions';
      for (const [text, action, disabled] of [
        ['↑', 'up', index === 0], ['↓', 'down', index === graph.flow.length - 1], ['×', 'remove', false],
      ]) {
        const button = element('button', text);
        button.type = 'button';
        button.dataset.flowAction = action;
        button.dataset.flowIndex = String(index);
        button.setAttribute('aria-label', action === 'up' ? 'Mover etapa para cima' : action === 'down' ? 'Mover etapa para baixo' : `Remover ${byId.get(id)?.label || 'etapa'}`);
        button.disabled = disabled || flowPlaying || busy || project?.state === 'running';
        actions.append(button);
      }
      row.append(label, actions);
      return row;
    }));
    $('flow-configure').setAttribute('aria-pressed', String(flowConfiguring));
    $('flow-configure').textContent = flowConfiguring ? 'Concluir sequência' : 'Configurar fluxo';
    $('flow-play').disabled = flowPlaying || graph.flow.length < 2;
    $('flow-play').disabled ||= busy || project?.state === 'running';
    $('flow-stop').disabled = !flowPlaying;
    $('flow-configure').disabled = busy || project?.state === 'running' || flowPlaying;
    $('flow-hint').textContent = flowConfiguring
      ? 'Clique nos blocos na ordem do fluxo. Clique em um bloco novamente para adicioná-lo outra vez.'
      : graph.flow.length ? `${graph.flow.length} etapas configuradas. A sequência será salva com o projeto.`
        : 'Clique em “Configurar fluxo” e selecione os blocos na ordem desejada.';
  }

  function addFlowStep(id) {
    if (!flowConfiguring) return false;
    if (graph.flow.length >= 200) return true;
    commit(() => { graph.flow.push(id); });
    return true;
  }

  function stopFlow() {
    flowPlaying = false;
    flowCurrent = null;
    flowRenderedIndex = -1;
    cancelAnimationFrame(flowFrame);
    updateFlowPanel();
    draw();
  }

  function playFlow() {
    if (graph.flow.length < 2 || flowPlaying) return;
    flowConfiguring = false;
    flowPlaying = true;
    flowStarted = performance.now();
    flowCurrent = graph.flow[0];
    flowRenderedIndex = -1;
    updateFlowPanel();
    draw();
    const tick = now => {
      if (!flowPlaying) return;
      const elapsed = now - flowStarted;
      const duration = 900;
      const progress = elapsed / duration;
      const index = Math.min(graph.flow.length - 1, Math.floor(progress));
      const fraction = index === graph.flow.length - 1 ? 0 : progress - index;
      if (index !== flowRenderedIndex) {
        flowRenderedIndex = index;
        flowCurrent = graph.flow[index];
        updateFlowPanel();
        draw();
      }
      const current = graph.nodes.find(node => node.id === graph.flow[index]);
      const next = graph.nodes.find(node => node.id === graph.flow[Math.min(index + 1, graph.flow.length - 1)]);
      if (!current || !next) return stopFlow();
      const a = center(current), b = center(next);
      const dot = $('flow').querySelector('.studio-flow-dot');
      if (dot) {
        dot.setAttribute('cx', a[0] + (b[0] - a[0]) * fraction);
        dot.setAttribute('cy', a[1] + (b[1] - a[1]) * fraction);
      }
      if (progress >= graph.flow.length - 1) {
        flowPlaying = false;
        flowCurrent = graph.flow.at(-1);
        updateFlowPanel();
        draw();
        return;
      }
      flowFrame = requestAnimationFrame(tick);
    };
    flowFrame = requestAnimationFrame(tick);
  }

  function updateInspector() {
    const item = currentItem();
    inspector.hidden = !item;
    const notice = $('no-selection');
    notice.hidden = Boolean(item);
    notice.textContent = selected?.ids.size > 1
      ? `${selected.ids.size} blocos selecionados. Arraste um deles para mover o grupo.`
      : 'Selecione um bloco ou uma conexão para editar.';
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
    if (flowPlaying) stopFlow();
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
      class: 'studio-node' + ((selected?.kind === 'nodes' && selected.ids.has(node.id)) || source === node.id ? ' is-selected' : '') + (flowCurrent === node.id ? ' is-flow-current' : ''),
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
      class: 'studio-edge' + (selected?.kind === 'edges' && selected.ids.has(edge.id) ? ' is-selected' : ''),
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
    const flow = $('flow');
    const route = (graph.flow || []).map(id => byId.get(id)).filter(Boolean);
    const routeLines = route.slice(1).map((node, index) => {
      const from = center(route[index]), to = center(node);
      return svg('path', { class: 'studio-flow-route', d: `M${from[0]} ${from[1]} L${to[0]} ${to[1]}` });
    });
    if (flowPlaying && route.length) {
      const node = byId.get(flowCurrent) || route[0], [x, y] = center(node);
      routeLines.push(svg('circle', { class: 'studio-flow-dot', cx: x, cy: y, r: 8 }));
    }
    flow.replaceChildren(...routeLines);
    updateFlowPanel();
    $('empty').hidden = graph.nodes.length > 0;
  }

  function sizeBoard(width, height) {
    board.setAttribute('width', width * zoom);
    board.setAttribute('height', height * zoom);
    board.style.left = insetX + 'px';
    board.style.top = insetY + 'px';
    surface.style.width = Math.ceil(width * zoom + 2 * insetX) + 'px';
    surface.style.height = Math.ceil(height * zoom + 2 * insetY) + 'px';
    $('zoom').textContent = Math.round(zoom * 100) + '%';
  }

  function world(clientX, clientY) {
    return new DOMPoint(clientX, clientY).matrixTransform(board.getScreenCTM().inverse());
  }

  function changeZoom(value, pointer) {
    const previous = zoom;
    zoom = clamp(value, .04, 2.4);
    if (previous === zoom) return;
    const rect = viewport.getBoundingClientRect();
    const x = pointer ? pointer.clientX - rect.left : viewport.clientWidth / 2;
    const y = pointer ? pointer.clientY - rect.top : viewport.clientHeight / 2;
    const targetX = insetX + (viewport.scrollLeft + x - insetX) * zoom / previous - x;
    const targetY = insetY + (viewport.scrollTop + y - insetY) * zoom / previous - y;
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
    if (!viewport.clientWidth || !viewport.clientHeight) return;
    if (!graph.nodes.length) {
      insetX = insetY = 0;
      zoom = 1;
      draw();
      viewport.scrollTo(0, 0);
      return;
    }
    const bounds = [$('nodes').getBBox()];
    if (graph.edges.length) bounds.push($('edges').getBBox());
    const left = Math.min(...bounds.map(box => box.x));
    const top = Math.min(...bounds.map(box => box.y));
    const right = Math.max(...bounds.map(box => box.x + box.width));
    const bottom = Math.max(...bounds.map(box => box.y + box.height));
    // A half-screen gutter on each side keeps even blocks at the board origin centerable.
    insetX = viewport.clientWidth / 2;
    insetY = viewport.clientHeight / 2;
    zoom = clamp(Math.min(1, (viewport.clientWidth - 70) / (right - left),
      (viewport.clientHeight - 80) / (bottom - top)), .04, 1);
    draw();
    viewport.scrollTo(insetX + (left + right) / 2 * zoom - viewport.clientWidth / 2,
      insetY + (top + bottom) / 2 * zoom - viewport.clientHeight / 2);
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
      selected = { kind: 'edges', ids: new Set([edge.id]) };
    });
  }

  viewport.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag || board.dataset.locked === 'true') return;
    const node = event.target.closest('[data-node]');
    const edge = event.target.closest('[data-edge]');
    if (!node && (edge || connecting)) {
      if (!connecting) select('edges', edge.dataset.edge);
      return;
    }
    if (node && connecting) {
      activateNode(node.dataset.node);
      return;
    }
    if (node && addFlowStep(node.dataset.node)) return;
    if (!node && event.pointerType === 'touch') {
      select(null);
      return;
    }
    const point = world(event.clientX, event.clientY);
    if (node) {
      const id = node.dataset.node;
      if (selected?.kind !== 'nodes' || !selected.ids.has(id)) select('nodes', id);
      const positions = graph.nodes.filter(item => selected.ids.has(item.id))
        .map(item => ({ item, x: item.x, y: item.y }));
      drag = {
        pointer: event.pointerId, point, positions, before: copy(graph),
        minX: -Math.min(...positions.map(position => position.x)),
        maxX: 5000 - Math.max(...positions.map(position => position.x)),
        minY: -Math.min(...positions.map(position => position.y)),
        maxY: 5000 - Math.max(...positions.map(position => position.y)),
      };
    } else {
      select(null);
      drag = { pointer: event.pointerId, point };
    }
    viewport.setPointerCapture(event.pointerId);
    viewport.focus({ preventScroll: true });
    event.preventDefault();
  });

  viewport.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const point = world(event.clientX, event.clientY);
    if (drag.positions) {
      const dx = clamp(Math.round(point.x - drag.point.x), drag.minX, drag.maxX);
      const dy = clamp(Math.round(point.y - drag.point.y), drag.minY, drag.maxY);
      for (const { item, x, y } of drag.positions) {
        item.x = x + dx;
        item.y = y + dy;
      }
      drag.moved = Boolean(dx || dy);
    } else {
      const left = Math.min(point.x, drag.point.x), right = Math.max(point.x, drag.point.x);
      const top = Math.min(point.y, drag.point.y), bottom = Math.max(point.y, drag.point.y);
      if (marquee.hidden && Math.max(right - left, bottom - top) * zoom < 4) return;
      marquee.hidden = false;
      marquee.style.left = insetX + left * zoom + 'px';
      marquee.style.top = insetY + top * zoom + 'px';
      marquee.style.width = (right - left) * zoom + 'px';
      marquee.style.height = (bottom - top) * zoom + 'px';
      const ids = new Set(graph.nodes.filter(node => node.x <= right && node.x + node.width >= left &&
        node.y <= bottom && node.y + node.height >= top).map(node => node.id));
      selected = ids.size ? { kind: 'nodes', ids } : null;
      updateInspector();
    }
    draw();
  });

  function endDrag(event) {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (drag.positions && drag.moved) {
      if (event.type === 'pointercancel') {
        graph = drag.before;
        draw();
      } else {
        checkpoint(drag.before);
        markDirty();
      }
    }
    drag = null;
    marquee.hidden = true;
  }

  viewport.addEventListener('pointerup', endDrag);
  viewport.addEventListener('pointercancel', endDrag);
  viewport.addEventListener('lostpointercapture', endDrag);
  board.addEventListener('keydown', event => {
    if (board.dataset.locked === 'true' || !['Enter', ' '].includes(event.key)) return;
    const node = event.target.closest('[data-node]');
    const edge = event.target.closest('[data-edge]');
    if (node && flowConfiguring) addFlowStep(node.dataset.node);
    else if (node) activateNode(node.dataset.node);
    else if (edge && !connecting) select('edges', edge.dataset.edge);
    else return;
    event.preventDefault();
    viewport.focus({ preventScroll: true });
  });

  function deleteSelection() {
    if (!selected || commands.delete.disabled) return;
    const { kind, ids } = selected;
    commit(() => {
      graph[kind] = graph[kind].filter(item => !ids.has(item.id));
      if (kind === 'nodes') {
        graph.edges = graph.edges.filter(edge => !ids.has(edge.source) && !ids.has(edge.target));
        graph.flow = (graph.flow || []).filter(id => !ids.has(id));
      }
      selected = null;
      stopConnecting();
    });
  }

  for (const button of shapes) {
    button.addEventListener('click', () => {
      stopConnecting();
      const shape = button.dataset.shape;
      const [label, color, width, height] = defaults[shape];
      const x = clamp(Math.round((viewport.scrollLeft + 34 - insetX) / zoom + (graph.nodes.length % 6) * 22), 0, 5000);
      const y = clamp(Math.round((viewport.scrollTop + 30 - insetY) / zoom + (graph.nodes.length % 6) * 34), 0, 5000);
      const item = { id: crypto.randomUUID(), label, color, shape, width, height, x, y };
      commit(() => {
        graph.nodes.push(item);
        selected = { kind: 'nodes', ids: new Set([item.id]) };
      });
    });
  }

  commands.connect.addEventListener('click', () => {
    if (connecting) {
      stopConnecting();
      say(dirty ? 'Alterações pendentes.' : '');
    } else {
      connecting = true;
      source = selected?.kind === 'nodes' ? currentItem()?.id || null : null;
      commands.connect.setAttribute('aria-pressed', 'true');
      say(source ? 'Selecione o bloco de destino.' : 'Selecione o bloco de origem.');
    }
    draw();
  });

  $('flow-configure').addEventListener('click', () => {
    flowConfiguring = !flowConfiguring;
    if (flowConfiguring) {
      flowPlaying = false;
      cancelAnimationFrame(flowFrame);
      flowCurrent = null;
      stopConnecting();
    }
    updateFlowPanel();
    draw();
  });
  $('flow-play').addEventListener('click', playFlow);
  $('flow-stop').addEventListener('click', stopFlow);
  $('flow-steps').addEventListener('click', event => {
    const button = event.target.closest('[data-flow-action]');
    if (!button || flowPlaying) return;
    const index = Number(button.dataset.flowIndex);
    const next = [...graph.flow];
    if (button.dataset.flowAction === 'remove') next.splice(index, 1);
    else {
      const target = index + (button.dataset.flowAction === 'up' ? -1 : 1);
      if (target < 0 || target >= next.length) return;
      [next[index], next[target]] = [next[target], next[index]];
    }
    commit(() => { graph.flow = next; });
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
  commands['focus-ai'].addEventListener('click', () => {
    setAiPanel(true);
    prompt.focus();
  });
  function setAiPanel(open) {
    $('ai-panel').hidden = !open;
    $('ai-toggle').setAttribute('aria-expanded', String(open));
  }
  document.querySelectorAll('[data-command="toggle-ai"]').forEach(button => {
    button.addEventListener('click', () => setAiPanel($('ai-panel').hidden));
  });
  commands['toggle-palette'].addEventListener('click', () => {
    const collapsed = $('palette').classList.toggle('is-collapsed');
    commands['toggle-palette'].setAttribute('aria-expanded', String(!collapsed));
    commands['toggle-palette'].setAttribute('aria-label', collapsed ? 'Mostrar ferramentas de formas' : 'Ocultar ferramentas de formas');
    commands['toggle-palette'].textContent = collapsed ? '+' : '−';
  });
  commands['toggle-side'].addEventListener('click', () => {
    const collapsed = $('side').classList.toggle('is-collapsed');
    commands['toggle-side'].setAttribute('aria-expanded', String(!collapsed));
    commands['toggle-side'].setAttribute('aria-label', collapsed ? 'Mostrar ferramentas laterais' : 'Ocultar ferramentas laterais');
    commands['toggle-side'].textContent = collapsed ? '‹' : '›';
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !$('ai-panel').hidden) {
      setAiPanel(false);
      return;
    }
    if ($('editor').hidden) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      commands.save.click();
      return;
    }
    if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (selected) {
        event.preventDefault();
        deleteSelection();
      }
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      (event.shiftKey ? commands.redo : commands.undo).click();
    }
  });

  function syncUrl(home) {
    const url = new URL(location.href);
    if (!home && project) url.searchParams.set('projeto', project.id);
    else url.searchParams.delete('projeto');
    url.hash = home ? 'projetos' : '';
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
    syncUrl(false);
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
          const previousFlow = graph.flow || [];
          graph = copy(result.graph);
          graph.flow = previousFlow.filter(id => graph.nodes.some(node => node.id === id));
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
        if (!$('home').hidden) listing();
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
    graph = loaded ? copy(loaded.graph) : { nodes: [], edges: [], flow: [] };
    graph.flow = Array.isArray(graph.flow) ? graph.flow.filter(id => graph.nodes.some(node => node.id === id)) : [];
    title.value = loaded?.title || 'Sem título';
    prompt.value = '';
    selected = null;
    dirty = false;
    drag = null;
    flowConfiguring = false;
    flowPlaying = false;
    flowCurrent = null;
    setAiPanel(false);
    $('palette').classList.remove('is-collapsed');
    $('side').classList.remove('is-collapsed');
    commands['toggle-palette'].setAttribute('aria-expanded', 'true');
    commands['toggle-palette'].setAttribute('aria-label', 'Ocultar ferramentas de formas');
    commands['toggle-palette'].textContent = '−';
    commands['toggle-side'].setAttribute('aria-expanded', 'true');
    commands['toggle-side'].setAttribute('aria-label', 'Ocultar ferramentas laterais');
    commands['toggle-side'].textContent = '›';
    cancelAnimationFrame(flowFrame);
    past = [];
    future = [];
    zoom = 1;
    insetX = insetY = 0;
    marquee.hidden = true;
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

  async function open(id) {
    if (!canLeave()) return;
    busy = true;
    controls();
    try {
      const { project: loaded } = await request(undefined, id);
      reset(loaded);
      showEditor();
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
          if (project?.id === item.id) showEditor();
          else open(item.id);
        });
        card.append(element('h3', item.title), details, button);
        return card;
      }));
    } catch (error) {
      list.replaceChildren(element('p', error.message));
    }
  }

  function showEditor() {
    $('home').hidden = true;
    $('editor').hidden = false;
    document.body.classList.add('is-editing');
    syncUrl(false);
    fit();
  }

  function showHome() {
    $('editor').hidden = true;
    $('home').hidden = false;
    document.body.classList.remove('is-editing');
    syncUrl(true);
    listing();
  }

  commands.new.addEventListener('click', () => {
    if (!canLeave()) return;
    reset();
    showEditor();
    title.focus();
    title.select();
  });
  commands.home.addEventListener('click', () => {
    if (!canLeave()) return;
    if (dirty) reset(project);
    showHome();
  });

  const initialId = new URLSearchParams(location.search).get('projeto');
  reset();
  if (initialId) open(initialId);
  else showHome();
})();
