// Просмотрщик щита. Работает в двух оболочках (на странице без сервера его нет):
//  - в окне Tauri — данные приходят вызовом команд ядра (invoke);
//  - в браузере через `panel watch` — те же данные по HTTP.
// Интерфейс ничего не вычисляет: всё готовит ядро (crates/panel-cli/src/view.rs).

"use strict";

// --- тема -----------------------------------------------------------------------
// Светлая или тёмная. Пока владелец не выбрал сам — как в системе; выбор помнит
// браузер (localStorage). Цвета обеих тем — в style.css.
{
  const KEY = "polus.theme";
  const system = window.matchMedia("(prefers-color-scheme: dark)");
  const read = () => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null; // память браузера закрыта — живём без неё
    }
  };
  const current = () => read() || (system.matches ? "dark" : "light");
  const apply = () => { document.documentElement.dataset.theme = current(); };
  apply();
  system.addEventListener("change", apply);
  document.getElementById("theme")?.addEventListener("click", () => {
    const next = current() === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(KEY, next);
    } catch {
      document.documentElement.dataset.theme = next;
      return;
    }
    apply();
  });
}

const tauri = window.__TAURI__ || null;
// Страница без сервера: ядро в самом браузере (web.js).
const web = window.polusWeb || null;

const backend = {
  async version() {
    if (tauri) return String(await tauri.core.invoke("get_version"));
    return (await fetch("/version")).text();
  },
  async view() {
    if (tauri) return JSON.parse(await tauri.core.invoke("get_view"));
    return (await fetch("/api/view")).json();
  },
  /** Просит ядро изменить проект. При отказе бросает ошибку с текстом причины. */
  async edit(request) {
    const body = JSON.stringify(request);
    if (tauri) {
      try {
        await tauri.core.invoke("edit", { request: body });
      } catch (error) {
        throw new Error(String(error));
      }
      return;
    }
    const response = await fetch("/api/edit", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Polus-Edit": "1" },
      body,
    });
    if (!response.ok) {
      const answer = await response.json().catch(() => ({}));
      throw new Error(answer.error || "правка не принята");
    }
  },
};

const state = {
  version: null,
  view: null,
  selected: null, // id выбранного аппарата
  bus: null, // id выбранной шины
  finding: null, // номер выбранной находки
  zoom: null, // пикселей на миллиметр; null — по ширине окна
  editError: "", // причина отказа в последней правке
  tab: "device",
};

const $ = (id) => document.getElementById(id);
const stage = $("stage");

