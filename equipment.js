// Редактор оборудования: рисунок устройства, клеммы и связи между ними.
// Правка — только командами ядра (crates/panel-ops/src/card.rs): здесь мышь,
// рисование и формы. Общие `tauri`, `esc` и `$` объявлены в app.js.

"use strict";

(() => {
  const view = $("equipment-view");

  const ROLES = [
    ["phase", "фаза"], ["neutral", "ноль (N)"], ["pe", "защитный (PE)"],
    ["output", "выход"], ["common", "общий выходов"],
    ["input", "вход"], ["input_common", "общий входов"],
    ["supply_plus", "питание +"], ["supply_minus", "питание −"], ["supply_out", "выход питания"],
    ["bus_a", "RS-485 A"], ["bus_b", "RS-485 B"],
    ["control", "управление"], ["other", "прочее"],
  ];
  const SIDES = [["top", "сверху"], ["bottom", "снизу"]];
  const KINDS_OF_DEVICE = [
    ["mcb", "автомат"], ["rccb", "ВДТ"], ["rcbo", "АВДТ"], ["afdd", "УЗДП"],
    ["switch_disconnector", "выключатель нагрузки"], ["contactor", "контактор"], ["relay", "реле"],
    ["voltage_relay", "реле напряжения"], ["terminal_block", "клеммник"],
    ["distribution_block", "распределительный блок"], ["power_supply", "блок питания"],
    ["controller", "контроллер"], ["io_module", "модуль ввода-вывода"], ["extension_module", "модуль расширения"], ["meter", "счётчик"], ["other", "прочее"],
  ];
  const LINKS = [["contact", "контакт"], ["pole", "полюс"], ["through", "постоянная"]];
  const CONFIDENCE = { high: "уверенность высокая", medium: "уверенность средняя", low: "уверенность низкая" };

  // Условность рисунка для карточек без габаритов: 1 модуль = 18 мм (как на фасаде).
  const MODULE_MM = 18;
  const GUESS_HEIGHT = 90;
  const DOT = 1.25; // радиус точки клеммы, мм
  const SNAP_PX = 6; // на каком расстоянии клемма прилипает к линии соседней

  const ed = {
    active: false,
    cards: [],
    filter: "",
    id: null,
    data: null, // ответ ядра: { card, art, undo, redo, unconfirmed }
    raw: "", // он же текстом — чтобы заметить изменение файла
    artUrl: null,
    selected: new Set(),
    tool: "select",
    linkKind: "contact",
    linkStart: null,
    row: null, // { x, y } — начало ряда
    step: 0.1,
    artOpacity: 1,
    tags: true,
    error: "",
    cam: { x: 0, y: 0, k: 6 }, // сдвиг в пикселях и пикселей на мм
    fitted: true, // масштаб подобран по окну, руками не менялся
    drag: null,
    space: false,
    creating: false,
    busy: Promise.resolve(),
    pending: 0, // сколько правок ещё не дошло до ядра
    configs: new Map(), // карточка → выбранные модули (только для просмотра)
    built: null, // сборка с этими модулями, ответ ядра
  };

  // --- связь с ядром ----------------------------------------------------------

  async function ask(request) {
    const body = JSON.stringify(request);
    if (web) return web.call("cards", body);
    if (tauri) {
      try {
        return await tauri.core.invoke("cards", { request: body });
      } catch (error) {
        throw new Error(String(error));
      }
    }
    const response = await fetch("/api/cards", {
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

  /** Просьбы идут по очереди: следующая ждёт ответа предыдущей. */
  function send(request, { keepSelection = null } = {}) {
    const run = async () => {
      try {
        take(await ask(request));
        ed.error = "";
        await assemble();
        if (keepSelection) ed.selected = new Set(keepSelection);
      } catch (error) {
        ed.error = error.message;
      }
      render();
      loadList();
    };
    ed.pending++;
    // Сбой одной просьбы не должен останавливать очередь.
    ed.busy = ed.busy.then(run).catch((error) => console.error(error)).finally(() => { ed.pending--; });
    return ed.busy;
  }

  const edit = (command, options) => send({ edit: { id: ed.id, command } }, options);

  function take(text) {
    ed.raw = text;
    ed.data = JSON.parse(text);
    // Пустые списки ядро в карточку не пишет.
    for (const list of ["terminals", "links", "facts", "bays"]) ed.data.card[list] ??= [];
    const known = new Set(ed.data.card.terminals.map((t) => t.label));
    for (const label of [...ed.selected]) if (!known.has(label)) ed.selected.delete(label);
    if (ed.linkStart && !known.has(ed.linkStart)) ed.linkStart = null;
    // Рисунок вставляется картинкой: чужие стили и скрипты из SVG не действуют.
    ed.artUrl = ed.data.art ? "data:image/svg+xml;charset=utf-8," + encodeURIComponent(ed.data.art) : null;
  }

  async function loadList() {
    try {
      ed.cards = JSON.parse(await ask("list")).cards;
    } catch (error) {
      ed.error = error.message;
    }
    renderList();
  }

  async function open(id) {
    ed.creating = false;
    ed.built = null;
    ed.id = id;
    ed.selected.clear();
    ed.linkStart = null;
    ed.row = null;
    ed.error = "";
    $("eq-side").innerHTML = "";
    await send({ open: id });
    // У аппаратов защиты связи чаще всего — полюса, у модулей — контакты.
    ed.linkKind = ["mcb", "rccb", "rcbo", "afdd", "switch_disconnector"].includes(card()?.kind) ? "pole" : "contact";
    $("eq-linkkind").value = ed.linkKind;
    fit();
    renderList();
  }

  /** Карточку мог изменить агент или владелец в файле — подхватываем. */
  async function refresh() {
    if (!ed.active || !ed.id || ed.drag || ed.pending) return;
    if (view.contains(document.activeElement) && /^(INPUT|SELECT)$/.test(document.activeElement.tagName)
      && document.activeElement.closest(".eq-side")) return;
    try {
      const id = ed.id;
      const text = await ask({ open: id });
      if (id !== ed.id) return; // пока ждали, открыли другую карточку
      if (text !== ed.raw && !ed.drag && !ed.pending) {
        take(text);
        await assemble();
        render();
        loadList();
      }
    } catch { /* файл пишется или с ошибкой — подождём */ }
  }

  // --- сменные модули -----------------------------------------------------------

  /** Выбранные модули открытой карточки. */
  function config() {
    if (!ed.configs.has(ed.id)) ed.configs.set(ed.id, { bays: {}, side: [] });
    return ed.configs.get(ed.id);
  }

  const isModular = () => Boolean(card()?.bays.length || card()?.side_bus);

  /** Что получится с выбранными модулями, считает ядро. */
  async function assemble() {
    if (!isModular()) {
      ed.built = null;
      return;
    }
    const id = ed.id;
    const text = await ask({ assemble: { id, configuration: config() } });
    if (id === ed.id) ed.built = JSON.parse(text);
  }

  async function reconfigure() {
    try {
      await assemble();
      ed.error = "";
    } catch (error) {
      ed.error = error.message;
    }
    render();
  }

  const builtTerminal = (label) => ed.built?.terminals.find((t) => t.label === label) || null;
  const seriesOf = (id) => ed.cards.find((c) => c.id === id)?.series || id;

  // --- модель для рисования ----------------------------------------------------

  const card = () => ed.data?.card || null;
  const terminal = (label) => card()?.terminals.find((t) => t.label === label) || null;
  const isAi = (item) => item.source === "ai" && item.state === "auto";
  const round = (value) => Math.round(value * 100) / 100;

  /** Модуль внутрь корпуса: своего места на рейке и клемм у него нет. */
  const isInner = (c) => Boolean(c?.module?.mount.bay);

  function body() {
    const size = card()?.body?.value;
    if (size) return { width: size.width, height: size.height, guess: false };
    return { width: (card()?.width || 1) * MODULE_MM, height: GUESS_HEIGHT, guess: true };
  }

  /** Место клеммы с учётом перетаскивания. */
  function place(t) {
    if (!t.position) return null;
    const move = ed.drag?.kind === "move" && ed.drag.moved && ed.selected.has(t.label) ? ed.drag : null;
    return move
      ? { x: round(t.position.x + move.dx), y: round(t.position.y + move.dy) }
      : { x: t.position.x, y: t.position.y };
  }

  // --- каркас ------------------------------------------------------------------

  view.innerHTML = `
    <div class="eq-list">
      <div class="eq-list-head">
        <input id="eq-filter" placeholder="Найти устройство" autocomplete="off">
        <button id="eq-new" title="Новая карточка">+</button>
      </div>
      <div class="eq-items" id="eq-items"></div>
    </div>
    <div class="eq-center">
      <div class="eq-tools" id="eq-tools">
        <button data-tool="select" title="Выбор и перемещение (V)">Выбор</button>
        <button data-tool="terminal" title="Поставить клемму (T)">Клемма</button>
        <button data-tool="row" title="Ряд клемм с шагом (R)">Ряд</button>
        <button data-tool="link" title="Связать клеммы внутри устройства (L)">Связь</button>
        <select id="eq-linkkind" title="Вид связи">${LINKS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>
        <span class="sep"></span>
        <button id="eq-undo" title="Отменить (Ctrl+Z)">↶</button>
        <button id="eq-redo" title="Вернуть (Ctrl+Shift+Z)">↷</button>
        <span class="sep"></span>
        <label title="К какой сетке прилипает клемма. Alt — без прилипания">шаг
          <select id="eq-step"><option value="0.1">0,1 мм</option><option value="0.5">0,5 мм</option><option value="1">1 мм</option></select></label>
        <label>рисунок <input type="range" id="eq-opacity" min="0" max="100" value="100"></label>
        <label><input type="checkbox" id="eq-tags" checked> метки</label>
        <span class="sep"></span>
        <button id="eq-fit" title="Показать целиком (F)">целиком</button>
      </div>
      <svg id="eq-canvas" tabindex="0" aria-label="Рисунок устройства"></svg>
      <div class="eq-status"><span id="eq-message"></span><span class="coords" id="eq-coords"></span></div>
    </div>
    <div class="eq-side" id="eq-side"></div>`;

  const canvas = $("eq-canvas");

  // --- рисование ----------------------------------------------------------------

  function render() {
    renderCanvas();
    renderSide();
    renderTools();
  }

  function renderTools() {
    for (const button of $("eq-tools").querySelectorAll("[data-tool]")) {
      button.classList.toggle("active", button.dataset.tool === ed.tool);
    }
    $("eq-linkkind").classList.toggle("shown", ed.tool === "link");
    $("eq-undo").disabled = !ed.data?.undo;
    $("eq-redo").disabled = !ed.data?.redo;
    canvas.setAttribute("class", "tool-" + ed.tool + (ed.drag?.kind === "pan" ? " panning" : ""));
    renderMessage();
  }

  function lostSelected() {
    if (ed.selected.size !== 1) return false;
    const t = terminal([...ed.selected][0]);
    return Boolean(t && !t.position);
  }

  function renderMessage() {
    const hints = {
      select: "Щелчок — выбрать, рамка — несколько, стрелки — сдвиг на 0,1 мм (Shift — 1 мм). Колесо — масштаб, пробел или средняя кнопка — двигать лист.",
      terminal: lostSelected()
        ? `Щёлкните по месту зажима ${[...ed.selected][0]}. Esc — закончить.`
        : "Щёлкните по месту новой клеммы. Esc — закончить.",
      row: ed.row ? "Заполните ряд справа." : "Щёлкните по первому зажиму ряда слева.",
      link: ed.linkStart
        ? `От ${ed.linkStart}: щёлкните по клеммам, с которыми она связана. Esc — закончить.`
        : "Щёлкните по общей клемме, затем по связанным с ней.",
    };
    $("eq-message").innerHTML = ed.error
      ? `<span class="error">${esc(ed.error)}</span>`
      : esc(ed.data ? hints[ed.tool] : "Выберите устройство слева.");
  }

  /** Клеммы, стоящие теснее, чем ширина таблички, подписываются через одну выше. */
  function renderCanvas() {
    if (!card()) {
      canvas.innerHTML = "";
      return;
    }
    const { x, y, k } = ed.cam;
    const size = body();
    const px = 1 / k; // один пиксель экрана в миллиметрах
    const parts = [];

    if (!isInner(card()) || !size.guess) parts.push(`<rect class="eq-body${size.guess ? " guess" : ""}" width="${size.width}" height="${size.height}" stroke-width="${1.2 * px}"/>`);
    const art = card().art;
    if (art && ed.artUrl) {
      parts.push(`<image href="${ed.artUrl}" x="${art.x}" y="${art.y}" width="${art.width}" height="${art.height}" preserveAspectRatio="none" opacity="${ed.artOpacity}" pointer-events="none"/>`);
    }
    if (k > 14) parts.push(grid(size, px));

    for (const link of [...card().links, ...(ed.built?.links || [])]) {
      const a = terminal(link.a) && place(terminal(link.a));
      const b = terminal(link.b) && place(terminal(link.b));
      if (a && b) parts.push(`<path class="eq-link ${link.kind}${isAi(link) ? " ai" : ""}" d="${arc(a, b, size)}" stroke-width="${Math.max(0.35, 1.6 * px)}"/>`);
    }

    for (const t of card().terminals) {
      const p = place(t);
      if (!p) continue;
      const classes = ["eq-terminal"];
      if (isAi(t)) classes.push("ai");
      const inBay = builtTerminal(t.label);
      if (inBay) classes.push(inBay.usable ? "module" : "idle");
      const text = inBay?.usable ? inBay.name : t.mark || t.label;
      if (ed.selected.has(t.label)) classes.push("selected");
      if (ed.linkStart === t.label) classes.push("link-start");
      const tagY = t.side === "bottom" ? 2.75 : -2.75;
      const width = Math.max(2.6, text.length * 1.05 + 0.9);
      parts.push(`<g class="${classes.join(" ")}" data-label="${esc(t.label)}" transform="translate(${p.x} ${p.y})">
        <title>${esc(t.label)}${inBay?.name ? `: ${esc(inBay.name)}` : ""}${inBay && !inBay.usable ? " — не подключать" : ""}</title>
        <circle class="dot" r="${DOT}" stroke-width="${Math.max(0.2, 1.4 * px)}"/>
        ${ed.tags ? `<rect class="tag" x="${-width / 2}" y="${tagY - 1.05}" width="${width}" height="2.1" rx="0.5"/>
        <text y="${tagY}" font-size="1.6">${esc(text)}</text>` : ""}
      </g>`);
    }

    if (ed.row) {
      for (const [index, label] of rowLabels().entries()) {
        const cx = ed.row.x + rowPitch() * index;
        parts.push(`<circle class="eq-ghost" cx="${cx}" cy="${ed.row.y}" r="${DOT}" stroke-width="${px}"><title>${esc(label)}</title></circle>`);
      }
    }
    for (const guide of ed.drag?.guides || []) {
      parts.push(guide.axis === "x"
        ? `<line class="eq-guide" x1="${guide.at}" x2="${guide.at}" y1="-10" y2="${size.height + 10}" stroke-width="${px}"/>`
        : `<line class="eq-guide" y1="${guide.at}" y2="${guide.at}" x1="-10" x2="${size.width + 10}" stroke-width="${px}"/>`);
    }
    if (ed.drag?.kind === "marquee") {
      const m = box(ed.drag);
      parts.push(`<rect class="eq-marquee" x="${m.x}" y="${m.y}" width="${m.w}" height="${m.h}" stroke-width="${px}"/>`);
    }

    canvas.innerHTML = `<g transform="translate(${x} ${y}) scale(${k})">${parts.join("")}</g>`;
  }

  function grid(size, px) {
    const lines = [];
    for (let at = 0; at <= size.width; at++) lines.push(`M${at} 0V${size.height}`);
    for (let at = 0; at <= size.height; at++) lines.push(`M0 ${at}H${size.width}`);
    return `<path class="eq-grid" d="${lines.join("")}" stroke-width="${0.5 * px}" pointer-events="none"/>`;
  }

  /** Связь — дуга внутрь корпуса, чтобы не ложилась на соседние клеммы. */
  function arc(a, b, size) {
    const down = (a.y + b.y) / 2 < size.height / 2 ? 1 : -1;
    const bend = Math.abs(a.y - b.y) > 20 ? 0 : down * (3 + Math.abs(a.x - b.x) * 0.35);
    const mx = (a.x + b.x) / 2;
    return `M${a.x} ${a.y}Q${mx} ${(a.y + b.y) / 2 + bend * 2} ${b.x} ${b.y}`;
  }

  // --- правая панель ------------------------------------------------------------

  const options = (list, current) => list
    .map(([value, label]) => `<option value="${value}"${value === current ? " selected" : ""}>${label}</option>`).join("");
  const num = (value) => (value === null || value === undefined ? "" : String(value));

  function renderSide() {
    const side = $("eq-side");
    if (ed.creating) return renderNew(side);
    if (!card()) {
      side.innerHTML = `<div class="empty">${ed.error ? esc(ed.error) : "Выберите устройство слева."}</div>`;
      return;
    }
    if (ed.tool === "row" && ed.row) return renderRow(side);
    const labels = [...ed.selected];
    if (labels.length === 1) return renderTerminal(side, terminal(labels[0]));
    if (labels.length > 1) return renderMany(side, labels);
    renderCard(side);
  }

  function origin(item) {
    if (!item.origin) return "";
    const url = item.origin.url && /^https?:/.test(item.origin.url)
      ? ` <a href="${esc(item.origin.url)}" target="_blank" rel="noreferrer">источник</a>` : "";
    const sure = CONFIDENCE[item.origin.confidence];
    return `<div class="eq-origin${isAi(item) ? " ai" : ""}">${esc(item.origin.source)}${sure ? ` · ${sure}` : ""}${url}</div>`;
  }

  function chips(list) {
    return list.map((t) => `<button class="eq-chip${isAi(t) ? " ai" : ""}${t.position ? "" : " lost"}${ed.selected.has(t.label) ? " selected" : ""}" data-pick="${esc(t.label)}" title="${t.position ? "" : "нет места на рисунке"}">${esc(t.label)}</button>`).join("");
  }

  /** Разъёмы под сменные модули: что выбрано и что из этого выходит. */
  function modulesBlock(c) {
    if (!isModular()) return "";
    const chosen = config();
    const built = ed.built;
    const bays = c.bays.map((bay) => `
      <label title="${esc(bay.name)}">${esc(bay.id)}</label>
      <select data-bay="${esc(bay.id)}"><option value="">пусто</option>${(bay.accepts || [])
        .map((id) => `<option value="${esc(id)}"${chosen.bays[bay.id] === id ? " selected" : ""}>${esc(seriesOf(id))}</option>`).join("")}</select>
      <div class="wide eq-bay-note${isAi(bay) ? " ai" : ""}">${esc(bay.name)}${(bay.terminals || []).length
        ? ` · ${bay.terminals.map((label) => {
          const t = builtTerminal(label);
          return `<span class="mono">${esc(terminal(label)?.mark || label)}</span> ${t?.name ? esc(t.name) : "—"}`;
        }).join(", ")}` : ""}
        <details data-accepts="${esc(bay.id)}"><summary>подходит: ${(bay.accepts || []).length}</summary>
          <form data-form="accepts" data-id="${esc(bay.id)}">${acceptBoxes("bay", bay.accepts)}<div class="eq-buttons"><button>Сохранить и подтвердить</button></div></form>
        </details></div>`).join("");
    const bus = c.side_bus;
    const side = !bus ? "" : `
      <div class="wide eq-bay-note${isAi(bus) ? " ai" : ""}"><b>Боковой разъём</b>: до ${bus.max_inputs} модулей ввода и ${bus.max_outputs} вывода${bus.max_extra ? `, сверх них ${bus.max_extra}` : ""}${bus.clearance ? `, справа оставить ${num(bus.clearance)} мм` : ""}
        ${chosen.side.map((id, index) => `<div class="eq-linkrow"><span>${esc(seriesOf(id))}</span><button data-side-remove="${index}" title="Убрать">×</button></div>`).join("")}</div>
      <label>Добавить</label><select data-side-add><option value="">модуль справа…</option>${(bus.accepts || [])
        .map((id) => `<option value="${esc(id)}">${esc(seriesOf(id))}</option>`).join("")}</select>`;
    const power = built?.power;
    const total = power && (power.typical != null || power.max != null)
      ? `обычно ${watts(power.typical)}, до ${watts(power.max)}` : "неизвестно";
    return `
      <h3>Сменные модули</h3>
      <div class="muted" style="margin-bottom:6px">Выбор здесь — примерка: в карточку не пишется.</div>
      <div class="eq-form">${bays}${side}</div>
      ${built ? `<div class="eq-built">
        <div>На рейке: ${num(built.width)} мод.</div>
        <div>Потребление: ${total}</div>
        ${built.power_unknown.length ? `<div class="muted">Не вошли, нет данных: ${esc(built.power_unknown.join(", "))}</div>` : ""}
        ${built.problems.map((p) => `<div class="eq-problem">${esc(p)}</div>`).join("")}
      </div>` : ""}`;
  }

  const watts = (value) => (value === null || value === undefined ? "?" : `${num(Math.round(value * 100) / 100)} Вт`);

  function acceptBoxes(mount, accepts) {
    const known = ed.cards.filter((c) => c.module === mount);
    return known.map((c) => `<label class="eq-check"><input type="checkbox" name="accept" value="${esc(c.id)}"${(accepts || []).includes(c.id) ? " checked" : ""}> ${esc(c.series)}</label>`).join("");
  }

  /** Чем карточка служит другому устройству. */
  function moduleBlock(c) {
    if (!c.module) return "";
    const { bay, side } = c.module.mount;
    const waits = isAi(c.module) ? " ai" : "";
    if (side) {
      return `<h3>Модуль к другому устройству</h3>
        <div class="eq-bay-note${waits}">Стыкуется сбоку на рейке · ${side.class === "input" ? "модуль ввода" : "модуль вывода"}${side.single ? " · может быть только один" : ""}${side.extra ? " · сверх обычных" : ""}${side.positions?.length ? ` · место ${side.positions.join(", ")}` : ""}</div>`;
    }
    const pins = bay.pins || [];
    return `<h3>Модуль к другому устройству</h3>
      <div class="eq-bay-note${waits}">Ставится внутрь корпуса, места на рейке не занимает${pins.length ? "" : " и клемм не использует"}</div>
      ${pins.length ? `<form class="eq-form" data-form="pins">${pins.map((pin, index) => `
        <label>Вывод ${index + 1}</label><input name="name" value="${esc(pin.name)}">
        <label></label><div class="pair"><select name="role">${options(ROLES, pin.role)}</select>
          <select name="used"><option value="1">подключать</option><option value=""${pin.used === false ? " selected" : ""}>не подключать</option></select></div>`).join("")}
        <div class="wide eq-buttons"><button>Сохранить выводы</button></div></form>` : ""}`;
  }

  function powerBlock(c) {
    const power = c.power;
    return `<h3>Потребление от источника щита, Вт</h3>
      <form class="eq-form" data-form="power">
        <label>Обычное</label><input name="typical" inputmode="decimal" value="${num(power?.value.typical)}" placeholder="не указано">
        <label>Наибольшее</label><input name="max" inputmode="decimal" value="${num(power?.value.max)}" placeholder="не указано">
        <div class="wide eq-buttons"><button>Сохранить</button>${power && isAi(power) ? `<span class="muted">нашёл ИИ, не проверено</span>` : ""}</div>
      </form>`;
  }

  const needsPower = (c) => Boolean(c.power || c.module || c.bays.length || ["controller", "io_module", "meter", "relay"].includes(c.kind));

  function renderCard(side) {
    const opened = new Set([...side.querySelectorAll("details[open]")].map((d) => d.dataset.accepts));
    const c = card();
    const size = c.body?.value;
    const wait = ed.data.unconfirmed;
    const groups = new Map();
    for (const t of c.terminals) {
      const key = t.group || "без клеммника";
      groups.set(key, [...(groups.get(key) || []), t]);
    }
    const links = c.links;
    const facts = c.facts;
    side.innerHTML = `
      <h2>${esc(c.series)}</h2>
      <div class="muted">${esc(c.manufacturer)} · ${esc((KINDS_OF_DEVICE.find(([v]) => v === c.kind) || [])[1] || c.kind)} · ${isInner(c) ? "внутрь корпуса" : `${num(c.width)} мод.`}</div>
      ${wait
        ? `<div class="eq-banner"><span>Нашёл ИИ, ждёт проверки: ${wait}</span><button data-do="confirm-all">Подтвердить всё</button></div>`
        : c.terminals.some((t) => t.source === "ai") ? `<div class="eq-banner ok">Найденное ИИ проверено</div>` : ""}
      ${c.art && !ed.artUrl ? `<div class="eq-origin">Файла рисунка нет: library/art/${esc(c.art.file)}</div>` : ""}

      <h3>Корпус, мм</h3>
      <form class="eq-form" data-form="body">
        <label>Ширина</label><input name="width" inputmode="decimal" value="${num(size?.width)}" placeholder="не указана">
        <label>Высота</label><input name="height" inputmode="decimal" value="${num(size?.height)}" placeholder="не указана">
        <label>Глубина</label><input name="depth" inputmode="decimal" value="${num(size?.depth)}" placeholder="не указана">
        <div class="wide eq-buttons"><button>Сохранить размеры</button></div>
      </form>

      <h3>Клеммы (${c.terminals.length})</h3>
      ${[...groups].map(([name, list]) => `<div class="muted" style="margin:6px 0 3px">${esc(name)} <button class="eq-chip" data-group="${esc(list.map((t) => t.label).join("\n"))}">все ${list.length}</button></div><div class="eq-terms">${chips(list)}</div>`).join("") || `<span class="muted">${isInner(c) ? "Своих клемм нет: выводы модуля приходят на клеммы устройства, в которое он вставлен." : "Клемм ещё нет. Возьмите инструмент «Клемма» или «Ряд»."}</span>`}
      <div class="eq-legend"><span><i class="ai"></i>нашёл ИИ, не проверено</span><span><i></i>проверено или задано вами</span></div>

      ${modulesBlock(c)}
      ${moduleBlock(c)}
      ${needsPower(c) ? powerBlock(c) : ""}

      <h3>Связи внутри (${links.length})</h3>
      ${links.map(linkRow).join("") || `<span class="muted">нет</span>`}

      <h3>Рисунок</h3>
      ${c.art ? `
      <form class="eq-form" data-form="art">
        <label>Файл</label><input name="file" value="${esc(c.art.file)}">
        <label>Слева, сверху</label><div class="pair"><input name="x" value="${num(c.art.x)}"><input name="y" value="${num(c.art.y)}"></div>
        <label>Ширина, высота</label><div class="pair"><input name="width" value="${num(c.art.width)}"><input name="height" value="${num(c.art.height)}"></div>
        <div class="wide eq-buttons"><button>Сохранить рисунок</button></div>
      </form>` : `
      <form class="eq-form" data-form="art">
        <label>Файл</label><input name="file" placeholder="папка/файл.svg внутри library/art">
        <div class="wide eq-buttons"><button>Вписать в корпус</button></div>
      </form>`}

      <h3>Характеристики (${facts.length})</h3>
      ${facts.map((f) => `<div class="eq-fact${isAi(f.value) ? " ai" : ""}" title="${esc(f.origin?.source || "")}"><span>${esc(f.name)}${f.revision ? ` <span class="muted">(ревизии: ${esc(f.revision)})</span>` : ""}</span><span>${esc(f.value.value)}</span></div>`).join("") || `<span class="muted">нет</span>`}

      <h3>Источник карточки</h3>
      <div class="eq-origin">${esc(c.provenance.source)}</div>`;
    for (const block of side.querySelectorAll("details[data-accepts]")) block.open = opened.has(block.dataset.accepts);
  }

  function linkRow(link) {
    const kind = (LINKS.find(([v]) => v === link.kind) || [])[1] || link.kind;
    return `<div class="eq-linkrow"><span class="mono">${esc(link.a)} — ${esc(link.b)}</span><span class="muted">${kind}${isAi(link) ? " · ИИ" : ""}</span><button data-unlink="${esc(link.a)}\n${esc(link.b)}" title="Убрать связь">×</button></div>`;
  }

  function renderTerminal(side, t) {
    if (!t) return;
    const links = card().links.filter((l) => l.a === t.label || l.b === t.label);
    const state = isAi(t) ? `<div class="eq-banner"><span>Нашёл ИИ, не проверено</span><button data-do="confirm">Подтвердить</button></div>` : "";
    side.innerHTML = `
      <div class="eq-buttons" style="margin-top:0"><button data-do="back">← к устройству</button></div>
      <h2>Клемма ${esc(t.label)}${t.mark ? ` <span class="muted">на корпусе «${esc(t.mark)}»</span>` : ""}</h2>
      ${state}
      ${t.position ? "" : `<div class="eq-banner"><span>Нет места на рисунке</span><button data-do="place">Указать</button></div>`}
      <form class="eq-form" data-form="terminal">
        <label>Метка</label><input name="label" value="${esc(t.label)}" autocomplete="off">
        <label>На корпусе</label><input name="mark" value="${esc(t.mark || "")}" placeholder="как метка" autocomplete="off">
        <label>Назначение</label><select name="role">${options(ROLES, t.role)}</select>
        <label>Провод подходит</label><select name="side">${options(SIDES, t.side)}</select>
        <label>X, Y, мм</label><div class="pair"><input name="x" inputmode="decimal" value="${num(t.position?.x)}"><input name="y" inputmode="decimal" value="${num(t.position?.y)}"></div>
        <label>Глубина Z, мм</label><input name="z" inputmode="decimal" value="${num(t.position?.z)}" placeholder="не указана">
        <label>Клеммник</label><input name="group" value="${esc(t.group || "")}" list="eq-groups">
        <label>Провод, мм²</label><div class="pair"><input name="wmin" inputmode="decimal" value="${num(t.wire?.min)}" placeholder="от"><input name="wmax" inputmode="decimal" value="${num(t.wire?.max)}" placeholder="до"></div>
        <label>Момент, Н·м</label><input name="torque" inputmode="decimal" value="${num(t.torque)}">
        <div class="wide eq-buttons"><button class="primary">Сохранить</button><button type="button" class="danger" data-do="remove">Удалить</button></div>
      </form>
      ${groupList()}
      ${origin(t)}
      <h3>Связана внутри (${links.length})</h3>
      ${links.map(linkRow).join("") || `<span class="muted">нет</span>`}`;
  }

  const groupList = () => `<datalist id="eq-groups">${[...new Set(card().terminals.map((t) => t.group).filter(Boolean))].map((g) => `<option value="${esc(g)}">`).join("")}</datalist>`;

  function renderMany(side, labels) {
    const list = labels.map(terminal).filter(Boolean);
    const wait = list.filter(isAi).length;
    side.innerHTML = `
      <div class="eq-buttons" style="margin-top:0"><button data-do="back">← к устройству</button></div>
      <h2>Выбрано клемм: ${list.length}</h2>
      ${wait ? `<div class="eq-banner"><span>Не проверено: ${wait}</span><button data-do="confirm">Подтвердить</button></div>` : ""}
      <div class="eq-terms">${chips(list)}</div>
      <h3>Расставить</h3>
      <div class="eq-buttons">
        <button data-do="align-y">В один ряд</button>
        <button data-do="align-x">В один столбец</button>
        <button data-do="spread-x">Равный шаг по горизонтали</button>
        <button data-do="spread-y">Равный шаг по вертикали</button>
      </div>
      <h3>Задать всем</h3>
      <form class="eq-form" data-form="many">
        <label>Назначение</label><select name="role"><option value="">не менять</option>${options(ROLES)}</select>
        <label>Провод подходит</label><select name="side"><option value="">не менять</option>${options(SIDES)}</select>
        <label>Клеммник</label><input name="group" placeholder="не менять" list="eq-groups">
        <label>Провод, мм²</label><div class="pair"><input name="wmin" inputmode="decimal" placeholder="от"><input name="wmax" inputmode="decimal" placeholder="до"></div>
        <label>Момент, Н·м</label><input name="torque" inputmode="decimal" placeholder="не менять">
        <div class="wide eq-buttons"><button class="primary">Задать</button><button type="button" class="danger" data-do="remove">Удалить клеммы</button></div>
      </form>
      ${groupList()}`;
  }

  function renderRow(side) {
    const form = side.querySelector('[data-form="row"]');
    if (form) return; // не перерисовывать форму, пока в неё пишут
    side.innerHTML = `
      <h2>Ряд клемм</h2>
      <form class="eq-form" data-form="row">
        <label>Метки</label><input name="labels" value="1-4" autocomplete="off">
        <div class="wide muted">Через запятую или диапазоном: K1-K3, C1, N, C2, K4-K6</div>
        <label>Шаг, мм</label><input name="pitch" inputmode="decimal" value="5.08">
        <label>Назначение</label><select name="role">${options(ROLES, "output")}</select>
        <label>Провод подходит</label><select name="side">${options(SIDES, ed.row.y < body().height / 2 ? "top" : "bottom")}</select>
        <label>Клеммник</label><input name="group" list="eq-groups">
        <div class="wide eq-buttons"><button class="primary">Поставить</button><button type="button" data-do="cancel-row">Отмена</button></div>
      </form>
      ${groupList()}`;
    side.querySelector("[name=labels]").select();
  }

  function renderNew(side) {
    if (side.querySelector('[data-form="new"]')) return;
    side.innerHTML = `
      <h2>Новая карточка</h2>
      <form class="eq-form" data-form="new">
        <label>Производитель</label><input name="manufacturer" required>
        <label>Серия</label><input name="series" required>
        <label>Идентификатор</label><input name="id" required pattern="[a-z0-9\\-]+" placeholder="abb-s202" title="строчные латинские буквы, цифры, дефис">
        <label>Тип</label><select name="kind">${options(KINDS_OF_DEVICE, "mcb")}</select>
        <label>Ширина, мод.</label><input name="width" inputmode="decimal" value="1" required>
        <div class="wide eq-buttons"><button class="primary">Создать</button><button type="button" data-do="cancel-new">Отмена</button></div>
      </form>
      <div class="edit-error" id="eq-new-error"></div>`;
    side.querySelector("[name=manufacturer]").focus();
  }

  function renderList() {
    const words = ed.filter.trim().toLowerCase();
    const items = ed.cards.filter((c) => !words || `${c.id} ${c.manufacturer} ${c.series}`.toLowerCase().includes(words));
    const groups = [
      ["Устройства", items.filter((c) => !c.module)],
      ["Модули сбоку на рейку", items.filter((c) => c.module === "side")],
      ["Модули внутрь корпуса", items.filter((c) => c.module === "bay")],
    ].filter(([, list]) => list.length);
    $("eq-items").innerHTML = groups.map(([title, list]) =>
      `${groups.length > 1 || list[0].module ? `<div class="eq-group">${title} (${list.length})</div>` : ""}${list.map(listItem).join("")}`).join("")
      || `<div class="empty" style="padding:12px">Ничего не найдено.</div>`;
    listIcons.refresh();
  }

  const listIcons = icons.watch($("eq-items"), (id) => ask({ open: id }));

  function listItem(c) {
    return c.error
      ? `<div class="eq-item"><b>${esc(c.id)}</b><span style="color:var(--critical)">${esc(c.error)}</span></div>`
      : `<button class="eq-item${c.id === ed.id ? " active" : ""}" data-card="${esc(c.id)}">
          <i class="eq-icon"${c.art ? ` data-icon="${esc(c.id)}"` : ""}></i>
          <span class="eq-text"><b>${esc(c.series)}${c.poles ? ` ${esc(c.poles)}` : ""}</b>
          <span>${esc(c.manufacturer)} · ${c.terminals ? `клемм: ${c.terminals}` : "клемм нет"}${c.unconfirmed ? ` · <span class="wait">проверить: ${c.unconfirmed}</span>` : ""}</span></span>
        </button>`;
  }

  // --- формы -----------------------------------------------------------------------

  /** Число из поля: запятая и точка равноправны; пусто — null. */
  function number(value) {
    const text = String(value ?? "").trim().replace(",", ".");
    if (!text) return null;
    const parsed = Number(text);
    if (!Number.isFinite(parsed)) throw new Error(`«${value}» — не число`);
    return parsed;
  }

  function wireOf(f) {
    const min = number(f.get("wmin"));
    const max = number(f.get("wmax"));
    if (max === null && min !== null) throw new Error("укажите наибольшее сечение");
    if (max === null) return null;
    return min === null ? { max } : { min, max };
  }

  /** «K1-K3, C1» → K1, K2, K3, C1. */
  function expand(text) {
    const labels = [];
    for (const part of String(text).split(",").map((s) => s.trim()).filter(Boolean)) {
      const range = part.match(/^(\D*)(\d+)\s*(?:-|–|\.\.)\s*(\D*)(\d+)$/);
      if (range && (range[3] === "" || range[3] === range[1]) && Number(range[2]) <= Number(range[4]) && range[4] - range[2] < 100) {
        for (let n = Number(range[2]); n <= Number(range[4]); n++) labels.push(range[1] + n);
      } else {
        labels.push(part);
      }
    }
    return labels;
  }

  const rowField = (name) => view.querySelector(`[data-form="row"] [name=${name}]`)?.value ?? "";
  const rowLabels = () => expand(rowField("labels") || "1");
  function rowPitch() {
    try { return number(rowField("pitch")) ?? 0; } catch { return 0; }
  }

  async function submit(kind, f, form) {
    if (kind === "new") {
      const id = f.get("id").trim();
      await send({
        create: {
          id, manufacturer: f.get("manufacturer").trim(), series: f.get("series").trim(),
          kind: f.get("kind"), width: number(f.get("width")),
        },
      });
      if (ed.error) {
        $("eq-new-error").textContent = ed.error;
        return;
      }
      return open(id);
    }
    if (kind === "body") {
      const depth = number(f.get("depth"));
      const size = { width: number(f.get("width")), height: number(f.get("height")) };
      if (size.width === null || size.height === null) throw new Error("укажите ширину и высоту");
      if (depth !== null) size.depth = depth;
      return edit({ op: "set_body", body: size });
    }
    if (kind === "power") {
      const power = {};
      for (const name of ["typical", "max"]) {
        const value = number(f.get(name));
        if (value !== null) power[name] = value;
      }
      return edit({ op: "set_power", power: Object.keys(power).length ? power : null });
    }
    if (kind === "accepts") {
      const bay = { ...card().bays.find((b) => b.id === form.dataset.id), accepts: f.getAll("accept") };
      return edit({ op: "set_bay", bay });
    }
    if (kind === "pins") {
      const names = f.getAll("name");
      const roles = f.getAll("role");
      const used = f.getAll("used");
      const pins = names.map((name, index) => ({ name: name.trim(), role: roles[index], used: used[index] === "1" }));
      const module = { ...card().module, mount: { bay: { ...card().module.mount.bay, pins } } };
      return edit({ op: "set_module", module });
    }
    if (kind === "art") {
      const size = body();
      const value = (name, fallback) => (f.has(name) ? number(f.get(name)) : null) ?? fallback;
      const file = f.get("file").trim();
      icons.forget(ed.id); // иконка в списке — из прежнего рисунка
      return edit({
        op: "set_art",
        art: file ? {
          file, x: value("x", 0), y: value("y", 0),
          width: value("width", size.width), height: value("height", size.height),
        } : null,
      });
    }
    if (kind === "terminal") {
      const old = terminal([...ed.selected][0]);
      const x = number(f.get("x"));
      const y = number(f.get("y"));
      const z = number(f.get("z"));
      if ((x === null) !== (y === null)) throw new Error("укажите и X, и Y");
      const label = f.get("label").trim();
      const changed = { ...old, label, role: f.get("role"), side: f.get("side") };
      delete changed.position;
      delete changed.group;
      delete changed.mark;
      delete changed.wire;
      delete changed.torque;
      if (x !== null) changed.position = z === null ? { x, y } : { x, y, z };
      if (f.get("group").trim()) changed.group = f.get("group").trim();
      const mark = f.get("mark").trim();
      if (mark && mark !== label) changed.mark = mark;
      const wire = wireOf(f);
      if (wire) changed.wire = wire;
      const torque = number(f.get("torque"));
      if (torque !== null) changed.torque = torque;
      return edit({ op: "update_terminal", label: old.label, terminal: changed }, { keepSelection: [label] });
    }
    if (kind === "many") {
      const command = { op: "set_terminal_fields", labels: [...ed.selected] };
      for (const name of ["role", "side", "group"]) if (f.get(name).trim()) command[name] = f.get(name).trim();
      const wire = wireOf(f);
      if (wire) command.wire = wire;
      const torque = number(f.get("torque"));
      if (torque !== null) command.torque = torque;
      if (Object.keys(command).length === 2) throw new Error("ничего не задано");
      return edit(command);
    }
    if (kind === "row") {
      const labels = expand(f.get("labels"));
      const pitch = number(f.get("pitch"));
      if (!labels.length || pitch === null) throw new Error("укажите метки и шаг");
      const command = {
        op: "add_terminal_row", labels, pitch, x: ed.row.x, y: ed.row.y,
        role: f.get("role"), side: f.get("side"),
      };
      if (f.get("group").trim()) command.group = f.get("group").trim();
      const previous = ed.row;
      ed.row = null;
      $("eq-side").innerHTML = "";
      await edit(command, { keepSelection: labels });
      if (ed.error) ed.row = previous;
      else setTool("select", true);
      render();
    }
  }

  $("eq-side").addEventListener("submit", async (event) => {
    const form = event.target.closest("form[data-form]");
    if (!form) return;
    event.preventDefault();
    document.activeElement?.blur();
    try {
      await submit(form.dataset.form, new FormData(form), form);
    } catch (error) {
      ed.error = error.message;
      renderMessage();
    }
  });

  $("eq-side").addEventListener("input", (event) => {
    if (event.target.closest('[data-form="row"]')) renderCanvas();
  });

  $("eq-side").addEventListener("change", (event) => {
    const { bay } = event.target.dataset;
    if (bay) {
      if (event.target.value) config().bays[bay] = event.target.value;
      else delete config().bays[bay];
      event.target.blur();
      return reconfigure();
    }
    if (event.target.matches("[data-side-add]") && event.target.value) {
      config().side.push(event.target.value);
      event.target.blur();
      return reconfigure();
    }
  });

  $("eq-side").addEventListener("click", (event) => {
    const removed = event.target.closest("[data-side-remove]");
    if (removed) {
      config().side.splice(Number(removed.dataset.sideRemove), 1);
      return reconfigure();
    }
    const pick = event.target.closest("[data-pick]");
    if (pick) return select(pick.dataset.pick, event.shiftKey || event.ctrlKey);
    const group = event.target.closest("[data-group]");
    if (group) {
      ed.selected = new Set(group.dataset.group.split("\n"));
      return render();
    }
    const unlink = event.target.closest("[data-unlink]");
    if (unlink) {
      const [a, b] = unlink.dataset.unlink.split("\n");
      return edit({ op: "unlink", a, b });
    }
    const labels = [...ed.selected];
    switch (event.target.closest("[data-do]")?.dataset.do) {
      case "place": return setTool("terminal", true);
      case "back": ed.selected.clear(); return render();
      case "confirm-all": return edit({ op: "confirm_all" });
      case "confirm": return edit({ op: "confirm_terminals", labels });
      case "remove": return edit({ op: "remove_terminals", labels });
      case "align-y": return edit({ op: "align_terminals", labels, axis: "y" });
      case "align-x": return edit({ op: "align_terminals", labels, axis: "x" });
      case "spread-x": return edit({ op: "distribute_terminals", labels, axis: "x" });
      case "spread-y": return edit({ op: "distribute_terminals", labels, axis: "y" });
      case "cancel-row": ed.row = null; $("eq-side").innerHTML = ""; return render();
      case "cancel-new": ed.creating = false; ed.error = ""; return render();
    }
  });

  // --- выбор и инструменты ------------------------------------------------------------

  function select(label, add) {
    if (!add) ed.selected = new Set([label]);
    else if (ed.selected.has(label)) ed.selected.delete(label);
    else ed.selected.add(label);
    render();
  }

  function setTool(tool, keepSelection = false) {
    ed.tool = tool;
    ed.linkStart = null;
    ed.error = "";
    if (ed.row) {
      ed.row = null;
      $("eq-side").innerHTML = "";
    }
    if (!keepSelection) ed.selected.clear();
    render();
  }

  /** Следующая свободная метка: после K6 — K7, без образца — 1, 2, 3… */
  function nextLabel() {
    const last = [...ed.selected].pop() || card().terminals.at(-1)?.label || "0";
    const parts = last.match(/^(.*?)(\d+)$/);
    const prefix = parts ? parts[1] : last;
    let n = parts ? Number(parts[2]) + 1 : 2;
    while (terminal(prefix + n)) n++;
    return prefix + n;
  }

  async function addTerminal(point) {
    // Выбрана клемма без места — щелчок ставит её, а не создаёт новую.
    const lost = ed.selected.size === 1 ? terminal([...ed.selected][0]) : null;
    if (lost && !lost.position) {
      const move = { label: lost.label, x: snapStep(point.x), y: snapStep(point.y) };
      await edit({ op: "move_terminals", moves: [move] });
      const next = card().terminals.find((t) => !t.position);
      if (next && !ed.error) select(next.label, false);
      return;
    }
    const label = nextLabel();
    const sample = terminal([...ed.selected].pop());
    const added = {
      label,
      role: sample?.role || "other",
      side: point.y < body().height / 2 ? "top" : "bottom",
      position: { x: snapStep(point.x), y: snapStep(point.y) },
    };
    if (sample?.group) added.group = sample.group;
    await edit({ op: "add_terminal", terminal: added }, { keepSelection: [label] });
  }

  async function linkTo(label) {
    if (!ed.linkStart) {
      ed.linkStart = label;
      return render();
    }
    if (ed.linkStart === label) {
      ed.linkStart = null;
      return render();
    }
    await edit({ op: "link", a: ed.linkStart, b: [label], kind: ed.linkKind });
  }

  // --- мышь ------------------------------------------------------------------------------

  /** Точка экрана в миллиметрах устройства. */
  function toMm(event) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left - ed.cam.x) / ed.cam.k,
      y: (event.clientY - rect.top - ed.cam.y) / ed.cam.k,
    };
  }

  const snapStep = (value) => round(Math.round(value / ed.step) * ed.step);

  function box(drag) {
    return {
      x: Math.min(drag.from.x, drag.to.x),
      y: Math.min(drag.from.y, drag.to.y),
      w: Math.abs(drag.from.x - drag.to.x),
      h: Math.abs(drag.from.y - drag.to.y),
    };
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (!card()) return;
    canvas.focus({ preventScroll: true });
    const point = toMm(event);
    const label = event.target.closest(".eq-terminal")?.dataset.label;
    canvas.setPointerCapture(event.pointerId);

    if (event.button === 1 || event.button === 2 || ed.space) {
      ed.drag = { kind: "pan", sx: event.clientX, sy: event.clientY, x: ed.cam.x, y: ed.cam.y };
      event.preventDefault();
      return renderTools();
    }
    if (event.button !== 0) return;
    if (ed.tool === "link") return label && linkTo(label);
    if (ed.tool === "terminal") return addTerminal(point);
    if (ed.tool === "row") {
      ed.row = { x: snapStep(point.x), y: snapStep(point.y) };
      return render();
    }
    const add = event.shiftKey || event.ctrlKey;
    if (label) {
      if (add) return select(label, true);
      if (!ed.selected.has(label)) select(label, false);
      ed.drag = { kind: "move", label, from: point, dx: 0, dy: 0, moved: false, guides: [] };
    } else {
      ed.drag = { kind: "marquee", from: point, to: point, keep: add ? new Set(ed.selected) : new Set() };
    }
  });

  canvas.addEventListener("pointermove", (event) => {
    if (!card()) return;
    const point = toMm(event);
    $("eq-coords").textContent = `x ${point.x.toFixed(1)}  y ${point.y.toFixed(1)} мм`;
    const drag = ed.drag;
    if (!drag) return;
    if (drag.kind === "pan") {
      ed.cam.x = drag.x + event.clientX - drag.sx;
      ed.cam.y = drag.y + event.clientY - drag.sy;
      ed.fitted = false;
    } else if (drag.kind === "marquee") {
      drag.to = point;
      const m = box(drag);
      ed.selected = new Set(drag.keep);
      for (const t of card().terminals) {
        const p = t.position;
        if (p && p.x >= m.x && p.x <= m.x + m.w && p.y >= m.y && p.y <= m.y + m.h) ed.selected.add(t.label);
      }
    } else {
      dragTerminals(drag, point, event.altKey);
    }
    renderCanvas();
  });

  /** Перетаскивание: сначала линии соседних клемм, иначе — сетка. Alt — свободно. */
  function dragTerminals(drag, point, free) {
    const start = terminal(drag.label)?.position;
    if (!start) return;
    let dx = point.x - drag.from.x;
    let dy = point.y - drag.from.y;
    // Мелкое дрожание руки — не перемещение.
    if (!drag.moved && Math.hypot(dx, dy) * ed.cam.k < 4) return;
    drag.moved = true;
    drag.guides = [];
    if (!free) {
      const near = SNAP_PX / ed.cam.k;
      const others = card().terminals.filter((t) => t.position && !ed.selected.has(t.label)).map((t) => t.position);
      const stick = (axis, value) => {
        let best = null;
        for (const p of others) {
          if (best === null || Math.abs(p[axis] - value) < Math.abs(best - value)) best = p[axis];
        }
        if (best !== null && Math.abs(best - value) <= near) {
          drag.guides.push({ axis, at: best });
          return best;
        }
        return snapStep(value);
      };
      dx = stick("x", start.x + dx) - start.x;
      dy = stick("y", start.y + dy) - start.y;
    }
    drag.dx = dx;
    drag.dy = dy;
  }

  async function finishDrag() {
    const drag = ed.drag;
    if (!drag) return;
    if (drag.kind === "move" && drag.moved) {
      const moves = movesBy(drag.dx, drag.dy);
      drag.guides = [];
      // Клеммы стоят на новом месте, пока ядро не ответит.
      if (moves.length) await edit({ op: "move_terminals", moves });
    }
    if (ed.drag === drag) ed.drag = null;
    render();
  }

  function movesBy(dx, dy) {
    return [...ed.selected].map(terminal).filter((t) => t?.position)
      .map((t) => ({ label: t.label, x: round(t.position.x + dx), y: round(t.position.y + dy) }));
  }

  canvas.addEventListener("pointerup", finishDrag);
  canvas.addEventListener("pointercancel", () => { ed.drag = null; render(); });
  canvas.addEventListener("contextmenu", (event) => event.preventDefault());

  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    zoomAt(event.clientX - rect.left, event.clientY - rect.top, Math.exp(-event.deltaY * 0.0015));
  }, { passive: false });

  function zoomAt(px, py, factor) {
    const k = Math.min(120, Math.max(1, ed.cam.k * factor));
    ed.cam.x = px - (px - ed.cam.x) * (k / ed.cam.k);
    ed.cam.y = py - (py - ed.cam.y) * (k / ed.cam.k);
    ed.cam.k = k;
    ed.fitted = false;
    renderCanvas();
  }

  function fit() {
    if (!card() || !canvas.clientWidth) return;
    const size = body();
    const margin = 10; // мм вокруг корпуса
    const k = Math.min(canvas.clientWidth / (size.width + 2 * margin), canvas.clientHeight / (size.height + 2 * margin));
    ed.cam = {
      k,
      x: (canvas.clientWidth - size.width * k) / 2,
      y: (canvas.clientHeight - size.height * k) / 2,
    };
    ed.fitted = true;
    renderCanvas();
  }

  // --- клавиатура --------------------------------------------------------------------------

  document.addEventListener("keydown", (event) => {
    if (!ed.active || isTyping(event.target)) return;
    const ctrl = event.ctrlKey || event.metaKey;
    // Буквы и стрелки у списка или ползунка — его собственные; Ctrl+Z работает и там.
    if (!ctrl && event.target.matches?.("select, input")) return;
    // Буква по клавише, а не по раскладке: в русской раскладке работает так же.
    if (ctrl && event.code === "KeyZ") {
      event.preventDefault();
      return event.shiftKey ? redo() : undo();
    }
    if (ctrl && event.code === "KeyY") { event.preventDefault(); return redo(); }
    if (ctrl && event.code === "KeyA" && card()) {
      event.preventDefault();
      ed.selected = new Set(card().terminals.map((t) => t.label));
      return render();
    }
    if (ctrl || event.altKey) return;
    if (event.code === "Space") { ed.space = true; return event.preventDefault(); }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (arrows[event.key] && ed.selected.size) {
      event.preventDefault();
      const step = event.shiftKey ? 1 : 0.1;
      const [dx, dy] = arrows[event.key];
      // Через очередь: при удержании клавиши каждый шаг считается от нового места.
      ed.pending++;
      ed.busy = ed.busy.then(() => {
        const moves = movesBy(dx * step, dy * step);
        if (moves.length) return ask({ edit: { id: ed.id, command: { op: "move_terminals", moves } } }).then(take).then(render);
      }).catch((error) => { ed.error = error.message; renderMessage(); })
        .finally(() => { ed.pending--; });
      return;
    }
    switch (event.code) {
      case "KeyV": return setTool("select", true);
      case "KeyT": return setTool("terminal", true);
      case "KeyR": return setTool("row");
      case "KeyL": return setTool("link");
      case "KeyF": return fit();
      case "Delete":
      case "Backspace":
        if (ed.selected.size) edit({ op: "remove_terminals", labels: [...ed.selected] });
        return;
      case "Escape":
        if (ed.linkStart) { ed.linkStart = null; return render(); }
        if (ed.tool !== "select") return setTool("select", true);
        ed.selected.clear();
        return render();
    }
  });
  document.addEventListener("keyup", (event) => { if (event.code === "Space") ed.space = false; });

  const undo = () => ed.data?.undo && send({ undo: ed.id });
  const redo = () => ed.data?.redo && send({ redo: ed.id });

  // --- кнопки ---------------------------------------------------------------------------------

  $("eq-tools").addEventListener("click", (event) => {
    const tool = event.target.closest("[data-tool]")?.dataset.tool;
    if (tool) setTool(tool, tool === "select" || tool === "terminal");
  });
  $("eq-linkkind").addEventListener("change", (event) => { ed.linkKind = event.target.value; });
  $("eq-undo").addEventListener("click", undo);
  $("eq-redo").addEventListener("click", redo);
  $("eq-fit").addEventListener("click", fit);
  $("eq-step").addEventListener("change", (event) => { ed.step = Number(event.target.value); });
  $("eq-opacity").addEventListener("input", (event) => { ed.artOpacity = event.target.value / 100; renderCanvas(); });
  $("eq-tags").addEventListener("change", (event) => { ed.tags = event.target.checked; renderCanvas(); });
  $("eq-filter").addEventListener("input", (event) => { ed.filter = event.target.value; renderList(); });
  $("eq-new").addEventListener("click", () => { ed.creating = true; ed.error = ""; renderSide(); });
  $("eq-items").addEventListener("click", (event) => {
    const item = event.target.closest("[data-card]");
    if (item) open(item.dataset.card);
  });
  // Размер окна изменился — вписываем заново, если масштаб не меняли руками.
  new ResizeObserver(() => { if (ed.active && ed.fitted) fit(); }).observe(canvas);

  // --- переключение разделов --------------------------------------------------------------------

  async function setMode(mode) {
    ed.active = mode === "equipment";
    document.body.classList.toggle("mode-equipment", ed.active);
    document.body.classList.toggle("mode-board", mode === "board");
    $("panel-view").hidden = mode !== "panel";
    view.hidden = !ed.active;
    for (const button of document.querySelectorAll(".modes [data-mode]")) {
      button.classList.toggle("active", button.dataset.mode === mode);
    }
    history.replaceState(null, "", mode === "panel" ? "#" : `#${mode}`);
    // Редактор щита (board.js) узнаёт о переключении из этого события.
    document.dispatchEvent(new CustomEvent("polus-mode", { detail: mode }));
    if (mode === "panel") return applyZoom();
    if (!ed.active) return;
    await loadList();
    if (!ed.id) {
      // Первой открываем карточку, которую пора проверить.
      const first = ed.cards.find((c) => c.unconfirmed) || ed.cards.find((c) => !c.error);
      if (first) await open(first.id);
    }
    render();
  }

  document.querySelector(".modes").addEventListener("click", (event) => {
    const mode = event.target.closest("[data-mode]")?.dataset.mode;
    if (mode) setMode(mode);
  });

  // Редактор щита просит показать карточку устройства.
  document.addEventListener("polus-open-card", async (event) => {
    await setMode("equipment");
    await open(event.detail);
    render();
  });

  const modeFromAddress = () => ({ "#equipment": "equipment", "#board": "board" })[location.hash] || (web ? "board" : "panel");
  // board.js загружается после этого файла — переключаем, когда готовы оба.
  window.addEventListener("load", () => { if (modeFromAddress() !== "panel") setMode(modeFromAddress()); });
  window.addEventListener("hashchange", () => setMode(modeFromAddress()));
  setInterval(refresh, 1500);
})();
