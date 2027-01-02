# Design notes

## Principles

1. **The shop never stops.** No network, server or correct stock figure is needed to make a bill.
2. **Records are added, not edited.** Movements, bills, returns, payments and log lines are permanent. Totals can be rebuilt from them.
3. **One place for the rules.** Screens hide what a person can't do, but `ops.js` is what refuses it.

## Choices

| Choice | Instead of | Why |
| --- | --- | --- |
| Activities per person, with roles as presets | Fixed roles | In a small shop one helper does an odd mix of jobs |
| Accounts off until wanted | Sign-in for everyone | A one-person shop gains nothing from a PIN |
| People are switched off, never deleted | Deleting | Old bills still need a name |
| PIN boxes are masked text fields | Password fields | On a shared phone, Chrome offers to save a password and fills it in for the next person |
| The backup key stays on the phone, unreadable | Asking each time | A backup that asks for a password every day doesn't get made |
| New backups are always encrypted | A choice | The file goes to Drive or WhatsApp, and holds customers' phone numbers and debts |
| Backups are `.txt` files | `.json` | Browsers share only certain kinds of file, and text is one |
| Counting comes before the expected amount | Showing it first | Otherwise the count tends to match |
| PBKDF2 | Argon2, which is stronger | It is built into every browser, so there is no extra code to trust |

## Several phones

Every phone holds the whole shop and works alone. The server is a meeting point.

- **Facts** (bills, returns, receipts, payments, movements, cash, log) are only ever added, each with its own random id. The first copy the server gets is kept, so sending one twice is harmless. Stock is the sum of movements, so two phones selling at the same time add up correctly.
- **Edits** (items, places, people, settings) go to the newest change. A phone that loses is sent the winner. Times ahead of the server's clock are pulled back.
- **The outbox.** Each change writes a note in the same transaction. Notes are cleared when the server has answered, so closing the app or losing the network can't drop one.
- **Bill numbers.** The server gives each phone its own prefix and never reuses it.
- **Who may do what.** Edits need a session, which the server gives only after checking the PIN itself. Without one they wait on the phone until that person signs in again. Facts need only a linked phone: a sale that has happened can't be refused, even if the seller has since been switched off.
- **PIN hashes stay on the server.** A short PIN can be worked out from its hash, so other phones never get them. That is why a person's first sign-in on each phone has to be online.

| Choice | Instead of | Why |
| --- | --- | --- |
| The server also serves the app | The public website calling a shop's server | One address, so the rule against contacting other sites stays, and there is nothing to configure |
| Asking every 5 seconds, and at once after a change | A live connection | Works through any tunnel, and a missed message can't matter |
| Whole rows for edits | Merging fields | Simple to reason about. Two people editing the same item within seconds is rare |

## Backup file

`{app, format: 2, made, cipher, kdf, iterations, salt, iv, data}`. `data` is the gzipped JSON of every table, sealed with AES-256-GCM. The date, salt and rounds are covered by the seal, so changing any of them makes the file fail to open. Format 1 (before 2026-12-29) was plain JSON and can still be restored.

## Known limits

- A PIN of 4 digits has 10,000 possibilities. The growing wait stops guessing in the app, not by someone who has copied the phone's storage.
- Part payment on a credit bill is taken to be cash.
- The activity log can be read only by the owner in the app, but on a phone working alone nothing proves it hasn't been altered with developer tools.
- Two phones that add the same new barcode while apart make two items. Stop selling one of them.
- A shelf count compares with what that phone knows, so sync before counting.
- There is one cash drawer per shop. A cash bill that reaches the others only after a count isn't included in that count.
- Every linked phone holds all the shop's records, whoever signs in on it. Accounts limit the screens, not the copy.
- The server's files aren't encrypted. Use disk encryption on that computer.
- The drawer works by the phone's clock. Setting the clock back can hide entries from a count.