/** Экранирует текст перед вставкой в HTML. */
function esc(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

// --- библиотека: типы устройств и поиск ----------------------------------------------

/**
 * Типы устройств в порядке групп в списках: код, название, заголовок группы и
 * слова, по которым тип находится поиском (кроме названия).
 */
const DEVICE_KINDS = [
  ["mcb", "автомат", "Автоматы", "автоматический выключатель mcb breaker"],
  ["rccb", "ВДТ", "ВДТ", "узо rccb rcd"],
  ["rcbo", "АВДТ", "АВДТ", "дифавтомат дифференциальный автомат rcbo"],
  ["afdd", "УЗДП", "УЗДП", "дуговой пробой afdd"],
  ["switch_disconnector", "выключатель нагрузки", "Выключатели нагрузки", "рубильник разъединитель isolator"],
  ["contactor", "контактор", "Контакторы", "пускатель contactor"],
  ["relay", "реле", "Реле", "relay"],
  ["voltage_relay", "реле напряжения", "Реле напряжения", "реле контроля напряжения relay"],
  ["terminal_block", "клеммник", "Клеммы", "клемма клеммная колодка terminal block"],
  ["distribution_block", "распределительный блок", "Распределительные блоки", "кросс-модуль distribution block"],
  ["power_supply", "блок питания", "Блоки питания", "бп power supply psu"],
  ["controller", "контроллер", "Контроллеры", "controller"],
  ["io_module", "модуль ввода-вывода", "Модули ввода-вывода", "i/o io module"],
  ["extension_module", "модуль расширения", "Модули расширения", "extension module"],
  ["meter", "счётчик", "Счётчики", "meter"],
  ["other", "прочее", "Прочее", ""],
];

const kindName = (kind) => (DEVICE_KINDS.find(([code]) => code === kind) || [])[1] || kind;

/** Текст для сравнения при поиске: без регистра, «ё» как «е». */
const searchable = (text) => String(text ?? "").toLowerCase().replaceAll("ё", "е");

/**
 * Подходит ли карточка (из списка ядра) под запрос: каждое слово запроса есть
 * в названии, производителе, типе, тегах или артикулах. Пустой запрос — подходит.
 */
function cardMatches(card, query) {
  const words = searchable(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const kind = DEVICE_KINDS.find(([code]) => code === card.kind) || [];
  const text = searchable([card.id, card.manufacturer, card.series, kind[1], kind[3],
    ...(card.tags || []), ...(card.articles || [])].join(" "));
  return words.every((word) => text.includes(word));
}

/**
 * Карточки по группам: сначала по типу в порядке DEVICE_KINDS, затем модули сбоку
 * на рейку и модули внутрь корпуса. Внутри группы — по производителю и серии.
 * Возвращает [{ key, title, list }] без пустых групп.
 */
function kindGroups(cards) {
  const order = (a, b) => a.manufacturer.localeCompare(b.manufacturer, "ru")
    || a.series.localeCompare(b.series, "ru", { numeric: true });
  const groups = DEVICE_KINDS.map(([code, , title]) => ({ key: code, title, list: [] }));
  const side = { key: "module-side", title: "Модули сбоку на рейку", list: [] };
  const bay = { key: "module-bay", title: "Модули внутрь корпуса", list: [] };
  const other = groups.find((g) => g.key === "other");
  for (const card of cards) {
    if (card.module === "side") side.list.push(card);
    else if (card.module === "bay") bay.list.push(card);
    else (groups.find((g) => g.key === card.kind) || other).list.push(card);
  }
  return [...groups, side, bay].filter((g) => g.list.length).map((g) => ({ ...g, list: g.list.sort(order) }));
}

/** Заголовок группы в списке; щелчок сворачивает и разворачивает её. */
const groupHeader = (group, folded) =>
  `<button class="eq-group${folded ? " folded" : ""}" data-fold="${group.key}" aria-expanded="${!folded}">${group.title} <span>${group.list.length}</span></button>`;

/**
 * Иконки устройств в списках слева («Монтаж», «Оборудование»): уменьшенный рисунок
 * из карточки. Рисунок запрашивается, только когда строка показалась на экране, и
 * хранится до конца работы. Если на строку навести курсор, рядом со списком
 * появляется тот же рисунок крупно.
 */
const icons = (() => {
  const urls = new Map(); // серия → обещание адреса рисунка; `null` — рисунка нет
  const peek = document.createElement("div");
  peek.id = "icon-peek";
  peek.hidden = true;
  document.body.append(peek);

  /** `open(id)` — просьба ядру открыть карточку; в ответе — текст рисунка. */
  function url(id, open) {
    if (!urls.has(id)) {
      urls.set(id, open(id).then((text) => {
        const art = JSON.parse(text).art;
        // Рисунок вставляется картинкой: чужие стили и скрипты из SVG не действуют.
        return art ? URL.createObjectURL(new Blob([art], { type: "image/svg+xml" })) : null;
      }).catch(() => null));
    }
    return urls.get(id);
  }

  /** Рисунок серии изменился: в следующий раз запросим его заново. */
  function forget(id) {
    const old = urls.get(id);
    urls.delete(id);
    old?.then((address) => address && URL.revokeObjectURL(address));
  }

  /**
   * Следит за списком `list`: в каждую строку с местом под иконку (`data-icon` —
   * серия) ставит рисунок. После каждой перерисовки списка зовите `refresh()`.
   */
  function watch(list, open) {
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const place = entry.target;
        observer.unobserve(place);
        url(place.dataset.icon, open).then((address) => {
          if (address && place.isConnected) place.innerHTML = `<img src="${address}" alt="">`;
        });
      }
    }, { root: list, rootMargin: "300px" });

    const hide = () => { peek.hidden = true; };
    list.addEventListener("mouseover", (event) => {
      const image = event.target.closest?.(".eq-item")?.querySelector(".eq-icon img");
      if (!image) return hide();
      const row = image.closest(".eq-item").getBoundingClientRect();
      peek.innerHTML = `<img src="${image.src}" alt="">`;
      peek.hidden = false;
      // Справа от списка, напротив строки, но не за краем окна.
      const size = peek.getBoundingClientRect();
      const top = Math.max(8, Math.min(window.innerHeight - size.height - 8, row.top + row.height / 2 - size.height / 2));
      peek.style.left = `${list.getBoundingClientRect().right + 8}px`;
      peek.style.top = `${top}px`;
    });
    list.addEventListener("mouseleave", hide);
    list.addEventListener("scroll", hide);

    return {
      refresh() {
        hide();
        observer.disconnect();
        for (const place of list.querySelectorAll("[data-icon]")) observer.observe(place);
      },
    };
  }

  return { watch, forget };
})();

