// Страница без сервера: ядро (panel_web.wasm) работает прямо в браузере.
// Щит и правленные карточки хранятся в памяти браузера (localStorage) и никуда
// не отправляются. Этот файл есть только в сборке `panel site`.

"use strict";

window.polusWeb = (() => {
  const BOARD = "polus.board";
  const CARD = "polus.card.";
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const arts = new Map(); // файл рисунка → обещание текста
  let core = null;
  let available = new Set(); // какие рисунки есть на сайте
  let warned = false;

  // Метка сборки — хвост адреса этого файла (`web.js?v=…`), её ставит `panel site`.
  // С ней же запрашиваются остальные файлы: после новой публикации браузер берёт их
  // заново, а не из своего запаса.
  const BUILD = document.currentScript ? new URL(document.currentScript.src).search : "";

  async function load(path) {
    const response = await fetch(path + BUILD);
    if (!response.ok) throw new Error(`не загрузился файл ${path}`);
    return response;
  }

  /** Просьба ядру: кладём текст в его память, читаем ответ оттуда же. Ответ — байты. */
  function askBytes(command, body) {
    const head = encoder.encode(command);
    const tail = encoder.encode(body);
    let good;
    try {
      const at = core.input(head.length + tail.length);
      // Память могла вырасти — берём её заново после каждого вызова.
      const memory = new Uint8Array(core.memory.buffer);
      memory.set(head, at);
      memory.set(tail, at + head.length);
      good = core.call(head.length);
    } catch (error) {
      console.error(error);
      throw new Error("в ядре произошёл сбой — обновите страницу и расскажите, что делали");
    }
    const from = core.output();
    const bytes = new Uint8Array(core.memory.buffer).slice(from, from + core.output_length());
    if (!good) throw new Error(decoder.decode(bytes));
    return bytes;
  }

  /** Просьба с ответом-текстом (почти все ответы — JSON). */
  const ask = (command, body) => decoder.decode(askBytes(command, body));

  function keep(key, text) {
    try {
      localStorage.setItem(key, text);
    } catch (error) {
      console.error(error);
      if (!warned) window.alert("Браузер не сохраняет данные. Не закрывайте страницу, пока не скачаете файл щита.");
      warned = true;
    }
  }

  function kept(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  async function start() {
    const [data, wasm] = await Promise.all([
      load("data.json").then((r) => r.json()), load("panel_web.wasm").then((r) => r.arrayBuffer()),
    ]);
    core = (await WebAssembly.instantiate(wasm)).instance.exports;
    available = new Set(data.arts);
    ask("start", JSON.stringify(data.start));
    try {
      for (const key of Object.keys(localStorage).filter((k) => k.startsWith(CARD))) {
        // Карточка могла остаться от прежней версии — тогда берём новую.
        try { ask("load_card", localStorage.getItem(key)); } catch (error) { console.warn(key, error.message); }
      }
    } catch (error) {
      console.warn(error);
    }
    const stored = kept(BOARD);
    if (stored) {
      try {
        ask("load_board", stored);
        return;
      } catch (error) {
        // Не теряем щит, который эта версия не понимает.
        console.warn(error.message);
        keep(`${BOARD}.old`, stored);
      }
    }
    ask("load_board", await demo());
  }

  const demo = async () => (await load("demo.board.json")).text();

  function art(file) {
    if (!available.has(file)) return null;
    if (!arts.has(file)) arts.set(file, load(`art/${file}`).then((r) => r.text()).catch(() => null));
    return arts.get(file);
  }

  const ready = start();
  ready.catch(() => { /* причину покажет первая просьба */ });

  async function call(command, body) {
    await ready;
    const text = ask(command, body);
    if (command === "cards") {
      const answer = JSON.parse(text);
      if (!answer.card) return text;
      if (!body.startsWith('{"open"')) keep(CARD + answer.card.id, JSON.stringify(answer.card));
      answer.art = answer.card.art ? await art(answer.card.art.file) : null;
      return JSON.stringify(answer);
    }
    const showing = body.startsWith('{"preview"') || body === '"open"';
    if (command === "load_board" || (command === "board" && !showing)) {
      const { board } = JSON.parse(text);
      if (board) keep(BOARD, JSON.stringify(board));
    }
    return text;
  }

  /** Отдаёт человеку файл: браузер его скачивает. */
  function download(parts, type, board, ending) {
    const link = document.createElement("a");
    const url = URL.createObjectURL(new Blob(parts, { type }));
    link.href = url;
    link.download = `${board.name.replace(/[^\p{L}\p{N} _-]+/gu, "_") || "щит"}.${ending}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const save = (board) => download([`${JSON.stringify(board, null, 2)}\n`], "application/json", board, "board.json");

  /** Кабельный журнал открытого щита: ядро собирает XLSX, браузер скачивает. */
  async function journal(board) {
    await ready;
    download([askBytes("journal", "ru")], "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", board, "journal.xlsx");
  }

  /** Текст выбранного файла; `null` — человек передумал. */
  function pick() {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".json,application/json";
      input.addEventListener("change", () => resolve(input.files[0] ? input.files[0].text() : null));
      input.addEventListener("cancel", () => resolve(null));
      input.click();
    });
  }

  // Раздела «Щит» здесь нет: он читает файл проекта TOML с компьютера.
  document.querySelector('.modes [data-mode="panel"]').remove();
  document.querySelector(".modes").insertAdjacentHTML("afterend",
    '<span class="muted" style="font-size:12px">пробная версия · данные хранятся только в этом браузере</span>');

  // Чьи рисунки устройств показаны на странице: подпись об источнике.
  const credit = () => ([...available].some((file) => file.startsWith("vendor/wirenboard/")) ? "Рисунки устройств — Wiren Board." : "");

  return { call, save, pick, demo, journal, credit };
})();
