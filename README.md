# Godown

Stock control, barcode scanning and GST billing for small shops, using the camera of an ordinary Android phone in place of a handheld scanner.

It is an installable web app. Everything is stored on the phone, so it works with no server and no internet. A shop with several phones can add a small server of its own, and each phone still works when that is off. Progress and what comes next: [PLAN.md](PLAN.md).

## Install it on an Android phone

1. Open **https://rajput-t.github.io/godown/** in Chrome.
2. Tap **⋮**, then **Add to Home screen**, then **Install**.
3. Open Godown from its icon and allow the camera when asked.

Your items, bills and customers stay on your phone and are never sent to the website.

## What it does today

- **Scan** retail barcodes, case barcodes and its own QR labels. USB and Bluetooth scanners work too. An unknown barcode offers to add the item.
- **Receive** deliveries with expiry dates, cost and shelf. A case barcode adds the whole case.
- **Find, move, count and write off** stock by place, such as shelf A1 or the back room.
- **Bill** by scan or by name. Loose goods can be sold by weight or by value ("₹70 of dal"). Bills can be held, discounted, printed, or sent on WhatsApp. UPI payments show a QR with the amount.
- **GST** for regular, composition and unregistered shops, with credit notes and CSV files to help with GSTR-1.
- **Credit (udhaar)** accounts with part payments, a credit limit for each customer, and WhatsApp reminders.
- **Suppliers:** what you owe each one, and what you have paid.
- **Cash drawer:** expenses, cash in and out, and a count at closing time compared with what should be there.
- **Accounts (optional):** a PIN for each person, with only the activities you allow, and a record of who did what.
- **Profit, roughly,** for each month, after expenses, and sales by person.
- **Warnings** for low stock, expiry dates, and goods sold but never recorded as received.
- **Several phones (optional)** sharing one shop, each still working when cut off. Each holds only what its person may see and will probably need.
- **Backups locked with a password.**
- English and Hindi, light and dark, and CSV import. With accounts on, each person has their own language and colours.

## Run it

Needs Node 22 or newer, and Chrome for the browser tests.

