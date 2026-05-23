// Helper content script: exposes window.__xeroPO for the popup to query field positions.
// All actual filling happens via chrome.debugger from the popup.

(function () {
  "use strict";

  function findLineRows() {
    // First, find the line items grid container (avoids picking up non-line-item inputs)
    const gridContainer = document.querySelector(
      '.ac-line-item-grid, [data-automationid*="line-item-grid"], [class*="LineItemGrid"], [class*="line-items"]'
    );

    const root = gridContainer || document;

    const selectors = [
      '[data-automationid*="line-item"]',
      '[data-automationid*="lineitem"]',
      '[data-automationid="po-line-row"]',
      'tr[role="row"]',
      'tbody tr',
      '[class*="LineItem"]:not([class*="grid"]):not([class*="Grid"])',
      '[class*="line-item"]:not([class*="grid"])',
    ];
    for (const sel of selectors) {
      const rows = [...root.querySelectorAll(sel)].filter(r =>
        r.querySelector('input, [contenteditable="true"], textarea')
      );
      if (rows.length) return rows;
    }

    // Final fallback: if we found a grid container, treat its direct children with inputs as rows
    if (gridContainer) {
      const children = [...gridContainer.children].filter(
        c => c.querySelector('input, [contenteditable="true"], textarea')
      );
      if (children.length) return children;
    }

    return [];
  }

  function buildColumnMap() {
    const headerSelectors = [
      'th',
      '[role="columnheader"]',
      '[class*="HeaderCell"]',
      '[class*="header"] [role="cell"]',
    ];
    const wanted = ["item", "description", "qty", "price", "disc", "account", "tax rate"];
    const cols = {};
    for (const sel of headerSelectors) {
      const headers = [...document.querySelectorAll(sel)].filter(h => h.offsetParent !== null);
      for (const h of headers) {
        const txt = h.textContent.trim().toLowerCase().replace(/[^a-z ]/g, "").trim();
        for (const w of wanted) {
          if (txt.startsWith(w) && !cols[w]) {
            const rect = h.getBoundingClientRect();
            cols[w] = { x: rect.left + rect.width / 2, w: rect.width };
          }
        }
      }
      if (Object.keys(cols).length >= 4) break;
    }
    return cols;
  }

  function findFieldsInRow(row, columnMap) {
    const inputs = [...row.querySelectorAll('input, textarea, [contenteditable="true"]')]
      .filter(el => el.offsetParent !== null)
      .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);

    const fields = { item: null, description: null, qty: null, price: null, disc: null, account: null, tax_rate: null };

    const findByAttr = (...patterns) => {
      for (const input of inputs) {
        const blob = [
          input.getAttribute("aria-label") || "",
          input.getAttribute("placeholder") || "",
          input.getAttribute("name") || "",
          input.getAttribute("data-automationid") || "",
          input.getAttribute("id") || "",
        ].join(" ").toLowerCase();
        for (const pat of patterns) {
          if (blob.includes(pat)) return input;
        }
      }
      return null;
    };

    fields.item = findByAttr("itemcode", "item-code");
    fields.description = findByAttr("description");
    fields.qty = findByAttr("quantity", "qty");
    fields.price = findByAttr("unitprice", "unit-price", "unit price", "unitamount", "unit-amount");
    fields.disc = findByAttr("discount", "disc");
    fields.account = findByAttr("accountcode", "account-code");
    if (!fields.account) fields.account = findByAttr("account");
    fields.tax_rate = findByAttr("taxrate", "tax-rate", "tax rate", "taxtype");

    // Positional fallback
    const positionalOrder = ["item", "description", "qty", "price", "disc", "account", "tax_rate"];
    const assignedSet = new Set(Object.values(fields).filter(Boolean));
    const remainingInputs = inputs.filter(i => !assignedSet.has(i));

    let inputIdx = 0;
    for (const fieldName of positionalOrder) {
      if (fields[fieldName]) {
        const assignedX = fields[fieldName].getBoundingClientRect().left;
        while (inputIdx < remainingInputs.length && remainingInputs[inputIdx].getBoundingClientRect().left < assignedX) {
          inputIdx += 1;
        }
        continue;
      }
      if (inputIdx < remainingInputs.length) {
        fields[fieldName] = remainingInputs[inputIdx];
        inputIdx += 1;
      }
    }

    return fields;
  }

  function findAddRowButton() {
    return [...document.querySelectorAll('button, a')]
      .filter(el => el.offsetParent !== null)
      .find(el => /add\s*(another\s*)?(a\s*)?(new\s*)?(line|row)/i.test((el.textContent || "").trim()));
  }

  function toCoords(el) {
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    // Make sure element is in viewport — if not, scroll it into view first
    return {
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      visible: rect.top >= 0 && rect.bottom <= window.innerHeight,
    };
  }

  function isCreateNewOption(el) {
    const txt = (el.textContent || "").trim().toLowerCase();
    return /^(\+\s*)?create\s+new/.test(txt) || /^add\s+new/.test(txt);
  }

  function getVisibleDropdownOptions() {
    const selectors = [
      '[role="option"]',
      '[role="listbox"] li',
      '[role="listbox"] [class*="item"]',
      '.xui-pickitem',
      '[class*="DropdownItem"]:not([class*="Header"])',
      '[class*="ComboboxOption"]',
    ];
    for (const sel of selectors) {
      const opts = [...document.querySelectorAll(sel)]
        .filter(el => el.offsetParent !== null);
      if (opts.length) return opts;
    }
    return [];
  }

  window.__xeroPO = {
    getTotalRows() {
      return findLineRows().length;
    },

    addRow() {
      const btn = findAddRowButton();
      if (btn) {
        btn.click();
        return true;
      }
      return false;
    },

    scrollRowIntoView(rowIdx) {
      const rows = findLineRows();
      const row = rows[rowIdx];
      if (!row) return false;
      row.scrollIntoView({ block: "center", behavior: "instant" });
      return true;
    },

    getRowFields(rowIdx) {
      const rows = findLineRows();
      const row = rows[rowIdx];
      if (!row) return null;

      const fields = findFieldsInRow(row, buildColumnMap());
      return {
        description: toCoords(fields.description),
        qty: toCoords(fields.qty),
        price: toCoords(fields.price),
        account: toCoords(fields.account),
        tax_rate: toCoords(fields.tax_rate),
      };
    },

    // Find the best-matching real option in the currently open dropdown
    // Returns coordinates of the option element to click (skipping "Create new...")
    findOptionCoords(searchValue) {
      const options = getVisibleDropdownOptions().filter(el => !isCreateNewOption(el));
      if (!options.length) return null;

      const needle = searchValue.toLowerCase();
      const get = el => (el.textContent || "").trim().toLowerCase();

      let best =
        options.find(el => get(el) === needle) ||
        options.find(el => get(el).startsWith(needle)) ||
        options.find(el => get(el).includes(needle));

      if (!best) {
        const tokens = needle.split(/\s+/).filter(t => t.length > 1);
        best = options.find(el => tokens.every(t => get(el).includes(t)));
      }

      if (!best) best = options[0];

      best.scrollIntoView({ block: "nearest", behavior: "instant" });
      const rect = best.getBoundingClientRect();
      return {
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
        text: best.textContent.trim(),
      };
    },
  };

  console.log("[PDF→Xero PO Filler] Content script v0.8 loaded — direct option clicks, skips Create-new.");
})();