/** Поле, в котором набирают текст: клавиши-команды в нём не действуют. */
function isTyping(element) {
  return element.matches?.("textarea, input:not([type=checkbox]):not([type=radio]):not([type=range])") || false;
}

function device(id) {
  return state.view.devices.find((d) => d.id === id) || null;
}

function bus(id) {
  return state.view.buses.find((b) => b.id === id) || null;
}

function circuit(id) {
  return state.view.circuits.find((c) => c.id === id) || null;
}

/** Кнопка-идентификатор аппарата; по клику аппарат выбирается. */
function idChip(id, extra = "") {
  return `<span class="id ${extra}" data-device="${esc(id)}">${esc(id)}</span>`;
}

/** Кнопка-идентификатор шины. */
function busChip(id) {
  return `<span class="id" data-bus="${esc(id)}">${esc(id)}</span>`;
}

// --- загрузка ---------------------------------------------------------------

async function poll() {
  try {
    const version = await backend.version();
    if (version !== state.version) {
      const data = await backend.view();
      state.version = String(data.version);
      show(data);
    }
  } catch (error) {
    // Сервер остановлен — ждём, ничего не ломаем.
  }
}

function show(data) {
  $("file-name").textContent = data.file || "";
  $("undo").hidden = !data.undo;
  if (!data.file) {
    state.view = null;
    stage.innerHTML = `<div class="message">Файл проекта не выбран. Нажмите «Открыть…» и выберите TOML-файл щита.</div>`;
    clearPanels();
    return;
  }
  if (data.error) {
    state.view = null;
    stage.innerHTML = `<div class="message error">${esc(data.error)}</div>`;
    $("project-name").textContent = "Ошибка в файле";
    $("summary").innerHTML = "";
    clearPanels();
    return;
  }

  state.view = data.view;
  // После пересчёта выбранный аппарат мог исчезнуть.
  if (state.selected && !device(state.selected)) state.selected = null;
  if (state.bus && !bus(state.bus)) state.bus = null;
  state.finding = null;

  $("project-name").textContent = data.view.project;
  renderSummary();
  renderStage();
  renderFindings();
  renderCircuits();
  renderRules();
  $("panel-report").innerHTML = `<pre>${esc(data.view.report)}</pre>`;
  applySelection();
}

function clearPanels() {
  for (const name of ["device", "findings", "circuits", "rules", "report"]) {
    $("panel-" + name).innerHTML = "";
  }
  $("count-findings").textContent = "";
}

// --- шапка -------------------------------------------------------------------

