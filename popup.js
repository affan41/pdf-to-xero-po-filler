const $ = id => document.getElementById(id);
const statusEl = $("status");
const previewEl = $("preview");

const sleep = ms => new Promise(r => setTimeout(r, ms));

function setStatus(msg, kind = "info") {
  statusEl.textContent = msg;
  statusEl.className = "status " + kind;
}

function parseClipboard(text) {
  try {
    const trimmed = text.trim();
    if (!trimmed.startsWith("{")) {
      return { supplier: "", reference: "", account: "", tax: "", items: [] };
    }
    const data = JSON.parse(trimmed);
    if (data.__xero_po__ !== "v1") {
      return { supplier: "", reference: "", account: "", tax: "", items: [] };
    }
    return {
      supplier: data.supplier || "",
      reference: data.reference || "",
      account: data.account || "310 - Cost of Goods Sold",
      tax: data.tax || "20% (VAT on Expenses)",
      items: (data.items || []).map(i => ({
        qty: i.qty,
        code: i.code || "",
        description: i.description || "",
        price: i.price,
      })),
    };
  } catch (err) {
    console.error("Parse error:", err);
    return { supplier: "", reference: "", account: "", tax: "", items: [] };
  }
}

// ────────────────────────── chrome.debugger helpers ──────────────────────────

async function dbg(target, cmd, params) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand(target, cmd, params, result => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(result);
      }
    });
  });
}

async function clickAt(target, x, y) {
  await dbg(target, "Input.dispatchMouseEvent", {
    type: "mouseMoved", x, y, button: "none", buttons: 0, clickCount: 0,
  });
  await dbg(target, "Input.dispatchMouseEvent", {
    type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1,
  });
  await dbg(target, "Input.dispatchMouseEvent", {
    type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1,
  });
}

const KEY_MAP = {
  "Enter":     { code: "Enter",     windowsVirtualKeyCode: 13 },
  "Tab":       { code: "Tab",       windowsVirtualKeyCode: 9  },
  "ArrowDown": { code: "ArrowDown", windowsVirtualKeyCode: 40 },
  "ArrowUp":   { code: "ArrowUp",   windowsVirtualKeyCode: 38 },
  "Escape":    { code: "Escape",    windowsVirtualKeyCode: 27 },
  "Backspace": { code: "Backspace", windowsVirtualKeyCode: 8  },
};

async function pressKey(target, key, modifiers = 0) {
  const info = KEY_MAP[key] || { code: key };
  await dbg(target, "Input.dispatchKeyEvent", {
    type: "keyDown", key, modifiers, ...info,
  });
  await dbg(target, "Input.dispatchKeyEvent", {
    type: "keyUp", key, modifiers, ...info,
  });
}

async function selectAll(target) {
  // 4 = Meta (Cmd) on Mac, 2 = Ctrl on others
  const isMac = navigator.platform.toUpperCase().indexOf("MAC") >= 0;
  const modifiers = isMac ? 4 : 2;
  await dbg(target, "Input.dispatchKeyEvent", {
    type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers,
  });
  await dbg(target, "Input.dispatchKeyEvent", {
    type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers,
  });
}

async function typeText(target, text) {
  await dbg(target, "Input.insertText", { text: String(text) });
}

// ────────────────────────── Page interaction via content script ──────────────────────────

async function pageCall(tabId, func, args = []) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func,
    args,
  });
  return results[0]?.result;
}

async function ensureRows(tabId, needed) {
  let count = await pageCall(tabId, () => window.__xeroPO?.getTotalRows() ?? 0);
  let attempts = 0;
  while (count < needed && attempts < needed + 5) {
    const added = await pageCall(tabId, () => window.__xeroPO?.addRow() ?? false);
    if (!added) break;
    await sleep(280);
    count = await pageCall(tabId, () => window.__xeroPO?.getTotalRows() ?? 0);
    attempts += 1;
  }
  return count;
}

// ────────────────────────── Fill flows ──────────────────────────

async function fillTextField(target, coords, value) {
  if (!coords) return;
  await clickAt(target, coords.x, coords.y);
  await sleep(120);
  await selectAll(target);
  await sleep(40);
  await pressKey(target, "Backspace");
  await sleep(40);
  await typeText(target, value);
  await sleep(80);
}

async function fillCombobox(target, tabId, coords, value) {
  if (!coords || !value) return;

  // 1. Click the field to open dropdown
  await clickAt(target, coords.x, coords.y);
  await sleep(450);

  // 2. Clear any existing value
  await selectAll(target);
  await sleep(40);
  await pressKey(target, "Backspace");
  await sleep(60);

  // 3. Type the probe to filter the dropdown
  const probe = value.split(/\s+/)[0];
  await typeText(target, probe);
  await sleep(650);

  // 4. Ask content script to find the right option's coordinates (skipping "Create new...")
  const optionCoords = await pageCall(tabId, (v) => window.__xeroPO?.findOptionCoords(v), [value]);

  if (optionCoords) {
    // 5. Click the option element directly (skips Enter/ArrowDown ambiguity)
    console.log(`Clicking dropdown option: "${optionCoords.text}" at (${optionCoords.x}, ${optionCoords.y})`);
    await clickAt(target, optionCoords.x, optionCoords.y);
    await sleep(280);
  } else {
    // Fallback: press Tab (accepts highlighted autocomplete in most UIs)
    console.warn(`No option found for "${value}", pressing Tab`);
    await pressKey(target, "Tab");
    await sleep(200);
  }
}

