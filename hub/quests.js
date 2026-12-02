// Задания на неделю и месяц (04.10.2026). Библиотека — hub/quests.json.
// Срок — по коло (kolo.js): неделя = 10 дней, месяц = 30 дней (13-й месяц — одна короткая неделя 5–6 дней);
// закрываются сами по сроку. В коротком сроке цели «само» уменьшаются пропорционально.
// Награда — только если закрыты ВСЕ задания срока. auto-задания считаются из ежедневных (событие hub:dailies).

import { koloDate, MONTH_DAYS, WEEK_DAYS } from "./kolo.js";
import { needAnketa, openAnketa } from "./anketa.js";
import { withDailiesLock } from "./diary.js";

const KEY = "gibrid.quests.v1";
const DAY_MS = 86_400_000;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function fmtText(str, vars) {
  return String(str).replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
}

function periodKeys(now = koloDate()) {
  return { week: `${now.year}-${now.month}-${now.week}`, month: `${now.year}-${now.month}`, weekNo: now.week, now };
}

function load() {
  try {
    return JSON.parse(window.localStorage.getItem(KEY) ?? "null") ?? {};
  } catch {
    return {};
  }
}

export function savedPeriodBonus(kind, key, legacyExp) {
  const state = load();
  const current = state[kind];
  if (current?.key === key) return current.bonusAmount ?? (current.bonusGiven ? legacyExp : 0);
  return state.history?.findLast((period) => period.kind === kind && period.key === key)?.bonusAmount;
}

function save(state) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // хранилище недоступно — прогресс до перезагрузки
  }
}

// Новый срок — отметки обнуляются (неделя/месяц закрываются сами).
function roll(state) {
  const keys = periodKeys();
  for (const kind of ["week", "month"]) {
    if (state[kind]?.key !== keys[kind]) {
      if (state[kind]) {
        state.history ??= [];
        const previous = state[kind];
        const bonusAmount = previous.bonusAmount ?? (previous.bonusGiven ? undefined : 0);
        state.history.push({ kind, key: previous.key, manual: previous.manual, bonus: previous.bonusGiven, bonusAmount });
        state.history = state.history.slice(-100);
      }
      state[kind] = { key: keys[kind], manual: [], bonusGiven: false };
    }
  }
  return state;
}