function renderSummary() {
  const view = state.view;
  const count = (severity) => view.findings.filter((f) => f.severity === severity).length;
  const critical = count("critical");
  const warning = count("warning");
  const chips = [`<span class="chip">${esc(view.profile)}</span>`];
  chips.push(`<span class="chip">аппаратов: ${view.devices.length}</span>`);
  chips.push(`<span class="chip">групп: ${view.circuits.length}</span>`);
  if (critical) chips.push(`<button class="chip critical" data-open="findings">критично: ${critical}</button>`);
  if (warning) chips.push(`<button class="chip warning" data-open="findings">предупреждений: ${warning}</button>`);
  if (!critical && !warning) chips.push(`<span class="chip ok">находок нет</span>`);
  $("summary").innerHTML = chips.join("");
  $("count-findings").textContent = view.findings.length ? `(${view.findings.length})` : "";
}

// --- фасад -------------------------------------------------------------------

function renderStage() {
  stage.innerHTML = state.view.panels
    .map((panel) => `<div class="facade" data-panel="${esc(panel.id)}">${panel.svg}</div>`)
    .join("");
  applyZoom();
}

/** Размер рисунка: SVG задан в миллиметрах, здесь — пикселей на миллиметр. */
function applyZoom() {
  for (const svg of stage.querySelectorAll("svg")) {
    const box = svg.viewBox.baseVal;
    const fit = (stage.clientWidth - 36) / box.width;
    const zoom = state.zoom ?? Math.max(fit, 0.8);
    svg.setAttribute("width", Math.round(box.width * zoom));
    svg.setAttribute("height", Math.round(box.height * zoom));
  }
}

function currentZoom() {
  const svg = stage.querySelector("svg");
  if (!svg) return 1;
  return svg.width.baseVal.value / svg.viewBox.baseVal.width;
}

function deviceNode(id) {
  return stage.querySelector(`g.device[data-id="${CSS.escape(id)}"]`);
}

function busNode(id) {
  return stage.querySelector(`g.bus[data-id="${CSS.escape(id)}"]`);
}

/** Переносит выбор (аппарат или находку) на рисунок и в карточку. */
function applySelection() {
  if (!state.view) return;
  for (const node of stage.querySelectorAll("g.device")) {
    node.classList.remove("selected", "upstream", "downstream", "flagged");
  }
  for (const node of stage.querySelectorAll("g.bus")) node.classList.remove("selected", "linked");
  for (const wire of stage.querySelectorAll(".wire.shown")) wire.classList.remove("shown");

  const selected = state.selected ? device(state.selected) : null;
  const selectedBus = state.bus ? bus(state.bus) : null;
  const finding = state.finding !== null ? state.view.findings[state.finding] : null;

  if (selected) {
    deviceNode(selected.id)?.classList.add("selected");
    for (const id of selected.upstream) deviceNode(id)?.classList.add("upstream");
    for (const id of selected.downstream) deviceNode(id)?.classList.add("downstream");
    const id = CSS.escape(selected.id);
    for (const wire of stage.querySelectorAll(`.wire[data-from="${id}"], .wire[data-to="${id}"]`)) {
      wire.classList.add("shown");
    }
    // Шины группы, которую питает аппарат.
    const c = selected.circuit ? circuit(selected.circuit) : null;
    if (c && c.neutral && c.n_bus) busNode(c.n_bus)?.classList.add("linked");
    if (c && c.pe_bus) busNode(c.pe_bus)?.classList.add("linked");
  }
  if (selectedBus) {
    busNode(selectedBus.id)?.classList.add("selected");
    if (selectedBus.fed_from) deviceNode(selectedBus.fed_from)?.classList.add("upstream");
    for (const id of selectedBus.devices) deviceNode(id)?.classList.add("downstream");
    for (const wire of stage.querySelectorAll(`.wire[data-bus="${CSS.escape(selectedBus.id)}"]`)) {
      wire.classList.add("shown");
    }
  }
  if (finding) {
    for (const id of finding.devices) deviceNode(id)?.classList.add("flagged");
  }
  for (const svg of stage.querySelectorAll("svg")) {
    svg.classList.toggle("has-selection", Boolean(selected || selectedBus || finding));
  }

  renderDevice();
  for (const card of document.querySelectorAll(".finding[data-finding]")) {
    card.classList.toggle("active", Number(card.dataset.finding) === state.finding);
  }
  for (const row of document.querySelectorAll("tr[data-feeder]")) {
    row.classList.toggle("active", Boolean(selected) && row.dataset.feeder === selected.id);
  }
}