// ────────────────────────── Main flow ──────────────────────────

async function fillPO(tabId, data) {
  const target = { tabId };

  // Make sure debugger is attached
  let attached = false;
  try {
    await new Promise((resolve, reject) =>
      chrome.debugger.attach({ tabId }, "1.3", () =>
        chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve()
      )
    );
    attached = true;
  } catch (err) {
    if (!String(err.message).includes("already attached")) throw err;
    attached = true; // already attached counts
  }

  try {
    setStatus("Adding rows…", "info");
    const rowsAvailable = await ensureRows(tabId, data.items.length);

    setStatus(`Filling ${Math.min(rowsAvailable, data.items.length)} rows…`, "info");
    let filled = 0;

    for (let i = 0; i < Math.min(rowsAvailable, data.items.length); i++) {
      const item = data.items[i];

      // Make sure the row is visible
      await pageCall(tabId, (idx) => window.__xeroPO?.scrollRowIntoView(idx), [i]);
      await sleep(150);

      // Get field coordinates (must re-fetch after scroll)
      const fields = await pageCall(tabId, (idx) => window.__xeroPO?.getRowFields(idx), [i]);
      if (!fields) {
        console.warn(`Row ${i + 1}: no field map`);
        continue;
      }

      setStatus(`Row ${i + 1}/${data.items.length}: ${item.description.slice(0, 30)}…`, "info");

      // Description
      if (fields.description) await fillTextField(target, fields.description, item.description);
      // Qty
      if (fields.qty) await fillTextField(target, fields.qty, String(item.qty));
      // Price
      if (fields.price) await fillTextField(target, fields.price, item.price.toFixed(2));

      // Combobox: Account
      if (fields.account && data.account) {
        const freshFields = await pageCall(tabId, (idx) => window.__xeroPO?.getRowFields(idx), [i]);
        if (freshFields?.account) await fillCombobox(target, tabId, freshFields.account, data.account);
      }

      // Combobox: Tax Rate
      if (fields.tax_rate && data.tax) {
        const freshFields = await pageCall(tabId, (idx) => window.__xeroPO?.getRowFields(idx), [i]);
        if (freshFields?.tax_rate) await fillCombobox(target, tabId, freshFields.tax_rate, data.tax);
      }

      filled += 1;
      await sleep(120);
    }

    return { filled, total: data.items.length };
  } finally {
    if (attached) {
      try {
        await new Promise(resolve => chrome.debugger.detach({ tabId }, resolve));
      } catch (e) { /* ignore */ }
    }
  }
}

// ────────────────────────── Popup buttons ──────────────────────────

$("previewBtn").addEventListener("click", async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (!text.trim()) {
      setStatus("Clipboard is empty.", "error");
      previewEl.classList.remove("show");
      return;
    }
    const data = parseClipboard(text);
    if (!data.items.length) {
      setStatus("No items found. Copy from the PO export app first.", "error");
      previewEl.textContent = text.slice(0, 600);
      previewEl.classList.add("show");
      return;
    }
    previewEl.textContent =
      `Supplier: ${data.supplier}\nReference: ${data.reference}\nAccount: ${data.account}\nTax: ${data.tax}\n` +
      `\n${data.items.length} items:\n` +
      data.items.slice(0, 6).map(i => `  ${i.qty} × ${i.description.slice(0, 45)} @ £${i.price}`).join("\n") +
      (data.items.length > 6 ? `\n  ...and ${data.items.length - 6} more` : "");
    previewEl.classList.add("show");
    setStatus(`${data.items.length} items ready to fill.`, "ok");
  } catch (err) {
    setStatus("Could not read clipboard: " + err.message, "error");
  }
});

$("fillBtn").addEventListener("click", async () => {
  const btn = $("fillBtn");
  btn.disabled = true;
  btn.textContent = "Working…";
  try {
    if (!chrome.debugger) {
      setStatus("Debugger permission not granted. Remove and re-install the extension from chrome://extensions.", "error");
      return;
    }

    const text = await navigator.clipboard.readText();
    const data = parseClipboard(text);
    if (!data.items.length) {
      setStatus("No items found. Copy from the PO export app first.", "error");
      return;
    }

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url?.includes("go.xero.com")) {
      setStatus("Open a Xero PO page first.", "error");
      return;
    }

    const res = await fillPO(tab.id, data);
    setStatus(`✅ Filled ${res.filled}/${res.total} rows. Review in Xero before saving.`, "ok");
  } catch (err) {
    console.error(err);
    setStatus("Error: " + err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "Fill PO line items";
  }
});
