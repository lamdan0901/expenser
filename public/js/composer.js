// Fast capture composer: direction, name, amount (in whole thousands), comment
// and date chip. Enter in a single-line field POSTs the entry, then the caller
// prepends the saved row — the month is never refetched for a new entry.
import { ApiError, createDebtEntry, createEntry, patchDebtEntry, patchEntry } from "./api.js";
import { editableK, fmtVND, monthISOBounds, parseEditedK, parseK, prettyDate, todayIso } from "./format.js";

const app = byId("app");
const form = byId("composer");
const expenseButton = form.querySelector('[data-kind="expense"]');
const incomeButton = form.querySelector('[data-kind="income"]');

const nameInput = byId("f-name");
const amountInput = byId("f-amt");
const commentInput = byId("f-note");
const dateWrap = byId("f-dwrap");
const dateLabel = byId("f-dlbl");
const dateInput = byId("f-date");
const saveButton = byId("f-go");
const errorLine = byId("f-error");
const dialog = byId("entry-dialog");
const composerWrap = form.closest(".composer-wrap");
const home = byId("composer-home");
const mobile = matchMedia("(max-width: 720px)");
const conversion = byId("f-conversion");
const debtPreview = byId("f-debt-preview");
const closeButton = byId("entry-close");
const deleteButton = byId("entry-delete");

let kind = "expense";
let direction = "pay";
let editing = null;
let activeYm = null;
let busy = false;
let ready = false;
let debtRemaining = () => null;

/**
 * Wires the composer once and returns its small control surface. `onSaved`
 * receives `(entry, ym)` after a successful POST; `onSessionExpired` is called
 * on a 401 so the shell can show the passcode gate again.
 */