function selectDevice(id, { scroll = true, openTab = true } = {}) {
  if (id !== state.selected) state.editError = "";
  state.selected = id;
  state.bus = null;
  state.finding = null;
  applySelection();
  if (openTab) openTabNamed("device");
  if (scroll && id) deviceNode(id)?.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
}

function selectBus(id, { scroll = true } = {}) {
  state.bus = id;
  state.selected = null;
  state.finding = null;
  applySelection();
  openTabNamed("device");
  if (scroll && id) busNode(id)?.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
}

function selectFinding(index) {
  state.finding = state.finding === index ? null : index;
  state.selected = null;
  state.bus = null;
  applySelection();
  const finding = state.finding !== null ? state.view.findings[state.finding] : null;
  if (finding && finding.devices.length) {
    deviceNode(finding.devices[0])?.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
  }
}

// --- вкладка «Аппарат» ---------------------------------------------------------

function renderDevice() {
  const panel = $("panel-device");
  if (state.bus && bus(state.bus)) return renderBus(panel, bus(state.bus));
  const d = state.selected ? device(state.selected) : null;
  if (!d) {
    panel.innerHTML = `<div class="empty">Щёлкните по аппарату или шине на фасаде.<br>
      Подсветятся аппараты выше по питанию (синим) и всё, что питается через него (зелёным), и появятся его провода.</div>`;
    return;
  }
  const c = d.circuit ? circuit(d.circuit) : null;
  const rows = [
    ["Что это", esc(d.description)],
    ["Артикул", `<span class="mono">${esc(d.article)}</span>`],
    ["Место", `ряд ${d.row}`],
    ["Питание от", esc(d.fed_from)],
    ["Фазы", esc(d.phases) || "—"],
    ["Дифзащита", d.rcd ? (d.rcd === d.id ? "сам аппарат" : idChip(d.rcd)) : "нет до ввода"],
  ];
  if (c) {
    rows.push(["Группа", `${esc(c.name)}<br><span class="muted mono">${esc(c.id)}</span>`]);
    rows.push(["Назначение", esc(c.kind) || `<span class="muted">не указано</span>`]);
    rows.push(["Ноль", c.neutral ? (c.n_bus ? `шина ${busChip(c.n_bus)}` : "через аппарат или не указан") : "группа без N"]);
    rows.push(["Защитный", c.pe_bus ? `шина ${busChip(c.pe_bus)}` : `<span class="muted">шина PE не определена</span>`]);
  }

  const wires = state.view.wires.filter((w) => w.from_device === d.id || w.to_device === d.id);
  const findings = d.findings.map((index) => findingCard(index)).join("");

  // Формы правки: каждое изменение уходит в ядро командой и пишется в файл.
  const option = (value, label, current) =>
    `<option value="${esc(value)}"${value === (current || "") ? " selected" : ""}>${esc(label)}</option>`;
  const edits = [`
    <label for="edit-feed">Питание от</label>
    <form class="field" data-edit="feed">
      <input id="edit-feed" placeholder="QD3, CM1:L2, KM1:4, input:L1" autocomplete="off" spellcheck="false">
      <button>Применить</button>
    </form>
    <div class="hint">как в файле: аппарат, через двоеточие — фаза или номер полюса</div>`];
  if (c) {
    edits.push(`
      <label for="edit-kind">Назначение</label>
      <div class="field"><select id="edit-kind" data-edit="kind">
        ${option("", "не указано", c.kind_code)}
        ${KINDS.map(([code, label]) => option(code, label, c.kind_code)).join("")}
      </select></div>`);
    if (c.neutral) {
      const buses = state.view.buses.filter((b) => b.kind === "N" || b.id === c.n_bus);
      edits.push(`
        <label for="edit-nbus">Шина N</label>
        <div class="field"><select id="edit-nbus" data-edit="nbus">
          ${option("", "не указана", c.n_bus)}
          ${buses.map((b) => option(b.id, b.fed_from ? `${b.id} — после ${b.fed_from}` : b.id, c.n_bus)).join("")}
        </select></div>`);
    }
  }

  panel.innerHTML = `
    <h2>${esc(d.id)}</h2>
    <dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
    <h3>Правка</h3>
    <div class="edit">${edits.join("")}</div>
    <div class="edit-error">${esc(state.editError)}</div>
    <h3>Выше по питанию</h3>
    <div class="ids">${d.upstream.length ? d.upstream.map((id) => idChip(id, "up")).join("") + `<span class="muted">→ ввод</span>` : `<span class="muted">сразу от ввода</span>`}</div>
    <h3>Питается через него (${d.downstream.length})</h3>
    <div class="ids">${d.downstream.length ? d.downstream.map((id) => idChip(id, "down")).join("") : `<span class="muted">ничего</span>`}</div>
    <h3>Соединения (${wires.length})</h3>
    <div class="wires">${wires.map((w) => `<div><span>${esc(w.conductor)}</span><span>${esc(w.from)} → ${esc(w.to)} <span class="muted">${esc(w.via)}</span></span></div>`).join("") || `<span class="muted">нет</span>`}</div>
    <h3>Находки (${d.findings.length})</h3>
    ${findings || `<span class="muted">нет</span>`}`;
}

