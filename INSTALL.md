# PDF → Xero PO Filler — Chrome extension

## Install (one-time setup)

1. Open Chrome and go to: **chrome://extensions**
2. Top right: turn on **Developer mode**
3. Click **Load unpacked**
4. Select this folder: `/Users/affanabid/Downloads/xero-po-extension`
5. The extension should appear in your toolbar with a blue **PO** icon

## How to use

1. **In the PO export app** (https://purchase-order71.onrender.com):
   - Upload PDF
   - Review extracted items
   - Click **📋 Copy for Claude → Xero** (this puts the items on your clipboard)

2. **In Xero**:
   - Go to **Business → Purchase Orders → New Purchase Order**
   - Pick the supplier (look at the popup preview to see which one)
   - Enter the reference number
   - **Click the extension icon** (blue PO) in your Chrome toolbar
   - Click **Preview clipboard** to verify the items look right
   - Click **Fill PO line items** — it'll add rows and fill them in automatically

3. **Review** in Xero (totals should match the expected total shown in the popup), then **Save as Draft** or **Approve & email**

## Troubleshooting

- **"Content script not loaded"** → Refresh the Xero page, then try again
- **"Could not find PO line item rows"** → Make sure you're on a new/edit PO page (not the list page)
- **Some fields don't fill** → Xero may have updated their UI. Tell Affan, he'll update the extension.
- **Account/Tax not picking from dropdown** → Click into the field and press Tab; Xero usually picks the highlighted match