export function renderComposer({ onSaved, onDebtSaved, onUpdated, onDelete, getDebtRemaining, onSessionExpired, onNotice }) {
  let backdropPressed = false;
  debtRemaining = getDebtRemaining;
  expenseButton.addEventListener("click", () => selectKind("expense"));
  incomeButton.addEventListener("click", () => selectKind("income"));
  for (const button of byId("debt-seg").querySelectorAll("button")) {
    button.addEventListener("click", () => {
      direction = button.dataset.direction;
      syncForm();
    });
  }
  byId("add-entry").addEventListener("click", () => open("expense"));
  byId("update-debt").addEventListener("click", () => open("debt"));
  closeButton.addEventListener("click", () => dialog.close());
  dialog.addEventListener("pointerdown", (event) => {
    // Capture before the tap can blur the input and hide the keyboard.
    const keyboardHeight = navigator.virtualKeyboard?.boundingRect.height ?? 0;
    // shortcut: viewport gaps estimate keyboard visibility; revisit for browsers that overlay without keyboard geometry.
    const viewportGap = window.innerHeight - (window.visualViewport?.height ?? window.innerHeight);
    backdropPressed = !busy && isBackdrop(event) && keyboardHeight === 0 && viewportGap < 120;
  });
  dialog.addEventListener("pointercancel", () => { backdropPressed = false; });
  dialog.addEventListener("click", (event) => {
    const dismiss = backdropPressed && !busy && isBackdrop(event);
    backdropPressed = false;
    if (dismiss) dialog.close();
  });
  deleteButton.addEventListener("click", () => {
    if (!editing || busy) return;
    const item = editing;
    dialog.close();
    onDelete(item);
  });
  dialog.addEventListener("cancel", (event) => { if (busy) event.preventDefault(); });
  dialog.addEventListener("close", () => {
    backdropPressed = false;
    editing = null;
    kind = "expense";
    reset();
    syncLayout();
    syncForm();
  });
  mobile.addEventListener("change", syncLayout);
  window.addEventListener("resize", resizeComment);
  window.addEventListener("resize", syncDialogViewport);
  window.visualViewport?.addEventListener("resize", syncDialogViewport);
  window.visualViewport?.addEventListener("scroll", syncDialogViewport);
  app.insertBefore(document.querySelector(".balance-bar"), home);
  syncLayout();

  dateInput.addEventListener("change", syncDateLabel);
  form.addEventListener("submit", (event) => {
    save(event).catch((error) => console.error("Entry save failed", error));
  });
  amountInput.addEventListener("input", syncPreview);
  commentInput.addEventListener("input", resizeComment);

  for (const input of [nameInput, amountInput, commentInput]) {
    input.addEventListener("input", clearError);
  }
  dateInput.addEventListener("change", clearError);

  document.addEventListener("keydown", (event) => {
    if (app.hidden || event.ctrlKey || event.metaKey || event.altKey) return;
    if (document.querySelector("dialog[open]") !== null) return;
    if ((event.key === "n" || event.key === "N") && !isEditable(event.target) && mobile.matches) {
      open("expense");
      event.preventDefault();
      return;
    }
    if (!mobile.matches) onGlobalKey(event);
  });

  selectKind(kind, { focus: false });
  setDate(defaultDate(currentYm()));

  return {
    /** Constrains the chip to the sheet the user is now looking at. */
    setMonth(ym, loaded = false) {
      if (activeYm !== ym && dialog.open && !busy) dialog.close();
      activeYm = ym;
      ready = loaded;
      byId("add-entry").disabled = !ready;
      byId("update-debt").disabled = !ready;
      syncPreview();
      const { min, max } = monthISOBounds(ym);
      dateInput.min = min;
      dateInput.max = max;

      // Keep a valid choice; a month change that strands "today" falls back to
      // the first day so a save can never post outside the open sheet.
      if (dateInput.value === "" || dateInput.value < min || dateInput.value > max) {
        setDate(defaultDate(ym));
      }
    },
    focusName() {
      if (!mobile.matches) nameInput.focus();
    },
    open,
    close() { dialog.close(); },
  };

  function open(nextKind, item = null) {
    if (!ready || busy) return;
    editing = item;
    kind = nextKind;
    direction = item?.direction ?? "pay";
    nameInput.value = item?.name ?? "";
    amountInput.value = item?.amount == null ? "" : editableK(item.amount);
    commentInput.value = item?.comment ?? "";
    setDate(item?.date ?? defaultDate(activeYm));
    clearError();
    syncForm();
    dialog.append(composerWrap);
    dialog.showModal();
    syncDialogViewport();
    resizeComment();
    nameInput.focus();
  }

  function syncLayout() {
    syncDialogViewport();
    if (dialog.open) return;
    (mobile.matches ? dialog : home).append(composerWrap);
    resizeComment();
  }

  function syncDialogViewport() {
    if (!mobile.matches || !dialog.open) {
      dialog.style.removeProperty("--entry-viewport-height");
      dialog.style.removeProperty("--entry-viewport-bottom");
      return;
    }
    const viewport = window.visualViewport;
    const height = viewport?.height ?? window.innerHeight;
    // Account for browser panning as well as the space taken by the keyboard.
    const bottom = Math.max(0, window.innerHeight - height - (viewport?.offsetTop ?? 0));
    dialog.style.setProperty("--entry-viewport-height", `${height}px`);
    dialog.style.setProperty("--entry-viewport-bottom", `${bottom}px`);
  }

  function isBackdrop(event) {
    if (event.target !== dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
  }

  async function save(event) {
    event.preventDefault();
    if (busy) return;

    clearError();

    if (!ready || activeYm === null) {
      showError("The month is still loading. Try again.");
      return;
    }

    const name = nameInput.value.trim();
    if (name === "") {
      showError("Add a name first.");
      nameInput.focus();
      return;
    }

    // `parseK` validates the typed thousands and gives the full-VND value the
    // row displays; the entry route itself accepts the k-scale number.
    const amount = editing ? parseEditedK(amountInput.value) : parseK(amountInput.value);
    if (amount === null) {
      showError(editing ? "Enter thousands above 0, with at most 3 decimal places." : "Enter the amount in whole thousands, above 0.");
      amountInput.focus();
      return;
    }

    const date = dateInput.value;
    const { min, max } = monthISOBounds(activeYm);
    if (date === "" || date < min || date > max) {
      showError("Pick a day inside the open month.");
      dateInput.focus();
      return;
    }

    const comment = commentInput.value.trim();
    const ym = activeYm;
    const savedKind = kind;
    const original = editing;
    const fields = { name, amount, date, comment };
    if (savedKind === "debt") fields.direction = direction;

    setBusy(true);
    try {
      if (original) {
        if (savedKind === "debt") await patchDebtEntry(original.id, fields);
        else await patchEntry(original.id, fields);
        onUpdated(ym, savedKind, original.id, fields);
      } else {
        const payload = { ...fields, amount: amount / 1000 };
        if (savedKind === "debt") {
          const saved = await createDebtEntry(ym, payload);
          onDebtSaved({ ...fields, id: saved.id }, ym);
        } else {
          const saved = await createEntry(ym, { ...payload, kind: savedKind });
          onSaved({ ...fields, id: saved.id, kind: savedKind }, ym);
        }
      }
      onNotice(original ? "Entry updated." : savedKind === "debt" ? "Debt updated." : `${savedKind === "income" ? "Income" : "Expense"} saved.`, true);
      if (dialog.open) dialog.close();
      else {
        reset();
        nameInput.focus();
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onSessionExpired();
        return;
      }
      showError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    nameInput.value = "";
    amountInput.value = "";
    commentInput.value = "";
    resizeComment();
    setDate(defaultDate(activeYm ?? currentYm()));
    syncPreview();
    clearError();
  }
}

// ── Direction ─────────────────────────────────────────────────────────────

function resizeComment() {
  commentInput.style.height = "auto";
  if (commentInput.offsetHeight === 0) return;
  commentInput.style.height = `${commentInput.scrollHeight + commentInput.offsetHeight - commentInput.clientHeight}px`;
}

function selectKind(next, { focus = true } = {}) {
  if (busy || (editing && editing.kind !== "debt")) return;
  kind = next;

  syncForm();
  if (focus) nameInput.focus();
}

function syncForm() {
  const debt = kind === "debt";
  byId("seg").hidden = debt;
  byId("debt-seg").hidden = !debt;
  byId("entry-title").textContent = editing ? "Edit entry" : debt ? "Update debt" : "Add entry";
  for (const button of [expenseButton, incomeButton]) {
    const selected = button.dataset.kind === kind;
    button.classList.toggle("on", selected);
    button.classList.toggle("exp", selected && kind === "expense");
    button.classList.toggle("inc", selected && kind === "income");
    button.setAttribute("aria-pressed", String(selected));
    button.disabled = Boolean(editing) || busy;
  }
  for (const button of byId("debt-seg").querySelectorAll("button")) {
    const selected = button.dataset.direction === direction;
    button.classList.toggle("on", selected);
    button.classList.toggle("inc", selected && direction === "pay");
    button.classList.toggle("exp", selected && direction === "add");
    button.setAttribute("aria-pressed", String(selected));
  }
  deleteButton.hidden = !editing;
  amountInput.inputMode = editing ? "decimal" : "numeric";
  saveButton.textContent = editing ? "Save changes" : debt ? (direction === "pay" ? "Save repayment" : "Save borrowed amount") : `Save ${kind}`;
  syncPreview();
}

function syncPreview() {
  const amount = editing ? parseEditedK(amountInput.value) : parseK(amountInput.value);
  conversion.hidden = amount === null;
  conversion.textContent = amount === null ? "" : `${amountInput.value.trim()} k = ${fmtVND(amount)}`;
  debtPreview.hidden = kind !== "debt";
  if (kind !== "debt") return;
  const remaining = debtRemaining();
  if (remaining === null) {
    debtPreview.textContent = "Load the month to see remaining debt.";
    return;
  }
  const before = remaining - (editing ? (editing.direction === "add" ? editing.amount : -editing.amount) : 0);
  const after = before + (direction === "add" ? amount : -amount);
  debtPreview.textContent = amount === null ? `Remaining debt: ${fmtVND(remaining)}` : `Remaining debt: ${fmtVND(remaining)} → ${fmtVND(after)}`;
}

function onGlobalKey(event) {
  if (app.hidden) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  if (event.key === "Escape") {
    // An inline cell owns Esc while it is being edited (it cancels the edit);
    // only the composer's own controls flip direction.
    if (event.target instanceof HTMLElement && event.target.isContentEditable) return;

    selectKind(kind === "expense" ? "income" : "expense");
    event.preventDefault();
    return;
  }

  if ((event.key === "n" || event.key === "N") && !isEditable(event.target)) {
    nameInput.focus();
    event.preventDefault();
  }
}

/** N is a shortcut, not a keystroke to steal from another field. */
function isEditable(node) {
  if (!(node instanceof HTMLElement)) return false;
  return (
    node.isContentEditable || node.tagName === "INPUT" || node.tagName === "TEXTAREA" || node.tagName === "SELECT"
  );
}

// ── Date chip ─────────────────────────────────────────────────────────────

function setDate(iso) {
  dateInput.value = iso;
  syncDateLabel();
}

/** Today when it belongs to `ym`, otherwise that month's first day. */
function defaultDate(ym) {
  const today = todayIso();
  const { min, max } = monthISOBounds(ym);
  return today >= min && today <= max ? today : min;
}

function syncDateLabel() {
  const value = dateInput.value;

  if (value === "") {
    setDate(defaultDate(activeYm ?? currentYm()));
    return;
  }

  if (value === todayIso()) {
    dateWrap.classList.remove("has");
    dateLabel.textContent = "Today";
  } else {
    dateWrap.classList.add("has");
    dateLabel.textContent = shortDate(value);
  }
}

/** `"2026-11-01"` → `"Nov 1"` for the compact chip. */
function shortDate(iso) {
  return prettyDate(iso);
}

// ── Feedback ──────────────────────────────────────────────────────────────

function errorMessage(error) {
  if (error instanceof ApiError && error.status === 400) {
    switch (error.body?.error) {
      case "invalid_name":
        return "Add a name first.";
      case "invalid_amount":
        return editing ? "Enter thousands above 0, with at most 3 decimal places." : "Amount must be a whole number of thousands.";
      case "invalid_date":
      case "date_out_of_month":
        return "Pick a day inside the open month.";
    }
  }

  return "Could not save. Try again.";
}

function showError(message) {
  errorLine.textContent = message;
  errorLine.hidden = false;
}

function clearError() {
  errorLine.textContent = "";
  errorLine.hidden = true;
}

function setBusy(value) {
  busy = value;
  for (const control of form.elements) control.disabled = value;
  closeButton.disabled = value;
  deleteButton.disabled = value;
  form.classList.toggle("busy", value);
  syncForm();
}

function currentYm() {
  return todayIso().slice(0, 7);
}

function byId(name) {
  return document.getElementById(name);
}