/** Карточка шины: откуда запитана и какие группы на неё приходят. */
function renderBus(panel, b) {
  const kind = b.kind === "N" ? "нулевая рабочая (N)" : "защитная (PE)";
  const rows = [
    ["Что это", `шина ${kind}`],
    ["После аппарата", b.fed_from ? idChip(b.fed_from, "up") : `<span class="muted">${b.kind === "PE" ? "с ввода" : "не указан"}</span>`],
  ];
  const groups = b.circuits.map((id) => {
    const c = circuit(id);
    return `<tr data-feeder="${esc(c?.feeder || "")}"><td>${esc(c?.name || id)}</td><td class="mono">${esc(c?.feeder) || "—"}</td></tr>`;
  });
  const wires = state.view.wires.filter((w) => w.from === b.id || w.to === b.id);
  panel.innerHTML = `
    <h2>${esc(b.id)}</h2>
    <dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
    <h3>Группы на шине (${b.circuits.length})</h3>
    ${groups.length ? `<table><thead><tr><th>Группа</th><th>Аппарат</th></tr></thead><tbody>${groups.join("")}</tbody></table>` : `<span class="muted">нет</span>`}
    <h3>Соединения (${wires.length})</h3>
    <div class="wires">${wires.map((w) => `<div><span>${esc(w.conductor)}</span><span>${esc(w.from)} → ${esc(w.to)} <span class="muted">${esc(w.via)}</span></span></div>`).join("") || `<span class="muted">нет</span>`}</div>`;
}

// --- правка -------------------------------------------------------------------------

/** Назначения группы: слово в файле и подпись. */
const KINDS = [
  ["sockets", "розетки"],
  ["lighting", "освещение"],
  ["fixed", "стационарное"],
  ["floor_heating", "тёплый пол"],
  ["other", "прочее"],
];

/** Отправляет правку; при отказе показывает причину в карточке. */
async function sendEdit(request) {
  try {
    await backend.edit(request);
    state.editError = "";
  } catch (error) {
    state.editError = error.message;
  }
  // При успехе данные придут заново и карточка перерисуется; при отказе —
  // перерисовываем сами, чтобы показать причину и вернуть прежние значения.
  await poll();
  renderDevice();
}

