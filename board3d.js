// Объёмный вид щита: те же устройства на тех же местах, что в плоском редакторе
// (board.js), но с глубиной. Корпус не рисуется вручную — он строится из карточки:
// габарит `body`, рисунок лицевой панели `art`. Здесь только просмотр: вращение,
// сдвиг, масштаб, выбор устройства. Провода — объёмные, тем же путём, что в плоском
// виде (его считает ядро); по глубине — от клеммы к задней стенке и по ней.
//
// Рисуется обычными блоками страницы, повёрнутыми в пространстве (CSS 3D), без
// сторонних библиотек: рисунок лица остаётся векторным.
// Общий `$` объявлен в app.js; данные щита отдаёт board.js через `window.polusBoard`.

"use strict";

(() => {
  const api = window.polusBoard;
  const stage = $("bd-3d-stage");
  const button = $("bd-3d");
  if (!api || !stage || !button) return;

  // Точек вёрстки на миллиметр: с запасом, чтобы рисунок не мылился при увеличении.
  const PX = 4;

  // Условности объёмного вида — не нормы и не данные карточек: типовой корпус на
  // DIN-рейку, рейка, глубина клемм, клеммный блок, выход провода из клеммы. Их задаёт
  // ядро (crates/panel-render/src/board_depth.rs) и присылает со сценой: по ним же
  // посчитана длина проводов. Числа ниже — на случай сцены без них.
  let RAIL_HEIGHT = 35;
  let RAIL_DEPTH = 7.5;
  let NOSE_HEIGHT = 45; // выступающая лицевая часть, видна в вырезе пластрона
  let SHOULDER_DEPTH = 44; // глубина корпуса до уступа
  let TERMINAL_DEPTH = 22; // глубина, на которой провод входит в клемму без блока
  let WIRE_EXIT = 15; // сколько провод идёт от клеммы, прежде чем уйти к задней стенке
  let BLOCK_LIFT = 8; // клеммный блок выступает над уступом на столько…
  let BLOCK_BELOW_NOSE = 2; // …но лицевая часть остаётся выше блока на столько
  let BLOCK_PITCH = 5; // шаг клемм в блоке из одной клеммы

  /** Берёт условности из сцены. */
  function adopt(shape) {
    if (!shape) return;
    RAIL_HEIGHT = shape.rail_height;
    RAIL_DEPTH = shape.rail_depth;
    NOSE_HEIGHT = shape.nose_height;
    SHOULDER_DEPTH = shape.shoulder_depth;
    TERMINAL_DEPTH = shape.terminal_depth;
    WIRE_EXIT = shape.wire_exit;
    BLOCK_LIFT = shape.block_lift;
    BLOCK_BELOW_NOSE = shape.block_below_nose;
    BLOCK_PITCH = shape.block_pitch;
  }

  const MARGIN = 25; // поле монтажной панели вокруг реек
  const SOCKET = 3; // гнездо, куда входит провод: тёмный квадрат на верхней или нижней грани
  const CROSS_LIFT = 2; // вертикальные участки идут на столько ближе к глазу: не врезаются в поперечные
  // Толщина провода с изоляцией и жилы витой пары на рисунке. Провод толще, чем в
  // плоском виде (board.js): там это линия схемы, здесь — вид собранного щита.
  const WIRE_WIDTH = 2.3;
  const STRAND_WIDTH = 1.35;
  // Сгибы и скрутка — как в плоском виде (crates/panel-render/src/board_route.rs):
  // радиус поворота провода и пары, длина витка.
  const WIRE_RADIUS = 4;
  const PAIR_RADIUS = 6;
  const TWIST_PITCH = 9;
  const TWIST_AMPLITUDE = 1.15; // на столько жила отходит от оси пары
  const FAN = 8; // столько от края устройства жилы пары идут врозь, каждая к своей клемме
  const BEND_OVERLAP = 0.45; // куски скрутки заходят друг на друга: у них нет круглых концов
  // Уход провода в глубину — плавной дугой этого радиуса, как гнут провод при сборке.
  const DEPTH_RADIUS = 12;
  const BEND_PIECE = 1.2; // дуга сгиба режется на куски примерно такой длины…
  const BEND_MAX = 10; // …но не больше чем на столько кусков
  const STEP_MAX = 10; // ступенька по глубине не больше этой сглаживается в дуге поворота
  const STEP_RUN = 1.6; // на столько своих высот растягивается такая ступенька
  const STRAIGHT_END = 5; // столько провод идёт от клеммы прямо, прежде чем начать гнуться
  // Бирка у конца провода: трубка с номером. До неё от клеммы GAP, сама она — SLEEVE;
  // номер пишется, если прямой кусок бирки не короче SLEEVE_TEXT.
  const SLEEVE = 10;
  const SLEEVE_GAP = 1.5;
  const SLEEVE_TEXT = 3;
  const SLEEVE_EXTRA = 0.9; // на столько бирка толще провода
  const SLEEVE_LIFT = 0.4; // на столько полоска бирки ближе к глазу, чем полоска провода
  const SLEEVE_STRAIGHT = 6; // прямой кусок бирки под номер; дальше она гнётся с проводом
  const SLEEVE_COLOR = "#f4c20d";
  // Блик вдоль провода: тёмные края, светлая середина — полоска читается как круглая.
  const SHADE = "linear-gradient(to bottom,rgb(0 0 0/.5),rgb(0 0 0/0) 30%,rgb(255 255 255/.42) 50%,rgb(0 0 0/0) 70%,rgb(0 0 0/.5))";
  // Тень провода на задней стенке: шире провода, сдвинута вниз и вправо — свет сверху слева.
  const SHADOW_WIDTH = 2.6;
  const SHADOW_SHIFT = [0.9, 1.3];
  const SHADOW_STEEP = 0.9; // кусок, уходящий в глубину круче (радианы), тени не даёт
  const SHADOW_REACH = 0.22; // на столько своих сдвигов тень уходит дальше с каждым мм высоты
  const SHADOW_BLUR = 30; // на этой высоте тень вдвое шире
  const SHADOW_FADE = 70; // на этой высоте тень сошла бы на нет

  // Жгут: провода, идущие рядом в одну сторону, в собранном щите лежат вплотную и
  // стянуты стяжками. В плоском виде у каждого своя дорожка с просветом — так их удобно
  // различать и выбирать, и там ничего не меняется. Здесь соседние дорожки сшиваются в
  // круглый пучок: провода встают столбиками по глубине, столбик к столбику. Длины
  // считает ядро по плоскому пути: сдвиг на несколько миллиметров на них не влияет.
  const BUNDLE_NEAR = 6.5; // дорожки не дальше этого друг от друга — соседи
  const BUNDLE_SHARED = 10; // …если идут рядом хотя бы столько
  const BUNDLE_GAP = 0.2; // просвет между проводами в жгуте
  const BUNDLE_ROW = 0.87; // соседние столбики пучка стоят теснее диаметра: провода ложатся в ложбинки
  const TIE_STEP = 60; // стяжки вдоль жгута — примерно через столько
  const TIE_MARGIN = 7; // от стяжки до поворота или конца жгута — не меньше
  const TIE_MIN = 8; // на меньшем отрезке стяжку не ставим
  const TIE_WIDTH = 2.6; // ширина ленты стяжки
  const TIE_HEAD = 3.2; // замок стяжки

  const FRONT_VIEW = { yaw: 0, pitch: 0 };
  const ANGLE_VIEW = { yaw: 30, pitch: 20 };

  const v3 = {
    on: false,
    wires: true, // показывать провода
    marks: true, // бирки с номерами у концов проводов
    bundles: true, // соседние провода — вплотную, жгутом со стяжками
    tubes: [], // куски проводов по порядку вёрстки: по ним полоски поворачиваются лицом к глазу
    frame: 0, // запрошенный кадр поворота полосок
    twist: true, // витая пара подробно: две жилы со скруткой, каждая входит в свою клемму
    shown: "", // что нарисовано: по этой строке видно, нужно ли рисовать заново
    yaw: ANGLE_VIEW.yaw, // поворот вокруг вертикали, градусы
    pitch: ANGLE_VIEW.pitch, // взгляд сверху, градусы
    k: 0.4, // масштаб
    x: 0, // сдвиг, точки экрана
    y: 0,
    centre: [0, 0, 0], // середина щита, мм
    size: [1, 1], // ширина и высота щита, мм
    drag: null,
    info: new Map(), // устройство → подпись под мышью
    ends: new Map(), // клемма (устройство и надпись) → глубина, на которой в неё входит провод
    back: 0, // глубина задней стенки: монтажной панели или корпуса щита
  };

  stage.innerHTML = `
    <div class="b3-world" id="b3-world"></div>
    <div class="b3-bar">
      <button data-view="front">спереди</button>
      <button data-view="angle">под углом</button>
      <button id="b3-wires" title="Показать или скрыть провода">провода</button>
      <button id="b3-bundles" title="Жгуты: провода, идущие рядом, собраны в круглый пучок и стянуты стяжками. Выключено — каждый по своей дорожке, как в плоском виде.">жгуты</button>
      <button id="b3-marks" title="Бирки с номерами у концов проводов">бирки</button>
      <button id="b3-twist" title="Витая пара подробно: две жилы со скруткой, каждая входит в свою клемму. Выключено — упрощённо, одним жгутом.">скрутка</button>
      <span id="b3-info"></span>
    </div>
    <div class="b3-note" id="b3-note" hidden></div>`;
  const world = $("b3-world");
  // Расстояние от глаза до окна — перспектива из board3d.css.
  v3.eye = parseFloat(getComputedStyle(stage).perspective) || 3200;

  const num = (value) => String(Math.round(value * 10) / 10).replace(".", ",");
  const esc = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const at = (x, y, z) => `translate3d(${x * PX}px,${y * PX}px,${z * PX}px)`;

  /** Одна грань: прямоугольник `w`×`h` мм, поставленный на место преобразованием. */
  function face(kind, w, h, transform, paint = "", inner = "") {
    return `<div class="b3-face ${kind}" style="width:${w * PX}px;height:${h * PX}px;transform:${transform};${paint}">${inner}</div>`;
  }

  /** Четыре боковые грани бруска: левый верхний задний угол (x, y, z), размеры w×h×d. */
  function sides(x, y, z, w, h, d) {
    return face("top", w, d, `${at(x, y, z)} rotateX(90deg)`)
      + face("bottom", w, d, `${at(x, y + h, z)} rotateX(90deg)`)
      + face("left", d, h, `${at(x, y, z)} rotateY(-90deg)`)
      + face("right", d, h, `${at(x + w, y, z)} rotateY(-90deg)`);
  }

  /**
   * Корпус устройства. Если глубина известна и корпус выше выступа — ступенькой:
   * широкое основание до уступа и узкая лицевая часть по оси рейки. Иначе — брусок.
   */
  function deviceHtml(d, rail, selected) {
    const style = api.look(d.family);
    const card = style?.card;
    const art = style?.artUrl ? card.art : null;
    const cardDepth = card?.body?.value?.depth;
    const known = typeof cardDepth === "number";
    // Глубины нет в карточке: ровный корпус без выступа, на глубину основания.
    const depth = known ? cardDepth : SHOULDER_DEPTH;
    const z = RAIL_DEPTH;

    // Лицевая грань: кусок рисунка лица, начиная с точки (fx, fy) от угла устройства.
    const paint = (fx, fy) => (art
      ? `background-image:url('${style.artUrl}');background-size:${art.width * PX}px ${art.height * PX}px;background-position:${(art.x - fx) * PX}px ${(art.y - fy) * PX}px;`
      : "");
    const title = art ? "" : `<span class="b3-series">${esc(d.series)}</span>`;
    const name = `<span class="b3-name">${esc(d.id)}</span>`;

    let faces;
    const stepped = known && rail && depth > SHOULDER_DEPTH + 1 && d.height > NOSE_HEIGHT + 1;
    if (stepped) {
      // Выступ стоит по оси рейки, но не выходит за корпус.
      const top = Math.max(0, Math.min(rail.y - NOSE_HEIGHT / 2 - d.y, d.height - NOSE_HEIGHT));
      const below = top + NOSE_HEIGHT;
      const front = z + depth;
      const shoulder = z + SHOULDER_DEPTH;
      faces = sides(d.x, d.y, z, d.width, d.height, SHOULDER_DEPTH)
        + face("front", d.width, top, at(d.x, d.y, shoulder), paint(0, 0))
        + face("front", d.width, d.height - below, at(d.x, d.y + below, shoulder), paint(0, below))
        + sides(d.x, d.y + top, shoulder, d.width, NOSE_HEIGHT, depth - SHOULDER_DEPTH)
        + face("front", d.width, NOSE_HEIGHT, at(d.x, d.y + top, front), paint(0, top), title + name)
        + terminalsHtml(d, { top, below, shoulder, nose: depth - SHOULDER_DEPTH }, paint);
    } else {
      faces = sides(d.x, d.y, z, d.width, d.height, depth)
        + face("front", d.width, d.height, at(d.x, d.y, z + depth), paint(0, 0), title + name)
        + terminalsHtml(d, null, paint);
    }

    const size = `${num(d.width)}×${num(d.height)}×${known ? num(depth) : "?"} мм`;
    v3.info.set(d.id, `${d.id} · ${d.series} · ${size}${known ? "" : " · глубины нет в карточке, показана условно"}`);
    const unsure = !known || d.guess;
    return `<div class="b3-device${unsure ? " unsure" : ""}${selected ? " selected" : ""}" data-device="${esc(d.id)}">${faces}</div>`;
  }

  /**
   * Клеммы устройства в объёме. Группа клемм на уступе ступенчатого корпуса — блок,
   * поднятый над уступом, с тем же рисунком лица. У каждой клеммы сверху или снизу —
   * гнездо; его глубина запоминается, чтобы провод вошёл именно в него.
   * `step` — размеры ступеньки (`null` у ровного корпуса), `paint` — рисунок лица.
   */
  function terminalsHtml(d, step, paint) {
    const usable = d.terminals.filter((t) => t.side === "top" || t.side === "bottom");
    const lift = step ? Math.min(BLOCK_LIFT, step.nose - BLOCK_BELOW_NOSE) : 0;
    const groups = new Map(); // сторона и группа → клеммы
    if (lift > 1) {
      for (const t of usable) {
        if (!t.group) continue;
        const key = `${t.side}\n${t.group}`;
        groups.set(key, [...(groups.get(key) || []), t]);
      }
    }
    let html = "";
    const raised = new Map(); // надпись клеммы → глубина гнезда в блоке
    for (const list of groups.values()) {
      const xs = list.map((t) => t.x).sort((a, b) => a - b);
      const gaps = xs.slice(1).map((x, i) => x - xs[i]).filter((gap) => gap > 0.1);
      const pitch = gaps.length ? Math.min(...gaps) : BLOCK_PITCH;
      const x1 = Math.max(d.x, xs[0] - pitch / 2);
      const x2 = Math.min(d.x + d.width, xs[xs.length - 1] + pitch / 2);
      const ys = list.map((t) => t.y);
      // От края корпуса до клемм, но не дальше уступа.
      const upper = list[0].side === "top";
      const y1 = upper ? d.y : Math.max(d.y + step.below, Math.min(...ys) - pitch / 2);
      const y2 = upper ? Math.min(d.y + step.top, Math.max(...ys) + pitch / 2) : d.y + d.height;
      if (x2 - x1 < 1 || y2 - y1 < 1) continue;
      html += sides(x1, y1, step.shoulder, x2 - x1, y2 - y1, lift)
        + face("front", x2 - x1, y2 - y1, at(x1, y1, step.shoulder + lift), paint(x1 - d.x, y1 - d.y));
      for (const t of list) raised.set(t.label, step.shoulder + lift / 2);
    }
    for (const t of usable) {
      // Глубину клеммы считает ядро; своя — только если в сцене её нет.
      const z = t.depth ?? raised.get(t.label) ?? RAIL_DEPTH + TERMINAL_DEPTH;
      v3.ends.set(`${d.id}\n${t.label}`, z);
      // Чуть снаружи грани, чтобы гнездо не сливалось с ней.
      const y = t.side === "top" ? d.y - 0.15 : d.y + d.height + 0.15;
      html += face("socket", SOCKET, SOCKET, `${at(t.x - SOCKET / 2, y, z - SOCKET / 2)} rotateX(90deg)`);
    }
    return html;
  }

  function railHtml(r) {
    const y = r.y - RAIL_HEIGHT / 2;
    return `<div class="b3-rail">${sides(r.x, y, 0, r.length, RAIL_HEIGHT, RAIL_DEPTH)}${face("front", r.length, RAIL_HEIGHT, at(r.x, y, RAIL_DEPTH))}</div>`;
  }

  /**
   * Раскраска провода — слой фона под бликом: функция от пройденной длины `along`,
   * чтобы рисунок не сбивался на стыках кусков. Одноцветный — заливка; с полоской
   * (жёлто-зелёный) — поперечные полосы; витая пара жгутом — косые полосы двух цветов
   * с шагом витка, как скрутка.
   */
  function paintOf(first, second, twisted) {
    if (!second) return () => first;
    if (twisted) {
      const tile = TWIST_PITCH * PX;
      const dark = "rgb(32 38 45 / 0.7)";
      const image = `linear-gradient(55deg,${first} 0 21%,${dark} 21% 25%,${second} 25% 46%,${dark} 46% 50%,${first} 50% 71%,${dark} 71% 75%,${second} 75% 96%,${dark} 96%)`;
      return (along) => `${image} ${-(along * PX) % tile}px 0/${tile}px ${tile}px`;
    }
    const tile = 5.2 * PX;
    const image = `linear-gradient(90deg,${first} 0 58%,${second} 58%)`;
    return (along) => `${image} ${-(along * PX) % tile}px 0/${tile}px 100%`;
  }

  /**
   * Путь провода в объёме: углы ломаной [x, y, z]. Крайние участки делятся на выход из
   * клеммы (на её глубине `zA`, `zB`) и остаток у задней стенки; `side` — по бокам:
   * провод весь идёт на глубине клемм. Между глубинами — отвесные перемычки.
   * `lifts` — на сколько каждый участок пути поднят в пучке жгута (по номеру участка).
   */
  function corners3d(points, half, zA, zB, side, lifts) {
    const wall = side ? RAIL_DEPTH + TERMINAL_DEPTH : v3.back + half + 0.3;
    const exit = side ? Infinity : WIRE_EXIT;
    const parts = [];
    for (let i = 1; i < points.length; i++) {
      const [x1, y1] = points[i - 1];
      const [x2, y2] = points[i];
      const length = Math.hypot(x2 - x1, y2 - y1);
      if (length < 0.01) continue;
      const upright = Math.abs(y2 - y1) > Math.abs(x2 - x1);
      parts.push({ x1, y1, x2, y2, length, z: wall + (upright ? CROSS_LIFT : 0) + (lifts?.[i - 1] || 0) });
    }
    /** Отрезает от участка `part` кусок длиной `cut` со стороны начала (`first`) или конца. */
    const split = (part, cut, first) => {
      const t = first ? cut / part.length : 1 - cut / part.length;
      const [mx, my] = [part.x1 + (part.x2 - part.x1) * t, part.y1 + (part.y2 - part.y1) * t];
      const head = { ...part, x2: mx, y2: my, length: part.length * t };
      const tail = { ...part, x1: mx, y1: my, length: part.length * (1 - t) };
      return [head, tail];
    };
    if (parts.length && zA !== undefined) {
      const part = parts.shift();
      if (part.length > exit + 1) {
        const [head, tail] = split(part, exit, true);
        parts.unshift({ ...head, z: zA }, tail);
      } else parts.unshift({ ...part, z: zA });
    }
    if (parts.length > 1 && zB !== undefined) {
      const part = parts.pop();
      if (part.length > exit + 1) {
        const [head, tail] = split(part, exit, false);
        parts.push(head, { ...tail, z: zB });
      } else parts.push({ ...part, z: zB });
    }
    const corners = [];
    for (const part of parts) {
      const last = corners[corners.length - 1];
      if (!last) corners.push([part.x1, part.y1, part.z]);
      else if (last[2] !== part.z) corners.push([part.x1, part.y1, part.z]);
      corners.push([part.x2, part.y2, part.z]);
    }
    return corners;
  }

  const span = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

  /**
   * Скругляет углы ломаной: каждый угол — плавная дуга кусками. В плоскости щита радиус
   * `radius`; где провод уходит в глубину — `DEPTH_RADIUS`. Соседние сгибы делят участок
   * пополам. `keep` задан — это провод целиком, от клеммы до клеммы: крайний участок
   * сгиб занимает почти весь, оставляя у клемм прямые концы под бирку — `keep[0]` у
   * начала и `keep[1]` у конца.
   *
   * Небольшая ступенька по глубине (соседние участки идут на разной глубине: в пучке
   * жгута, отвесный над поперечным) отдельным изломом не рисуется: провод меняет
   * глубину плавно, на протяжении той же дуги.
   */
  function bent(corners, radius, keep = null) {
    // Узлы: угол и глубина, на которой провод в него приходит и из него уходит.
    const nodes = [];
    for (const [x, y, z] of corners) {
      const last = nodes[nodes.length - 1];
      const step = last && last.enter === last.leave && Math.hypot(x - last.x, y - last.y) < 0.01 && Math.abs(z - last.leave) <= STEP_MAX;
      if (step) last.leave = z;
      else nodes.push({ x, y, enter: z, leave: z });
    }
    const end = nodes.length - 1;
    const line = [[nodes[0].x, nodes[0].y, nodes[0].leave]];
    for (let i = 1; i < end; i++) {
      const [before, node, after] = [nodes[i - 1], nodes[i], nodes[i + 1]];
      const from = [before.x, before.y, before.leave];
      const cornerIn = [node.x, node.y, node.enter];
      const cornerOut = [node.x, node.y, node.leave];
      const to = [after.x, after.y, after.enter];
      const [inLength, outLength] = [span(from, cornerIn), span(cornerOut, to)];
      const step = Math.abs(node.leave - node.enter);
      const deep = Math.max(Math.abs(before.leave - node.enter), Math.abs(after.enter - node.leave)) > 0.5;
      // Ступеньке нужна дуга подлиннее, иначе провод встанет дыбом.
      const wanted = Math.max(deep ? DEPTH_RADIUS : radius, radius, step * STEP_RUN);
      const room = (length, straight) => (straight !== null ? Math.max(length - straight, length / 3) : length / 2);
      const cutIn = Math.min(wanted, room(inLength, keep && i === 1 ? keep[0] : null));
      const cutOut = Math.min(wanted, room(outLength, keep && i === end - 1 ? keep[1] : null));
      const enter = mix(cornerIn, from, cutIn / inLength);
      const leave = mix(cornerOut, to, cutOut / outLength);
      const steps = Math.max(4, Math.min(BEND_MAX, Math.ceil((cutIn + cutOut + step) / BEND_PIECE)));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const point = mix(mix(enter, cornerIn, t), mix(cornerIn, leave, t), t);
        // По глубине — от входа к выходу без излома на концах дуги.
        if (step) point[2] = enter[2] + (leave[2] - enter[2]) * t * t * (3 - 2 * t);
        line.push(point);
      }
    }
    line.push([nodes[end].x, nodes[end].y, nodes[end].enter]);
    return line;
  }

  /**
   * Линия в объёме кусками. Кусок — одна полоска вдоль оси; её поворот вокруг оси
   * подбирает `faceTubes`, чтобы она всегда смотрела на глаз. С бликом по ширине и
   * круглыми концами полоска выглядит круглым проводом с любой стороны.
   * `paint(along)` — слой фона, `along` — пройдено от начала линии. В `look`:
   * `twist` — рисунок витка пары и его длина (тогда фон — он, без блика и круглых концов),
   * `shadow` — рисовать тень на задней стенке, `label` — надпись на полоске (бирка),
   * `start` — сколько пройдено до начала этой линии, если она — часть провода.
   */
  function strips(line, width, paint, cls, look = {}) {
    const half = width / 2;
    const cap = look.twist ? BEND_OVERLAP : look.label !== undefined ? 0 : half;
    let html = "";
    let along = look.start || 0;
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      const length = span(a, b);
      if (length < 0.01) continue;
      // Поворот куска: вокруг отвесной оси — по рисунку, затем подъём по глубине.
      const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const rise = Math.atan2(b[2] - a[2], Math.hypot(b[0] - a[0], b[1] - a[1]));
      const tube = {
        place: `${at(a[0], a[1], a[2])} rotateZ(${turn * 180 / Math.PI}deg) rotateY(${-rise * 180 / Math.PI}deg)`,
        // `lift` — чуть ближе к глазу: бирка лежит поверх концов провода, а не в них.
        shift: `translate(${-cap * PX}px,${-half * PX}px)${look.lift ? ` translateZ(${look.lift * PX}px)` : ""}`,
        middle: mix(a, b, 0.5).map((value) => value * PX),
        // Две оси поперёк куска: в плоскости щита и вторая, перпендикулярная обеим.
        across: [-Math.sin(turn), Math.cos(turn), 0],
        up: [-Math.sin(rise) * Math.cos(turn), -Math.sin(rise) * Math.sin(turn), Math.cos(rise)],
        tile: 0,
        offset: 0,
      };
      const size = `width:${(length + 2 * cap) * PX}px;height:${width * PX}px;`;
      let fill;
      if (look.twist) {
        tube.tile = look.twist.tile;
        tube.offset = -((along - cap) * PX) % tube.tile;
        fill = `background:${look.twist.image} ${tube.offset}px 0/${tube.tile}px 100%;`;
      } else {
        fill = `background:${SHADE},${paint(along - cap)};`;
      }
      // Номер не шире своего куска бирки: на коротком куске буквы мельче.
      const letter = look.label === undefined ? 0 : Math.min(width * 0.68, length / (String(look.label).length * 0.66));
      const text = look.label === undefined ? "" : `<span style="font-size:${letter * PX}px;line-height:${width * PX}px">${esc(look.label)}</span>`;
      v3.tubes.push(tube);
      html += `<div class="b3-wire${cls}" style="${size}${fill}transform:${tube.place} ${tube.shift}">${text}</div>`;
      // Тень на задней стенке — под кусками, идущими вдоль неё. Чем выше провод над
      // стенкой, тем дальше тень от него, тем она шире и бледнее.
      if (look.shadow && Math.abs(rise) < SHADOW_STEEP) {
        const above = Math.max(0, (a[2] + b[2]) / 2 - half - v3.back);
        const [dx, dy] = SHADOW_SHIFT.map((shift) => shift * (1 + above * SHADOW_REACH));
        const wide = SHADOW_WIDTH * width / WIRE_WIDTH * (1 + above / SHADOW_BLUR);
        const faint = Math.max(0.3, 1 - above / SHADOW_FADE);
        html += `<div class="b3-shadow" style="width:${(length + 2 * half) * PX}px;height:${wide * PX}px;opacity:${faint.toFixed(2)};transform:${at(a[0] + dx, a[1] + dy, v3.back + 0.3)} rotateZ(${turn * 180 / Math.PI}deg) translate(${-half * PX}px,-50%)"></div>`;
      }
      along += length;
    }
    return html;
  }

  /**
   * Поворачивает полоски проводов лицом к глазу. Глаз стоит напротив середины окна на
   * расстоянии перспективы; его место пересчитывается в миллиметры щита обратным ходом
   * преобразований `applyView`. У скрутки поворот вокруг оси — то же, что сдвиг рисунка
   * вдоль неё, поэтому жилы при вращении щита перекатываются, как настоящие.
   */
  function faceTubes() {
    v3.frame = 0;
    const nodes = world.querySelectorAll(".b3-wire");
    if (nodes.length !== v3.tubes.length) return;
    const pitch = v3.pitch * Math.PI / 180;
    const yaw = v3.yaw * Math.PI / 180;
    // Глаз до поворотов щита; масштаб на глубину не действует.
    const [ex, ey, ez] = [-v3.x / v3.k, -v3.y / v3.k, v3.eye];
    // Обратно наклон (вокруг горизонтали), затем поворот (вокруг вертикали).
    const [ty, tz] = [Math.cos(pitch) * ey - Math.sin(pitch) * ez, Math.sin(pitch) * ey + Math.cos(pitch) * ez];
    const eye = [
      Math.cos(yaw) * ex - Math.sin(yaw) * tz + v3.centre[0] * PX,
      ty + v3.centre[1] * PX,
      Math.sin(yaw) * ex + Math.cos(yaw) * tz + v3.centre[2] * PX,
    ];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    v3.tubes.forEach((tube, index) => {
      const to = [eye[0] - tube.middle[0], eye[1] - tube.middle[1], eye[2] - tube.middle[2]];
      const roll = Math.atan2(-dot(to, tube.across), dot(to, tube.up));
      const style = nodes[index].style;
      style.transform = `${tube.place} rotateX(${roll * 180 / Math.PI}deg) ${tube.shift}`;
      if (tube.tile) style.backgroundPositionX = `${tube.offset + roll / (2 * Math.PI) * tube.tile}px`;
    });
  }

  /** Часть линии между расстояниями `from` и `to` от её начала. */
  function slice(line, from, to) {
    const part = [];
    let along = 0;
    for (let i = 1; i < line.length && along < to; i++) {
      const [a, b] = [line[i - 1], line[i]];
      const length = span(a, b);
      if (length < 0.01) continue;
      const [start, end] = [Math.max(from, along), Math.min(to, along + length)];
      if (end > start) {
        if (!part.length) part.push(mix(a, b, (start - along) / length));
        part.push(mix(a, b, (end - along) / length));
      }
      along += length;
    }
    return part;
  }

  /**
   * Бирка с номером провода у начала линии `line`: трубка поверх провода, гнётся вместе
   * с ним. Номер — на первом, прямом куске, если он не слишком короток. `inside` —
   * сколько провода от начала линии спрятано в корпусе: бирка начинается снаружи.
   */
  function sleeve(line, width, label, cls, inside) {
    const part = slice(line, inside + SLEEVE_GAP, inside + SLEEVE_GAP + SLEEVE);
    if (part.length < 2) return "";
    const lettered = span(part[0], part[1]) >= SLEEVE_TEXT;
    return strips(part.slice(0, 2), width + SLEEVE_EXTRA, () => SLEEVE_COLOR, ` sleeve${cls}`, lettered ? { label, shadow: true, lift: SLEEVE_LIFT } : { shadow: true, lift: SLEEVE_LIFT })
      + (part.length > 2 ? strips(part.slice(1), width + SLEEVE_EXTRA, () => SLEEVE_COLOR, ` sleeve${cls}`, { shadow: true, lift: SLEEVE_LIFT }) : "");
  }

  /**
   * Объёмный провод по точкам пути из ядра. Путь по глубине и скругление — здесь.
   * `label` — номер для бирок у обоих концов; без него бирок нет. `lifts` — подъём
   * участков в пучке жгута. `inside` — сколько провода спрятано в корпусе у начала и у
   * конца: от точки клеммы до края устройства.
   */
  function tube(points, width, paint, chosen, zA, zB, side, radius, label, lifts, inside = [0, 0]) {
    const corners = corners3d(points, width / 2, zA, zB, side, lifts);
    if (corners.length < 2) return "";
    const cls = chosen ? " chosen" : "";
    // С биркой прямой конец длиннее: на нём пишется номер.
    const straight = label !== undefined && v3.marks ? SLEEVE_GAP + SLEEVE_STRAIGHT : STRAIGHT_END;
    const line = bent(corners, radius, inside.map((hidden) => hidden + straight));
    if (label === undefined || !v3.marks) return strips(line, width, paint, cls, { shadow: true });
    // Под биркой провод не рисуется: две полоски в одном месте просвечивали бы друг
    // сквозь друга. Провод — тремя кусками: до первой бирки, между бирками, после второй.
    let total = 0;
    for (let i = 1; i < line.length; i++) total += span(line[i - 1], line[i]);
    const first = [inside[0] + SLEEVE_GAP, inside[0] + SLEEVE_GAP + SLEEVE];
    const second = [total - inside[1] - SLEEVE_GAP - SLEEVE, total - inside[1] - SLEEVE_GAP];
    // Провод короткий, бирки не помещаются — остаётся без них.
    if (first[1] + 1 > second[0]) return strips(line, width, paint, cls, { shadow: true });
    let html = "";
    for (const [from, to] of [[0, first[0]], [first[1], second[0]], [second[1], total]]) {
      const part = slice(line, from, to);
      if (part.length > 1) html += strips(part, width, paint, cls, { shadow: true, start: from });
    }
    return html + sleeve(line, width, label, cls, inside[0]) + sleeve([...line].reverse(), width, label, cls, inside[1]);
  }

  // --- витая пара подробно ----------------------------------------------------------

  // Полоска пары шире самих жил: на ней рисунок двух жил, идущих волной.
  const TWIST_WIDTH = 2 * TWIST_AMPLITUDE + STRAND_WIDTH + 0.4;
  const tiles = new Map(); // цвета и сдвиг → готовый рисунок витка

  /**
   * Рисунок одного витка пары — плитка, которая повторяется вдоль полоски. Пара — две
   * жилы, навитые друг на друга; сбоку каждая видна волной, а с другого бока — той же
   * волной, сдвинутой на четверть витка. Поэтому на двух полосках крест-накрест рисунки
   * сдвинуты (`across`), и скрутка выглядит объёмной с любой стороны. Между жилами
   * плитка прозрачна. `sign` — с какой стороны оси первая жила в начале пары.
   */
  function twistTile(first, second, sign) {
    const key = [first, second, sign].join("|");
    if (tiles.has(key)) return tiles.get(key);
    const [w, h] = [TWIST_PITCH, TWIST_WIDTH];
    const shift = 0;
    // Волна жилы на отрезке от `from` до `to` (в долях витка); вторая жила — зеркально.
    const wave = (side, from, to) => {
      const steps = Math.ceil((to - from) * 24);
      const points = [];
      for (let step = 0; step <= steps; step++) {
        const t = from + (to - from) * step / steps;
        points.push(`${(t * w).toFixed(2)},${(h / 2 + side * sign * TWIST_AMPLITUDE * Math.cos(2 * Math.PI * t - shift)).toFixed(2)}`);
      }
      return `M${points.join("L")}`;
    };
    // Жила: тёмный контур, цвет и блик посередине — как у одиночного провода.
    const strand = (d, color) => `<path d="${d}" stroke="rgb(20,23,27)" stroke-opacity="0.6" stroke-width="${STRAND_WIDTH + 0.3}"/><path d="${d}" stroke="${color}" stroke-width="${STRAND_WIDTH}"/><path d="${d}" stroke="#fff" stroke-opacity="0.38" stroke-width="${STRAND_WIDTH * 0.3}"/>`;
    // Жилы пересекаются дважды за виток. Вторая нарисована поверх первой; у каждого
    // второго пересечения первая проходит сверху — как в плоском виде.
    const top = 0.25 + shift / (2 * Math.PI);
    const over = [top - 1, top, top + 1].map((t) => strand(wave(1, t - 0.11, t + 0.11), first)).join("");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" fill="none" stroke-linecap="butt">`
      + strand(wave(1, -0.1, 1.1), first) + strand(wave(-1, -0.1, 1.1), second) + over + "</svg>";
    // Одинарные кавычки: рисунок попадает в атрибут style, а он в двойных.
    const url = `url('data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g, "%27")}')`;
    tiles.set(key, url);
    return url;
  }

  /** Клемма жилы на устройстве `placement` и сторона, с которой в неё входит провод. */
  function strandSpot(scene, wire, placement) {
    const end = wire.a.placement === placement ? wire.a : wire.b;
    const device = scene.devices.find((d) => d.id === placement);
    const t = device?.terminals.find((o) => o.label === end.terminal);
    if (!t) return null;
    const edge = t.side === "top" ? device.y : t.side === "bottom" ? device.y + device.height : t.y;
    return { x: t.x, y: t.y, edge, z: v3.ends.get(`${placement}\n${end.terminal}`) };
  }

  /**
   * Витая пара подробно: посередине — скрутка двух жил, у концов жилы расходятся и
   * каждая входит в свою клемму. Число полувитков подобрано так же, как в плоском виде:
   * жила начинает со стороны своей клеммы и приходит к своей клемме на другом конце.
   */
  function twisted(scene, pair, points, lifts, a, b, chosen) {
    const cls = chosen ? " chosen" : "";
    const side = pair.routing === "side";
    const spots = [a.a.placement, a.b.placement].map((placement) => [strandSpot(scene, a, placement), strandSpot(scene, b, placement)]);
    if (spots.flat().some((spot) => !spot)) return "";
    const corners = corners3d(points, TWIST_WIDTH / 2, spots[0][0].z, spots[1][0].z, side, lifts);
    if (corners.length < 2) return "";
    const line = bent(corners, PAIR_RADIUS);
    let length = 0;
    for (let i = 1; i < line.length; i++) length += span(line[i - 1], line[i]);
    if (length < 0.01) return "";

    // Нормаль к пути в плоскости щита — туда отходит первая жила при `sign` = 1.
    const normal = (from, to) => {
      const size = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
      return [-(to[1] - from[1]) / size, (to[0] - from[0]) / size];
    };
    const starts = [normal(line[0], line[1]), normal(line[line.length - 2], line[line.length - 1])];
    const sideOf = (end) => ((spots[end][0].x - spots[end][1].x) * starts[end][0] >= 0 ? 1 : -1);
    const [first, last] = [sideOf(0), sideOf(1)];
    // Ближайшее к обычному шагу число полувитков нужной чётности.
    const wanted = 2 * length / TWIST_PITCH;
    const halfTurns = first === last ? Math.max(2, Math.round(wanted / 2) * 2) : Math.max(1, Math.round((wanted - 1) / 2) * 2 + 1);
    const tile = 2 * length / halfTurns * PX; // длина витка на этой паре, точки вёрстки
    let html = strips(line, TWIST_WIDTH, null, ` twist${cls}`, { twist: { image: twistTile(a.stroke, b.stroke, first), tile }, shadow: true });

    // Концы: от скрутки каждая жила идёт к своей клемме и входит в неё.
    const ends = [[line[0], line[1], first, 0], [line[line.length - 1], line[line.length - 2], last, 1]];
    for (const [point, inward, sign, end] of ends) {
      const [nx, ny] = starts[end];
      [a, b].forEach((wire, index) => {
        const spot = spots[end][index];
        const shift = (index === 0 ? sign : -sign) * TWIST_AMPLITUDE;
        const from = [point[0] + nx * shift, point[1] + ny * shift, point[2]];
        const z = spot.z ?? point[2];
        // От края устройства наружу — в ту сторону, где начинается скрутка.
        const out = Math.sign(point[1] - spot.edge) || Math.sign(point[1] - inward[1]) || 1;
        const tail = bent([from, [spot.x, spot.edge + out * FAN * 0.45, z], [spot.x, spot.edge, z], [spot.x, spot.y, z]], 3);
        html += strips(tail, STRAND_WIDTH, paintOf(wire.stroke, wire.stripe), cls);
      });
    }
    return html;
  }

  // --- жгуты ------------------------------------------------------------------------

  /**
   * Путь без совпавших точек и без лишних точек на прямой: тогда участки строго
   * чередуются — отвесный, поперечный, отвесный… Если в пути есть косой участок,
   * возвращает `null`: такой путь в жгут не собираем.
   */
  function tidy(points) {
    const clean = [];
    for (const [x, y] of points) {
      const last = clean[clean.length - 1];
      if (last && Math.hypot(x - last[0], y - last[1]) < 0.01) continue;
      const before = clean[clean.length - 2];
      const straight = before && ((Math.abs(before[0] - last[0]) < 0.01 && Math.abs(last[0] - x) < 0.01)
        || (Math.abs(before[1] - last[1]) < 0.01 && Math.abs(last[1] - y) < 0.01));
      if (straight) clean.pop();
      clean.push([x, y]);
    }
    for (let i = 1; i < clean.length; i++) {
      if (Math.min(Math.abs(clean[i][0] - clean[i - 1][0]), Math.abs(clean[i][1] - clean[i - 1][1])) > 0.01) return null;
    }
    return clean;
  }

  /**
   * Собирает провода в жгуты. `items` — провода и пары: ключ, путь из ядра, толщина
   * `body`, `side` — проложен по бокам. Участки у клемм не трогаем; остальные участки,
   * идущие рядом в одну сторону, — один жгут: их дорожки сшиваются в круглый пучок
   * вокруг прежней середины. Дорожки по порядку заполняют столбики пучка, поэтому
   * порядок поперёк жгута сохраняется. Возвращает по ключам новые пути и подъём каждого
   * участка в пучке, а ещё места стяжек.
   */
  function bundled(items) {
    const paths = new Map();
    const lifts = new Map();
    const parts = []; // участки всех путей, кроме крайних
    for (const item of items) {
      const points = tidy(item.points);
      if (!points) continue;
      item.before = points.map((point) => [...point]);
      item.points = points;
      item.lifts = points.slice(1).map(() => 0);
      paths.set(item.key, points);
      lifts.set(item.key, item.lifts);
      for (let s = 1; s < points.length - 2; s++) {
        const [a, b] = [points[s], points[s + 1]];
        const flat = Math.abs(a[1] - b[1]) < Math.abs(a[0] - b[0]);
        const [from, to] = flat ? [a[0], b[0]] : [a[1], b[1]];
        parts.push({ item, s, flat, at: flat ? a[1] : a[0], from: Math.min(from, to), to: Math.max(from, to), group: parts.length });
      }
    }

    // Соседи объединяются в группы; сосед соседа — в той же группе.
    const root = (index) => {
      while (parts[index].group !== index) {
        parts[index].group = parts[parts[index].group].group;
        index = parts[index].group;
      }
      return index;
    };
    for (let i = 0; i < parts.length; i++) {
      for (let j = i + 1; j < parts.length; j++) {
        const [a, b] = [parts[i], parts[j]];
        if (a.flat !== b.flat || a.item.side !== b.item.side) continue;
        const apart = Math.abs(a.at - b.at);
        if (apart < 0.05 || apart > BUNDLE_NEAR) continue;
        if (Math.min(a.to, b.to) - Math.max(a.from, b.from) < BUNDLE_SHARED) continue;
        parts[root(i)].group = root(j);
      }
    }
    const groups = new Map();
    parts.forEach((part, index) => {
      const key = root(index);
      groups.set(key, [...(groups.get(key) || []), part]);
    });

    // Дорожки каждой группы — пучком: столбиками по глубине, столбик к столбику.
    const bundles = [...groups.values()].filter((group) => group.length > 1);
    for (const group of bundles) {
      group.sort((a, b) => a.at - b.at);
      const levels = []; // дорожки группы: где была, толщина, где стала и на сколько поднята
      for (const part of group) {
        let level = levels[levels.length - 1];
        if (!level || part.at - level.was > 0.05) {
          level = { was: part.at, body: 0, now: 0, lift: 0 };
          levels.push(level);
        }
        level.body = Math.max(level.body, part.item.body);
        part.level = level;
      }
      // Пучок примерно круглый: столбиков столько же, сколько проводов в столбике.
      const size = Math.max(...levels.map((level) => level.body)) + BUNDLE_GAP;
      const layers = Math.ceil(levels.length / Math.ceil(Math.sqrt(levels.length)));
      const columns = Math.ceil(levels.length / layers);
      const middle = (levels[0].was + levels[levels.length - 1].was) / 2;
      // На задней стенке пучок лежит на ней; у проводов по бокам — вокруг их глубины.
      const sink = group[0].item.side ? (layers - 1) * size / 2 : 0;
      levels.forEach((level, index) => {
        const column = Math.floor(index / layers);
        // Нечётный столбик сдвинут на полпровода: провода ложатся в ложбинки соседнего.
        const nested = layers > 1 && column % 2 ? 0.5 : 0;
        level.now = middle + (column - (columns - 1) / 2) * size * BUNDLE_ROW;
        level.lift = (index % layers + nested) * size - sink;
      });
      for (const part of group) {
        const axis = part.flat ? 1 : 0;
        part.item.points[part.s][axis] = part.level.now;
        part.item.points[part.s + 1][axis] = part.level.now;
        part.item.lifts[part.s] = part.level.lift;
      }
    }

    // Сдвиг мог вывернуть короткий участок наизнанку — такой путь остаётся как был.
    for (const item of items) {
      if (!item.before) continue;
      const broken = item.before.some((point, index) => {
        if (!index) return false;
        const was = [point[0] - item.before[index - 1][0], point[1] - item.before[index - 1][1]];
        const now = [item.points[index][0] - item.points[index - 1][0], item.points[index][1] - item.points[index - 1][1]];
        const axis = Math.abs(was[0]) > Math.abs(was[1]) ? 0 : 1;
        return Math.sign(was[axis]) !== Math.sign(now[axis]) || Math.abs(now[axis]) < Math.min(1, Math.abs(was[axis]));
      });
      if (!broken) continue;
      item.loose = true;
      paths.set(item.key, item.before);
      lifts.delete(item.key);
    }

    // Стяжки: там, где в жгуте рядом идут хотя бы два провода.
    const ties = [];
    for (const group of bundles) {
      const held = group.filter((part) => !part.item.loose);
      for (const part of held) {
        const [a, b] = [part.item.points[part.s], part.item.points[part.s + 1]];
        const axis = part.flat ? 0 : 1;
        [part.from, part.to] = [Math.min(a[axis], b[axis]), Math.max(a[axis], b[axis])];
      }
      const marks = [...new Set(held.flatMap((part) => [part.from, part.to]))].sort((a, b) => a - b);
      const over = (from, to) => held.filter((part) => part.from <= from + 0.01 && part.to >= to - 0.01);
      const runs = []; // отрезки, где проводов не меньше двух
      for (let i = 1; i < marks.length; i++) {
        if (over(marks[i - 1], marks[i]).length < 2) continue;
        const last = runs[runs.length - 1];
        if (last && Math.abs(last[1] - marks[i - 1]) < 0.01) last[1] = marks[i];
        else runs.push([marks[i - 1], marks[i]]);
      }
      for (const [start, end] of runs) {
        const [from, to] = [start + TIE_MARGIN, end - TIE_MARGIN];
        if (to - from < TIE_MIN) continue;
        const count = Math.max(1, Math.round((to - from) / TIE_STEP));
        for (let k = 0; k < count; k++) {
          const along = from + (to - from) * (k + 0.5) / count;
          const inside = over(along, along);
          ties.push({
            flat: group[0].flat,
            side: group[0].item.side,
            along,
            low: Math.min(...inside.map((part) => part.level.now - part.item.body / 2)),
            high: Math.max(...inside.map((part) => part.level.now + part.item.body / 2)),
            body: Math.max(...inside.map((part) => part.item.body)),
            bottom: Math.min(...inside.map((part) => part.level.lift)),
            top: Math.max(...inside.map((part) => part.level.lift)),
          });
        }
      }
    }
    return { paths, lifts, ties };
  }

  /** Стяжка: лента вокруг жгута и замок сбоку. */
  function tieHtml(tie) {
    // От задней стенки (или чуть ниже проводов, идущих по бокам) до верха пучка.
    const base = tie.side ? RAIL_DEPTH + TERMINAL_DEPTH + tie.bottom - tie.body / 2 - 0.2 : v3.back + 0.1 + (tie.flat ? 0 : CROSS_LIFT);
    const depth = (tie.side ? tie.top - tie.bottom : tie.top) + tie.body + 0.6;
    const across = tie.high - tie.low + 0.4;
    // Лента лежит поперёк проводов: у поперечного жгута она отвесна.
    const band = tie.flat
      ? [tie.along - TIE_WIDTH / 2, tie.low - 0.2, TIE_WIDTH, across]
      : [tie.low - 0.2, tie.along - TIE_WIDTH / 2, across, TIE_WIDTH];
    const head = tie.flat
      ? [tie.along - TIE_HEAD / 2, tie.low - 0.2 - TIE_HEAD, TIE_HEAD, TIE_HEAD]
      : [tie.low - 0.2 - TIE_HEAD, tie.along - TIE_HEAD / 2, TIE_HEAD, TIE_HEAD];
    const box = ([x, y, w, h], z, d) => sides(x, y, z, w, h, d) + face("front", w, h, at(x, y, z + d));
    return `<div class="b3-tie">${box(band, base, depth)}${box(head, base + depth - TIE_HEAD, TIE_HEAD)}</div>`;
  }

  /** Все провода и витые пары щита. Пара — подробно (`v3.twist`) или одним жгутом в два цвета. */
  function wiresHtml(scene, chosen) {
    const parts = [];
    const depth = (end) => v3.ends.get(`${end.placement}\n${end.terminal}`);
    // Клемма нарисована внутри корпуса: столько провода от неё до края устройства не видно.
    const hidden = (end) => {
      const device = scene.devices.find((d) => d.id === end.placement);
      const t = device?.terminals.find((o) => o.label === end.terminal);
      if (!t || (t.side !== "top" && t.side !== "bottom")) return 0;
      return Math.max(0, t.side === "top" ? t.y - device.y : device.y + device.height - t.y);
    };
    const pairBody = v3.twist ? TWIST_WIDTH : STRAND_WIDTH * 2;
    const single = scene.wires.filter((wire) => !wire.pair && wire.path);
    const pairs = scene.pairs.filter((pair) => pair.path);
    const lay = v3.bundles
      ? bundled([
        ...single.map((wire) => ({ key: `wire ${wire.id}`, points: wire.path.points, body: WIRE_WIDTH, side: wire.routing === "side" })),
        ...pairs.map((pair) => ({ key: `pair ${pair.id}`, points: pair.path.points, body: pairBody, side: pair.routing === "side" })),
      ])
      : { paths: new Map(), lifts: new Map(), ties: [] };
    for (const wire of single) {
      const points = lay.paths.get(`wire ${wire.id}`) || wire.path.points;
      parts.push(tube(points, WIRE_WIDTH, paintOf(wire.stroke, wire.stripe), chosen.has(wire.id), depth(wire.a), depth(wire.b), wire.routing === "side", WIRE_RADIUS, wire.id, lay.lifts.get(`wire ${wire.id}`), [hidden(wire.a), hidden(wire.b)]));
    }
    for (const pair of pairs) {
      const points = lay.paths.get(`pair ${pair.id}`) || pair.path.points;
      const [a, b] = pair.wires.map((id) => scene.wires.find((w) => w.id === id));
      if (!a || !b) continue;
      const picked = pair.wires.some((id) => chosen.has(id));
      if (v3.twist) {
        parts.push(twisted(scene, pair, points, lay.lifts.get(`pair ${pair.id}`), a, b, picked));
        continue;
      }
      parts.push(tube(points, pairBody, paintOf(a.stroke, b.stroke, true), picked, depth(a.a), depth(a.b), pair.routing === "side", PAIR_RADIUS, undefined, lay.lifts.get(`pair ${pair.id}`)));
    }
    return parts.join("") + lay.ties.map(tieHtml).join("");
  }

  /**
   * Корпус щита из каталога: задняя стенка, полупрозрачные бока и рамка спереди;
   * дверца не рисуется. Мест реек в карточках пока нет, поэтому корпус ставится
   * по середине реек щита. Глубину задней стенки считает ядро: если известно
   * расстояние от рейки до дверцы — перёд корпуса на нём, иначе стенка в плоскости реек.
   * Возвращает рисунок и занятое место [лево, верх, право, низ].
   */
  function enclosureHtml(e, rails) {
    const xs = rails.flatMap((r) => [r.x, r.x + r.length]);
    const ys = rails.map((r) => r.y);
    const cx = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0;
    const cy = ys.length ? (Math.min(...ys) + Math.max(...ys)) / 2 : 0;
    const { width, height, depth } = e.outer;
    const [left, top] = [cx - width / 2, cy - height / 2];
    const back = v3.back;
    const html = `<div class="b3-box">${face("plate", width, height, at(left, top, back))}${sides(left, top, back, width, height, depth)}${face("rim", width, height, at(left, top, back + depth))}</div>`;
    return { html, place: [left, top, left + width, top + height] };
  }

  /** Рисует щит заново, если что-то изменилось. Зовёт board.js после каждой правки. */
  function draw() {
    if (!v3.on) return;
    const scene = api.scene();
    const rails = api.rails();
    const devices = scene?.devices || [];
    const selected = api.selected();
    const chosen = api.wires();
    const enclosure = api.enclosure();
    const state = JSON.stringify([
      rails,
      devices.map((d) => [d.id, d.family, d.x, d.y, d.width, d.height, Boolean(api.look(d.family)), d.terminals.map((t) => [t.label, t.group, t.side, t.x, t.y])]),
      [...selected],
      enclosure?.id || null,
      scene?.back ?? 0,
      v3.wires ? [v3.twist, v3.marks, v3.bundles, (scene?.wires || []).map((w) => [w.id, w.pair, w.path?.points, w.stroke, w.stripe, w.routing]), (scene?.pairs || []).map((p) => [p.path?.points, p.routing]), [...chosen]] : null,
    ]);
    if (state === v3.shown) return;
    v3.shown = state;
    v3.info.clear();
    v3.ends.clear();
    v3.tubes = [];

    // Монтажная панель: по рейкам и устройствам с полем вокруг.
    const boxes = [
      ...rails.map((r) => [r.x, r.y - RAIL_HEIGHT / 2, r.x + r.length, r.y + RAIL_HEIGHT / 2]),
      ...devices.map((d) => [d.x, d.y, d.x + d.width, d.y + d.height]),
    ];
    if (!boxes.length) {
      world.innerHTML = "";
      $("b3-note").hidden = true;
      return;
    }
    // С корпусом из каталога монтажная панель не нужна: её место занимает его задняя стенка.
    adopt(scene?.shape);
    v3.back = scene?.back ?? 0;
    const box = enclosure ? enclosureHtml(enclosure, rails) : null;
    const margin = box ? 0 : MARGIN;

    if (box) boxes.push(box.place);
    const left = Math.min(...boxes.map((b) => b[0])) - margin;
    const top = Math.min(...boxes.map((b) => b[1])) - margin;
    const right = Math.max(...boxes.map((b) => b[2])) + margin;
    const bottom = Math.max(...boxes.map((b) => b[3])) + margin;
    v3.centre = [(left + right) / 2, (top + bottom) / 2, RAIL_DEPTH + SHOULDER_DEPTH / 2];
    v3.size = [right - left, bottom - top];

    world.innerHTML = (box ? box.html : face("plate", right - left, bottom - top, at(left, top, 0)))
      + rails.map(railHtml).join("")
      + devices.map((d) => deviceHtml(d, rails.find((r) => r.id === d.rail), selected.has(d.id))).join("")
      + (v3.wires && scene ? wiresHtml(scene, chosen) : "");

    const unknown = devices.filter((d) => {
      const seen = api.look(d.family);
      return seen && typeof seen.card?.body?.value?.depth !== "number";
    }).map((d) => d.id);
    const notes = [];
    if (unknown.length) notes.push(`Глубины нет в карточке, корпус устройства показан условно: ${unknown.join(", ")}.`);
    if (enclosure) {
      notes.push(`Корпус ${enclosure.manufacturer} ${enclosure.series} ${enclosure.article}${enclosure.rails.length ? "" : ": мест реек в карточке нет, корпус поставлен по середине реек щита"}.`);
      if (rails.length !== enclosure.rows) notes.push(`Рядов в корпусе ${enclosure.rows}, реек на щите ${rails.length}.`);
      if (rails.some((r) => r.length > enclosure.outer.width)) notes.push("Рейки щита длиннее корпуса.");
    }
    $("b3-note").hidden = !notes.length;
    $("b3-note").innerHTML = notes.map(esc).join("<br>");
    applyView();
  }

  /** Ставит щит перед глазами: сдвиг, масштаб, повороты, середина щита — в середине окна. */
  function applyView() {
    const [cx, cy, cz] = v3.centre;
    world.style.transform = `translate(${v3.x}px,${v3.y}px) scale(${v3.k}) rotateX(${-v3.pitch}deg) rotateY(${v3.yaw}deg) ${at(-cx, -cy, -cz)}`;
    // Полоски проводов доворачиваются к глазу не чаще раза за кадр.
    if (v3.tubes.length && !v3.frame) v3.frame = requestAnimationFrame(faceTubes);
  }

  /** Щит целиком в окне, с заданного направления. */
  function fit(view) {
    if (view) Object.assign(v3, view);
    const box = stage.getBoundingClientRect();
    const [w, h] = v3.size;
    v3.k = Math.max(0.05, Math.min(box.width / (w * PX), box.height / (h * PX)) * 0.82);
    v3.x = 0;
    v3.y = 0;
    applyView();
  }

  function toggle() {
    v3.on = !v3.on;
    stage.hidden = !v3.on;
    button.classList.toggle("active", v3.on);
    if (!v3.on) return;
    v3.shown = "";
    draw();
    fit();
  }

  // --- мышь ----------------------------------------------------------------------

  stage.addEventListener("pointerdown", (event) => {
    if (event.target.closest(".b3-bar")) return;
    const turn = event.button === 0 && !event.shiftKey;
    v3.drag = { turn, x: event.clientX, y: event.clientY, moved: 0, device: event.target.closest("[data-device]")?.dataset.device || null };
    stage.setPointerCapture(event.pointerId);
    stage.classList.add("dragging");
    event.preventDefault();
  });

  stage.addEventListener("pointermove", (event) => {
    const drag = v3.drag;
    if (!drag) {
      const id = event.target.closest?.("[data-device]")?.dataset.device;
      $("b3-info").textContent = (id && v3.info.get(id))
        || "Левая кнопка — вращать, правая или Shift — двигать, колесо — масштаб, щелчок — выбрать.";
      return;
    }
    const [dx, dy] = [event.clientX - drag.x, event.clientY - drag.y];
    drag.x = event.clientX;
    drag.y = event.clientY;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    if (drag.turn) {
      // Сзади смотреть не на что: повороты ограничены.
      v3.yaw = Math.max(-85, Math.min(85, v3.yaw + dx * 0.4));
      v3.pitch = Math.max(-85, Math.min(85, v3.pitch + dy * 0.4));
    } else {
      v3.x += dx;
      v3.y += dy;
    }
    applyView();
  });

  function release(event) {
    const drag = v3.drag;
    if (!drag) return;
    v3.drag = null;
    stage.classList.remove("dragging");
    // Короткое нажатие без движения — щелчок: выбираем устройство под мышью.
    if (event.type === "pointerup" && drag.turn && drag.moved < 5 && drag.device) api.pick(drag.device);
  }
  stage.addEventListener("pointerup", release);
  stage.addEventListener("pointercancel", release);
  stage.addEventListener("contextmenu", (event) => event.preventDefault());

  stage.addEventListener("wheel", (event) => {
    event.preventDefault();
    const k = Math.max(0.05, Math.min(6, v3.k * (event.deltaY < 0 ? 1.15 : 1 / 1.15)));
    // Точка под мышью остаётся на месте.
    const box = stage.getBoundingClientRect();
    const [mx, my] = [event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2];
    v3.x = mx - (mx - v3.x) * (k / v3.k);
    v3.y = my - (my - v3.y) * (k / v3.k);
    v3.k = k;
    applyView();
  }, { passive: false });

  stage.querySelector(".b3-bar").addEventListener("click", (event) => {
    const view = event.target.closest("[data-view]")?.dataset.view;
    if (view) fit(view === "front" ? FRONT_VIEW : ANGLE_VIEW);
  });
  $("b3-wires").addEventListener("click", () => {
    v3.wires = !v3.wires;
    $("b3-wires").classList.toggle("active", v3.wires);
    draw();
  });
  $("b3-wires").classList.add("active");
  $("b3-bundles").addEventListener("click", () => {
    v3.bundles = !v3.bundles;
    $("b3-bundles").classList.toggle("active", v3.bundles);
    draw();
  });
  $("b3-bundles").classList.add("active");
  $("b3-marks").addEventListener("click", () => {
    v3.marks = !v3.marks;
    $("b3-marks").classList.toggle("active", v3.marks);
    draw();
  });
  $("b3-marks").classList.add("active");
  $("b3-twist").addEventListener("click", () => {
    v3.twist = !v3.twist;
    $("b3-twist").classList.toggle("active", v3.twist);
    draw();
  });
  $("b3-twist").classList.add("active");
  button.addEventListener("click", toggle);
  $("bd-fit").addEventListener("click", () => { if (v3.on) fit(); });

  window.polusBoard3d = { draw };
})();
