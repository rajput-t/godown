# Plan

One app all the way through. Each phase adds to it, and a shop that needs only phase 1 never has to set up anything from the later ones.

| Phase | Who it adds | Status |
| --- | --- | --- |
| 1. One shop, one phone | Kirana owner | Built 2026-12-26, extended 2026-12-29, not yet tried in a shop |
| 2. Several phones, optional server | Helpers and cashiers | Built 2026-12-29, tested with two simulated phones |
| 3. Several shops and godowns | Multi-location retailer | Next |
| 4. Wholesale | Distributor, pickers and packers | |
| 5. Outside logins | Suppliers and delivery staff | |
| 6. Native Android app | Everyone | |

## Phase 1: one shop, one phone
- [x] Items, case barcodes, loose goods, places, printed labels
- [x] Receive, move, count, write off, expiry-first selling
- [x] Billing, GST, credit notes, UPI QR, WhatsApp, printing
- [x] Udhaar accounts, warnings, monthly figures and CSV files
- [x] Offline, backup and restore, CSV import, Hindi
- [x] Accounts: a PIN and chosen activities for each person, and who did what (moved up from phase 2)
- [x] Backups locked with a password, and a reminder when the last one is old
- [x] Cash drawer with expenses and closing count; rough profit
- [x] Customer credit limits and supplier dues (moved up from phase 4)
- [ ] Scan 20 real products on two or three ordinary phones, in shop lighting
- [ ] Accountant checks bills and one month's GST figures
- [ ] A week of real use in one shop

### Next ideas for one phone
Common in shop billing apps or useful in a kirana, roughly in order of value:
- [ ] Bluetooth receipt printer (needs phase 6 for most printers)
- [ ] Order quantities suggested from recent sales
- [ ] Find an old bill by number or customer
- [ ] Offers, such as buy two get one, and loyalty points
- [ ] Owner's approval by PIN on a cashier's phone, for one discount or return
- [ ] More languages

## Phase 2: several phones, optional server
- [x] Small server (FastAPI and SQLite, one file, one process) that also serves the app
- [x] Phones queue changes offline and merge when back online
- [x] The accounts work on every phone, and the server checks them
- [x] Turn a one-phone shop into a shared one without re-entering anything
- [x] Automatic daily backups on the server
- [x] Add a phone by QR code; remove a lost one
- [x] Each phone holds only what its person may see, and of that what they will probably need (2027-01-02)
- [ ] Check the guesses against a real shop's first two months
- [ ] Two real phones on a shop's Wi-Fi for a week
- [ ] Start the server with the computer, without a window

## Phase 3: several shops and godowns
- [ ] Stock, prices and bill series per location
- [ ] Transfers: sent, in transit, received, with differences flagged
- [ ] Owner's view across locations
- [ ] Delivery challans; one GSTIN per state

Already in place: every movement and stock row carries a location.

## Phase 4: wholesale
- [ ] Batches with their own MRP and cost
- [ ] Case, inner and piece prices; price lists per customer
- [ ] Sales orders, then a guided pick list in shelf order, pack check by scan, dispatch
- [ ] Purchase orders, suggested reorders from sales
- [ ] E-invoicing and e-way bills, where turnover or value requires them

## Phase 5: outside logins
- [ ] Suppliers see and confirm their purchase orders
- [ ] Drivers see their drops, and record proof of delivery and cash collected
- [ ] Shops order from their distributor by scanning

## Phase 6: native Android app
- [ ] Wrap this same app with Capacitor, keeping the screens and logic
- [ ] ML Kit camera scanning, Bluetooth thermal printers, scheduled backups

Offline use doesn't depend on this phase. The web app already has it.