/** Собирает команду из формы карточки аппарата. */
function editFromCard(kind, value) {
  const d = state.selected ? device(state.selected) : null;
  if (!d) return;
  if (kind === "feed") {
    if (value.trim()) sendEdit({ connect: { device: d.id, fed_from: value.trim() } });
  } else if (kind === "kind") {
    sendEdit({ command: { op: "set_circuit_kind", circuit: d.circuit, kind: value || null } });
  } else if (kind === "nbus") {
    sendEdit({ command: { op: "set_neutral_bus", circuit: d.circuit, n_bus: value || null } });
  }
}

$("panel-device").addEventListener("submit", (event) => {
  const form = event.target.closest("form[data-edit]");
  if (!form) return;
  event.preventDefault();
  editFromCard(form.dataset.edit, form.querySelector("input").value);
});

$("panel-device").addEventListener("change", (event) => {
  const select = event.target.closest("select[data-edit]");
  if (select) editFromCard(select.dataset.edit, select.value);
});

$("undo").addEventListener("click", () => sendEdit("undo"));

// --- вкладка «Находки» ---------------------------------------------------------

function findingCard(index) {
  const f = state.view.findings[index];
  return `
    <div class="finding ${esc(f.severity)}" data-finding="${index}">
      <div class="head">${esc(f.message)}</div>
      <div class="where">${esc(f.targets)}</div>
      ${f.detail ? `<p class="mono">${esc(f.detail)}</p>` : ""}
      <p>${esc(f.explanation)}</p>
      ${f.basis.map((b) => `<p class="small">Основание: ${esc(b)}</p>`).join("")}
      ${f.note ? `<p class="small">Примечание: ${esc(f.note)}</p>` : ""}
      ${f.fix ? `<p class="small">Как исправить: ${esc(f.fix)}</p>` : ""}
      <p class="small">${esc(f.severity_label)} · ${esc(f.rule)}</p>
    </div>`;
}

function renderFindings() {
  const findings = state.view.findings;
  $("panel-findings").innerHTML = findings.length
    ? findings.map((_, index) => findingCard(index)).join("")
    : `<div class="empty">Находок нет.</div>`;
}

// --- вкладка «Группы» -----------------------------------------------------------

function renderCircuits() {
  const rows = state.view.circuits.map((c) => `
    <tr data-feeder="${esc(c.feeder || "")}">
      <td>${esc(c.name)}${c.findings.length ? ` <span class="chip critical">${c.findings.length}</span>` : ""}</td>
      <td>${esc(c.kind) || `<span class="muted">—</span>`}</td>
      <td class="mono">${esc(c.feeder) || "—"}</td>
      <td class="mono">${esc(c.phases) || "—"}</td>
      <td class="mono">${esc(c.rcd) || "—"}</td>
      <td class="mono">${c.neutral ? esc(c.n_bus) || "—" : "без N"}</td>
    </tr>`);
  $("panel-circuits").innerHTML = rows.length
    ? `<table>
        <thead><tr><th>Группа</th><th>Назначение</th><th>Аппарат</th><th>Фаза</th><th>ВДТ</th><th>Шина N</th></tr></thead>
        <tbody>${rows.join("")}</tbody>
      </table>`
    : `<div class="empty">Групп нет.</div>`;
}

// --- вкладка «Проверки» ----------------------------------------------------------

function renderRules() {
  const label = { passed: "ok", violated: "critical", not_checked: "warning" };
  $("panel-rules").innerHTML = state.view.rules.map((r) => `
    <div class="rule">
      <div>${esc(r.title)}<div class="code">${esc(r.id)}</div></div>
      <div><span class="chip ${label[r.status]}">${esc(r.status_text)}</span></div>
      ${r.unchecked.length ? `<div class="unchecked">Не хватило данных для: ${esc(r.unchecked.join(", "))}</div>` : ""}
    </div>`).join("");
}

