// Run checkMobileCapture() in a local preview at <=720px. All writes are mocked.
export async function checkMobileCapture() {
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  assert(["localhost", "127.0.0.1"].includes(location.hostname), "Use a local preview");
  assert(matchMedia("(max-width: 720px)").matches, "Use a mobile viewport");
  const sheet = await import(`${location.origin}/js/render.js`);
  const ym = location.hash.slice(1);
  const originalFetch = window.fetch;
  const original = await originalFetch(`/api/month/${ym}`).then((response) => response.json());
  const byId = (id) => document.getElementById(id);
  const settle = () => new Promise(requestAnimationFrame);
  const fill = (id, value) => {
    byId(id).value = value;
    byId(id).dispatchEvent(new Event("input", { bubbles: true }));
  };
  const submit = async () => { byId("composer").requestSubmit(); await settle(); };
  const close = async () => { byId("entry-dialog").close(); await settle(); };
  const backdropEvent = (type, inside = false) => {
    const dialog = byId("entry-dialog");
    const rect = dialog.getBoundingClientRect();
    const event = type === "click" ? MouseEvent : PointerEvent;
    dialog.dispatchEvent(new event(type, { bubbles: true, clientX: rect.left + 1, clientY: rect.top + (inside ? 1 : -1) }));
  };
  const checkKeyboard = async () => {
    const viewport = window.visualViewport;
    const originals = ["height", "offsetTop"].map((key) => [key, Object.getOwnPropertyDescriptor(viewport, key)]);
    const dialog = byId("entry-dialog");
    const comment = byId("f-note").value;
    const checkVisible = () => {
      const rect = dialog.getBoundingClientRect();
      const save = byId("f-go").getBoundingClientRect();
      assert(rect.top >= viewport.offsetTop - 1 && rect.bottom <= viewport.offsetTop + viewport.height + 1, "Modal fits above keyboard after resize or pan");
      assert(save.top >= rect.top && save.bottom <= rect.bottom, "Save stays visible above keyboard");
      assert(document.elementFromPoint(save.left + save.width / 2, save.top + save.height / 2) === byId("f-go"), "Save remains tappable");
    };
    try {
      fill("f-note", Array(20).fill("Long comment").join("\n"));
      for (const [height, offsetTop, event] of [
        [Math.max(180, innerHeight - 300), 0, "resize"],
        [Math.max(180, innerHeight - 300), 40, "scroll"],
        [Math.max(160, innerHeight - 400), 20, "resize"],
      ]) {
        Object.defineProperty(viewport, "height", { configurable: true, value: height });
        Object.defineProperty(viewport, "offsetTop", { configurable: true, value: offsetTop });
        viewport.dispatchEvent(new Event(event));
        await settle();
        assert(dialog.scrollHeight > dialog.clientHeight, "Tall form scrolls in reduced viewport");
        dialog.scrollTop = 0;
        checkVisible();
        dialog.scrollTop = dialog.scrollHeight;
        checkVisible();
      }
    } finally {
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(viewport, key, descriptor);
        else delete viewport[key];
      }
      viewport.dispatchEvent(new Event("resize"));
      fill("f-note", comment);
      dialog.scrollTop = 0;
      await settle();
    }
    const rect = dialog.getBoundingClientRect();
    assert(Math.abs(rect.bottom - (viewport.offsetTop + viewport.height)) <= 1, "Modal returns to viewport bottom when keyboard closes");
  };
  const calls = [];
  const collapsed = [...document.querySelectorAll(".section.collapsed")];
  let failNext = false;
  let release = null;
  window.fetch = async (url, options = {}) => {
    const path = new URL(url, location.href).pathname;
    if (!path.startsWith("/api/")) return originalFetch(url, options);
    if (!["POST", "PATCH"].includes(options.method)) return Response.json({});
    calls.push({ path, method: options.method, body: JSON.parse(options.body ?? "{}") });
    if (release) await new Promise((resolve) => { release = resolve; });
    if (failNext) {
      failNext = false;
      return Response.json({ error: "unavailable" }, { status: 503 });
    }
    return Response.json({ id: 910000 + calls.length });
  };
  try {
    await close();
    sheet.renderMonth({
      ym, initial: 20000000, fixed: [],
      entries: [{ id: 900001, kind: "expense", name: "Original expense", amount: 50001, date: `${ym}-02`, comment: "Keep this" }],
      debt: { initial: 15000000, remaining: 14000000, entries: [{ id: 900002, direction: "pay", name: "Original repayment", amount: 1000000, date: `${ym}-02`, comment: "" }] },
    });

    document.querySelector('tr[data-id="900001"]').click();
    await checkKeyboard();
    backdropEvent("pointerdown", true);
    backdropEvent("click", true);
    assert(byId("entry-dialog").open, "Tapping modal padding keeps it open");
    backdropEvent("pointerdown", true);
    backdropEvent("click");
    assert(byId("entry-dialog").open, "Dragging from inside to outside keeps it open");
    const viewport = window.visualViewport;
    const height = Object.getOwnPropertyDescriptor(viewport, "height");
    try {
      Object.defineProperty(viewport, "height", { configurable: true, value: innerHeight - 300 });
      backdropEvent("pointerdown");
      if (height) Object.defineProperty(viewport, "height", height);
      else delete viewport.height;
      backdropEvent("click");
      assert(byId("entry-dialog").open, "Keyboard visible at pointerdown prevents closing even if it hides before click");
    } finally {
      if (height) Object.defineProperty(viewport, "height", height);
      else delete viewport.height;
    }
    backdropEvent("pointerdown");
    backdropEvent("click");
    assert(!byId("entry-dialog").open, "Outside tap closes editor when keyboard is hidden");
    await settle();

    byId("add-entry").click();
    assert(byId("entry-dialog").open && document.activeElement === byId("f-name"), "Add focuses title first");
    assert(byId("entry-delete").hidden, "New entries have no Delete button");
    await checkKeyboard();
    const comment = byId("f-note");
    assert(comment.tagName === "TEXTAREA" && comment.getBoundingClientRect().height > 0, "Comment is always visible");
    const commentHeight = comment.offsetHeight;
    fill("f-note", "First line\nSecond line\nThird line");
    assert(comment.offsetHeight > commentHeight, "Comment grows for new lines");
    fill("f-note", "");
    assert(comment.offsetHeight === commentHeight, "Comment shrinks back to one row");
    fill("f-name", "Lunch");
    fill("f-amt", "0");
    await submit();
    assert(calls.length === 0 && !byId("f-error").hidden, "Invalid amount must not save");
    fill("f-amt", "50");
    assert(byId("f-conversion").textContent === "50 k = 50,000 ₫", "Show thousands conversion");
    fill("f-name", "");
    await submit();
    assert(calls.length === 0, "Blank name must not save");
    fill("f-name", "Lunch");
    fill("f-date", "2000-01-01");
    await submit();
    assert(calls.length === 0, "Date outside selected month must not save");
    fill("f-date", `${ym}-02`);
    await submit();
    assert(calls.at(-1).body.amount === 50 && calls.at(-1).body.kind === "expense", "Create expense uses k scale");
    assert(!byId("entry-dialog").open && byId("tb-expense").textContent.includes("Lunch"), "Saved expense appears and form closes");

    byId("add-entry").click();
    document.querySelector('#seg [data-kind="income"]').click();
    fill("f-name", "Income");
    fill("f-amt", "100");
    await submit();
    assert(calls.at(-1).body.kind === "income" && byId("tb-income").textContent.includes("Income"), "Income saves through same form");

    byId("update-debt").click();
    fill("f-name", "Repayment");
    fill("f-amt", "500");
    assert(byId("f-debt-preview").textContent.endsWith("→ 13,500,000 ₫"), "Repayment preview subtracts debt");
    await submit();
    assert(calls.at(-1).path.endsWith("/debt") && calls.at(-1).body.direction === "pay", "Debt uses debt endpoint");
    assert(sheet.getDebtRemaining() === 13500000, "Debt total follows save");

    byId("update-debt").click();
    document.querySelector('[data-direction="add"]').click();
    fill("f-name", "Borrowed");
    fill("f-amt", "250");
    assert(byId("f-debt-preview").textContent.endsWith("→ 13,750,000 ₫"), "Borrowing preview adds debt");
    await submit();
    assert(calls.at(-1).body.direction === "add" && sheet.getDebtRemaining() === 13750000, "Borrowed debt saves");

    document.querySelector('tr[data-kind="debt"][data-id="900002"] .cell-name').click();
    assert(byId("f-amt").value === "1000", "Existing repayment opens in thousands");
    fill("f-amt", "1500");
    assert(byId("f-debt-preview").textContent.endsWith("→ 13,250,000 ₫"), "Editing replaces original repayment in preview");
    await submit();
    assert(calls.at(-1).method === "PATCH" && calls.at(-1).body.amount === 1500000, "Debt edit uses full VND");
    assert(sheet.getDebtRemaining() === 13250000, "Edited debt total is correct");

    document.querySelector('tr[data-id="900001"] .cell-name').click();
    assert(byId("f-amt").value === "50.001" && byId("f-amt").placeholder === "Amount", "Edit uses thousands and preserves exact dong");
    assert(document.querySelector('#seg [data-kind="income"]').disabled, "Existing entry kind cannot change");
    fill("f-name", "Updated expense");
    failNext = true;
    await submit();
    assert(byId("entry-dialog").open && byId("f-name").value === "Updated expense", "Failed save retains draft");
    assert(!byId("f-error").hidden && !byId("f-go").disabled, "Failed save allows retry");
    const count = calls.length;
    release = true;
    byId("composer").requestSubmit();
    byId("composer").requestSubmit();
    assert(calls.length === count + 1, "Repeated submit sends one request");
    backdropEvent("pointerdown");
    backdropEvent("click");
    assert(byId("entry-dialog").open, "Outside tap cannot close during a save");
    release();
    release = null;
    await settle();
    assert(calls.at(-1).body.amount === 50001, "Retry keeps exact amount");
    assert(document.querySelector('tr[data-id="900001"]').textContent.includes("Updated expense"), "Edited row updates");
    const row = document.querySelector('tr[data-kind="debt"][data-id="900002"]');
    row.click();
    assert(!document.querySelector(".row-menu-trigger"), "Rows have no dropdown trigger");
    assert(!byId("entry-delete").hidden, "Edit modal has Delete");
    assert(byId("entry-delete").getBoundingClientRect().right <= byId("entry-close").getBoundingClientRect().left, "Delete sits left of Close");
    byId("entry-delete").click();
    assert(!byId("entry-dialog").open, "Delete closes editor");
    assert(row.hidden && sheet.getDebtRemaining() === 14750000, "Delete temporarily excludes debt entry");
    document.querySelector(".undo-btn").click();
    assert(!row.hidden && sheet.getDebtRemaining() === 13250000, "Undo restores debt and total");
    assert(document.documentElement.scrollWidth <= innerWidth, "No page overflow");
    for (const button of document.querySelectorAll(".mobile-actions button, .table-add")) {
      if (!button.getClientRects().length) continue;
      const rect = button.getBoundingClientRect();
      assert(rect.width >= 44 && rect.height >= 44, "Primary controls have 44px touch targets");
    }
    return "Passed: keyboard viewport resize/pan/restore, sticky Save in add/edit, backdrop dismissal, keyboard guard, expense, income, repayment, borrowing, debt edit preview, exact dong edit, validation, failure/retry, duplicate submit, delete/undo, overflow, touch targets";
  } finally {
    window.fetch = originalFetch;
    await close();
    sheet.renderMonth(original);
    for (const section of document.querySelectorAll(".section")) {
      section.classList.toggle("collapsed", collapsed.includes(section));
      section.querySelector(".sec-head").setAttribute("aria-expanded", String(!collapsed.includes(section)));
    }
  }
}