function parseDayKey(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

// Дни дейликов (история + сегодня) с датой коло.
function dailyDays(d) {
  if (!d) return [];
  const days = (d.history ?? []).map((h) => ({ ...h, kolo: koloDate(parseDayKey(h.day)) }));
  const attrs = {};
  for (const id of d.doneIds ?? []) {
    const attr = d.tasks.find((t) => t.id === id)?.attr;
    if (attr) attrs[attr] = (attrs[attr] ?? 0) + 1;
  }
  days.push({ day: d.day, done: d.done, attrs, gains: d.dayGains, closedBy: d.closed ? "player" : null, kolo: koloDate() });
  return days;
}

function inPeriod(kind, k, now) {
  if (k.year !== now.year || k.month !== now.month) return false;
  return kind === "month" || k.week === now.week;
}

// длина срока и цель «само» (в коротком 13-м месяце цель уменьшается пропорционально)
function periodLen(kind, now) {
  return kind === "week" ? now.weekLen : now.monthLen;
}
function targetOf(task, kind, now) {
  const base = kind === "week" ? WEEK_DAYS : MONTH_DAYS;
  const len = periodLen(kind, now);
  return len < base ? Math.max(1, Math.ceil((task.auto.target * len) / base)) : task.auto.target;
}
// название с подстановкой: {n} — цель, {of} — дней в сроке
function nameOf(task, kind, now) {
  return task.auto ? task.name.replace("{n}", String(targetOf(task, kind, now))).replace("{of}", String(periodLen(kind, now))) : task.name;
}

function progressOf(task, kind, days, manual, now) {
  if (!task.auto) return { cur: manual.includes(task.id) ? 1 : 0, target: 1 };
  const list = days.filter((x) => inPeriod(kind, x.kolo, now));
  let cur = 0;
  if (task.auto.type === "daysClosed") cur = list.filter((x) => x.closedBy === "player").length;
  if (task.auto.type === "daysWithAttr") cur = list.filter((x) => task.auto.attrs.some((a) => (x.attrs?.[a] ?? 0) > 0)).length;
  const target = targetOf(task, kind, now);
  return { cur: Math.min(cur, target), target };
}

export function initQuests(ctx, getDailies) {
  const lib = ctx.quests;
  const t = ctx.texts.quests;
  const state = roll(load());
  save(state);
  let tab = "week";
  let openNode = null;

  function compute() {
    const daily = getDailies();
    const days = dailyDays(daily);
    const { now } = periodKeys();
    const out = {};
    for (const kind of ["week", "month"]) {
      const tasks = lib[kind].tasks.filter((x) => x.attr !== "dev");
      const rows = lib[kind].tasks.map((task) => ({ task, ...progressOf(task, kind, days, state[kind].manual, now) }));
      const done = rows.filter((r) => r.task.attr !== "dev" && r.cur >= r.target).length;
      const earned = days
        .filter((day) => day.closedBy && inPeriod(kind, day.kolo, now))
        .reduce((sum, day) => sum + (day.gains
          ? Object.values(day.gains).reduce((total, amount) => total + amount, 0)
          : (day.done ?? 0) * (daily?.reward ?? 5)), 0);
      out[kind] = { rows, done, total: tasks.length, earned };
    }
    return out;
  }

  // Сумма бонуса следует за опытом закрытых дней периода. Старые выплаченные награды сохраняем.
  function settleBonus(p) {
    const changes = [];
    for (const kind of ["week", "month"]) {
      const current = state[kind];
      const bonus = lib[kind].bonus;
      const all = p[kind].done === p[kind].total;
      if (current.bonusGiven && current.bonusAmount === undefined) {
        current.legacyBonus = true;
        current.bonusAmount = bonus.legacyExp;
      }
      const target = all ? (current.legacyBonus ? bonus.legacyExp : Math.round(p[kind].earned * bonus.percent / 100)) : 0;
      const amount = target - (current.bonusAmount ?? 0);
      current.bonusGiven = all;
      current.bonusAmount = target;
      if (!all) current.legacyBonus = false;
      if (amount) changes.push({ kind, amount, reason: amount > 0 ? t.bonusToast[kind] : t.bonusBack });
    }
    save(state);
    for (const detail of changes) document.dispatchEvent(new CustomEvent("hub:add-exp", { detail }));
  }

  function refresh() {
    if (roll(state)) save(state);
    const p = compute();
    settleBonus(p);
    // для очков пути: сколько недель/месяцев закрыто целиком в этом сезоне (год коло)
    const year = `${periodKeys().now.year}-`;
    const full = (kind) =>
      (state.history ?? []).filter((h) => h.kind === kind && h.bonus && h.key.startsWith(year)).length + (state[kind].bonusGiven ? 1 : 0);
    document.dispatchEvent(new CustomEvent("hub:quests", { detail: { weekDone: p.week.done, weekTotal: p.week.total, monthDone: p.month.done, monthTotal: p.month.total, fullWeeks: full("week"), fullMonths: full("month") } }));
    if (openNode?.isConnected && tab === "day" && openNode.classList.contains("qb-day")) {
      const counts = { day: dayCount(), week: `${p.week.done}/${p.week.total}`, month: `${p.month.done}/${p.month.total}` };
      for (const button of openNode.querySelectorAll(".qb-tab")) {
        button.textContent = t.tabs[button.dataset.kind];
        button.setAttribute("aria-label", `${button.textContent} · ${counts[button.dataset.kind]}`);
      }
    } else if (openNode?.isConnected) render(openNode, p);
  }

  // 17.10 (автор): день, неделя и месяц — одно окно на одном фоне. Вкладка «День» — та же доска ежедневок из хаба (hub.js),
  // она на время переезжает сюда и возвращается на место, когда окно закрыли или выбрали другую вкладку.
  let boardHome = null;
  let dayBoard = null;
  function dailiesBoard() {
    dayBoard ??= document.querySelector(".dailies-board");
    return dayBoard;
  }
  function returnBoard() {
    const board = dailiesBoard();
    if (!board || !boardHome || !board.classList.contains("in-quests")) return;
    board.classList.remove("in-quests");
    board.hidden = true;
    boardHome.append(board);
  }
  function dayCount() {
    const meta = document.querySelector(".dailies-meta")?.textContent ?? "";
    const m = meta.match(/(\d+)\s*\S+\s*(\d+)/);
    return m ? `${m[1]}/${m[2]}` : "";
  }

  function render(node, p = compute()) {
    const { now, weekNo } = periodKeys();
    returnBoard();
    node.replaceChildren();
    node.classList.toggle("qb-day", tab === "day");
    node.closest(".modal-quests")?.classList.toggle("modal-quests-day", tab === "day");
    const top = el("div", "qb-top");
    const tabs = el("div", "qb-tabs");
    for (const kind of ["day", "week", "month"]) {
      const count = kind === "day" ? dayCount() : `${p[kind].done}/${p[kind].total}`;
      const label = count ? `${t.tabs[kind]} · ${count}` : t.tabs[kind];
      const b = el("button", `qb-tab${tab === kind ? " on" : ""}`, tab === "day" ? t.tabs[kind] : label);
      b.type = "button";
      b.dataset.kind = kind;
      b.setAttribute("aria-label", label);
      b.addEventListener("click", () => {
        if (tab === kind) return;
        tab = kind;
        render(node);
      });
      tabs.append(b);
    }
    const term = el("div", "qb-term");
    if (tab === "day") {
      term.append(el("b", "", fmtText(t.dayTerm, { d: now.wday, w: weekNo })));
    } else {
      const left = tab === "week" ? now.weekLen - now.wday : now.monthLen - now.day;
      term.append(el("b", "", tab === "week" ? `${weekNo} ${t.weekWord}` : `${now.month} ${t.monthWord}`), el("span", "", ` · ${t.left} ${left} ${t.daysShort}`));
    }
    top.append(tabs, term);
    node.append(top);
    if (tab === "day") {
      const board = dailiesBoard();
      if (board) {
        if (!board.classList.contains("in-quests")) boardHome = board.parentElement;
        board.classList.add("in-quests");
        board.hidden = false;
        node.append(board);
      }
      return;
    }

    const list = el("div", "qb-list");
    for (const { task, cur, target } of p[tab].rows) {
      const dev = task.attr === "dev";
      const done = !dev && cur >= target;
      const row = el(task.auto || dev ? "div" : "label", `qb-row${done ? " done" : ""}${dev ? " dev" : ""}`);
      if (!task.auto) {
        const check = el("input");
        check.type = "checkbox";
        check.checked = done;
        check.disabled = dev;
        const period = tab;
        check.addEventListener("change", () => {
          const checked = check.checked;
          void withDailiesLock(() => {
            const m = state[period].manual;
            state[period].manual = checked ? [...new Set([...m, task.id])] : m.filter((id) => id !== task.id);
            save(state);
            refresh();
          });
        });
        row.append(check);
      } else row.append(el("span", `qb-auto-ck${done ? " on" : ""}`, done ? "✓" : ""));
      row.append(el("span", "qb-name", nameOf(task, tab, now)));
      if (task.attr) row.append(el("span", `dailies-tag tag-${task.attr}`, ctx.texts.dailies.attrShort[task.attr]));
      if (target > 1) {
        const bar = el("span", "qb-bar");
        const fill = el("i");
        fill.style.width = `${(cur / target) * 100}%`;
        bar.append(fill);
        row.append(bar, el("span", "qb-prog", `${cur} / ${target}`));
      }
      list.append(row);
    }
    node.append(list);

    const bonus = el("div", `qb-bonus${state[tab].bonusGiven ? " got" : ""}`);
    bonus.append(el("span", "", t.bonusLabel[tab]), el("b", "", state[tab].bonusGiven ? `${t.bonusGot} · ${state[tab].bonusAmount}` : lib[tab].bonus.text), el("small", "qb-bonus-note", t.bonusNote));
    node.append(bonus);
    node.append(el("h3", "qb-period-title", t.periodTitle[tab]));
  }

  document.addEventListener("hub:dailies", refresh);
  window.setInterval(refresh, 60_000);
  refresh();

  document.addEventListener("hub:modal-closed", returnBoard);

  function show(which) {
    if (which === "day" || which === "week" || which === "month") tab = which;
    openNode = el("div", "quests-board");
    render(openNode);
    // 17.10: живописный фон от ChatGPT (доска путника) — живое лежит на нарисованных табличках и строках
    ctx.modal.showNode(t.title, openNode, tab === "day" ? "modal-art modal-quests modal-quests-day" : "modal-art modal-quests");
  }

  return {
    open(which) {
      if (needAnketa()) return openAnketa(ctx, { onComplete: () => show("day") });
      show(which);
    },
  };
}