// --- события ----------------------------------------------------------------------

function openTabNamed(name) {
  state.tab = name;
  for (const button of document.querySelectorAll("#tabs button")) {
    button.classList.toggle("active", button.dataset.tab === name);
  }
  for (const panel of document.querySelectorAll(".tab-panel")) {
    panel.hidden = panel.id !== "panel-" + name;
  }
}

$("tabs").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-tab]");
  if (button) openTabNamed(button.dataset.tab);
});

stage.addEventListener("click", (event) => {
  const busElement = event.target.closest("g.bus");
  if (busElement) {
    const id = busElement.dataset.id;
    return selectBus(state.bus === id ? null : id, { scroll: false });
  }
  const node = event.target.closest("g.device");
  if (node) {
    // Повторный щелчок по выбранному аппарату снимает выбор.
    const id = node.dataset.id;
    selectDevice(state.selected === id ? null : id, { scroll: false });
  } else if (event.target.closest("svg")) {
    selectDevice(null, { scroll: false, openTab: false });
  }
});

document.querySelector("aside").addEventListener("click", (event) => {
  const chip = event.target.closest("[data-device]");
  if (chip) return selectDevice(chip.dataset.device);
  const busChipNode = event.target.closest("[data-bus]");
  if (busChipNode) return selectBus(busChipNode.dataset.bus);
  const card = event.target.closest(".finding[data-finding]");
  if (card) return selectFinding(Number(card.dataset.finding));
  const row = event.target.closest("tr[data-feeder]");
  if (row && row.dataset.feeder) return selectDevice(row.dataset.feeder, { openTab: false });
});

$("summary").addEventListener("click", (event) => {
  const button = event.target.closest("[data-open]");
  if (button) openTabNamed(button.dataset.open);
});

// Слои: снятая галочка прячет группу layer-<слой> на рисунке.
$("layers").addEventListener("change", (event) => {
  const box = event.target;
  if (box.dataset.layer) stage.classList.toggle("hide-" + box.dataset.layer, !box.checked);
  if (box.id === "all-wires") stage.classList.toggle("all-wires", box.checked);
});
// Щелчок мимо списка слоёв закрывает его.
document.addEventListener("click", (event) => {
  if (!event.target.closest("#layers")) $("layers").open = false;
});

$("zoom-in").addEventListener("click", () => { state.zoom = currentZoom() * 1.25; applyZoom(); });
$("zoom-out").addEventListener("click", () => { state.zoom = currentZoom() / 1.25; applyZoom(); });
$("zoom-fit").addEventListener("click", () => { state.zoom = null; applyZoom(); });
window.addEventListener("resize", () => { if (state.zoom === null) applyZoom(); });

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    state.finding = null;
    selectDevice(null, { scroll: false, openTab: false });
  }
});

// Выбор файла есть только в окне приложения: в браузере файл задаёт `panel watch`.
if (tauri) {
  const open = $("open-file");
  open.hidden = false;
  open.addEventListener("click", async () => {
    const path = await tauri.dialog.open({
      multiple: false,
      filters: [{ name: "Проект (toml) или щит (board.json)", extensions: ["toml", "json"] }],
    });
    if (path) {
      await tauri.core.invoke("open_project", { path });
      // Файл щита открывается сразу в редакторе щита.
      if (/\.board\.json$/i.test(path)) showBoard();
      poll();
    }
  });
  const showBoard = () => document.querySelector('.modes [data-mode="board"]')?.click();
  // Окно запущено с файлом щита: `panel-desktop щит.board.json`.
  window.addEventListener("load", async () => {
    if (await tauri.core.invoke("started_with_board")) showBoard();
  });
}

// На странице без сервера проекта TOML нет, раздел «Щит» скрыт.
if (!web) {
  poll();
  setInterval(poll, 500);
}
