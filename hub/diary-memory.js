import { DAILIES_KEY, withDailiesLock } from "./diary.js";
import { koloDate } from "./kolo.js";

export const DIARY_MEMORY_CLEARED = "hub:diary-memory-cleared";
const pending = new WeakMap();

function parseSave(raw) {
  try { return JSON.parse(raw); } catch { return null; }
}

export function diaryMemoryGeneration(raw) {
  return parseSave(raw)?.diaryMemory?.generation ?? 0;
}

export function rememberDiaryFact(state, fact, day = state.day, now = new Date()) {
  const [year, month, date] = String(day).split("-").map(Number);
  const localDay = new Date(year, month - 1, date);
  if (!Number.isFinite(localDay.getTime())) return;
  const list = pending.get(state) ?? [];
  list.push({ day, localDay, at: now.toISOString(), fact });
  pending.set(state, list);
}

function repeats(events, fact) {
  if (fact.type === "card-taken") {
    return events.some((event) => event.type === "card-taken" && event.power === fact.power);
  }
  if (fact.type === "day-closed" || fact.type === "day-reopened") {
    return events.findLast((event) => event.type === "day-closed" || event.type === "day-reopened")?.type === fact.type;
  }
  if (fact.type === "power-level") {
    const last = events.findLast((event) => event.type === fact.type && event.power === fact.power);
    return last?.from === fact.from && last?.to === fact.to;
  }
  const last = events.findLast((event) => event.type === fact.type && event.task === fact.task);
  if (fact.type === "task-selected") return last?.selected === fact.selected;
  return last?.marked === fact.marked && last?.sets === fact.sets;
}

function completedDay(fact, events) {
  const { active, ...result } = fact;
  const selected = new Set();
  for (const event of events) {
    if (event.type === "card-taken") {
      for (const task of event.tasks) selected.add(task);
    } else if (event.type === "task-selected") {
      if (event.selected) selected.add(event.task);
      else selected.delete(event.task);
    }
  }
  const done = new Set(result.completed.map((task) => task.id));
  return { ...result, unfinished: active.filter((task) => selected.has(task.id) && !done.has(task.id)) };
}

function appendFacts(memory, list) {
  const days = { ...memory?.days };
  for (const { day, localDay, at, fact } of list) {
    const previous = days[day];
    const events = previous?.events ?? [];
    if (repeats(events, fact)) continue;
    if (fact.type === "day-closed" && fact.mode === "midnight" && !events.length && !fact.completed.length) continue;
    const { year, month, day: dayOfMonth, week, wday } = previous?.kolo ?? koloDate(localDay);
    const kolo = { year, month, day: dayOfMonth, week, wday };
    const order = fact.type === "card-taken"
      ? { order: events.filter((event) => event.type === "card-taken").length + 1 }
      : {};
    const recorded = fact.type === "day-closed" ? completedDay(fact, events) : fact;
    days[day] = { kolo, events: [...events, { at, ...recorded, ...order }] };
  }
  return { generation: memory?.generation ?? 0, days };
}

// Вызывается внутри той же блокировки, что и обычное сохранение и списания Ежедневника.
export function saveDailiesWithMemory(storage, state, raw) {
  const previous = parseSave(raw)?.diaryMemory;
  const list = pending.get(state);
  const currentGeneration = state.diaryMemory?.generation ?? 0;
  if (currentGeneration !== (previous?.generation ?? 0)) {
    pending.delete(state);
    return false;
  }
  const next = list?.length ? appendFacts(previous, list) : previous;
  const write = (value) => {
    const snapshot = { ...state, diaryMemory: value };
    storage.setItem(DAILIES_KEY, JSON.stringify(snapshot));
    if (value) state.diaryMemory = value;
    else delete state.diaryMemory;
  };
  try {
    write(next);
  } catch (error) {
    if (next === previous || error?.name !== "QuotaExceededError") throw error;
    // Если журнал больше не помещается, сохранить игровой результат и попробовать дописать факты при следующей записи.
    write(previous);
    return true;
  }
  pending.delete(state);
  return true;
}

export function readDiaryMemory(storage = window.localStorage) {
  const { days = {} } = parseSave(storage.getItem(DAILIES_KEY))?.diaryMemory ?? {};
  return days;
}

export function clearDiaryMemory(storage = window.localStorage) {
  return withDailiesLock(() => {
    const saved = parseSave(storage.getItem(DAILIES_KEY));
    if (!saved?.flasks) return false;
    const diaryMemory = { generation: (saved.diaryMemory?.generation ?? 0) + 1, days: {} };
    storage.setItem(DAILIES_KEY, JSON.stringify({ ...saved, diaryMemory }));
    globalThis.document?.dispatchEvent(new CustomEvent(DIARY_MEMORY_CLEARED, { detail: diaryMemory }));
    return true;
  });
}

export function forgetPendingDiaryFacts(state, memory) {
  pending.delete(state);
  state.diaryMemory = memory;
}
