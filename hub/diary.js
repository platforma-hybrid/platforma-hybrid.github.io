// Взносы Ежедневника хранятся вместе с балансом в сохранении заданий.
export const DAILIES_KEY = "gibrid.dailies.v1";
let insideDailiesLock = false;

export async function withDailiesLock(operation, required = false) {
  // Синхронное сохранение внутри уже заблокированного обработчика.
  if (insideDailiesLock) return operation();
  const locks = globalThis.navigator?.locks;
  if (locks) return locks.request(DAILIES_KEY, () => {
    insideDailiesLock = true;
    try {
      return operation();
    } finally {
      insideDailiesLock = false;
    }
  });
  if (required) return "unavailable";
  return operation();
}

const isPositiveXp = (value) => Number.isSafeInteger(value) && value > 0;

export function diaryProgress(diary, configuredCost) {
  const cost = diary?.costXp ?? configuredCost;
  const transfers = diary?.transfers ?? [];
  if (!isPositiveXp(cost) || !Array.isArray(transfers) ||
      transfers.some((entry) => !isPositiveXp(entry?.amount))) return null;

  const total = transfers.reduce((sum, entry) => sum + entry.amount, 0);
  if (!Number.isSafeInteger(total) || total > cost) return null;
  const remaining = cost - total;
  return { cost, total, remaining, level: remaining === 0 ? 2 : 1 };
}

export function prepareDiaryTransfer(state, configuredCost, request, day) {
  const progress = diaryProgress(state.diary, configuredCost);
  if (!progress || progress.level !== 1 || request.total !== progress.total ||
      request.cost !== progress.cost) return "changed";
  if (!isPositiveXp(request.amount) || request.amount > progress.remaining) return "invalid";
  if (!Number.isSafeInteger(state.wallet) || request.amount > state.wallet) return "balance";

  return {
    wallet: state.wallet - request.amount,
    diary: {
      costXp: progress.cost,
      transfers: [...(state.diary?.transfers ?? []), { day, amount: request.amount }],
    },
  };
}

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => values[key]);
const roman = (level) => level === 2 ? "II" : "I";

export function createDiary({ texts, cost, readState, transfer }) {
  const entry = el("button", "diary-entry");
  entry.type = "button";
  entry.setAttribute("aria-haspopup", "dialog");
  const label = el("strong", "diary-entry-title");
  const summary = el("span", "diary-entry-summary");
  const totalLabel = el("span");
  const bar = el("progress", "diary-progress");
  bar.setAttribute("aria-label", texts.progressLabel);
  summary.append(totalLabel, bar);
  entry.append(label, summary, el("span", "diary-entry-open", texts.open));

  const dialog = el("dialog", "diary-dialog");
  dialog.setAttribute("aria-labelledby", "diary-title");
  const close = el("button", "diary-close", "×");
  close.type = "button";
  close.setAttribute("aria-label", texts.close);
  const kicker = el("p", "diary-kicker");
  const title = el("h2");
  title.id = "diary-title";
  title.tabIndex = -1;
  const content = el("div", "diary-content");
  const feedback = el("p", "diary-feedback");
  feedback.setAttribute("role", "status");
  feedback.hidden = true;
  dialog.append(close, kicker, title, content, feedback);

  let busy = false;
  const status = (reason) => {
    feedback.hidden = !reason;
    feedback.textContent = reason ? texts.errors[reason] ?? texts.errors.storage : "";
  };
  const readProgress = () => diaryProgress(readState().diary, cost);
  const refresh = () => {
    const progress = readProgress();
    entry.hidden = !progress;
    if (!progress) return;
    label.textContent = fill(texts.level, { level: roman(progress.level) });
    totalLabel.textContent = progress.level === 2 ? texts.opened : fill(texts.transferred, progress);
    bar.hidden = progress.level === 2;
    bar.max = progress.cost;
    bar.value = progress.total;
  };
  const button = (text, kind = "primary") => {
    const node = el("button", `diary-${kind}`, text);
    node.type = "button";
    return node;
  };
  const frame = (progress, heading) => {
    kicker.textContent = fill(texts.level, { level: roman(progress.level) });
    title.textContent = heading;
    content.replaceChildren();
    status("");
  };
  const progressBox = (progress) => {
    const box = el("div", "diary-progress-box");
    const line = el("div", "diary-line");
    line.append(el("strong", "", fill(texts.transferred, progress)), el("span", "", fill(texts.remaining, progress)));
    const track = el("progress", "diary-progress");
    track.max = progress.cost;
    track.value = progress.total;
    track.setAttribute("aria-label", texts.progressLabel);
    box.append(line, track, el("p", "diary-muted", fill(texts.requirement, progress)));
    return box;
  };

  function showUpgrade(progress) {
    frame(progress, texts.upgraded);
    content.append(el("p", "", texts.afterUpgrade));
  }

  function showTransfer(progress) {
    const available = Math.max(0, Math.min(progress.remaining, readState().wallet));
    frame(progress, available === progress.remaining ? texts.upgradeTitle : texts.progressTitle);
    const form = el("form", "diary-controls");
    const inputLabel = el("label", "", texts.amount);
    const input = el("input");
    Object.assign(input, { type: "number", min: 1, max: available, step: 1, required: true,
      value: available ? String(available) : "", disabled: !available });
    inputLabel.append(input, el("span", "", texts.xp));
    const next = button(texts.next);
    next.type = "submit";
    next.disabled = !available;
    form.append(inputLabel, next);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!input.reportValidity() || !isPositiveXp(input.valueAsNumber)) return;
      showConfirm(progress, input.valueAsNumber);
      title.focus();
    });
    content.append(el("p", "", texts.invitation), progressBox(progress), form);
    if (!available) status("balance");
  }

  function showConfirm(progress, amount) {
    frame(progress, fill(texts.confirmTitle, { amount }));
    const line = el("div", "diary-progress-box diary-line");
    line.append(el("strong", "", texts.after), el("span", "", fill(texts.amountOf, {
      total: progress.total + amount, cost: progress.cost,
    })));
    const actions = el("div", "diary-actions");
    const back = button(texts.back, "secondary");
    const confirm = button(amount === progress.remaining ? texts.confirmFinal : fill(texts.confirmAmount, { amount }));
    back.addEventListener("click", () => {
      show();
      title.focus();
    });
    confirm.addEventListener("click", async () => {
      if (busy) return;
      busy = confirm.disabled = back.disabled = close.disabled = true;
      let result;
      try {
        result = await transfer({ amount, total: progress.total, cost: progress.cost });
      } catch {
        result = "storage";
      } finally {
        busy = confirm.disabled = back.disabled = close.disabled = false;
      }
      if (result === "ok") {
        show();
        title.focus();
      } else {
        status(result);
      }
    });
    actions.append(back, confirm);
    content.append(line, el("p", "diary-muted", fill(texts.irreversible, { amount })), actions);
  }

  function show() {
    const progress = readProgress();
    if (!progress) return false;
    if (progress.level === 2) showUpgrade(progress);
    else showTransfer(progress);
    return true;
  }
  entry.addEventListener("click", () => {
    if (!show()) return;
    if (!dialog.isConnected) document.body.append(dialog);
    dialog.showModal();
    title.focus();
  });
  close.addEventListener("click", () => { if (!busy) dialog.close(); });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") event.stopPropagation();
  });
  dialog.addEventListener("cancel", (event) => {
    if (busy) event.preventDefault();
  });
  dialog.addEventListener("close", () => entry.focus());
  refresh();
  return { entry, refresh };
}