```
npm install
npm test
npm run build && npm run preview     # http://localhost:4180
npm run test:browser                 # a shop day, and two phones with the server, in a real Chrome
pytest server                        # with server/requirements-dev.txt installed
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
- `src/ops.js` holds every action that changes records. Each runs in one transaction: it all happens or none of it does. The same transaction checks that the signed-in person may do it.
- `src/users.js` holds accounts, PINs and the activity log. `src/core/crypto.js` holds the encryption.
- `src/sync.js` sends and fetches changes. `server/godown_server.py` is the server, `server/compartments.py` decides what each phone may hold, and `server/guess.py` predicts what it will need.
- Stock is an append-only list of movements with a running total beside it. Bills are never edited; a return makes a credit note. This is what lets several phones merge their records.
- A sale is never blocked by a wrong stock figure. It goes below zero, shows as a warning, and settles when the delivery is recorded.

The reasons behind these choices, and the known limits, are in [docs/design.md](docs/design.md).

## Several phones

A computer in the shop runs the server. It needs Python 3.11 or newer, and Node to build the app.

```
npm install && npm run build
python -m venv server/.venv
server/.venv/Scripts/python -m pip install -r server/requirements.txt     # Linux and Mac: server/.venv/bin/python
server/.venv/Scripts/python server/godown_server.py --lan
```

It prints its address and a setup code.

1. **Each phone, once:** open the printed address ending in `/start` and follow the steps. The phone has to trust the shop computer's certificate before Chrome allows the camera. Windows may ask to let Python through its firewall; allow private networks.
2. **The first phone:** if it already has records, back up in the old app and restore at the new address. Turn on accounts, then open **More → Several phones** and enter the setup code.
3. **Every other phone:** the owner taps **Add a phone** and the other phone scans the code. Each person's first sign-in on a phone has to be online.

For phones outside the shop's Wi-Fi, run it without `--lan` and put a tunnel with a real certificate in front, such as Tailscale (`tailscale serve 8790`) or Cloudflare Tunnel. Step 1 isn't needed then.

### What each phone holds

The server sends a phone only what the person signed in on it is allowed, and everything else stays on the shop's computer. Before anyone signs in, a phone has only people's names and the shop's details.

| The person can | Their phone holds | They can look up |
| --- | --- | --- |
| Make bills | Price list without costs, stock, up to 80 likely customers, their own bills of 3 days | A customer by name or number, their own older bills |
| Handle credit | The same list, up to 150 likely customers with what they owe, suppliers | Any customer or supplier, and their bills |
| Work with stock | Price list with costs, stock, suppliers' names | The history of an item |
| Take returns | Everyone's bills of 3 days | Any bill |
| See money | Everyone's bills of 3 days, the cash book | Any month's reports, the cash drawer |
| Everything (owner) | All of the above | Every record |

Which customers are likely is worked out on the shop's computer from half a year of bills: how often someone comes, on which weekday, at what time of the month, and how long since their last visit. The same history suggests the next items on a bill. Nothing is sent outside the shop. To see how well it guesses for your shop: `server/.venv/Scripts/python server/backtest.py --data server/data`.

Without the server, a phone can still bill any item, but can't look anything up. Reports always need the server.

Records are in `server/data/godown.db`. A checked copy is made every day in `server/data/backups`, and the last 30 are kept. Those are on the same computer, and **no phone has a full copy any more**, so save a locked backup from the owner's phone every day too. It fetches every record first.

## Accounts

Off until you turn them on in **More → People and PINs**. The first account is the owner's, and it comes with a recovery code to keep on paper. Then add people and tick what each may do:

| Activity | Cashier | Stock helper | Manager |
| --- | --- | --- | --- |
| Make bills | ✓ | | ✓ |
| Credit accounts and payments | ✓ | | ✓ |
| Give discounts and change prices on a bill | | | ✓ |
| Take returns | | | ✓ |
| Receive, move and count stock | | ✓ | ✓ |
| Add and change items | | | ✓ |
| See sales, profit and cash | | | ✓ |

These are starting points; any mix works. Only the owner has settings, backups, people and the activity log. Each person has their own unfinished bill, and a cashier sees only their own past bills. The app locks after five unused minutes, which you can change.

## Security

- **Records stay on the phone.** The published page carries a content security policy that stops it from contacting any other site. A bill or reminder leaves only when you send it yourself.
- **Backups** are encrypted with AES-256-GCM. The key is made from your password with PBKDF2-SHA256 (600,000 rounds). The phone keeps a key that can't be read back out, so daily backups don't ask for the password. **A forgotten password can't be recovered.** Backups made before this version aren't encrypted; they still open, and are best deleted once you have a new one.
- **PINs** are stored only as salted PBKDF2 hashes. After five wrong tries there is a wait, which grows to 15 minutes.
- **What accounts don't do.** On a phone working alone, they keep people to their own work inside the app and no more. On phones that share a shop, the server also keeps the other records off the phone. What is on a phone isn't encrypted, so someone who can unlock the phone and connect it to a computer can get past a PIN. Keep the phone's screen lock on.
- **The server** checks PINs and permissions itself and stores only hashes of phone tokens. Lost phone: remove it under **Several phones**, and it locks the next time it is online.
- CSV files and printed bills are not encrypted.

## Before using it for real

- **Ask an accountant to check a few bills and one month's figures.** Points to raise: a sale to an out-of-state GSTIN is charged IGST even over the counter; a mixed bill to a registered buyer is titled Tax Invoice; the shop enters its own HSN codes and rates; e-invoicing and e-way bills are not covered.
- The Hindi was not written by a native speaker and needs a read-through.
- One item has one MRP. Old and new MRP stock under the same barcode can't be told apart yet.
- The profit figure is an estimate. It uses the cost you entered for each item and leaves out write-offs.

## License

[MIT](LICENSE)
