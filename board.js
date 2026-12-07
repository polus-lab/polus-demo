// Пробный редактор щита: устройства на рейках, провода от клеммы к клемме,
// витые пары. Где что лежит и сколько нужно провода, считает ядро
// (crates/panel-render/src/board.rs); правка — командами
// (crates/panel-ops/src/board.rs). Здесь мышь и формы.
// Общие `tauri`, `web`, `esc`, `isTyping` и `$` объявлены в app.js.

"use strict";

(() => {
  const view = $("board-view");

  const COLORS = [
    ["brown", "коричневый", "#7b4a26"], ["black", "чёрный", "#1f2226"], ["grey", "серый", "#8a8d91"],
    ["blue", "синий", "#1565c0"], ["green_yellow", "жёлто-зелёный", "linear-gradient(135deg,#2e7d32 50%,#f4d03f 50%)"],
    ["red", "красный", "#c62828"], ["white", "белый", "#f5f5f2"], ["orange", "оранжевый", "#ef7d1a"],
    ["yellow", "жёлтый", "#f2c81f"], ["green", "зелёный", "#2e9e4f"], ["violet", "фиолетовый", "#7b3fa0"],
  ];
  const NO_COLOR = "repeating-linear-gradient(135deg,#6d7681 0 3px,#dfe3e8 3px 6px)";
  // Обозначения, уже принятые в примере щита; остальное — «A».
  const PREFIX = { mcb: "QF", rcbo: "QF", rccb: "QD", switch_disconnector: "QS" };
  // Назначения клемм в том порядке, в каком их показываем.
  const ROLES = [
    ["phase", "L"], ["neutral", "N"], ["pe", "PE"], ["bus_a", "A"], ["bus_b", "B"], ["supply_plus", "V+"],
    ["supply_minus", "GND"], ["supply_out", "Vout"], ["output", "выход"], ["common", "общий выходов"],
    ["input", "вход"], ["input_common", "общий входов"], ["control", "управление"], ["other", "прочее"],
  ];
  const ROLE_NAME = Object.fromEntries(ROLES);
  const PARTNER = { bus_a: "bus_b", bus_b: "bus_a" };
  const WIRE_WIDTH = 1.7;
  const STRAND_WIDTH = 1.35;

  /** Настройка показа из памяти браузера; её может не быть. */
  function kept(key) {
    try { return localStorage.getItem(`polus.${key}`); } catch { return null; }
  }
  function keep(key, value) {
    try { localStorage.setItem(`polus.${key}`, value); } catch { /* не запомнится — не беда */ }
  }

  const bd = {
    active: false,
    raw: "",
    file: null,
    board: null,
    scene: null, // показываемая сцена: записанная или предварительная
    saved: null, // сцена записанного щита
    undo: false,
    redo: false,
    cards: [],
    enclosures: [], // каталог корпусов щитов: приходит вместе со щитом
    filter: "",
    folded: new Set(), // свёрнутые группы списка устройств
    maker: kept("maker") || "", // список слева: только этот производитель
    wired: kept("wired") === "1", // и только с клеммами
    looks: new Map(), // серия → { card, artUrl }
    tool: "select",
    placing: null, // { family, kind, width, side, rail, x, host }
    devices: new Set(), // выбранные устройства
    wires: new Set(), // выбранные провода
    terms: new Map(), // выбранные клеммы: ключ → { placement, terminal }
    tab: kept("tab") || "problems", // вкладка щита: problems, wires, board
    fromList: false, // выбрано из списка справа: список остаётся на месте
    problem: "", // замечание, показанное на рисунке
    ends: [], // уже выбранные клеммы провода или пары
    ghost: null, // обозначения проводов, показанных до записи
    ghostTo: "", // ключ клеммы, до которой он показан
    mouse: null, // мм
    hover: null, // клемма под мышью: { placement, terminal }
    drag: null,
    cam: { x: 0, y: 0, k: 2 },
    fitted: true,
    space: false,
    tags: kept("tags") || "all", // бирки: all — все, ends — только у клемм, none — нет
    snap: kept("snap") !== "0", // прилипать к соседям и концам рейки
    step: Number(kept("step")) || 0, // шаг перестановки, мм; 0 — любое место
    names: kept("names") !== "0", // обозначения не уходят за край и читаются мелко
    list: kept("list") ? kept("list") === "1" : window.innerWidth >= 1000,
    side: kept("side") !== "0",
    error: "",
    note: "", // подсказка после действия
    caution: "", // замечание к только что проложенному проводу
    busy: Promise.resolve(),
    pending: 0,
  };

  // --- связь с ядром ----------------------------------------------------------

  /** Кабельный журнал в XLSX. Собирает его ядро; оболочки отличаются только тем, как отдать файл. */
  async function journal() {
    try {
      if (web) {
        await web.journal(bd.board);
      } else if (tauri) {
        // Окно спрашивает, куда сохранить; файл пишет программа.
        const path = await tauri.dialog.save({
          defaultPath: bd.file.replace(/(\.board)?\.json$/i, "") + ".journal.xlsx",
          filters: [{ name: "Excel", extensions: ["xlsx"] }],
        });
        if (!path) return;
        await tauri.core.invoke("journal", { path, language: "ru" });
        bd.note = `Кабельный журнал записан: ${path}`;
      } else {
        // Браузер скачивает файл, страница остаётся на месте.
        window.location.href = "/journal.xlsx";
        return;
      }
    } catch (error) {
      bd.error = String(error.message || error);
    }
    renderStatus();
  }

  async function post(command, request) {
    const body = JSON.stringify(request);
    if (web) return web.call(command, body);
    if (tauri) {
      try {
        return await tauri.core.invoke(command, { request: body });
      } catch (error) {
        throw new Error(String(error));
      }
    }
    const response = await fetch(`/api/${command}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Polus-Edit": "1" },
      body,
    });
    const text = await response.text();
    if (!response.ok) {
      let message = text;
      try { message = JSON.parse(text).error; } catch { /* не JSON — покажем как есть */ }
      throw new Error(message || "ядро не ответило");
    }
    return text;
  }

  /** Принимает ответ ядра. */
  function accept(text) {
    bd.raw = text;
    const answer = JSON.parse(text);
    Object.assign(bd, {
      file: answer.file, board: answer.board, scene: answer.scene || null, saved: answer.scene || null,
      undo: answer.undo || false, redo: answer.redo || false,
      enclosures: answer.enclosures || [],
    });
    for (const id of [...bd.devices]) if (!sceneDevice(id)) bd.devices.delete(id);
    for (const id of [...bd.wires]) if (!sceneWire(id)) bd.wires.delete(id);
    for (const [key, end] of [...bd.terms]) if (!terminalOf(end)) bd.terms.delete(key);
    bd.ends = bd.ends.filter((end) => sceneDevice(end.placement));
  }

  /**
   * Просьбы идут по очереди: следующая ждёт ответа предыдущей. Если просьба —
   * функция, она составляется в свой черёд: так обозначение нового провода
   * выбирается, когда предыдущий уже записан.
   */
  function send(request) {
    const run = async () => {
      bd.pending += 1;
      try {
        accept(await post("board", typeof request === "function" ? request() : request));
        bd.error = "";
        return true;
      } catch (error) {
        bd.error = error.message;
        bd.scene = bd.saved;
        return false;
      } finally {
        bd.pending -= 1;
        render();
      }
    };
    bd.busy = bd.busy.then(run, run);
    return bd.busy;
  }

  const edit = (command) => send(() => ({ edit: typeof command === "function" ? command() : command }));

  // Показ без записи: посылаем только последнее положение мыши.
  const preview = { waiting: null, running: false, stamp: 0 };

  async function showPreview(command) {
    preview.waiting = command;
    if (preview.running) return;
    preview.running = true;
    try {
      while (preview.waiting) {
        const next = preview.waiting;
        preview.waiting = null;
        const stamp = preview.stamp;
        const text = await post("board", { preview: next });
        // Показ отменили, пока ядро считало: ответ не нужен, но следующую просьбу не теряем.
        if (stamp !== preview.stamp) continue;
        bd.scene = JSON.parse(text).scene;
        renderWires();
        renderTags();
        renderDevices();
      }
    } catch (error) {
      bd.error = error.message;
      renderStatus();
    } finally {
      preview.running = false;
    }
  }

  function stopPreview() {
    preview.stamp += 1;
    preview.waiting = null;
  }

  /**
   * Показывает, как ляжет провод от клеммы `from` до клеммы `to`, ещё не записывая его.
   * Без второй клеммы показ убирается.
   */
  function previewWire(from, to) {
    previewAdd(to && !sameEnd(from, to) ? endKey(to) : "", () => {
      const ids = wireNames(1);
      return { ids, command: { op: "add_wire", wire: { id: ids[0], a: from, b: to } } };
    });
  }

  /** То же для витой пары: от двух клемм первого устройства до клеммы `end` второго и её пары. */
  function previewPair(ends, end) {
    const t = end && terminalOf(end);
    const other = t && end.placement !== ends[0].placement ? partner(end, t) : null;
    previewAdd(other ? endKey(end) : "", () => pairCommand(orderPair([...ends, end, other])));
  }

  /** `key` — до какой клеммы показываем; пустой — убрать показ. */
  function previewAdd(key, make) {
    if (key === bd.ghostTo) return;
    if (!key) return dropGhost();
    // Пока предыдущий провод записывается, свободное обозначение ещё неизвестно: подождём.
    if (bd.pending) return;
    bd.ghostTo = key;
    const { ids, command } = make();
    bd.ghost = ids;
    showPreview(command);
  }

  /** Жилы пары по порядку: линию A соединяем с A, даже если щёлкнули сначала по B. */
  function orderPair([a1, a2, b1, b2]) {
    const role = (e) => terminalOf(e)?.role;
    return role(a1) in PARTNER && role(a1) === role(b2) ? [a1, a2, b2, b1] : [a1, a2, b1, b2];
  }

  function pairCommand([a1, a2, b1, b2]) {
    const ids = wireNames(2);
    return { ids, command: { op: "add_pair", id: pairName(), wires: [{ id: ids[0], a: a1, b: b1 }, { id: ids[1], a: a2, b: b2 }] } };
  }

  // --- перенос конца провода на другую клемму ------------------------------------------

  const END_GRAB = 12; // мм: провод, взятый не дальше этого от клеммы, взят за конец

  /** Конец провода (у пары — конец одной из жил) рядом с мышью: `{ wire, from }` или `null`. */
  function wireEndAt(id) {
    const strands = lineOf(id).map(sceneWire).filter(Boolean);
    const reach = Math.max(END_GRAB, 12 / bd.cam.k);
    let best = null;
    for (const wire of strands) {
      for (const from of [wire.a, wire.b]) {
        const t = terminalOf(from);
        const gap = t ? Math.hypot(t.x - bd.mouse.x, t.y - bd.mouse.y) : Infinity;
        if (gap <= reach && (!best || gap < best.gap)) best = { gap, wire, from };
      }
    }
    return best && { wire: best.wire, from: best.from };
  }

  /**
   * Команда переноса конца `from` провода `wire` на клемму `to`; `null` — так нельзя,
   * причина в `bd.error`. У витой пары: на том же устройстве переходит одна жила
   * (на клемму второй жилы — жилы меняются местами), на другое устройство переезжает
   * весь конец пары — вторая жила встаёт на парную клемму, линия A остаётся с A.
   */
  function endCommand({ wire, from }, to) {
    const move = (w, f, t) => ({ wire: w.id, from: f, to: t });
    const command = (...moves) => ({ op: "move_wire_ends", moves });
    if (!wire.pair) return command(move(wire, from, to));
    const other = scenePair(wire.pair).wires.map(sceneWire).find((w) => w.id !== wire.id);
    const otherFrom = other.a.placement === from.placement ? other.a : other.b;
    if (to.placement === from.placement) {
      return sameEnd(to, otherFrom) ? command(move(wire, from, to), move(other, otherFrom, from)) : command(move(wire, from, to));
    }
    const t = terminalOf(to);
    const mate = t && partner(to, t);
    if (!mate) {
      bd.error = `у клеммы ${endName(to)} нет парной: витую пару сюда не перенести`;
      return null;
    }
    const far = sameEnd(wire.a, from) ? wire.b : wire.a;
    const role = (e) => terminalOf(e)?.role;
    const cross = role(far) in PARTNER && role(far) === role(mate);
    return cross ? command(move(wire, from, mate), move(other, otherFrom, to)) : command(move(wire, from, to), move(other, otherFrom, mate));
  }

  /** Показывает, как ляжет провод, если отпустить его конец на клемме `to`. */
  function previewEnd(drag, to) {
    const key = to ? endKey(to) : "";
    if (key === drag.shown) return;
    drag.shown = key;
    bd.error = "";
    drag.command = to ? endCommand(drag, to) : null;
    if (drag.command) return showPreview(drag.command);
    // Некуда или нельзя: провод возвращается на место.
    stopPreview();
    bd.scene = bd.saved;
    renderWires();
    renderTags();
    renderStatus();
  }

  /** Забывает показанный провод; рисунок остаётся как есть (его сменит ответ ядра). */
  function forgetGhost() {
    const shown = Boolean(bd.ghostTo);
    bd.ghost = null;
    bd.ghostTo = "";
    if (shown) stopPreview();
    return shown;
  }

  /** Убирает показанный провод с рисунка. */
  function dropGhost() {
    if (!forgetGhost()) return;
    bd.scene = bd.saved;
    bd.error = "";
    renderWires();
    renderTags();
    renderStatus();
  }

  async function loadCards() {
    const text = await post("cards", "list");
    bd.cards = JSON.parse(text).cards.filter((card) => !card.error && card.module !== "bay");
  }

  /** Карточка и рисунок серии; загружаются один раз. */
  function look(family) {
    if (!bd.looks.has(family)) {
      bd.looks.set(family, null);
      post("cards", { open: family }).then((text) => {
        const data = JSON.parse(text);
        const artUrl = data.art
          ? URL.createObjectURL(new Blob([data.art], { type: "image/svg+xml" })) : null;
        bd.looks.set(family, { card: data.card, artUrl });
        drawn.clear();
        render();
      }).catch(() => { /* карточки нет — рисуем пустое место */ });
    }
    return bd.looks.get(family);
  }

  // --- модель ------------------------------------------------------------------

  const sceneDevice = (id) => bd.scene?.devices.find((d) => d.id === id) || null;
  const sceneWire = (id) => bd.scene?.wires.find((w) => w.id === id) || null;
  const scenePair = (id) => bd.scene?.pairs.find((p) => p.id === id) || null;
  const boardDevice = (id) => bd.board?.devices.find((d) => d.id === id) || null;
  const rails = () => bd.board?.rails || [];
  const rail = (id) => rails().find((r) => r.id === id) || null;
  const railsDown = () => [...rails()].sort((a, b) => a.y - b.y);
  const round = (value) => Math.round(value * 10) / 10;
  const num = (value) => (value === null || value === undefined ? "" : String(value).replace(".", ","));
  const endName = (end) => `${end.placement}·${end.terminal}`;
  const endKey = (end) => `${end.placement}\n${end.terminal}`;
  const sameEnd = (a, b) => a && b && a.placement === b.placement && a.terminal === b.terminal;
  const wireTypes = (pair) => (bd.board?.wire_types || []).filter((t) => Boolean(t.pair) === pair);
  const onlyDevice = () => (bd.devices.size === 1 && !bd.wires.size ? [...bd.devices][0] : null);
  const nothingPicked = () => !bd.devices.size && !bd.wires.size;

  function terminalOf(end) {
    return sceneDevice(end.placement)?.terminals.find((t) => t.label === end.terminal) || null;
  }

  function freeName(prefix, taken) {
    for (let n = 1; ; n++) if (!taken.has(prefix + n)) return prefix + n;
  }
  const takenNames = () => new Set(bd.board.devices.map((d) => d.id));
  const deviceName = (kind, taken = takenNames()) => freeName(PREFIX[kind] || "A", taken);
  const pairName = () => freeName("P", new Set(bd.board.pairs.map((p) => p.id)));
  function wireNames(count) {
    const taken = new Set(bd.board.wires.map((w) => w.id));
    const names = [];
    while (names.length < count) {
      const name = freeName("", taken);
      taken.add(name);
      names.push(name);
    }
    return names;
  }

  function clearPick() {
    bd.devices.clear();
    bd.wires.clear();
    bd.terms.clear();
    bd.fromList = false;
    bd.problem = "";
  }

  /** Провода линии: обе жилы пары вместе, отдельный провод — сам по себе. */
  function lineOf(id) {
    const wire = sceneWire(id);
    if (!wire) return [];
    return wire.pair ? scenePair(wire.pair).wires : [id];
  }

  function pickWire(id, add) {
    const ids = lineOf(id);
    if (!ids.length) return;
    if (!add) clearPick();
    const remove = add && ids.every((i) => bd.wires.has(i));
    for (const i of ids) remove ? bd.wires.delete(i) : bd.wires.add(i);
    bd.terms.clear();
    bd.fromList = false;
  }

  /** Путь выбранного провода или выбранной пары. */
  function selectedPath() {
    const ids = [...bd.wires];
    if (!ids.length || bd.devices.size || !bd.scene) return null;
    const wire = sceneWire(ids[0]);
    if (ids.length === 1 && wire?.path) return { op: "route_wire", id: wire.id, path: wire.path };
    if (wire?.pair && ids.length === 2 && ids.every((id) => sceneWire(id)?.pair === wire.pair)) {
      const pair = scenePair(wire.pair);
      if (pair?.path) return { op: "route_pair", id: pair.id, path: pair.path };
    }
    return null;
  }

  // Привязка участка пути к осям других проводов и пар, как объектная привязка
  // в чертёжных программах: ближе стольких точек экрана — участок встаёт на ось.
  const LANE_SNAP = 8;

  /**
   * Ось, к которой привязать участок, который тянут. `flat` — участок поперечный
   * (двигается по высоте), `wanted` — куда его ведёт мышь. Смотрим участки того же
   * направления у остальных проводов и пар; берём ближайшую ось в пределах привязки.
   * Возвращает ось `at` и отрезок `from`…`to`, который занимают на ней эти участки, либо `null`.
   */
  function laneSnap(chosen, flat, wanted) {
    if (!bd.scene) return null;
    const paths = [
      ...bd.scene.wires.filter((w) => !w.pair && w.path && !(chosen.op === "route_wire" && w.id === chosen.id)),
      ...bd.scene.pairs.filter((p) => p.path && !(chosen.op === "route_pair" && p.id === chosen.id)),
    ].map((item) => item.path.points);
    const reach = LANE_SNAP / bd.cam.k;
    let best = null;
    for (const points of paths) {
      for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        const [across, along] = flat ? [1, 0] : [0, 1];
        // Участок другого направления или точка — не ось.
        if (Math.abs(a[across] - b[across]) > 0.01 || Math.abs(a[along] - b[along]) < 0.5) continue;
        const apart = Math.abs(a[across] - wanted);
        if (apart > reach) continue;
        const [from, to] = [Math.min(a[along], b[along]), Math.max(a[along], b[along])];
        if (best && Math.abs(best.at - a[across]) < 0.05) {
          // Ещё один участок на той же оси: ось тянется через все.
          best.from = Math.min(best.from, from);
          best.to = Math.max(best.to, to);
        } else if (!best || apart < Math.abs(best.at - wanted)) {
          best = { flat, at: a[across], from, to };
        }
      }
    }
    return best;
  }

  /** Устройство и пристыкованные к нему модули: ядро двигает их вместе. */
  function groupOf(id) {
    const own = boardDevice(id);
    const modules = bd.board.devices.filter((d) => d.host === id && d.rail === own.rail);
    return [id, ...modules.map((d) => d.id)];
  }

  /**
   * Место на рейке: прилипает к краям соседей и концам рейки. Границы того, что
   * двигаем, отсчитаны от места самого устройства. Alt — встать куда угодно.
   */
  function snap(railId, x, [left, right], except, free) {
    if (free) return round(x);
    const r = rail(railId);
    const spots = bd.snap ? [-left, r.length - right] : [];
    for (const d of (bd.snap && bd.saved?.devices) || []) {
      if (except.includes(d.id) || d.rail !== railId) continue;
      spots.push(d.x - r.x + d.width - left, d.x - r.x - right);
    }
    const reach = Math.max(2, 8 / bd.cam.k);
    let best = null;
    for (const spot of spots) {
      const gap = Math.abs(spot - x);
      if (gap <= reach && (best === null || gap < Math.abs(best - x))) best = spot;
    }
    if (best !== null) return round(best);
    return round(bd.step > 0 ? Math.round(x / bd.step) * bd.step : x);
  }

  function nearestRail(y) {
    return rails().reduce((best, r) => (!best || Math.abs(r.y - y) < Math.abs(best.y - y) ? r : best), null);
  }

  /** К чему пристыкуется боковой модуль, поставленный в это место. */
  function hostAt(railId, x) {
    const r = rail(railId);
    const left = bd.saved.devices.find((d) => d.rail === railId && Math.abs(d.x + d.width - r.x - x) <= 1);
    if (!left) return null;
    return boardDevice(left.id)?.host || (look(left.family)?.card.side_bus ? left.id : null);
  }

  /** Перестановка выбранных устройств; null — какой-то из них не хватит рейки. */
  function movesFor(ids, railShift, dx) {
    const order = railsDown();
    const moves = [];
    for (const id of ids) {
      const d = boardDevice(id);
      const at = order.findIndex((r) => r.id === d.rail) + railShift;
      if (!order[at]) return null;
      moves.push({ id, rail: order[at].id, x: round(d.x + dx) });
    }
    return moves;
  }

  // --- каркас --------------------------------------------------------------------

  view.innerHTML = `
    <div class="eq-list" id="bd-list">
      <div class="eq-list-head bd-list-head">
        <input id="bd-filter" placeholder="Найти: название, тип, тег, артикул" autocomplete="off">
        <select id="bd-maker" aria-label="Производитель"></select>
        <label><input type="checkbox" id="bd-wired"> только с клеммами</label>
      </div>
      <div class="eq-items" id="bd-items"></div>
    </div>
    <div class="eq-center">
      <div class="eq-tools" id="bd-tools">
        <button id="bd-list-toggle" title="Показать или скрыть список устройств" aria-label="Список устройств">☰</button>
        <button data-tool="select" title="Выбор и перемещение (V)">Выбор</button>
        <button data-tool="wire" title="Провод от клеммы к клемме (W)">Провод</button>
        <button data-tool="pair" title="Витая пара (P)">Витая пара</button>
        <span class="sep"></span>
        <button id="bd-undo" title="Отменить (Ctrl+Z)" aria-label="Отменить">↶</button>
        <button id="bd-redo" title="Вернуть (Ctrl+Shift+Z)" aria-label="Вернуть">↷</button>
        <span class="sep"></span>
        <button id="bd-fit" title="Показать целиком (F)" aria-label="Показать целиком">⤢</button>
        <button id="bd-3d" title="Объёмный вид щита: только просмотр">3D</button>
        <button id="bd-show" title="Настройки: что показывать и как ставить" aria-label="Настройки" aria-expanded="false">⚙&#xFE0E;</button>
        <button id="bd-help" title="Мышь и клавиши" aria-label="Мышь и клавиши" aria-expanded="false">?</button>
        <button id="bd-side-toggle" class="right" title="Показать или скрыть правую панель" aria-label="Правая панель">▤</button>
      </div>
      <div class="bd-stage">
        <svg id="bd-canvas" tabindex="0" aria-label="Щит">
          <g id="bd-world"><g id="bd-rails"></g><g id="bd-devices"></g><g id="bd-wires"></g><g id="bd-tags-layer"></g><g id="bd-terminals"></g><g id="bd-overlay"></g></g>
        </svg>
        <div id="bd-3d-stage" hidden></div>
        <div id="bd-tip" hidden></div>
        <div id="bd-settings" class="bd-settings" hidden>
          <b>Показ</b>
          <label>Бирки <select id="bd-tags"><option value="all">все</option><option value="ends">у клемм</option><option value="none">нет</option></select></label>
          <label>Провода <input type="range" id="bd-opacity" min="10" max="100" value="100" title="Бледнее — видно клеммы под проводами"></label>
          <label><input type="checkbox" id="bd-names"> обозначения видны всегда</label>
          <b>Перестановка</b>
          <label><input type="checkbox" id="bd-snap"> прилипать к соседям</label>
          <label>Шаг, мм <input id="bd-step" inputmode="decimal" placeholder="любой"></label>
          <span class="muted">С Alt — встать куда угодно.</span>
        </div>
        <div id="bd-help-box" class="bd-settings bd-help" hidden>
          <b>Мышь и клавиши</b>
          <div class="bd-keys">
            <b>рамка →</b><span>выбрать то, что внутри целиком</span>
            <b>рамка ←</b><span>выбрать и то, что задето</span>
            <b>Shift + рамка</b><span>начать поверх устройства; добавить к выбранному</span>
            <b>тянуть от клеммы</b><span>провод до другой клеммы</span>
            <b>тянуть участок провода</b><span>встаёт на ось соседнего провода или пары — пунктир; с Alt — куда угодно</span>
            <b>Shift + вторая клемма</b><span>следующий провод или пара — от неё, цепочкой</span>
            <b>Ctrl или Shift + щелчок</b><span>добавить к выбранному или убрать</span>
            <b>Ctrl+A</b><span>выбрать все устройства</span>
            <b>пробел, средняя, правая</b><span>двигать лист</span>
            <b>стрелки</b><span>сдвинуть на шаг; с Shift — на 10; ↑↓ — на другую рейку</span>
            <b>Ctrl+D</b><span>копия выбранных устройств</span>
            <b>Delete</b><span>убрать выбранное</span>
            <b>двойной щелчок</b><span>карточка устройства</span>
            <b>V W P F</b><span>выбор, провод, пара, целиком</span>
            <b>Esc</b><span>отменить начатое; снять выбор</span>
          </div>
        </div>
      </div>
      <div class="eq-status"><span id="bd-message"></span><span class="coords" id="bd-coords"></span></div>
    </div>
    <div class="eq-side" id="bd-side"></div>`;
  const canvas = $("bd-canvas");
  const layer = (name) => $(`bd-${name}`);

  // --- рисование ---------------------------------------------------------------------

  function render() {
    if (!bd.active) return;
    renderList();
    renderTools();
    renderCanvas();
    renderSide();
    renderStatus();
    window.polusBoard3d?.draw();
  }

  // Объёмный вид (board3d.js) берёт щит отсюда и сам ничего не правит.
  window.polusBoard = {
    scene: () => bd.scene,
    rails: () => rails(),
    look: (family) => look(family),
    selected: () => bd.devices,
    wires: () => bd.wires,
    /** Корпус щита из каталога; `null` — не выбран или его нет в каталоге. */
    enclosure: () => bd.enclosures.find((e) => e.id === bd.board?.enclosure) || null,
    pick(id) {
      clearPick();
      bd.devices.add(id);
      render();
    },
  };

  function renderTools() {
    for (const button of view.querySelectorAll("[data-tool]")) {
      button.classList.toggle("active", button.dataset.tool === bd.tool);
      button.disabled = !bd.board;
    }
    $("bd-undo").disabled = !bd.undo;
    $("bd-redo").disabled = !bd.redo;
    $("bd-list").hidden = !bd.list;
    $("bd-side").hidden = !bd.side;
    // Пока линия выбрана, остальные бледнеют: видно, откуда и куда она идёт.
    const focus = bd.wires.size && !bd.devices.size ? " focus" : "";
    canvas.setAttribute("class", `tool-${bd.tool}${focus}${bd.drag?.kind === "pan" ? " panning" : ""}`);
  }

  const listIcons = icons.watch($("bd-items"), (id) => post("cards", { open: id }));

  function renderList() {
    const makers = [...new Set(bd.cards.map((c) => c.manufacturer))].sort((a, b) => a.localeCompare(b, "ru"));
    const options = `<option value="">все производители</option>${makers.map((m) => `<option${m === bd.maker ? " selected" : ""}>${esc(m)}</option>`).join("")}`;
    if ($("bd-maker").dataset.shown !== options) {
      $("bd-maker").innerHTML = options;
      $("bd-maker").dataset.shown = options;
    }
    $("bd-wired").checked = bd.wired;
    const found = bd.cards.filter((c) => cardMatches(c, bd.filter)
      && (!bd.maker || !makers.includes(bd.maker) || c.manufacturer === bd.maker) && (!bd.wired || c.terminals));
    // При поиске свёрнутое раскрывается: найденное должно быть видно.
    const folded = (g) => !bd.filter.trim() && bd.folded.has(g.key);
    $("bd-items").innerHTML = kindGroups(found).map((g) => groupHeader(g, folded(g)) + (folded(g) ? "" : g.list.map((c) => `
      <button class="eq-item${bd.placing?.family === c.id ? " active" : ""}" data-place="${esc(c.id)}"${bd.board ? "" : " disabled"}>
        <i class="eq-icon"${c.art ? ` data-icon="${esc(c.id)}"` : ""}></i>
        <span class="eq-text"><b>${esc(c.series)}${c.poles ? ` ${esc(c.poles)}` : ""}</b><span>${esc(c.manufacturer)} · ${c.terminals ? `клемм: ${c.terminals}` : "клемм нет"}</span></span>
      </button>`).join(""))).join("") || `<div class="empty" style="padding:12px">Ничего не найдено.</div>`;
    listIcons.refresh();
  }

  function renderStatus() {
    const marked = bd.ends.map((end) => endName(end)).join(", ");
    const hints = {
      select: "Тянуть: устройство — переставить, от клеммы — провод, провод за конец — на другую клемму, по листу — рамка (с Shift — откуда угодно). Правая кнопка или пробел — двигать лист.",
      place: "Щёлкните по рейке. Esc — не ставить.",
      wire: bd.ends.length ? `От ${marked}: щёлкните по второй клемме; с Shift — следующий провод от неё. Esc — отменить.` : "Щёлкните по первой клемме. Esc — закончить.",
      pair: pairHint(marked),
    };
    const text = bd.board ? bd.note || hints[bd.tool] : "";
    $("bd-message").innerHTML = bd.error ? `<span class="error">${esc(bd.error)}</span>`
      : bd.caution ? `<span class="caution">${esc(bd.caution)}</span>` : esc(text);
    $("bd-message").title = bd.error || bd.caution || text;
    const picked = [];
    if (bd.devices.size > 1) picked.push(`устройств: ${bd.devices.size}`);
    if (bd.wires.size > 2) picked.push(`проводов: ${bd.wires.size}`);
    $("bd-coords").textContent = picked.length ? `выбрано ${picked.join(", ")}` : "";
  }

  function pairHint(marked) {
    if (!bd.ends.length) return "Щёлкните по клемме A или B первого устройства. Esc — закончить.";
    if (bd.ends.length === 1) return `${marked}: пары к ней не нашлось — щёлкните по второй клемме того же устройства.`;
    return bd.ends.length === 2 ? `От ${marked}: щёлкните по клемме второго устройства; с Shift — следующая пара от него.`
      : `${marked}: щёлкните по второй клемме того же устройства.`;
  }

  /** «0,35–1 мм²» — что допускает зажим по карточке. */
  function rangeText(range) {
    if (!range) return "в карточке не указано";
    return `${range.min == null ? "до " : `${num(range.min)}–`}${num(range.max)} мм²`;
  }

  /** Подпись клеммы рядом с мышью. */
  function renderTip(event) {
    const tip = $("bd-tip");
    const at = bd.hover && (!bd.drag || bd.drag.kind === "wire") ? terminalOf(bd.hover) : null;
    tip.hidden = !at;
    if (!at) return;
    const parts = [`${bd.hover.placement} · ${at.mark}`];
    if (at.group) parts.push(at.group);
    parts.push(rangeText(at.range));
    if (at.section != null) parts.push(`задано ${num(at.section)} мм²`);
    if (at.wires) parts.push(`проводов: ${at.wires}`);
    if (!at.usable) parts.push("не подключать");
    tip.textContent = parts.join(" · ");
    // Подпись встаёт снаружи корпуса — над верхней клеммой, под нижней — и не закрывает
    // соседние клеммы того же ряда.
    const box = canvas.getBoundingClientRect();
    const [x, y] = [at.x * bd.cam.k + bd.cam.x, at.y * bd.cam.k + bd.cam.y];
    const gap = hoverR() * bd.cam.k + 8;
    const [w, h] = [tip.offsetWidth, tip.offsetHeight];
    const above = y - gap - h;
    const below = y + gap;
    const up = at.side === "top" ? above >= 4 : below + h > box.height - 4;
    tip.style.left = `${Math.max(4, Math.min(x - w / 2, box.width - w - 4))}px`;
    tip.style.top = `${up ? above : below}px`;
  }

  /** Ставит лист на место; подписи устройств подстраиваются под масштаб. */
  function applyCam() {
    const { x, y, k } = bd.cam;
    $("bd-world").setAttribute("transform", `translate(${x} ${y}) scale(${k})`);
    placeLabels();
  }

  function renderCanvas() {
    layer("rails").innerHTML = rails().map((r) => `
      <g class="bd-rail"><rect x="${r.x}" y="${r.y - 17.5}" width="${r.length}" height="35" rx="1"/>
      <line x1="${r.x}" x2="${r.x + r.length}" y1="${r.y - 12}" y2="${r.y - 12}"/><line x1="${r.x}" x2="${r.x + r.length}" y1="${r.y + 12}" y2="${r.y + 12}"/>
      <text x="${r.x - 4}" y="${r.y + 2}" text-anchor="end" font-size="6">${esc(r.id)}</text></g>`).join("");
    renderDevices();
    applyCam();
    renderWires();
    renderTags();
    renderTerminals();
    renderOverlay();
  }

  // Рисунки устройств тяжёлые: элемент создаём один раз и только двигаем.
  const drawn = new Map();

  function renderDevices() {
    const root = layer("devices");
    if (!drawn.size) root.innerHTML = "";
    const alive = new Set();
    for (const d of bd.scene?.devices || []) {
      const key = `${d.id}\n${d.family}`;
      alive.add(key);
      let element = drawn.get(key);
      if (!element) {
        element = document.createElementNS("http://www.w3.org/2000/svg", "g");
        const style = look(d.family);
        const art = style?.card.art;
        element.dataset.device = d.id;
        element.innerHTML = `<rect class="body${d.guess ? " guess" : ""}" width="${d.width}" height="${d.height}" rx="0.8"/>
          ${art && style.artUrl ? `<image href="${style.artUrl}" x="${art.x}" y="${art.y}" width="${art.width}" height="${art.height}" preserveAspectRatio="none"/>`
            : `<text x="${d.width / 2}" y="${d.height / 2}" text-anchor="middle" font-size="5">${esc(d.series)}</text>${marks(d)}`}
          <rect class="frame" width="${d.width}" height="${d.height}" rx="0.8"/>
          <g class="name"><rect x="0" y="-6.4" width="${nameWidth(d)}" height="6.4" rx="1"/><text x="1.5" y="-1.6" font-size="5">${esc(d.id)}</text></g>
          <g class="badge"><circle cx="-3.4" cy="-3.2" r="3.2"/><text x="-3.4" y="-1.3" text-anchor="middle" font-size="5"></text><title></title></g>`;
        drawn.set(key, element);
        root.append(element);
      }
      element.setAttribute("transform", `translate(${d.x} ${d.y})`);
      const found = bd.scene.problems.filter((p) => p.devices.includes(d.id) && !p.wires.length);
      element.setAttribute("class", `bd-device${bd.devices.has(d.id) ? " selected" : ""}${found.length ? " bad" : ""}`);
      element.querySelector(".badge text").textContent = found.length;
      element.querySelector(".badge title").textContent = found.map(problemTitle).join("\n\n");
    }
    for (const [key, element] of drawn) {
      if (!alive.has(key)) {
        element.remove();
        drawn.delete(key);
      }
    }
    placeLabels();
  }

  const nameWidth = (d) => d.id.length * 3.4 + 3;

  /** Обозначение и число замечаний: читаются на любом масштабе и не уходят за край. */
  function placeLabels() {
    const { x, y, k } = bd.cam;
    const s = bd.names ? Math.min(Math.max(5 * k, 10), 16) / (5 * k) : 1;
    for (const d of bd.scene?.devices || []) {
      const element = drawn.get(`${d.id}\n${d.family}`);
      if (!element) continue;
      let [dx, dy] = [0, -1];
      if (bd.names) {
        dx = Math.max(0, Math.min(-x / k - d.x, d.width - nameWidth(d) * s));
        dy = Math.max(-1, Math.min(-y / k + 6.8 * s - d.y, d.height));
      }
      element.querySelector(".name").setAttribute("transform", `translate(${dx} ${dy}) scale(${s})`);
      element.querySelector(".badge").setAttribute("transform", `translate(${d.width} ${dy}) scale(${s})`);
    }
  }

  /** Текст замечания с названием правила — для подсказки на рисунке. */
  function problemTitle(p) {
    const found = p.rule && findRule(p.rule);
    return found ? `${tr(found.rule.title)}\n${p.text}` : p.text;
  }

  /** Рисунка нет — показываем хотя бы клеммы с подписями. */
  function marks(d) {
    return `<g class="bd-marks">${d.terminals.map((t) => {
      const [x, y] = [t.x - d.x, t.y - d.y];
      const inward = t.side === "top" ? y + 3 : y - 3;
      return `<circle cx="${x}" cy="${y}" r="1.3"/><text transform="translate(${x + 0.8} ${inward}) rotate(-90)" text-anchor="${t.side === "top" ? "end" : "start"}" font-size="2.6">${esc(t.mark)}</text>`;
    }).join("")}</g>`;
  }

  /** Жила: тёмный контур, цвет и, если есть, вторая полоса. */
  function strand(wire, d, width, cap) {
    const line = (stroke, w, extra = "") => `<path d="${d}" stroke="${stroke}" stroke-width="${w}" ${extra}/>`;
    return line("#20262d", width + 0.45, `stroke-linecap="${cap}" class="casing"`) + line(wire.stroke, width, `stroke-linecap="${cap}"`)
      + (wire.stripe ? line(wire.stripe, width * 0.5, 'stroke-dasharray="3 2.2"') : "");
  }

  function renderWires() {
    const scene = bd.scene;
    if (!scene) {
      layer("wires").innerHTML = "";
      return;
    }
    const parts = [];
    const bad = new Map();
    for (const p of scene.problems) for (const id of p.wires) bad.set(id, [...(bad.get(id) || []), problemTitle(p)]);
    const glow = (d, ids) => (ids.some((id) => bad.has(id)) ? `<path class="warn" d="${d}"/>` : "")
      + (ids.some((id) => bd.wires.has(id) || bd.ghost?.includes(id)) ? `<path class="glow" d="${d}"/>` : "");
    const title = (wire) => esc([wireTitle(wire), ...(bad.get(wire.id) || [])].join("\n"));
    // Провод по задней стенке идёт за устройствами: там, где он за корпусом, он бледный.
    // Маска — весь лист без корпусов; под ней провод яркий, второй раз он нарисован бледно.
    const [bx, by, bw, bh] = scene.bounds;
    const open = `<mask id="bd-open" maskUnits="userSpaceOnUse" x="${bx - 200}" y="${by - 200}" width="${bw + 400}" height="${bh + 400}">
      <rect x="${bx - 200}" y="${by - 200}" width="${bw + 400}" height="${bh + 400}" fill="#fff"/>
      ${scene.devices.map((d) => `<rect x="${d.x}" y="${d.y}" width="${d.width}" height="${d.height}" fill="#000"/>`).join("")}</mask>`;
    const laid = (routing, lines) => (routing === "back_wall" ? `<g mask="url(#bd-open)">${lines}</g><g class="behind">${lines}</g>` : lines);
    for (const wire of scene.wires) {
      if (!wire.d || scene.pairs.some((p) => p.id === wire.pair && p.d)) continue;
      parts.push(`<g data-wire="${esc(wire.id)}"${chosenClass([wire.id])}>${glow(wire.d, [wire.id])}${laid(wire.routing, strand(wire, wire.d, WIRE_WIDTH, "round"))}
        <path class="hit" d="${wire.d}"><title>${title(wire)}</title></path></g>`);
    }
    for (const pair of scene.pairs) {
      if (!pair.d) continue;
      const [a, b] = pair.wires.map(sceneWireIn(scene));
      parts.push(`<g data-wire="${esc(a.id)}"${chosenClass(pair.wires)}>${glow(pair.d, pair.wires)}${laid(pair.routing, `${strand(a, a.d, STRAND_WIDTH, "round")}${strand(b, b.d, STRAND_WIDTH, "round")}
        ${a.over ? strand(a, a.over, STRAND_WIDTH, "butt") : ""}`)}
        <path class="hit" d="${pair.d}"/><path class="hit thin" d="${a.d}"><title>${title(a)}</title></path><path class="hit thin" d="${b.d}"><title>${title(b)}</title></path></g>`);
    }
    layer("wires").innerHTML = open + parts.join("");
  }

  const chosenClass = (ids) => (ids.some((id) => bd.wires.has(id)) ? ' class="chosen"' : "");

  function renderTags() {
    const tags = (bd.scene?.tags || []).filter((t) => bd.tags === "all" || (bd.tags === "ends" && t.upright));
    const own = (t) => t.wires.some((id) => bd.wires.has(id));
    // Бирки одной выбранной линии — сверху и читаются даже на мелком масштабе.
    const single = bd.wires.size <= 2 && !bd.devices.size;
    const bigger = single ? Math.max(1, 12 / (2.3 * bd.cam.k)) : 1;
    // Увеличенные бирки не должны закрывать друг друга; важнее та, что на линии.
    const boxes = [];
    const fits = (t) => {
      const [w, h] = (t.upright ? [t.thickness, t.length] : [t.length, t.thickness]).map((side) => side * bigger);
      const box = [t.x - w / 2, t.y - h / 2, t.x + w / 2, t.y + h / 2];
      if (boxes.some((b) => b[0] < box[2] && box[0] < b[2] && b[1] < box[3] && box[1] < b[3])) return false;
      boxes.push(box);
      return true;
    };
    const mine = tags.filter(own).sort((a, b) => a.upright - b.upright).filter((t) => bigger === 1 || fits(t));
    layer("tags-layer").innerHTML = [...tags.filter((t) => !own(t)), ...mine].map((t) => {
      const [w, h] = [t.length, t.thickness];
      const title = t.wires.map((id) => wireTitle(sceneWire(id))).join("\n");
      return `<g data-wire="${esc(t.wires[0])}"${chosenClass(t.wires)} transform="translate(${t.x} ${t.y})${t.upright ? " rotate(-90)" : ""}${own(t) ? ` scale(${bigger})` : ""}">
        <rect x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="0.6"/>
        <text y="0.8" text-anchor="middle" font-size="2.3" textLength="${w - 1.8}" lengthAdjust="spacingAndGlyphs">${esc(t.text)}</text><title>${esc(title)}</title></g>`;
    }).join("");
  }

  const sceneWireIn = (scene) => (id) => scene.wires.find((w) => w.id === id);
  const wireTitle = (w) => [`${w.pair ? `${w.pair}, ` : ""}провод ${w.id}: ${endName(w.a)} → ${endName(w.b)}`,
    [w.wire_type, w.section == null ? null : `${num(w.section)} мм²`].filter(Boolean).join(", ")].filter(Boolean).join("\n");

  function renderTerminals() {
    // Провод, который тянут от клеммы в режиме «Выбор»: клеммы видны, как в режиме «Провод».
    const from = bd.drag?.kind === "wire" && bd.drag.moved ? bd.drag.from : null;
    const wiring = bd.tool === "wire" || bd.tool === "pair" || Boolean(from);
    // Пока ведут провод, клемма на экране не мельче трёх точек, а та, что под мышью, — шести:
    // в неё можно попасть и на общем виде. Размеры — условность рисунка.
    const r = wiring ? Math.min(2.4, Math.max(TERMINAL_R, 3 / bd.cam.k)) : TERMINAL_R;
    const parts = [];
    let top = "";
    for (const d of bd.scene?.devices || []) {
      for (const t of d.terminals) {
        const end = { placement: d.id, terminal: t.label };
        const chosen = bd.ends.some((e) => sameEnd(e, end)) || bd.terms.has(endKey(end)) || sameEnd(from, end);
        const hover = Boolean(sameEnd(bd.hover, end));
        const circle = `<circle class="bd-terminal${wiring ? " wiring" : ""}${chosen ? " chosen" : ""}${t.usable ? "" : " off"}${hover ? " hover" : ""}"
          data-placement="${esc(d.id)}" data-terminal="${esc(t.label)}" cx="${t.x}" cy="${t.y}" r="${hover ? hoverR() : r}"/>`;
        // Клемма под мышью рисуется последней — поверх соседних.
        if (hover) top = circle;
        else parts.push(circle);
      }
    }
    layer("terminals").innerHTML = parts.join("") + top;
  }

  const TERMINAL_R = 1.7; // мм на рисунке
  const wiringNow = () => bd.tool === "wire" || bd.tool === "pair" || bd.drag?.kind === "wire" || bd.drag?.kind === "end";
  /** Радиус клеммы под мышью, мм. */
  const hoverR = () => (wiringNow() ? Math.max(TERMINAL_R, 6 / bd.cam.k) : TERMINAL_R);

  function renderOverlay() {
    const parts = [];
    const px = 1 / bd.cam.k;
    if (bd.ends.length && bd.mouse && (bd.tool === "wire" || bd.tool === "pair")) {
      for (const end of bd.ends.slice(0, 2)) {
        const t = terminalOf(end);
        if (t) parts.push(`<line class="rubber" x1="${t.x}" y1="${t.y}" x2="${bd.mouse.x}" y2="${bd.mouse.y}" stroke-width="${2 * px}"/>`);
      }
    }
    if (bd.drag?.kind === "wire" && bd.drag.moved) {
      // Конец линии встаёт на клемму, к которой провод присоединится.
      const [a, b] = [terminalOf(bd.drag.from), (bd.hover && terminalOf(bd.hover)) || bd.mouse];
      if (a) parts.push(`<line class="rubber" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke-width="${2 * px}"/>`);
    }
    if (bd.drag?.kind === "end" && bd.drag.moved && !bd.drag.command) {
      // Конец провода в руке: линия от второго конца до мыши, пока клемма не выбрана.
      const { wire, from } = bd.drag;
      const a = terminalOf(sameEnd(wire.a, from) ? wire.b : wire.a);
      if (a) parts.push(`<line class="rubber" x1="${a.x}" y1="${a.y}" x2="${bd.mouse.x}" y2="${bd.mouse.y}" stroke-width="${2 * px}"/>`);
    }
    if (bd.placing?.rail) {
      const r = rail(bd.placing.rail);
      const size = bodyOf(bd.placing.family);
      if (r && size) parts.push(`<rect class="ghost" x="${r.x + bd.placing.x}" y="${r.y - size.height / 2}" width="${size.width}" height="${size.height}" stroke-width="${1.5 * px}"/>`);
    }
    if (bd.drag?.kind === "frame" && bd.drag.moved) {
      const [l, t, r, b] = frameBox(bd.drag);
      parts.push(`<rect class="frame-pick${bd.mouse.x < bd.drag.start.x ? " touching" : ""}" x="${l}" y="${t}" width="${r - l}" height="${b - t}" stroke-width="${px}"/>`);
    }
    const chosen = bd.tool === "select" ? selectedPath() : null;
    if (chosen && bd.drag?.kind === "lane" && bd.drag.snap) {
      // Ось привязки: пунктир через участки, по которым выровнялись, и тот, что тянут.
      const { flat, at, from, to } = bd.drag.snap;
      const [a, b] = [chosen.path.points[bd.drag.index + 1], chosen.path.points[bd.drag.index + 2]];
      const own = a && b ? [a[flat ? 0 : 1], b[flat ? 0 : 1]] : [];
      const [start, end] = [Math.min(from, ...own) - 8, Math.max(to, ...own) + 8];
      const [p, q] = flat ? [[start, at], [end, at]] : [[at, start], [at, end]];
      parts.push(`<line class="snap" x1="${p[0]}" y1="${p[1]}" x2="${q[0]}" y2="${q[1]}" stroke-width="${1.5 * px}" stroke-dasharray="${6 * px} ${4 * px}"/>`);
    }
    if (chosen) {
      for (const [index] of chosen.path.lanes.entries()) {
        const [a, b] = [chosen.path.points[index + 1], chosen.path.points[index + 2]];
        const flat = index % 2 === 0;
        const [w, h] = flat ? [7, 2.4] : [2.4, 7];
        parts.push(`<rect class="handle ${flat ? "flat" : "upright"}" data-lane="${index}" x="${(a[0] + b[0] - w) / 2}" y="${(a[1] + b[1] - h) / 2}" width="${w}" height="${h}" rx="1.2" stroke-width="${1.5 * px}"/>`);
      }
    }
    layer("overlay").innerHTML = parts.join("");
  }

  /** Размер корпуса ещё не поставленного устройства; без габаритов — как в ядре. */
  function bodyOf(family) {
    const card = look(family)?.card;
    if (!card) return null;
    return card.body ? card.body.value : { width: card.width * 18, height: 90 };
  }

  /** Подвигает лист так, чтобы выбранное было видно целиком. */
  function reveal() {
    const spots = [];
    for (const id of bd.devices) {
      const d = sceneDevice(id);
      if (d) spots.push([d.x, d.y - 8], [d.x + d.width, d.y + d.height]);
    }
    for (const id of bd.wires) {
      const wire = sceneWire(id);
      for (const point of linePoints(wire)) spots.push(point);
    }
    const box = canvas.getBoundingClientRect();
    if (!spots.length || !box.width) return;
    const [l, r] = [Math.min(...spots.map((p) => p[0])), Math.max(...spots.map((p) => p[0]))];
    const [t, b] = [Math.min(...spots.map((p) => p[1])), Math.max(...spots.map((p) => p[1]))];
    const pad = 30;
    const at = (x, y) => [x * bd.cam.k + bd.cam.x, y * bd.cam.k + bd.cam.y];
    const [x0, y0] = at(l, t);
    const [x1, y1] = at(r, b);
    if (x0 >= 0 && y0 >= 0 && x1 <= box.width && y1 <= box.height) return;
    const k = Math.min(bd.cam.k, (box.width - 2 * pad) / Math.max(1, r - l), (box.height - 2 * pad) / Math.max(1, b - t));
    bd.cam = { k, x: box.width / 2 - ((l + r) / 2) * k, y: box.height / 2 - ((t + b) / 2) * k };
    bd.fitted = false;
  }

  function linePoints(wire) {
    const path = wire?.path || (wire?.pair && scenePair(wire.pair)?.path);
    return path ? path.points : [];
  }

  // --- правая панель -------------------------------------------------------------------

  const value = (form, name) => form.elements[name]?.value.trim() ?? "";
  /** Число из поля: пусто — null; не число — ошибка. */
  function numberIn(form, name) {
    const text = value(form, name).replace(",", ".");
    if (text === "") return null;
    const parsed = Number(text);
    if (!Number.isFinite(parsed)) throw new Error(`«${value(form, name)}» — не число`);
    return parsed;
  }

  // Панель перерисовывается целиком. Чтобы не пропал щелчок, пока кнопка мыши
  // нажата, перерисовка откладывается; набранное в поле, раскрытые блоки и
  // прокрутка сохраняются.
  const panel = { held: false, late: false, drawing: false, shown: "" };
  const shownKey = () => [Boolean(bd.board), bd.fromList, nothingPicked() || bd.fromList ? bd.tab : "", [...bd.devices], [...bd.wires], [...bd.terms.keys()]].join("|");
  const fieldKey = (field) => [field.form?.dataset.form, field.form?.dataset.id, field.tagName, field.name, ...Object.entries(field.dataset).flat()].join("|");

  function renderSide() {
    const side = $("bd-side");
    if (panel.held) {
      panel.late = true;
      return;
    }
    const same = panel.shown === shownKey();
    const scroll = side.scrollTop;
    const open = new Map([...side.querySelectorAll("details[data-key]")].map((d) => [d.dataset.key, d.open]));
    const active = same && side.contains(document.activeElement) ? document.activeElement : null;
    const typed = active?.matches("input, select") ? {
      key: fieldKey(active), text: active.value, dirty: isTyping(active) && active.value !== active.defaultValue,
      range: isTyping(active) ? [active.selectionStart, active.selectionEnd] : null,
    } : null;
    panel.drawing = true;
    drawSide(side);
    panel.shown = shownKey();
    for (const block of side.querySelectorAll("details[data-key]")) {
      if (open.has(block.dataset.key)) block.open = open.get(block.dataset.key);
    }
    side.scrollTop = same ? scroll : 0;
    const field = typed && [...side.querySelectorAll("input, select")].find((f) => fieldKey(f) === typed.key);
    if (field) {
      if (typed.dirty) field.value = typed.text;
      field.focus({ preventScroll: true });
      if (typed.range) field.setSelectionRange(...typed.range);
    }
    panel.drawing = false;
  }

  function drawSide(side) {
    if (!bd.file) side.innerHTML = `<div class="empty">Откройте файл проекта или запустите <span class="mono">panel board щит.board.json</span>.</div>`;
    else if (!bd.board) renderCreate(side);
    else if (bd.fromList || nothingPicked()) renderBoard(side);
    else if (bd.terms.size) renderTerms(side);
    else if (onlyDevice()) renderDevice(side, sceneDevice(onlyDevice()));
    else if (!bd.devices.size) renderWire(side);
    else renderMany(side);
  }

  const back = (text = "← к щиту", act = "back") => `<div class="eq-buttons bd-back"><button data-act="${act}">${esc(text)}</button></div>`;

  function renderCreate(side) {
    side.innerHTML = `<h2>Новый щит</h2>
      <div class="muted" style="margin-bottom:8px">${web ? "Щит хранится в этом браузере." : `Файл <span class="mono" style="overflow-wrap:anywhere">${esc(bd.file)}</span> ещё не создан. Проект и TOML он не меняет.`}</div>
      <form class="eq-form" data-form="create">
        <label>Название</label><input name="name" required value="Щит">
        <label>Реек</label><input name="rails" inputmode="numeric" value="3">
        <label>Длина рейки, мм</label><input name="len" inputmode="decimal" value="432">
        <label>Между рейками, мм</label><input name="pitch" inputmode="decimal" value="150">
        <div class="eq-buttons wide"><button class="primary">Создать</button></div>
      </form>
      ${web ? `<div class="eq-buttons" style="margin-top:12px"><button data-act="web-load">Открыть файл…</button><button data-act="web-demo">Вернуть пример</button></div>` : ""}`;
  }

  // --- замечания

  function problemsList(list) {
    if (!list.length) return "";
    const button = (p) => `<button class="${esc(p.severity)}${bd.fromList && bd.problem === p.text ? " active" : ""}" data-problem="${bd.scene.problems.indexOf(p)}">${esc(p.text)}</button>`;
    const plain = list.filter((p) => !p.rule);
    const rules = [...new Set(list.map((p) => p.rule).filter(Boolean))];
    return `${plain.length ? `<div class="bd-problems">${plain.map(button).join("")}</div>` : ""}
      ${rules.map((id) => {
        const { pack, rule } = findRule(id);
        return `<div class="bd-problems rule"><b>${esc(tr(rule.title))}</b>
          ${list.filter((p) => p.rule === id).map(button).join("")}
          <details data-key="why-${esc(id)}"><summary>почему и как исправить · ${esc(tr(pack.name))}</summary>${ruleText(rule)}
            <div class="eq-buttons"><button data-rule="${esc(id)}" data-on="">Выключить правило на этом щите</button></div></details></div>`;
      }).join("")}`;
  }

  /** Тексты наборов: интерфейс пока только русский. */
  const tr = (text) => (text ? text.ru || text.und || Object.values(text)[0] || "" : "");
  const BASIS = { vendor: "требование производителя", best_practice: "совет" };

  function findRule(id) {
    for (const pack of bd.scene.packs) {
      const rule = pack.rules.find((r) => r.id === id);
      if (rule) return { pack, rule };
    }
    return null;
  }

  function ruleText(rule) {
    const link = (s) => `<a href="${esc(/^https:\/\//.test(s.url) ? s.url : "#")}" target="_blank" rel="noreferrer noopener">${esc(s.title)}</a>${s.section ? ` → «${esc(s.section)}»` : ""}, проверено ${esc(s.checked)}`;
    return `<p>${esc(tr(rule.explanation))}</p>
      ${rule.fix ? `<p><b>Исправить:</b> ${esc(tr(rule.fix))}</p>` : ""}
      ${rule.note ? `<p class="muted">${esc(tr(rule.note))}</p>` : ""}
      <p class="muted">${BASIS[rule.basis] || esc(rule.basis)} · ${esc(rule.id)}<br>${rule.sources.map(link).join("<br>")}</p>`;
  }

  /** Наборы правил производителей: подключение и выключатели. */
  function packsBlock() {
    const packs = bd.scene.packs;
    const errors = bd.scene.pack_errors.map((e) => `<div class="error">${esc(e)}</div>`).join("");
    if (!packs.length && !errors) return "";
    return `<h3>Правила производителей</h3>${errors}${packs.map((p) => {
      const name = `<b>${esc(tr(p.name))}</b>`;
      if (p.connected == null) {
        return `<div class="bd-pack">${name} <span class="muted">не подключён${p.relevant ? " — на щите есть его устройства" : ""}</span>
          <button data-pack="${esc(p.id)}" data-edition="${esc(p.edition)}">Подключить</button></div>`;
      }
      const off = `<button data-pack="${esc(p.id)}" data-edition="">Отключить</button>`;
      if (p.edition == null) return `<div class="bd-pack">${name} <span class="error">файл набора не найден, правила не проверяются</span> ${off}</div>`;
      const state = (r) => (!r.enabled ? "выключено" : r.found ? `замечаний: ${r.found}` : r.unchecked.length ? `не проверено: ${r.unchecked.join(", ")}` : "нарушений нет");
      return `<div class="bd-pack">${name} <span class="muted">редакция ${esc(p.edition)}</span> ${off}
        ${p.edition !== p.connected ? `<div class="error">Щит проверялся по редакции ${esc(p.connected)}, сейчас работает ${esc(p.edition)}. <button data-pack="${esc(p.id)}" data-edition="${esc(p.edition)}">Принять новую</button></div>` : ""}
        ${p.rules.map((r) => `<details class="bd-rule${r.enabled ? "" : " off"}"><summary><input type="checkbox" data-rule="${esc(r.id)}"${r.enabled ? " checked" : ""} aria-label="Проверять правило"> ${esc(tr(r.title))} <span class="${r.found ? "found" : "muted"}">${esc(state(r))}</span></summary>${ruleText(r)}</details>`).join("")}</div>`;
    }).join("")}`;
  }

  const disabledRules = () => (bd.board.disabled_rules || []).length;

  function problemsTab() {
    const found = bd.scene.problems;
    return `${found.length ? `<div class="muted">Щелчок по замечанию показывает место на рисунке.</div>${problemsList(found)}` : `<div class="muted">Замечаний нет.</div>`}
      ${packsBlock()}`;
  }

  // --- провода щита: длина, марки, умолчания

  const meters = (mm) => `${(mm / 1000).toFixed(2).replace(".", ",")}`;
  const colorName = (id) => COLORS.find(([c]) => c === id)?.[1] || "без цвета";
  const colorCss = (id) => COLORS.find(([c]) => c === id)?.[2] || NO_COLOR;
  const groupName = (g) => g.wire_type || (g.pair ? "витая пара, марка не выбрана" : "марка не выбрана");
  const hasAllowance = () => Boolean(bd.board.allowance) || (bd.board.wire_types || []).some((t) => t.allowance);

  function totalsBlock() {
    const t = bd.scene.totals;
    const spare = hasAllowance();
    const cells = (x) => `<td class="n">${x.count}</td><td class="n">${meters(x.drawn)}</td>${spare ? `<td class="n">${meters(x.cut)}</td>` : ""}`;
    if (!t.groups.length) return `<div class="muted">Проводов нет. Инструмент «Провод» или «Витая пара».</div>`;
    return `<table class="bd-totals"><thead><tr><th>марка</th><th class="n">шт.</th><th class="n">по рисунку, м</th>${spare ? `<th class="n">с запасом, м</th>` : ""}</tr></thead><tbody>
      ${t.groups.map((g, i) => `<tr data-group="${i}" title="Показать на рисунке"><td>${g.wire_type ? esc(g.wire_type) : `<span class="muted">${groupName(g)}</span>`}${g.section == null ? "" : ` <span class="muted">${num(g.section)}&nbsp;мм²</span>`}</td>${cells(g.total)}</tr>
        ${g.colors.length > 1 || (g.colors[0] && g.colors[0][0]) ? g.colors.map(([c, x]) => `<tr class="sub" data-group="${i}" data-color="${c || ""}"><td><i style="background:${colorCss(c)}"></i> ${esc(colorName(c))}</td>${cells(x)}</tr>`).join("") : ""}`).join("")}
      </tbody><tfoot><tr><td>всего</td>${cells(t.all)}</tr></tfoot></table>
      ${t.unlaid.length ? `<div class="error">Не проложены и в длину не вошли: ${esc(t.unlaid.join(", "))}</div>` : ""}
      <div class="eq-buttons"><button data-act="copy-totals">Скопировать таблицу</button><button data-act="journal" title="По строке на каждый отрезок: откуда, куда, марка, сечение, цвет, прокладка, длина">Кабельный журнал (XLSX)</button></div>
      <div class="muted">${spare ? "" : "Запас не задан. "}В длину входит путь по рисунку и путь по глубине: у провода по задней стенке — спуск от клеммы к стенке и подъём. Глубины клемм и стенки условные.</div>`;
  }

  /** Таблица длин текстом: вставляется в Excel. */
  function totalsText() {
    const t = bd.scene.totals;
    const row = (...cells) => cells.join("\t");
    const line = (name, section, color, x) => row(name, num(section), color, x.count, meters(x.drawn), meters(x.cut));
    const rows = [row("Марка", "Сечение, мм²", "Цвет", "Отрезков", "По рисунку, м", "С запасом, м")];
    for (const g of t.groups) {
      if (g.colors.length) for (const [c, x] of g.colors) rows.push(line(groupName(g), g.section, colorName(c), x));
      else rows.push(line(groupName(g), g.section, "", g.total));
    }
    rows.push(line("Всего", "", "", t.all));
    return rows.join("\n");
  }

  const typeFields = (t) => `
      <label>Марка</label><input name="type" value="${esc(t?.id || "")}" placeholder="ПуГВ 1×0,75" autocomplete="off" required>
      <label>Сечение, мм²</label><input name="section" inputmode="decimal" value="${num(t?.section)}" placeholder="не указано">
      <label class="wide check"><input type="checkbox" name="pair"${t?.pair ? " checked" : ""}> витая пара (обе жилы в одном кабеле)</label>`;

  function typesBlock() {
    const types = bd.board.wire_types || [];
    return `${types.map((t) => `<details class="bd-type" data-key="type-${esc(t.id)}"><summary>${esc(t.id)} <span class="muted">${t.section == null ? "" : `${num(t.section)} мм²`}${t.pair ? " · витая пара" : ""}${t.allowance ? " · свой запас" : ""}</span></summary>
        <form class="eq-form" data-form="type" data-id="${esc(t.id)}" data-auto>${typeFields(t)}
          <label>Множитель</label><input name="factor" inputmode="decimal" value="${num(t.allowance?.factor)}" placeholder="как у щита">
          <label>На конец, мм</label><input name="per_end" inputmode="decimal" value="${num(t.allowance?.per_end)}" placeholder="как у щита">
        </form>
        <div class="eq-buttons"><button class="danger" data-remove-type="${esc(t.id)}">Убрать марку</button></div></details>`).join("")}
      <details class="bd-type" data-key="type-new"${types.length ? "" : " open"}><summary>+ добавить марку</summary>
        <form class="eq-form" data-form="new-type">${typeFields(null)}
          <div class="eq-buttons wide"><button class="primary">Добавить</button></div></form></details>`;
  }

  const typeOptions = (pair, current, empty) => `<option value="">${esc(empty)}</option>${wireTypes(pair).map((t) => `<option value="${esc(t.id)}"${t.id === current ? " selected" : ""}>${esc(t.id)}</option>`).join("")}`;
  const colorOptions = (current) => `<option value="">нет</option>${COLORS.map(([id, name]) => `<option value="${id}"${id === current ? " selected" : ""}>${name}</option>`).join("")}`;

  function defaultsBlock() {
    const b = bd.board;
    const used = new Set(bd.scene.devices.flatMap((d) => d.terminals.map((t) => t.role)));
    const shown = ROLES.filter(([role]) => used.has(role) || b.colors?.[role] || b.role_types?.[role]);
    return `<div class="bd-defaults"><span class="muted">клемма</span><span class="muted">марка</span><span class="muted">цвет</span>
      ${shown.map(([role, name]) => {
        const norms = role === "neutral" || role === "pe";
        return `<b>${esc(name)}</b><select data-role-type="${role}" aria-label="Марка для ${esc(name)}">${typeOptions(false, b.role_types?.[role], "нет")}</select>
          ${norms ? `<span class="muted">по нормам</span>` : `<span class="bd-pick-color"><i style="background:${b.colors?.[role] ? colorCss(b.colors[role]) : "transparent"}"></i><select data-role-color="${role}" aria-label="Цвет для ${esc(name)}">${colorOptions(b.colors?.[role])}</select></span>`}`;
      }).join("")}
      <b>витая пара</b><select data-pair-type aria-label="Марка витой пары">${typeOptions(true, b.pair_type, "нет")}</select><span class="muted">цвет — по клеммам</span></div>
      <div class="muted">Действуют там, где у провода своё не выбрано. На концах разное — не действуют.</div>`;
  }

  function wiresTab() {
    const b = bd.board;
    const scene = bd.scene;
    return `<h3>Длина</h3>${totalsBlock()}
      <h3>Марки</h3>${typesBlock()}
      <h3>По умолчанию</h3>${defaultsBlock()}
      <h3>Запас длины</h3>
      <form class="eq-form" data-form="allowance" data-auto>
        <label>Множитель</label><input name="factor" inputmode="decimal" value="${num(b.allowance?.factor)}" placeholder="1 — не увеличивать">
        <label>На конец, мм</label><input name="per_end" inputmode="decimal" value="${num(b.allowance?.per_end)}" placeholder="разделка и запас">
      </form>
      <div class="muted">${b.allowance ? "Отрезать = длина по рисунку × множитель + запас на двух концах." : "Не задан."} Нормы числа не называют. У марки может быть свой запас.</div>
      <h3>Список (${b.wires.length})</h3>
      <div class="bd-wires">${scene.wires.map((w) => wireRow(w, `${w.pair ? `${w.pair} · ` : ""}${lengthText(w)}`)).join("")}</div>`;
  }

  const wireRow = (w, note) => `<button data-pick-wire="${esc(w.id)}" title="${esc(wireTitle(w))}"><i style="background:${swatch(w)}"></i><span>${esc(w.id)}</span><span class="mono">${esc(endName(w.a))} → ${esc(endName(w.b))}</span>${note ? `<span class="muted">${esc(note)}</span>` : ""}</button>`;

  /** Короткая длина для списка: с запасом, если он задан. */
  const lengthText = (w) => (w.length == null ? "не проложен" : `${w.cut == null ? num(w.length) : Math.ceil(w.cut)} мм`);

  const colorButtons = (data, current, empty) => `<div class="bd-colors" ${data}>
      <button data-color="" class="${current === "" ? "on" : ""}">${empty}</button>${COLORS.map(([id, name, css]) => `<button data-color="${id}" class="${current === id ? "on" : ""}" style="background:${css}" title="${name}" aria-label="${name}"></button>`).join("")}</div>`;

  const swatch = (wire) => colorCss(wire.color);

  // --- щит

  const MOUNTING = { surface: "накладной", flush: "встраиваемый", floor: "напольный" };
  const enclosureName = (e) => `${e.manufacturer} ${e.series} ${e.article} — ${e.rows}×${num(e.modules_per_row)} мод., ${MOUNTING[e.mounting] || e.mounting}`;

  /** Выбор корпуса из каталога. Рейки при выборе не двигаются. */
  function enclosureBlock() {
    const chosen = bd.board.enclosure || "";
    const known = bd.enclosures.some((e) => e.id === chosen);
    if (!bd.enclosures.length && !chosen) return "";
    const e = bd.enclosures.find((item) => item.id === chosen);
    const size = e ? `<div class="muted">Снаружи ${num(e.outer.width)}×${num(e.outer.height)}×${num(e.outer.depth)} мм${e.rail_pitch ? `, между рейками ${num(e.rail_pitch)} мм` : ""}${e.rail_to_door ? `, от рейки до дверцы ${num(e.rail_to_door)} мм` : ""}. Корпус виден в объёмном виде (3D).</div>` : "";
    return `<h3>Корпус</h3>
      <select class="bd-enclosure" data-enclosure aria-label="Корпус щита"><option value="">не выбран</option>
        ${chosen && !known ? `<option value="${esc(chosen)}" selected>${esc(chosen)} — нет в каталоге</option>` : ""}
        ${bd.enclosures.map((item) => `<option value="${esc(item.id)}"${item.id === chosen ? " selected" : ""}>${esc(enclosureName(item))}</option>`).join("")}
      </select>${size}`;
  }

  function boardTab() {
    const b = bd.board;
    return `<form class="eq-form" data-form="name" data-auto><label>Название</label><input name="name" value="${esc(b.name)}" required></form>
      ${enclosureBlock()}
      <h3>Прокладка проводов</h3>
      <select class="bd-enclosure" data-board-routing aria-label="Способ прокладки по умолчанию">${Object.entries(ROUTING).map(([id, name]) => `<option value="${id}"${id === (b.routing || "side") ? " selected" : ""}>${name}</option>`).join("")}</select>
      <div class="muted">Способ для всех проводов; отдельному проводу или паре свой задают в его карточке. По задней стенке провод идёт из ряда в ряд напрямую, за устройствами (там он бледный), и к длине прибавлен спуск к стенке и подъём; по бокам — в обход реек.</div>
      <h3>Рейки, мм</h3>
      <div class="bd-rails"><span></span><span class="muted">слева</span><span class="muted">сверху</span><span class="muted">длина</span><span></span>
      ${b.rails.map((r) => `<form data-form="rail" data-id="${esc(r.id)}" data-auto><b>${esc(r.id)}</b>
        <input name="x" inputmode="decimal" value="${num(r.x)}" aria-label="слева"><input name="y" inputmode="decimal" value="${num(r.y)}" aria-label="сверху"><input name="len" inputmode="decimal" value="${num(r.length)}" aria-label="длина">
        <button type="button" data-remove-rail="${esc(r.id)}" title="Убрать пустую рейку">×</button></form>`).join("")}</div>
      <div class="eq-buttons"><button data-act="add-rail">Добавить рейку</button></div>
      ${web ? `<h3>Файл</h3><div class="muted">Щит хранится в этом браузере. Скачайте файл, чтобы не потерять его или передать.</div>
      <div class="eq-buttons"><button data-act="web-save">Скачать</button><button data-act="web-load">Открыть файл…</button><button data-act="web-demo">Вернуть пример</button><button data-act="web-new">Новый щит</button></div>
      ${web.credit() ? `<div class="muted" style="margin-top:12px">${esc(web.credit())}</div>` : ""}` : ""}`;
  }

  function renderBoard(side) {
    const b = bd.board;
    const count = bd.scene.problems.length;
    const tabs = [["problems", `Замечания${count ? ` (${count})` : ""}`, problemsTab], ["wires", "Провода", wiresTab], ["board", "Щит", boardTab]];
    const current = tabs.find(([id]) => id === bd.tab) || tabs[0];
    side.innerHTML = `<h2>${esc(b.name)}</h2>
      <div class="muted">устройств: ${b.devices.length} · проводов: ${b.wires.length} · витых пар: ${b.pairs.length}</div>
      <nav class="bd-tabs">${tabs.map(([id, name]) => `<button data-tab="${id}" class="${id === current[0] ? "active" : ""}">${name}</button>`).join("")}</nav>
      ${current[2]()}`;
  }

  // --- устройство, клеммы

  function renderDevice(side, d) {
    const style = look(d.family);
    const card = style?.card;
    const own = boardDevice(d.id);
    const problems = bd.scene.problems.filter((p) => p.devices.includes(d.id));
    const wires = bd.scene.wires.filter((w) => w.a.placement === d.id || w.b.placement === d.id);
    const bays = card?.bays || [];
    const isSide = Boolean(card?.module?.mount.side);
    const hosts = bd.scene.devices.filter((o) => o.id !== d.id && look(o.family)?.card.side_bus);
    const series = (id) => bd.looks.get(id)?.card.series || seriesName(id);
    side.innerHTML = `${back()}<h2>${esc(d.id)}</h2><div class="muted">${esc(card?.manufacturer || "")} ${esc(d.series)} · рейка ${esc(d.rail)}</div>
      ${problemsList(problems)}
      ${disabledRules() ? `<div class="muted">Выключенных правил: ${disabledRules()} — <button class="bd-link" data-act="show-rules">показать</button></div>` : ""}
      <form class="eq-form" data-form="device" data-auto style="margin-top:8px">
        <label>Обозначение</label><input name="id" value="${esc(d.id)}" autocomplete="off">
        <label>От края рейки, мм</label><input name="x" inputmode="decimal" value="${num(own.x)}">
      </form>
      ${bays.length ? `<h3>Сменные модули</h3><div class="eq-form">${bays.map((bay) => `
        <label title="${esc(bay.name)}">${esc(bay.id)}</label>
        <select data-bay="${esc(bay.id)}"><option value="">пусто</option>${(bay.accepts || []).map((id) => `<option value="${esc(id)}"${own.modules?.[bay.id] === id ? " selected" : ""}>${esc(series(id))}</option>`).join("")}</select>`).join("")}</div>` : ""}
      ${isSide ? `<h3>Боковой разъём</h3><div class="eq-form"><label>Пристыкован к</label>
        <select data-host><option value="">не указано</option>${hosts.map((o) => `<option${own.host === o.id ? " selected" : ""}>${esc(o.id)}</option>`).join("")}</select></div>` : ""}
      ${powerText(d, bays.length)}
      ${d.terminals.length ? `<h3>Клеммы (${d.terminals.length})</h3><div class="muted">Щёлкните, чтобы задать сечение; с Ctrl — несколько, по названию — всю группу.</div>${termChips(d)}` : ""}
      ${wires.length ? `<h3>Провода (${wires.length})</h3><div class="bd-wires">${wires.map((w) => wireRow(w, "")).join("")}</div>` : ""}
      <div class="eq-buttons" style="margin-top:12px"><button data-act="open-card">Карточка</button><button data-act="copy">Копия</button>${wires.length ? `<button data-act="their-wires">Выбрать провода</button>` : ""}
        <button data-act="remove" class="danger">Убрать${wires.length ? " вместе с проводами" : ""}</button></div>`;
  }

  const watts = (v) => (v == null ? "?" : `${num(round(v))} Вт`);
  function powerText(d, withModules) {
    if (d.power.typical == null && d.power.max == null) return "";
    return `<div class="muted" style="margin-top:8px">Потребление: обычно ${watts(d.power.typical)}, до ${watts(d.power.max)}${withModules ? " вместе с модулями" : ""}${d.power_unknown.length ? `. Не вошли, нет данных: ${esc(d.power_unknown.join(", "))}` : ""}</div>`;
  }

  function termChips(d) {
    const groups = [...new Set(d.terminals.map((t) => t.group || ""))];
    return groups.map((g) => `<div class="bd-term-group"><button class="bd-link" data-term-group="${esc(g)}" data-of="${esc(d.id)}">${esc(g || "без клеммника")}</button><div class="eq-terms">${d.terminals.filter((t) => (t.group || "") === g).map((t) => {
      const key = endKey({ placement: d.id, terminal: t.label });
      return `<button class="eq-chip${bd.terms.has(key) ? " selected" : ""}" data-term="${esc(t.label)}" data-of="${esc(d.id)}" title="${esc(`${ROLE_NAME[t.role] || ""} · ${rangeText(t.range)}`)}">${esc(t.mark)}${t.section == null ? "" : `<sub>${num(t.section)}</sub>`}</button>`;
    }).join("")}</div></div>`).join("");
  }

  function renderTerms(side) {
    const ends = [...bd.terms.values()];
    const list = ends.map((end) => ({ end, t: terminalOf(end) }));
    const one = list.length === 1 ? list[0] : null;
    const devices = [...new Set(ends.map((e) => e.placement))];
    const section = list.every(({ t }) => t.section === list[0].t.section) ? list[0].t.section : null;
    const ranges = [...new Set(list.map(({ t }) => rangeText(t.range)))];
    const wires = bd.scene.wires.filter((w) => ends.some((e) => sameEnd(e, w.a) || sameEnd(e, w.b)));
    side.innerHTML = `${back(devices.length === 1 ? `← к устройству ${devices[0]}` : "← к устройствам", "back-terms")}
      <h2>${one ? `${esc(one.end.placement)} · ${esc(one.t.mark)}` : `Выбрано клемм: ${list.length}`}</h2>
      <div class="muted">${one ? `${esc([one.t.group, `назначение: ${ROLE_NAME[one.t.role] || one.t.role}`].filter(Boolean).join(" · "))}${one.t.usable ? "" : " · не подключать"}` : esc(list.map(({ end }) => endName(end)).join(", "))}</div>
      <h3>Сечение</h3>
      <div class="muted">Зажим по карточке: ${esc(ranges.join("; "))}</div>
      <form class="eq-form" data-form="terms" data-auto style="margin-top:6px">
        <label>На этом щите, мм²</label><input name="section" inputmode="decimal" value="${num(section)}" placeholder="${list.some(({ t }) => t.section != null) && section == null ? "разное" : "не задано"}">
      </form>
      <div class="muted">Его берёт провод, у которого нет своего сечения и марки. Если сечение провода другое, появится замечание.</div>
      ${wires.length ? `<div class="eq-buttons"><button data-act="section-to-wires"${section == null ? " disabled" : ""}>Задать его проводам (${wires.length})</button></div>` : ""}
      ${devices.length === 1 ? `<h3>Клеммы</h3>${termChips(sceneDevice(devices[0]))}` : ""}
      ${wires.length ? `<h3>Провода (${wires.length})</h3><div class="bd-wires">${wires.map((w) => wireRow(w, w.section == null ? "" : `${num(w.section)} мм²`)).join("")}</div>` : ""}
      <div class="eq-buttons" style="margin-top:12px"><button data-act="open-card">Карточка</button></div>
      <div class="muted">Что допускает зажим, меняется в карточке.</div>`;
  }

  // --- провода

  const pickedWires = () => [...bd.wires].map(sceneWire).filter(Boolean);
  /** Пары, у которых выбраны обе жилы. */
  function wholePairs() {
    const ids = new Set(pickedWires().map((w) => w.pair).filter(Boolean));
    return [...ids].filter((id) => scenePair(id).wires.every((w) => bd.wires.has(w)));
  }
  const loneWires = () => {
    const pairs = wholePairs();
    return pickedWires().filter((w) => !pairs.includes(w.pair)).map((w) => w.id);
  };

  /** Общее значение или null, если оно разное. */
  const shared = (list, pick) => (list.every((x) => pick(x) === pick(list[0])) ? pick(list[0]) : null);

  function typeControls() {
    if (!(bd.board.wire_types || []).length) {
      return `<div class="muted">Марок на щите нет. <button class="bd-link" data-act="show-types">Задать марки</button></div>`;
    }
    const lone = loneWires().map(sceneWire);
    const pairs = wholePairs().map(scenePair);
    const note = (list) => {
      const name = shared(list, (w) => w.wire_type || "");
      return name === null ? "разные" : name ? `по умолчанию: ${name}` : "не выбрана";
    };
    const ownWire = lone.length ? shared(lone, (w) => (w.own_type ? w.wire_type : "")) : null;
    const strands = pairs.flatMap((p) => p.wires.map(sceneWire));
    const ownPair = strands.length ? shared(strands, (w) => (w.own_type ? w.wire_type : "")) : null;
    return `<div class="eq-form">
      ${lone.length ? `<label>${pairs.length ? "Провода" : "Марка"}</label><select data-type-wires>${typeOptions(false, ownWire, note(lone))}</select>` : ""}
      ${pairs.length ? `<label>${lone.length ? "Витые пары" : "Марка"}</label><select data-type-pairs><option value="">${esc(note(strands))}</option>
        ${wireTypes(true).length ? `<optgroup label="кабель">${wireTypes(true).map((t) => `<option value="${esc(t.id)}"${t.id === ownPair ? " selected" : ""}>${esc(t.id)}</option>`).join("")}</optgroup>` : ""}
        ${wireTypes(false).length ? `<optgroup label="из двух отдельных проводов">${wireTypes(false).map((t) => `<option value="${esc(t.id)}"${t.id === ownPair ? " selected" : ""}>${esc(t.id)}</option>`).join("")}</optgroup>` : ""}</select>` : ""}</div>`;
  }

  const ROUTING = { back_wall: "по задней стенке", side: "по бокам" };
  const routingOptions = (own, first) => `<option value="">${esc(first)}</option>${Object.entries(ROUTING).map(([id, name]) => `<option value="${id}"${id === own ? " selected" : ""}>${name}</option>`).join("")}`;
  /** Провода, которым можно задать свой способ прокладки: у жилы пары он общий, его задают паре. */
  const routedWires = () => loneWires().map(sceneWire).filter((w) => !w.pair);

  /** Способ прокладки выбранных проводов и пар; пусто — как у всего щита. */
  function routingControls() {
    const picked = [...routedWires(), ...wholePairs().map(scenePair)];
    if (!picked.length) return "";
    const own = shared(picked, (item) => (item.own_routing ? item.routing : ""));
    const first = own === null ? "разные" : `как у щита: ${ROUTING[bd.board.routing || "side"]}`;
    return `<div class="eq-form"><label>Прокладка</label><select data-routing>${routingOptions(own, first)}</select></div>`;
  }

  function sectionForm(wires) {
    const own = shared(wires, (w) => w.own_section ?? null);
    const real = shared(wires, (w) => w.section ?? null);
    const mixed = wires.some((w) => w.own_section != null) && own === null;
    const hint = mixed ? "разное" : real == null ? "не выбрано" : `${num(real)} — ${wires.every((w) => w.wire_type) ? "по марке" : "по клемме"}`;
    return `<form class="eq-form" data-form="section" data-auto style="margin-top:6px">
        <label>Сечение, мм²</label><input name="section" inputmode="decimal" value="${num(own)}" placeholder="${esc(hint)}"></form>`;
  }

  const colorRow = (wires) => {
    const color = shared(wires, (w) => (w.own_color ? w.color : ""));
    return colorButtons(`data-ids="${esc(wires.map((w) => w.id).join("\n"))}"`, color, "по умолчанию");
  };

  function renderWire(side) {
    const wires = pickedWires();
    const pairs = wholePairs();
    const whole = pairs.length === 1 && wires.length === 2;
    const single = wires.length === 1;
    const loose = wires.length === 2 && wires.every((w) => !w.pair);
    const chosen = selectedPath();
    const problems = bd.scene.problems.filter((p) => p.wires.some((id) => bd.wires.has(id)));
    side.innerHTML = `${back()}<h2>${whole ? `Витая пара ${esc(pairs[0])}` : single ? `Провод ${esc(wires[0].id)}` : `Проводов: ${wires.length}`}</h2>
      ${problemsList(problems)}
      ${whole || single ? wires.map((w) => `<div class="bd-end"><b>${esc(w.id)}</b> <span class="mono">${esc(endName(w.a))} → ${esc(endName(w.b))}</span>${w.length != null ? ` <span class="muted">${num(w.length)} мм${w.cut != null ? `, отрезать ${Math.ceil(w.cut)} мм` : ""}</span>` : ` <span class="error">не проложен</span>`}
        ${whole ? colorRow([w]) : ""}</div>`).join("") : `<details data-key="picked"><summary class="muted">какие</summary><div class="bd-wires">${wires.map((w) => wireRow(w, lengthText(w))).join("")}</div></details>`}
      ${whole ? "" : `<h3>Цвет</h3>${colorRow(wires)}`}
      ${wires.some((w) => !w.color) ? `<div class="muted">Цвет не выбран: у этих клемм нет цвета по умолчанию — на рисунке линия полосатая.</div>` : ""}
      <h3>Марка и сечение</h3>${typeControls()}${sectionForm(wires)}${routingControls()}
      ${whole || single ? `<h3>Номер на бирке</h3><form class="eq-form" data-form="number" data-auto>
        <label>Номер</label><input name="number" value="${esc(whole ? pairs[0] : wires[0].id)}" autocomplete="off"></form>` : ""}
      ${chosen ? `<h3>Путь</h3><div class="muted">${chosen.path.manual ? "Задан рукой." : "Выбран программой. Потяните за участок, чтобы задать рукой."}</div>
        ${chosen.path.manual ? `<div class="eq-buttons"><button data-act="auto-route">Проложить заново</button></div>` : ""}` : ""}
      <div class="eq-buttons" style="margin-top:12px">
        ${loose ? `<button data-act="twist">Свить в пару</button>` : ""}
        ${whole ? `<button data-act="untwist">Развести</button>` : ""}
        <button data-act="remove" class="danger">Убрать</button></div>
      ${single ? `<div class="muted" style="margin-top:8px">Чтобы свить два провода, выберите второй с Ctrl.</div>` : ""}`;
  }

  // --- несколько устройств (и провода)

  function renderMany(side) {
    const ids = [...bd.devices];
    const wires = pickedWires();
    const devices = ids.map(sceneDevice);
    const problems = bd.scene.problems.filter((p) => p.devices.some((id) => bd.devices.has(id)) || p.wires.some((id) => bd.wires.has(id)));
    const typical = devices.filter((d) => d.power.typical != null);
    side.innerHTML = `${back()}<h2>Выбрано</h2>
      <div class="muted">устройств: ${ids.length}${wires.length ? ` · проводов: ${wires.length}` : ""}</div>
      <div class="eq-terms" style="margin-top:8px">${ids.map((id) => `<button class="eq-chip" data-pick-device="${esc(id)}">${esc(id)}</button>`).join("")}</div>
      ${typical.length ? `<div class="muted" style="margin-top:8px">Потребление: обычно ${watts(typical.reduce((sum, d) => sum + d.power.typical, 0))}${typical.length < devices.length ? `, нет данных у ${devices.length - typical.length}` : ""}</div>` : ""}
      <div class="eq-buttons" style="margin-top:12px">
        ${ids.length > 1 ? `<button data-act="pack" title="Сдвинуть к левому, без зазоров">Вплотную</button>` : ""}
        <button data-act="copy" title="Ctrl+D">Копия</button>
        <button data-act="their-wires">Выбрать их провода</button>
        ${wires.length ? `<button data-act="only-wires">Оставить провода</button><button data-act="only-devices">Оставить устройства</button>` : ""}
        <button data-act="remove" class="danger">Убрать</button></div>
      ${wires.length ? `<h3>Провода: цвет, марка, сечение</h3>${colorRow(wires)}${typeControls()}${sectionForm(wires)}${routingControls()}` : ""}
      ${problems.length ? `<h3>Замечания (${problems.length})</h3>${problemsList(problems)}` : ""}`;
  }

  const seriesNames = new Map();
  function seriesName(id) {
    return seriesNames.get(id) || id;
  }

  // --- действия --------------------------------------------------------------------------

  function setTool(tool) {
    dropGhost();
    bd.tool = tool;
    bd.ends = [];
    bd.placing = null;
    bd.error = "";
    bd.note = "";
    bd.caution = "";
    bd.hover = null;
    $("bd-tip").hidden = true;
    if (tool !== "select") clearPick();
    render();
  }

  function removeSelected() {
    if (nothingPicked()) return;
    const { devices, wires } = { devices: [...bd.devices], wires: [...bd.wires] };
    bd.note = `Убрано: ${[devices.length && `устройств ${devices.length}`, wires.length && `проводов ${wires.length}`].filter(Boolean).join(", ")}. Вернуть — Ctrl+Z.`;
    edit({ op: "remove_items", devices, wires });
  }

  /** Копии выбранных устройств — за последним устройством их рейки. */
  function copySelected() {
    const list = [...bd.devices].map(sceneDevice).filter(Boolean).sort((a, b) => a.x - b.x);
    if (!list.length) return;
    let names = [];
    edit(() => {
      const taken = takenNames();
      const copies = [];
      for (const r of rails()) {
        const own = list.filter((d) => d.rail === r.id);
        if (!own.length) continue;
        let x = Math.max(...bd.saved.devices.filter((d) => d.rail === r.id).map((d) => d.x + d.width)) - r.x;
        for (const d of own) {
          const id = deviceName(bd.cards.find((c) => c.id === d.family)?.kind, taken);
          taken.add(id);
          copies.push({ from: d.id, id, rail: r.id, x: round(x) });
          x += d.width;
        }
      }
      names = copies.map((c) => c.id);
      return { op: "copy_devices", copies };
    }).then((ok) => {
      if (!ok) return;
      clearPick();
      bd.devices = new Set(names);
      reveal();
      render();
    });
  }

  /** Сдвигает выбранные устройства к левому на каждой рейке, без зазоров. */
  function packSelected() {
    const moves = [];
    for (const r of rails()) {
      const own = [...bd.devices].map(sceneDevice).filter((d) => d.rail === r.id).sort((a, b) => a.x - b.x);
      let x = own.length ? own[0].x - r.x : 0;
      for (const d of own) {
        moves.push({ id: d.id, rail: r.id, x: round(x) });
        x += d.width;
      }
    }
    edit({ op: "move_devices", moves });
  }

  function nudge(railShift, dx) {
    const moves = movesFor(bd.devices, railShift, dx);
    if (moves?.length) edit({ op: "move_devices", moves });
  }

  function showProblem(index) {
    const problem = bd.scene.problems[index];
    if (!problem) return;
    clearPick();
    bd.devices = new Set(problem.wires.length ? [] : problem.devices.filter(sceneDevice));
    bd.wires = new Set(problem.wires.filter(sceneWire));
    bd.problem = problem.text;
    bd.fromList = true;
    bd.tab = "problems";
    reveal();
    setSelectTool();
  }

  function openCard() {
    const id = onlyDevice() || [...bd.terms.values()][0]?.placement;
    const family = id && boardDevice(id)?.family;
    if (family) document.dispatchEvent(new CustomEvent("polus-open-card", { detail: family }));
  }

  function clickTerminal(end, chain) {
    const t = terminalOf(end);
    if (!t) return;
    bd.error = "";
    if (bd.tool === "wire") {
      if (!bd.ends.length) {
        // Предыдущий провод больше не выделяем: остальные снова видны в полную силу.
        clearPick();
        bd.ends = [end];
      } else if (!sameEnd(bd.ends[0], end)) {
        const a = bd.ends[0];
        // С Shift следующий провод начинается от этой же клеммы: шлейф по цепочке.
        bd.ends = chain ? [end] : [];
        addWire(a, end);
      }
      return render();
    }
    clickPair(end, t, chain);
  }

  /** Вторая клемма пары: у RS-485 находится сама, в том же клеммнике или ближе всех. */
  function partner(end, t) {
    const role = PARTNER[t.role];
    if (!role) return null;
    const near = sceneDevice(end.placement).terminals
      .filter((o) => o.role === role && o.side === t.side && o.usable)
      .sort((a, b) => (b.group === t.group) - (a.group === t.group) || Math.abs(a.x - t.x) - Math.abs(b.x - t.x))[0];
    return near ? { placement: end.placement, terminal: near.label } : null;
  }

  function clickPair(end, t, chain) {
    const count = bd.ends.length;
    if (count === 0) clearPick();
    if (count === 0 || count === 2) {
      if (count === 2 && end.placement === bd.ends[0].placement) {
        bd.error = "витая пара соединяет два разных устройства";
        return render();
      }
      bd.ends.push(end);
      const other = partner(end, t);
      if (other) bd.ends.push(other);
    } else {
      const first = bd.ends[count - 1];
      if (first.placement !== end.placement || sameEnd(first, end)) {
        bd.error = `нужна другая клемма устройства ${first.placement}`;
        return render();
      }
      bd.ends.push(end);
    }
    if (bd.ends.length === 4) {
      const ends = orderPair(bd.ends);
      // С Shift следующая пара начинается от тех же клемм второго устройства: шина по цепочке.
      bd.ends = chain ? ends.slice(2) : [];
      forgetGhost();
      let made = { ids: [] };
      edit(() => {
        made = pairCommand(ends);
        return made.command;
      }).then(pickNew(() => made.ids));
    }
    render();
  }

  // --- мышь -------------------------------------------------------------------------------

  function mm(event) {
    const box = canvas.getBoundingClientRect();
    return { x: (event.clientX - box.left - bd.cam.x) / bd.cam.k, y: (event.clientY - box.top - bd.cam.y) / bd.cam.k };
  }

  /** Клемма под мышью; когда ведут провод — ближайшая, чтобы не целиться. */
  function terminalAt(event, near = false) {
    if (near || bd.tool === "wire" || bd.tool === "pair") {
      const at = mm(event);
      const reach = Math.max(1.8, 16 / bd.cam.k);
      let best = null;
      for (const d of bd.scene?.devices || []) {
        for (const t of d.terminals) {
          const gap = Math.hypot(t.x - at.x, t.y - at.y);
          if (gap <= reach && (!best || gap < best.gap)) best = { gap, end: { placement: d.id, terminal: t.label } };
        }
      }
      return best && best.end;
    }
    const dot = event.target.closest?.(".bd-terminal");
    return dot ? { placement: dot.dataset.placement, terminal: dot.dataset.terminal } : null;
  }

  function updatePlacing(free) {
    const size = bodyOf(bd.placing.family);
    const r = bd.mouse && nearestRail(bd.mouse.y);
    if (!size || !r) return;
    bd.placing.rail = r.id;
    bd.placing.x = snap(r.id, bd.mouse.x - r.x - size.width / 2, [0, size.width], [], free);
  }

  function frameBox(drag) {
    const [a, b] = [drag.start, bd.mouse];
    return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)];
  }

  /**
   * Рамка: слева направо — то, что внутри целиком, справа налево — и задетое.
   * Вызывается на каждое движение мыши: выбор виден, пока рамку ещё тянут.
   */
  function pickByFrame(drag) {
    const [l, t, r, b] = frameBox(drag);
    const touching = bd.mouse.x < drag.start.x;
    const inside = ([x, y]) => x >= l && x <= r && y >= t && y <= b;
    // С Ctrl или Shift рамка добавляет к тому, что было выбрано до неё.
    const devices = new Set(drag.add ? drag.before.devices : []);
    const wires = new Set(drag.add ? drag.before.wires : []);
    for (const d of bd.scene.devices) {
      const whole = inside([d.x, d.y]) && inside([d.x + d.width, d.y + d.height]);
      const part = d.x < r && d.x + d.width > l && d.y < b && d.y + d.height > t;
      if (whole || (touching && part)) devices.add(d.id);
    }
    for (const wire of bd.scene.wires) {
      const points = linePoints(wire);
      if (!points.length) continue;
      const crossed = points.some((p, i) => i && Math.min(p[0], points[i - 1][0]) <= r && Math.max(p[0], points[i - 1][0]) >= l
        && Math.min(p[1], points[i - 1][1]) <= b && Math.max(p[1], points[i - 1][1]) >= t);
      if (points.every(inside) || (touching && crossed)) for (const id of lineOf(wire.id)) wires.add(id);
    }
    // Перерисовываем, только когда состав выбранного изменился.
    const key = [...devices, "|", ...wires].join("\n");
    if (key === drag.key) return;
    drag.key = key;
    clearPick();
    bd.devices = devices;
    bd.wires = wires;
    renderDevices();
    renderWires();
    renderTags();
    renderTerminals();
  }

  /** Рамка меньше восьми точек экрана — это дрогнувшая рука, а не рамка. */
  function tinyFrame(drag) {
    return Math.hypot(bd.mouse.x - drag.start.x, bd.mouse.y - drag.start.y) * bd.cam.k < 8;
  }

  /** Новый провод (или обе жилы пары) сразу выбран: его видно, справа — его цвет и марка. */
  function pickNew(ids) {
    return (done) => {
      if (!done || !ids().every(sceneWire)) return;
      // Замечание к новому проводу видно сразу, а не только на вкладке «Замечания».
      const found = bd.scene.problems.filter((p) => p.wires.some((id) => ids().includes(id)));
      bd.caution = found.length ? `Замечание: ${found[0].text}${found.length > 1 ? ` (и ещё ${found.length - 1})` : ""}` : "";
      // Уже начат следующий провод (цепочка с Shift) — выбор ему только помешает.
      if (!bd.ends.length) {
        clearPick();
        bd.wires = new Set(ids());
      }
      render();
    };
  }

  function addWire(a, b) {
    forgetGhost();
    let id;
    edit(() => {
      [id] = wireNames(1);
      return { op: "add_wire", wire: { id, a, b } };
    }).then(pickNew(() => [id]));
  }

  function startPan(event) {
    bd.drag = { kind: "pan", x: event.clientX, y: event.clientY, cam: { ...bd.cam } };
    canvas.setPointerCapture(event.pointerId);
    renderTools();
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (!bd.board) return;
    canvas.focus();
    bd.note = "";
    bd.caution = "";
    if (event.button === 1 || event.button === 2 || bd.space) {
      startPan(event);
      return event.preventDefault();
    }
    if (event.button !== 0) return;
    bd.mouse = mm(event);

    if (bd.tool === "place") {
      updatePlacing(event.altKey);
      const p = bd.placing;
      if (!p.rail) return;
      const place = { family: p.family, rail: p.rail, x: p.x, host: p.side ? hostAt(p.rail, p.x) : null };
      edit(() => ({ op: "add_device", id: deviceName(p.kind), ...place }));
      return;
    }
    if (bd.tool !== "select") {
      const end = terminalAt(event);
      if (end) clickTerminal(end, event.shiftKey);
      return;
    }

    const lane = event.target.closest("[data-lane]");
    if (lane) {
      const chosen = selectedPath();
      bd.drag = { kind: "lane", index: Number(lane.dataset.lane), chosen, lanes: [...chosen.path.lanes], moved: false, start: bd.mouse };
      canvas.setPointerCapture(event.pointerId);
      return;
    }
    const term = terminalAt(event);
    const device = event.target.closest("[data-device]")?.dataset.device || term?.placement;
    const wire = event.target.closest("[data-wire]")?.dataset.wire;
    const add = event.ctrlKey || event.metaKey || event.shiftKey;
    const grabbed = wire && !add ? wireEndAt(wire) : null;
    if (grabbed) {
      // Провод взяли у самой клеммы: его конец переносят на другую клемму.
      // Щелчок без движения — обычный выбор провода.
      bd.drag = { kind: "end", ...grabbed, id: wire, start: bd.mouse, moved: false, shown: null };
      canvas.setPointerCapture(event.pointerId);
    } else if (term && !add) {
      // От клеммы тянут провод; щелчок без движения выбирает клемму.
      bd.drag = { kind: "wire", from: term, start: bd.mouse, moved: false };
      canvas.setPointerCapture(event.pointerId);
    } else if (wire || event.shiftKey || !device) {
      // Рамка начинается с пустого места, с провода, а с Shift — откуда угодно.
      // Что было под мышью, помним: без движения это обычный щелчок.
      const before = { devices: new Set(bd.devices), wires: new Set(bd.wires), terms: new Map(bd.terms) };
      bd.drag = { kind: "frame", start: bd.mouse, moved: false, add, wire, device, term, before };
      canvas.setPointerCapture(event.pointerId);
    } else {
      // Добавление и выбор клеммы — на отпускании, чтобы не мешать перестановке.
      const was = bd.devices.has(device);
      if (!add && !was) clearPick();
      if (!add) {
        bd.devices.add(device);
        bd.terms.clear();
        bd.fromList = false;
      }
      const moving = add && !was ? [] : [...bd.devices];
      const group = [...new Set(moving.flatMap(groupOf))];
      const d = sceneDevice(device);
      const parts = group.map(sceneDevice).filter((p) => p && p.rail === d.rail);
      const span = parts.length ? [Math.min(...parts.map((p) => p.x)) - d.x, Math.max(...parts.map((p) => p.x + p.width)) - d.x] : [0, d.width];
      bd.drag = { kind: "device", id: device, moving, group, span, grab: bd.mouse.x - d.x, start: bd.mouse, moved: false, add, was, term };
      canvas.setPointerCapture(event.pointerId);
    }
    if (!bd.pending) bd.error = "";
    render();
  });

  canvas.addEventListener("contextmenu", (event) => event.preventDefault());

  canvas.addEventListener("pointermove", (event) => {
    if (!bd.board) return;
    bd.mouse = mm(event);
    const drag = bd.drag;
    if (drag?.kind === "pan") {
      bd.cam.x = drag.cam.x + event.clientX - drag.x;
      bd.cam.y = drag.cam.y + event.clientY - drag.y;
      bd.fitted = false;
      applyCam();
      return;
    }
    if (drag) {
      const far = Math.hypot(bd.mouse.x - drag.start.x, bd.mouse.y - drag.start.y) * bd.cam.k > 4;
      if (!drag.moved && !far) return;
      drag.moved = true;
      $("bd-tip").hidden = true;
      if (drag.kind === "frame") {
        pickByFrame(drag);
        renderOverlay();
      } else if (drag.kind === "wire") {
        const end = terminalAt(event, true);
        bd.hover = sameEnd(end, drag.from) ? null : end;
        renderTerminals();
        renderOverlay();
        renderTip(event);
        previewWire(drag.from, bd.hover);
      } else if (drag.kind === "end") {
        const end = terminalAt(event, true);
        bd.hover = sameEnd(end, drag.from) ? null : end;
        renderTerminals();
        renderOverlay();
        renderTip(event);
        previewEnd(drag, bd.hover);
      } else if (drag.kind === "device") {
        if (!drag.moving.length) return;
        const r = nearestRail(bd.mouse.y);
        const x = snap(r.id, bd.mouse.x - drag.grab - r.x, drag.span, drag.group, event.altKey);
        if (drag.rail === r.id && drag.x === x) return;
        const own = boardDevice(drag.id);
        const order = railsDown().map((o) => o.id);
        const moves = movesFor(drag.moving, order.indexOf(r.id) - order.indexOf(own.rail), x - own.x);
        if (!moves) return;
        Object.assign(drag, { rail: r.id, x });
        drag.command = moves.length === 1 ? { op: "move_device", ...moves[0] } : { op: "move_devices", moves };
        showPreview(drag.command);
      } else {
        // Участок встаёт на ось соседнего провода или пары; с Alt — куда угодно.
        const flat = drag.index % 2 === 0;
        const wanted = flat ? bd.mouse.y : bd.mouse.x;
        drag.snap = event.altKey ? null : laneSnap(drag.chosen, flat, wanted);
        drag.lanes[drag.index] = drag.snap ? drag.snap.at : round(wanted);
        drag.command = { op: drag.chosen.op, id: drag.chosen.id, lanes: [...drag.lanes] };
        showPreview(drag.command).then(renderOverlay);
      }
      return;
    }
    if (bd.tool === "place") {
      updatePlacing(event.altKey);
      renderOverlay();
      return;
    }
    // Над концом провода — «рука»: его можно взять и перенести.
    const over = bd.tool === "select" ? event.target.closest?.("[data-wire]")?.dataset.wire : null;
    canvas.style.cursor = over && wireEndAt(over) ? "grab" : "";
    const end = terminalAt(event);
    const changed = !(end === bd.hover || sameEnd(end, bd.hover));
    bd.hover = end;
    if (changed) renderTerminals();
    renderTip(event);
    if (bd.ends.length) renderOverlay();
    if (bd.tool === "wire" && bd.ends.length === 1) previewWire(bd.ends[0], end);
    if (bd.tool === "pair" && bd.ends.length === 2) previewPair(bd.ends, end);
  });

  canvas.addEventListener("pointerleave", () => {
    $("bd-tip").hidden = true;
    if (!bd.drag) dropGhost();
    if (bd.hover && !bd.drag) {
      bd.hover = null;
      renderTerminals();
    }
  });

  canvas.addEventListener("pointerup", (event) => {
    const drag = bd.drag;
    bd.drag = null;
    renderTools();
    if (!drag || drag.kind === "pan") return;
    stopPreview();
    if (drag.kind === "wire") {
      const to = bd.hover;
      bd.hover = null;
      $("bd-tip").hidden = true;
      if (!drag.moved) pickTerm(drag.from, false);
      else if (to) {
        // С Shift продолжаем цепочку: включается «Провод», следующий идёт от этой клеммы.
        if (event.shiftKey) {
          clearPick();
          bd.tool = "wire";
          bd.ends = [to];
        }
        addWire(drag.from, to);
      } else dropGhost();
      return render();
    }
    if (drag.kind === "end") {
      bd.hover = null;
      $("bd-tip").hidden = true;
      if (!drag.moved) {
        pickWire(drag.id, false);
        return render();
      }
      if (!drag.command) {
        // Отпустили мимо клеммы или там, куда нельзя: провод остаётся как был.
        bd.scene = bd.saved;
        return render();
      }
      const ids = lineOf(drag.id);
      return edit(drag.command).then(pickNew(() => ids));
    }
    if (drag.kind === "frame") {
      if (drag.moved && !tinyFrame(drag)) {
        pickByFrame(drag);
        return render();
      }
      // Щелчок: возвращаем выбор, каким он был до рамки, и поступаем как при щелчке.
      Object.assign(bd, drag.before);
      if (drag.wire) pickWire(drag.wire, drag.add);
      else if (drag.term) pickTerm(drag.term, true);
      else if (drag.device) {
        bd.terms.clear();
        bd.fromList = false;
        bd.devices.has(drag.device) ? bd.devices.delete(drag.device) : bd.devices.add(drag.device);
      } else if (!drag.add) clearPick();
      return render();
    }
    if (drag.moved && drag.command) return edit(drag.command);
    if (drag.kind === "device" && !drag.moved) {
      if (drag.term) pickTerm(drag.term, drag.add);
      else if (drag.add) {
        bd.terms.clear();
        bd.fromList = false;
        drag.was ? bd.devices.delete(drag.id) : bd.devices.add(drag.id);
      } else {
        clearPick();
        bd.devices.add(drag.id);
      }
    }
    render();
  });
  canvas.addEventListener("pointercancel", () => {
    bd.drag = null;
    forgetGhost();
    stopPreview();
    bd.scene = bd.saved;
    render();
  });

  /** Выбирает клемму; с Ctrl — добавляет к уже выбранным или убирает. */
  function pickTerm(end, add) {
    const key = endKey(end);
    if (!add || !bd.terms.size) {
      clearPick();
      bd.terms.set(key, end);
    } else if (bd.terms.has(key)) {
      bd.terms.delete(key);
    } else {
      bd.terms.set(key, end);
    }
    bd.wires.clear();
    bd.fromList = false;
    bd.devices = new Set([...bd.terms.values()].map((e) => e.placement));
    if (!bd.devices.size) bd.devices.add(end.placement);
  }

  canvas.addEventListener("dblclick", (event) => {
    // Пока мышь захвачена холстом, цель события — сам холст.
    const target = document.elementFromPoint(event.clientX, event.clientY);
    if (bd.tool === "select" && target?.closest("[data-device]") && onlyDevice()) openCard();
  });

  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    const box = canvas.getBoundingClientRect();
    const [px, py] = [event.clientX - box.left, event.clientY - box.top];
    const k = Math.min(30, Math.max(0.4, bd.cam.k * Math.exp(-event.deltaY * 0.0015)));
    bd.cam.x = px - ((px - bd.cam.x) / bd.cam.k) * k;
    bd.cam.y = py - ((py - bd.cam.y) / bd.cam.k) * k;
    bd.cam.k = k;
    bd.fitted = false;
    $("bd-tip").hidden = true;
    applyCam();
    if (bd.wires.size) renderTags();
    // Размер клемм при прокладке задан в точках экрана — зависит от масштаба.
    if (wiringNow()) renderTerminals();
    renderOverlay();
  }, { passive: false });

  function fit() {
    if (!bd.scene) return;
    const [x, y, w, h] = bd.scene.bounds;
    const box = canvas.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const k = Math.min(box.width / w, box.height / h);
    bd.cam = { k, x: (box.width - w * k) / 2 - x * k, y: (box.height - h * k) / 2 - y * k };
    bd.fitted = true;
    renderCanvas();
  }

  // --- клавиши и кнопки ------------------------------------------------------------------------

  const ARROWS = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };

  document.addEventListener("keydown", (event) => {
    if (!bd.active || !bd.board || isTyping(event.target)) return;
    const key = event.code; // по месту клавиши: раскладка может быть русской
    const inPanel = Boolean(event.target.closest?.("#bd-side, .bd-settings, .bd-list-head"));
    if (event.ctrlKey || event.metaKey) {
      if (key === "KeyZ") send(event.shiftKey ? "redo" : "undo");
      else if (key === "KeyY") send("redo");
      else if (key === "KeyD") copySelected();
      else if (key === "KeyA") {
        clearPick();
        bd.devices = new Set(bd.scene.devices.map((d) => d.id));
        setSelectTool();
      } else return;
      return event.preventDefault();
    }
    // Буквы и стрелки у списка или ползунка — его собственные.
    if (event.target.matches?.("select, input[type=range]")) return;
    if (key === "Space") {
      if (inPanel) return;
      bd.space = true;
      return event.preventDefault();
    }
    if (key === "Escape") {
      if (popupOpen()) return showPopup(null);
      if (bd.ends.length) {
        bd.ends = [];
        dropGhost();
        bd.error = "";
        return render();
      }
      if (bd.tool !== "select") return setTool("select");
      clearPick();
      bd.error = "";
      return render();
    }
    if (ARROWS[key] && bd.devices.size && !inPanel) {
      const [railShift, side] = ARROWS[key];
      nudge(railShift, side * (bd.step || 1) * (event.shiftKey ? 10 : 1));
      return event.preventDefault();
    }
    if (key === "KeyV") return setTool("select");
    if (key === "KeyW") return setTool("wire");
    if (key === "KeyP") return setTool("pair");
    if (key === "KeyF") return fit();
    if (key === "Delete" || key === "Backspace") return removeSelected();
  });
  document.addEventListener("keyup", (event) => { if (event.code === "Space") bd.space = false; });

  $("bd-tools").addEventListener("click", (event) => {
    const tool = event.target.closest("[data-tool]")?.dataset.tool;
    if (tool) setTool(tool);
  });
  $("bd-undo").addEventListener("click", () => send("undo"));
  $("bd-redo").addEventListener("click", () => send("redo"));
  $("bd-fit").addEventListener("click", fit);

  function toggle(name) {
    bd[name] = !bd[name];
    keep(name, bd[name] ? "1" : "0");
    renderTools();
  }
  $("bd-list-toggle").addEventListener("click", () => toggle("list"));
  $("bd-side-toggle").addEventListener("click", () => toggle("side"));

  // Всплывающие окна панели инструментов: кнопка → окно. Открыто не больше одного.
  const POPUPS = { "bd-show": "bd-settings", "bd-help": "bd-help-box" };
  function showPopup(button) {
    for (const [id, box] of Object.entries(POPUPS)) {
      $(box).hidden = id !== button;
      $(id).setAttribute("aria-expanded", String(id === button));
    }
  }
  const popupOpen = () => Object.values(POPUPS).some((box) => !$(box).hidden);
  for (const [id, box] of Object.entries(POPUPS)) $(id).addEventListener("click", () => showPopup($(box).hidden ? id : null));
  // Щелчок мимо окна закрывает его — где бы он ни был.
  document.addEventListener("pointerdown", (event) => {
    if (popupOpen() && !event.target.closest?.(".bd-settings, #bd-show, #bd-help")) showPopup(null);
  }, true);
  $("bd-opacity").addEventListener("input", (event) => { for (const name of ["wires", "tags-layer"]) layer(name).style.opacity = event.target.value / 100; });
  $("bd-tags").value = bd.tags;
  $("bd-tags").addEventListener("change", (event) => {
    bd.tags = event.target.value;
    keep("tags", bd.tags);
    renderTags();
  });
  for (const name of ["snap", "names"]) {
    $(`bd-${name}`).checked = bd[name];
    $(`bd-${name}`).addEventListener("change", (event) => {
      bd[name] = event.target.checked;
      keep(name, bd[name] ? "1" : "0");
      placeLabels();
    });
  }
  $("bd-step").value = bd.step ? num(bd.step) : "";
  $("bd-step").addEventListener("change", (event) => {
    const step = Number(event.target.value.replace(",", "."));
    bd.step = step > 0 && Number.isFinite(step) ? step : 0;
    event.target.value = bd.step ? num(bd.step) : "";
    keep("step", bd.step);
  });

  $("bd-filter").addEventListener("input", (event) => { bd.filter = event.target.value; renderList(); });
  $("bd-maker").addEventListener("change", (event) => {
    bd.maker = event.target.value;
    keep("maker", bd.maker);
    renderList();
  });
  $("bd-wired").addEventListener("change", (event) => {
    bd.wired = event.target.checked;
    keep("wired", bd.wired ? "1" : "0");
    renderList();
  });
  $("bd-items").addEventListener("click", (event) => {
    const fold = event.target.closest("[data-fold]")?.dataset.fold;
    if (fold) {
      if (!bd.folded.delete(fold)) bd.folded.add(fold);
      renderList();
      return;
    }
    const family = event.target.closest("[data-place]")?.dataset.place;
    const card = bd.cards.find((c) => c.id === family);
    if (!card) return;
    setTool("place");
    bd.placing = { family, kind: card.kind, side: card.module === "side", rail: null, x: 0 };
    look(family);
    render();
  });

  const side = $("bd-side");

  // Пока кнопка мыши нажата в панели, она не перерисовывается: иначе щелчок пропадёт.
  side.addEventListener("pointerdown", () => { panel.held = true; });
  function release() {
    if (!panel.held) return;
    setTimeout(() => {
      panel.held = false;
      if (panel.late) {
        panel.late = false;
        renderSide();
      }
    }, 0);
  }
  for (const name of ["pointerup", "pointercancel", "blur"]) window.addEventListener(name, release);

  // Поля сохраняются сами: по Enter или когда из поля вышли. Esc возвращает прежнее.
  side.addEventListener("keydown", (event) => {
    if (!event.target.closest("form[data-auto]") || !isTyping(event.target)) return;
    if (event.key === "Escape") event.target.value = event.target.defaultValue;
    if (event.key === "Enter" || event.key === "Escape") {
      event.preventDefault();
      event.target.blur();
      if (panel.late) renderSide();
    }
  });
  side.addEventListener("focusout", (event) => {
    const form = event.target.closest?.("form[data-auto]");
    if (!form || panel.drawing || !isTyping(event.target) || event.target.value === event.target.defaultValue) return;
    submit(form);
    // Второй раз то же самое не отправляем.
    event.target.defaultValue = event.target.value;
  });

  /** Запас из полей; пусто в обоих — null. */
  function allowanceIn(form) {
    const [factor, perEnd] = [numberIn(form, "factor"), numberIn(form, "per_end")];
    return factor === null && perEnd === null ? null : { factor: factor ?? 1, per_end: perEnd ?? 0 };
  }

  function typeIn(form) {
    const type = { id: value(form, "type"), pair: form.elements.pair.checked };
    const section = numberIn(form, "section");
    if (section !== null) type.section = section;
    const allowance = form.elements.factor ? allowanceIn(form) : null;
    if (allowance) type.allowance = allowance;
    return type;
  }

  function submit(form) {
    try {
      submitForm(form);
    } catch (error) {
      bd.error = error.message;
      renderStatus();
    }
  }

  function submitForm(form) {
    const kind = form.dataset.form;
    if (kind === "create") {
      send({ create: { name: value(form, "name"), rails: Math.max(1, Math.min(20, Math.round(numberIn(form, "rails") || 1))), length: numberIn(form, "len") || 0, pitch: numberIn(form, "pitch") || 0 } }).then((ok) => ok && fit());
    } else if (kind === "name") {
      if (value(form, "name")) edit({ op: "set_name", name: value(form, "name") });
    } else if (kind === "rail") {
      edit({ op: "set_rail", id: form.dataset.id, x: numberIn(form, "x") ?? 0, y: numberIn(form, "y") ?? 0, length: numberIn(form, "len") ?? 0 });
    } else if (kind === "allowance") {
      edit({ op: "set_allowance", allowance: allowanceIn(form) });
    } else if (kind === "new-type") {
      const wire_type = typeIn(form);
      edit({ op: "add_wire_type", wire_type }).then((ok) => ok && $("bd-side").querySelector('[data-form="new-type"]')?.reset());
    } else if (kind === "type") {
      edit({ op: "set_wire_type", id: form.dataset.id, wire_type: typeIn(form) });
    } else if (kind === "number") {
      const to = value(form, "number");
      const first = sceneWire([...bd.wires][0]);
      if (bd.wires.size === 2) {
        if (to !== first.pair) edit({ op: "rename_pair", id: first.pair, to });
      } else if (to !== first.id) {
        const shown = panel.shown === shownKey();
        edit({ op: "rename_wire", id: first.id, to }).then((ok) => {
          if (ok && shown && nothingPicked()) bd.wires = new Set([to]);
          render();
        });
      }
    } else if (kind === "section") {
      edit({ op: "set_wire_section", ids: [...bd.wires], section: numberIn(form, "section") });
    } else if (kind === "terms") {
      edit({ op: "set_terminal_sections", ends: [...bd.terms.values()], section: numberIn(form, "section") });
    } else if (kind === "device") {
      const d = boardDevice(onlyDevice());
      const id = value(form, "id");
      const x = numberIn(form, "x");
      if (x !== null && x !== d.x) edit({ op: "move_device", id: d.id, rail: d.rail, x });
      if (id !== d.id) {
        edit({ op: "rename_device", id: d.id, to: id }).then((ok) => {
          if (ok && nothingPicked()) bd.devices = new Set([id]);
          render();
        });
      }
    }
  }

  side.addEventListener("submit", (event) => {
    event.preventDefault();
    submit(event.target);
  });

  side.addEventListener("change", (event) => {
    if (panel.drawing) return;
    const field = event.target;
    const data = field.dataset;
    release();
    if (data.routing !== undefined) return edit({ op: "assign_routing", wires: routedWires().map((w) => w.id), pairs: wholePairs(), routing: field.value || null });
    if (data.boardRouting !== undefined) return edit({ op: "set_routing", routing: field.value });
    if (data.enclosure !== undefined) return edit({ op: "set_enclosure", enclosure: field.value || null });
    if (data.rule !== undefined) return edit({ op: "set_rule", id: data.rule, enabled: field.checked });
    if (data.bay !== undefined) return edit({ op: "set_module", device: onlyDevice(), bay: data.bay, module: field.value || null });
    if (data.host !== undefined) return edit({ op: "set_host", device: onlyDevice(), host: field.value || null });
    if (data.roleType !== undefined) return edit({ op: "set_role_wire_type", role: data.roleType, wire_type: field.value || null });
    if (data.roleColor !== undefined) return edit({ op: "set_role_color", role: data.roleColor, color: field.value || null });
    if (data.pairType !== undefined) return edit({ op: "set_pair_wire_type", wire_type: field.value || null });
    if (data.typeWires !== undefined) return edit({ op: "assign_wire_type", wires: loneWires(), pairs: [], wire_type: field.value || null });
    if (data.typePairs !== undefined) return assignPairs(field.value);
    if (field.type === "checkbox" && field.form?.dataset.form === "type") submit(field.form);
  });

  /** Марка пары: кабель, два отдельных провода или по умолчанию. */
  function assignPairs(name) {
    const pairs = wholePairs();
    const wires = pairs.flatMap((id) => scenePair(id).wires);
    const type = bd.board.wire_types.find((t) => t.id === name);
    if (!type) return edit({ op: "assign_wire_type", wires, pairs, wire_type: null });
    if (type.pair) return edit({ op: "assign_wire_type", wires: [], pairs, wire_type: name });
    if (pairs.some((id) => scenePair(id).own_type)) edit({ op: "assign_wire_type", wires: [], pairs, wire_type: null });
    return edit({ op: "assign_wire_type", wires, pairs: [], wire_type: name });
  }

  side.addEventListener("click", (event) => {
    const row = event.target.closest("[data-group]");
    if (row) return pickGroup(Number(row.dataset.group), row.dataset.color);
    const button = event.target.closest("button");
    if (!button) return;
    const data = button.dataset;
    if (data.tab) return showTab(data.tab);
    if (data.pickWire !== undefined) {
      pickWire(data.pickWire, event.ctrlKey || event.metaKey);
      reveal();
      return setSelectTool();
    }
    if (data.pickDevice !== undefined) {
      clearPick();
      bd.devices.add(data.pickDevice);
      return setSelectTool();
    }
    if (data.term !== undefined) {
      pickTerm({ placement: data.of, terminal: data.term }, event.ctrlKey || event.metaKey || event.shiftKey);
      return setSelectTool();
    }
    if (data.termGroup !== undefined) {
      clearPick();
      bd.devices.add(data.of);
      for (const t of sceneDevice(data.of).terminals.filter((o) => (o.group || "") === data.termGroup)) {
        const end = { placement: data.of, terminal: t.label };
        bd.terms.set(endKey(end), end);
      }
      return setSelectTool();
    }
    if (data.problem !== undefined) return showProblem(Number(data.problem));
    if (data.rule !== undefined) {
      bd.note = "Правило выключено. Вернуть — Ctrl+Z или флажок на вкладке «Замечания».";
      return edit({ op: "set_rule", id: data.rule, enabled: Boolean(data.on) });
    }
    if (data.pack !== undefined) return edit({ op: "set_rule_pack", id: data.pack, edition: data.edition || null });
    if (data.removeRail !== undefined) return edit({ op: "remove_rail", id: data.removeRail });
    if (data.removeType !== undefined) {
      bd.note = `Марка «${data.removeType}» убрана. Вернуть — Ctrl+Z.`;
      return edit({ op: "remove_wire_type", id: data.removeType });
    }
    if (data.color !== undefined) {
      return edit({ op: "set_wire_color", ids: button.parentElement.dataset.ids.split("\n"), color: data.color || null });
    }
    act(data.act);
  });

  function showTab(tab) {
    if (!bd.fromList) clearPick();
    bd.tab = tab;
    keep("tab", tab);
    render();
  }

  /** Показывает на рисунке все провода одной марки (и цвета). */
  function pickGroup(index, color) {
    const group = bd.scene.totals.groups[index];
    clearPick();
    const ids = group.wires.filter((id) => color === undefined || (sceneWire(id).color || "") === color);
    bd.wires = new Set(ids);
    bd.fromList = true;
    reveal();
    setSelectTool();
  }

  function act(name) {
    if (!name) return;
    if (name.startsWith("web-")) return webFile(name);
    if (name === "back") {
      clearPick();
      return render();
    }
    if (name === "back-terms") {
      bd.terms.clear();
      return render();
    }
    if (name === "show-rules" || name === "show-types") {
      clearPick();
      return showTab(name === "show-rules" ? "problems" : "wires");
    }
    if (name === "open-card") return openCard();
    if (name === "copy") return copySelected();
    if (name === "pack") return packSelected();
    if (name === "remove") return removeSelected();
    if (name === "their-wires") {
      const ids = bd.scene.wires.filter((w) => bd.devices.has(w.a.placement) || bd.devices.has(w.b.placement)).map((w) => w.id);
      clearPick();
      bd.wires = new Set(ids);
      return render();
    }
    if (name === "only-wires") {
      bd.devices.clear();
      return render();
    }
    if (name === "only-devices") {
      bd.wires.clear();
      return render();
    }
    if (name === "section-to-wires") {
      const ends = [...bd.terms.values()];
      const ids = bd.scene.wires.filter((w) => ends.some((e) => sameEnd(e, w.a) || sameEnd(e, w.b))).map((w) => w.id);
      return edit({ op: "set_wire_section", ids, section: terminalOf(ends[0]).section });
    }
    if (name === "journal") return journal();
    if (name === "copy-totals") {
      return navigator.clipboard.writeText(totalsText()).then(() => { bd.note = "Таблица скопирована — вставьте её в Excel."; }, () => { bd.error = "браузер не дал скопировать"; }).then(renderStatus);
    }
    if (name === "add-rail") {
      const last = rails().reduce((low, r) => (!low || r.y > low.y ? r : low), null);
      const pitch = rails().length > 1 ? last.y - rails().filter((r) => r !== last).reduce((m, r) => Math.max(m, r.y), -Infinity) : 150;
      return edit({ op: "add_rail", id: freeName("", new Set(rails().map((r) => r.id))), x: last?.x ?? 0, y: last ? last.y + (pitch || 150) : 0, length: last?.length ?? 432 });
    }
    if (name === "auto-route") {
      const chosen = selectedPath();
      return edit({ op: chosen.op, id: chosen.id, lanes: [] });
    }
    if (name === "twist") {
      const wires = [...bd.wires];
      return edit(() => ({ op: "twist", id: pairName(), wires }));
    }
    if (name === "untwist") return edit({ op: "untwist", id: sceneWire([...bd.wires][0]).pair });
  }

  /** Кнопки страницы без сервера: щит хранится в браузере. */
  async function webFile(act) {
    try {
      if (act === "web-save") return web.save(bd.board);
      let text = "";
      if (act === "web-load") text = await web.pick();
      else if (bd.board && !window.confirm("Нынешний щит будет заменён. Если он нужен, сначала скачайте его.")) return;
      if (act === "web-demo") text = await web.demo();
      if (text === null) return;
      accept(await web.call("load_board", text));
      bd.error = "";
      clearPick();
      fit();
    } catch (error) {
      bd.error = error.message;
    }
    render();
  }

  function setSelectTool() {
    bd.tool = "select";
    bd.ends = [];
    bd.placing = null;
    render();
  }

  new ResizeObserver(() => { if (bd.active && bd.fitted) fit(); }).observe(canvas);

  // --- переключение разделов -----------------------------------------------------------------------

  async function start() {
    try {
      const all = JSON.parse(await post("cards", "list")).cards;
      for (const card of all) if (card.series) seriesNames.set(card.id, card.series);
      await loadCards();
    } catch (error) {
      bd.error = error.message;
    }
    // Карточку могли изменить в редакторе оборудования.
    for (const seen of bd.looks.values()) if (seen?.artUrl) URL.revokeObjectURL(seen.artUrl);
    bd.looks.clear();
    drawn.clear();
    await send("open");
    if (bd.fitted) fit();
  }

  document.addEventListener("polus-mode", (event) => {
    bd.active = event.detail === "board";
    view.hidden = !bd.active;
    if (bd.active) start();
  });

  // Файл или карточки могли измениться вне окна.
  setInterval(async () => {
    if (web || !bd.active || bd.drag || bd.pending || document.hidden) return;
    try {
      const text = await post("board", "open");
      if (text === bd.raw || bd.drag || bd.pending) return;
      accept(text);
      bd.error = "";
    } catch (error) {
      if (bd.error === error.message) return;
      bd.error = error.message;
    }
    render();
  }, 1500);
})();
