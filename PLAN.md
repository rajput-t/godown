# Plan

One app all the way through. Each phase adds to it, and a shop that needs only phase 1 never has to set up anything from the later ones.

| Phase | Who it adds | Status |
| --- | --- | --- |
| 1. One shop, one phone | Kirana owner | Built 2026-12-26, not yet tried in a shop |
| 2. Several phones, optional server | Helpers and cashiers | Next |
| 3. Several shops and godowns | Multi-location retailer | |
| 4. Wholesale | Distributor, pickers and packers | |
| 5. Outside logins | Suppliers and delivery staff | |
| 6. Native Android app | Everyone | |

## Phase 1: one shop, one phone
- [x] Items, case barcodes, loose goods, places, printed labels
- [x] Receive, move, count, write off, expiry-first selling
- [x] Billing, GST, credit notes, UPI QR, WhatsApp, printing
- [x] Udhaar accounts, warnings, monthly figures and CSV files
- [x] Offline, backup and restore, CSV import, Hindi
- [ ] Scan 20 real products on two or three ordinary phones, in shop lighting
- [ ] Accountant checks bills and one month's GST figures
- [ ] A week of real use in one shop

## Phase 2: several phones, optional server
- [ ] Small server (FastAPI and SQLite, one file, one process)
- [ ] Phones queue changes offline and merge when back online
- [ ] Sign-in with a PIN; owner, cashier and stock roles; who did what
- [ ] Turn a one-phone shop into a shared one without re-entering anything
- [ ] Automatic backups

Already in place: records have globally unique ids, bills and movements are never edited, and each phone has its own bill prefix, so numbers can't clash.

## Phase 3: several shops and godowns
- [ ] Stock, prices and bill series per location
- [ ] Transfers: sent, in transit, received, with differences flagged
- [ ] Owner's view across locations
- [ ] Delivery challans; one GSTIN per state

Already in place: every movement and stock row carries a location.

## Phase 4: wholesale
- [ ] Batches with their own MRP and cost
- [ ] Case, inner and piece prices; price lists per customer; credit limits
- [ ] Sales orders, then a guided pick list in shelf order, pack check by scan, dispatch
- [ ] Purchase orders, supplier balances, suggested reorders from sales
- [ ] E-invoicing and e-way bills, where turnover or value requires them

## Phase 5: outside logins
- [ ] Suppliers see and confirm their purchase orders
- [ ] Drivers see their drops, and record proof of delivery and cash collected
- [ ] Shops order from their distributor by scanning

## Phase 6: native Android app
- [ ] Wrap this same app with Capacitor, keeping the screens and logic
- [ ] ML Kit camera scanning, Bluetooth thermal printers, scheduled backups

Offline use doesn't depend on this phase. The web app already has it.
