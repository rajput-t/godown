# Godown

Stock control, barcode scanning and GST billing for small shops, using the camera of an ordinary Android phone in place of a handheld scanner.

It is an installable web app. Everything is stored on the phone, so it works with no server and no internet. Progress and what comes next: [PLAN.md](PLAN.md).

## Install it on an Android phone

1. Open **https://rajput-t.github.io/godown/** in Chrome.
2. Tap **⋮**, then **Add to Home screen**, then **Install**.
3. Open Godown from its icon and allow the camera when asked.

Your items, bills and customers stay on your phone and are never sent to the website.

## What it does today (phase 1: one shop, one phone)

- **Scan** retail barcodes, case barcodes and its own QR labels. USB and Bluetooth scanners work too. An unknown barcode offers to add the item.
- **Receive** deliveries with expiry dates, cost and shelf. A case barcode adds the whole case.
- **Find, move, count and write off** stock by place, such as shelf A1 or the back room.
- **Bill** by scan or by name. Loose goods can be sold by weight or by value ("₹70 of dal"). Bills can be held, discounted, printed, or sent on WhatsApp. UPI payments show a QR with the amount.
- **GST** for regular, composition and unregistered shops, with credit notes and CSV files to help with GSTR-1.
- **Credit (udhaar)** accounts with part payments and WhatsApp reminders.
- **Warnings** for low stock, expiry dates, and goods sold but never recorded as received.
- English and Hindi, light and dark, backup and restore, CSV import.

## Run it

Needs Node 22 or newer.

```
npm install
npm test
npm run build && npm run preview     # http://localhost:4180
```

**On your own address.** Put the contents of `dist/` on any static `https` host. Chrome allows the camera and offline use only on `https://` or `localhost`, so a computer's Wi-Fi address won't work. Every push to `main` is tested and published to GitHub Pages.

Records belong to the web address they were made on. Move records between addresses with backup and restore.

## How it is built

| Part | Choice | Why |
| --- | --- | --- |
| Screens | React and Vite | |
| Storage | IndexedDB through Dexie | A real database with transactions, on the phone |
| Scanning | Chrome's built-in barcode reader, with ZXing bundled as the fallback | Works on phones without the built-in one |
| Offline | One small service worker, `src/sw.js` | |

- `src/core/` holds the arithmetic: GST, quantities, bill numbers, barcodes and reports. Money is whole paise and quantities are whole thousandths, so nothing drifts.
- `src/ops.js` holds every action that changes records. Each runs in one transaction: it all happens or none of it does.
- Stock is an append-only list of movements with a running total beside it. Bills are never edited; a return makes a credit note. This is what will let several phones merge their records in phase 2.
- A sale is never blocked by a wrong stock figure. It goes below zero, shows as a warning, and settles when the delivery is recorded.

## Before using it for real

- **Ask an accountant to check a few bills and one month's figures.** Points to raise: a sale to an out-of-state GSTIN is charged IGST even over the counter; a mixed bill to a registered buyer is titled Tax Invoice; the shop enters its own HSN codes and rates; e-invoicing and e-way bills are not covered.
- The Hindi was not written by a native speaker and needs a read-through.
- There is no sign-in yet. Anyone with the unlocked phone can use the app.
- One item has one MRP. Old and new MRP stock under the same barcode can't be told apart yet.
