"""
What each phone may hold. Two steps, in this order:

  access   `view` decides which records, and which parts of them, the signed-in person's activities allow.
  guess    of those, `plan` picks the customers this person will probably need today (see guess.py).

Everything else stays here and is asked for when needed, through `look`, under the same access rules.

                     bill              khata            stock        items   return, money
  price list, stock  yes               yes              yes          yes     yes
  cost prices        -                 -                yes          yes     money
  customers          guessed, lookup   guessed, lookup  -            -       -
  what they owe      if they have      yes              -            -       -
                     a limit
  suppliers          -                 yes              names        -       -
  bills              their own         customers' own   -            -       everyone's
  item history       -                 -                lookup       lookup  money, lookup
  cash, reports      own entries       -                -            -       money
  log, all records   the owner only, by lookup
"""

from __future__ import annotations

import hashlib
import json
import time
from collections import defaultdict
from datetime import date, datetime

import guess

RECENT_DAYS = 3  # bills kept at hand
CASH_DAYS = 45
BILLING = (0.9, 80)  # the share of today's customers to cover, and the most to hold
CREDIT = (0.97, 150)
DAY = 86_400_000

INDEXES = """
CREATE INDEX IF NOT EXISTS by_time ON records (tbl, updated);
CREATE INDEX IF NOT EXISTS ledger_party ON records (json_extract(body,'$.partyId')) WHERE tbl='ledger';
CREATE INDEX IF NOT EXISTS moves_item ON records (json_extract(body,'$.itemId')) WHERE tbl='moves';
CREATE INDEX IF NOT EXISTS moves_doc ON records (json_extract(body,'$.docId')) WHERE tbl='moves';
CREATE INDEX IF NOT EXISTS returns_bill ON records (json_extract(body,'$.billId')) WHERE tbl='returns';
CREATE INDEX IF NOT EXISTS bills_day ON records (json_extract(body,'$.day')) WHERE tbl='bills';
CREATE INDEX IF NOT EXISTS returns_day ON records (json_extract(body,'$.day')) WHERE tbl='returns';
CREATE INDEX IF NOT EXISTS cash_day ON records (json_extract(body,'$.day')) WHERE tbl='cash';
CREATE TABLE IF NOT EXISTS plans (device TEXT PRIMARY KEY, user TEXT NOT NULL, scope TEXT NOT NULL, body TEXT NOT NULL);
"""


def now() -> int:
    return int(time.time() * 1000)


class Person:
    def __init__(self, user: dict):
        self.id, self.owner, self._can = user["id"], bool(user.get("owner")), set(user.get("can") or [])

    def can(self, *activities: str) -> bool:
        return self.owner or any(a in self._can for a in activities)

    @property
    def rights(self) -> str:
        return "owner" if self.owner else ",".join(sorted(self._can))


# --- access


def _no_cost(row: dict) -> dict:
    row = {k: v for k, v in row.items() if k != "cost"}
    if "lines" in row:
        row["lines"] = [_no_cost(x) for x in row["lines"]]
    return row


def may_open_bill(row: dict, me: Person) -> bool:
    return me.can("return", "money") or (me.can("bill") and row.get("by") == me.id) or (me.can("khata") and bool(row.get("partyId")))


def may_open_party(row: dict, me: Person) -> bool:
    return me.can("khata") or (me.can("bill") and row.get("kind") == "customer")


def view(store, tbl: str, id: str, row: dict | None, me: Person | None, held: dict, signed_in: set[str]) -> dict | None | bool:
    """A record as this person's phone may have it, None if it was deleted, or False if it may not."""
    if tbl == "users":
        # Everyone's name is needed to sign in. What they may do goes only to phones they use, and to the owner.
        if row and not (me and me.owner) and id not in signed_in:
            return {**row, "can": [], "prefs": {}}
        return row
    if tbl == "kv":
        return row
    if not me:
        return False
    if tbl in ("places", "stock"):
        return row
    if tbl == "items":
        return row if row is None or me.can("items", "stock", "money") else _no_cost(row)
    if row is None:
        return False
    if tbl == "parties":
        if row.get("kind") == "supplier" and not me.can("khata"):
            return {k: row[k] for k in ("id", "kind", "name", "updated") if k in row} if me.can("stock") else False
        return row if may_open_party(row, me) and (row.get("kind") == "supplier" or id in held["parties"]) else False
    if tbl == "dues":
        if me.can("khata"):
            party = None if id in held["parties"] else store.body("parties", id)
            return row if id in held["parties"] or (party and party.get("kind") == "supplier") else False
        if id not in held["parties"] or not me.can("bill"):
            return False
        return row if (store.body("parties", id) or {}).get("limit") else False  # only to check the limit
    if tbl == "ledger":
        return row if me.can("khata") and row.get("partyId") in held["parties"] else False
    if tbl in ("bills", "returns"):
        pinned = id in held["bills"] or row.get("billId") in held["bills"]
        if not pinned and not (row["at"] >= now() - RECENT_DAYS * DAY and (me.can("return", "money") or (me.can("bill") and row.get("by") == me.id))):
            return False
        return (row if me.can("money") else _no_cost(row)) if may_open_bill(row, me) else False
    if tbl == "cash":
        if me.can("money"):
            return row if row["at"] >= now() - CASH_DAYS * DAY else False
        return row if me.can("bill") and row.get("by") == me.id and row.get("kind") != "close" and row["at"] >= now() - RECENT_DAYS * DAY else False
    return False  # moves, receipts, log: only ever looked up


# --- guessing, from the history of the whole shop


class History:
    """Who came and what was sold on which days. Kept for an hour, or until a tenth more has been recorded, as it goes through half a year of bills."""

    def __init__(self, store):
        self.store, self.at, self.seq, self.day = store, 0.0, 0, None

    def fresh(self):
        seq = self.store.db.execute("SELECT coalesce(max(seq),0) FROM records").fetchone()[0]
        if self.day == date.today() and time.monotonic() - self.at < 3600 and seq < self.seq * 1.1 + 20:
            return self
        self.day, self.seq = date.today(), seq
        self.parties, self.by = defaultdict(set), defaultdict(lambda: defaultdict(set))
        self.sold, self.arrived, baskets = {p: defaultdict(set) for p in guess.PARTS}, defaultdict(set), []
        since = now() - guess.DAYS * DAY
        rows = self.store.db.execute("SELECT tbl, body FROM records WHERE tbl IN ('bills','ledger','receipts') AND updated>=? ORDER BY updated DESC LIMIT 60000", (since,))
        for tbl, body in rows:
            r = json.loads(body)
            when = datetime.fromtimestamp(r["at"] / 1000)
            d = when.date().toordinal()
            if r.get("partyId") and tbl != "receipts":
                self.parties[r["partyId"]].add(d)
                self.by[r.get("by")][r["partyId"]].add(d)
            ids = [x.get("itemId") for x in r.get("lines") or [] if x.get("itemId")]
            if tbl == "bills":
                baskets.append(ids)
            for i in ids:
                (self.arrived if tbl == "receipts" else self.sold[guess.part_of(when.hour)])[i].add(d)
        self.near = guess.bought_together(baskets)
        self.at = time.monotonic()
        return self


def plan(store, history: History, me: Person) -> dict:
    """The customers to hold, and the order to show things in. Only what this person may open is ranked."""
    today, h = date.today().toordinal(), history.fresh()
    out: dict = {"parties": [], "bills": [], "likely": {}}
    if me.can("bill", "khata"):
        kinds = {r["id"]: json.loads(r["body"]) for r in store.db.execute("SELECT id, body FROM records WHERE tbl='parties' AND body IS NOT NULL")}
        mine = h.by.get(me.id, {})
        ranked = [x for x in guess.rank({k: v for k, v in h.parties.items() if k in kinds}, today, mine) if kinds[x[0]].get("kind") == "customer"]
        out["parties"] = guess.choose(ranked, *(CREDIT if me.can("khata") else BILLING))
        # Someone added in the last week has no habits yet, but is likely to be back.
        made = store.db.execute("SELECT id FROM records WHERE tbl='parties' AND updated>=?", (now() - 7 * DAY,))
        have = set(out["parties"])
        out["parties"] += [r["id"] for r in made if r["id"] not in have and r["id"] not in h.parties and kinds.get(r["id"], {}).get("kind") == "customer"][:20]
        out["likely"]["parties"] = list(out["parties"])
        if me.can("khata"):
            out["parties"] += [k for k, p in kinds.items() if p.get("kind") == "supplier"]
    if me.can("bill"):
        out["likely"]["sell"] = {part: [i for i, _ in guess.rank(sold, today)[:40]] for part, sold in h.sold.items()}
        shown = {i for ids in out["likely"]["sell"].values() for i in ids}
        out["likely"]["with"] = {i: ids for i, ids in h.near.items() if i in shown}
    if me.can("stock"):
        out["likely"]["receive"] = [i for i, _ in guess.rank(h.arrived, today)[:40]]
    return out


def current(store, history: History, device: str, me: Person | None) -> tuple[str, dict]:
    """This phone's plan. A new one is made for another person, other rights or another day."""
    empty = {"parties": [], "bills": [], "likely": {}}
    if not me:
        return "nobody", empty
    scope = hashlib.sha256(f"{me.id}|{me.rights}|{date.today()}".encode()).hexdigest()[:16]
    row = store.db.execute("SELECT * FROM plans WHERE device=?", (device,)).fetchone()
    if row and row["scope"] == scope:
        return scope, json.loads(row["body"])
    made = plan(store, history, me)
    save(store, device, me.id, scope, made)
    return scope, made


def save(store, device: str, user: str, scope: str, body: dict):
    store.db.execute("INSERT INTO plans VALUES (?,?,?,?) ON CONFLICT(device) DO UPDATE SET user=excluded.user, scope=excluded.scope, body=excluded.body", (device, user, scope, json.dumps(body)))


def pin(store, device: str, scope: str, body: dict, what: str, id: str):
    """Something opened by hand stays on the phone, and up to date, for the rest of the day."""
    if id not in body[what]:
        body[what].append(id)
        store.db.execute("UPDATE plans SET body=? WHERE device=? AND scope=?", (json.dumps(body), device, scope))


def add_customer(store, id: str, kind: str):
    """A new customer or supplier goes straight to the phones of those who may see them."""
    for p in store.db.execute("SELECT * FROM plans").fetchall():
        user = store.body("users", p["user"])
        if user and may_open_party({"kind": kind}, Person(user)):
            pin(store, p["device"], p["scope"], json.loads(p["body"]), "parties", id)


def holding(store, me: Person | None, held: dict, signed_in: set[str]) -> list[dict]:
    """Everything that belongs on the phone now."""
    q = store.db.execute
    rows = q("SELECT tbl, id, body FROM records WHERE tbl IN ('users','kv','places','items','stock') AND body IS NOT NULL").fetchall()
    if me:
        t = now()
        rows += q("SELECT tbl, id, body FROM records WHERE tbl='parties'").fetchall()
        rows += q("SELECT tbl, id, body FROM records WHERE tbl IN ('bills','returns') AND updated>=?", (t - RECENT_DAYS * DAY,)).fetchall()
        rows += q("SELECT tbl, id, body FROM records WHERE tbl='cash' AND updated>=?", (t - CASH_DAYS * DAY,)).fetchall()
        for id in held["bills"]:
            rows += bill_rows(store, id)
        for id in held["parties"]:
            rows += q("SELECT tbl, id, body FROM records WHERE tbl='dues' AND id=?", (id,)).fetchall()
            if me.can("khata"):
                rows += q("SELECT tbl, id, body FROM records WHERE tbl='ledger' AND json_extract(body,'$.partyId')=? ORDER BY updated DESC LIMIT 20", (id,)).fetchall()
    out = {(r["tbl"], r["id"]): seen for r in rows if r["body"] and (seen := view(store, r["tbl"], r["id"], json.loads(r["body"]), me, held, signed_in))}
    return [{"t": t, "id": id, "row": row} for (t, id), row in out.items()] + [likely(held)]


def likely(held: dict) -> dict:
    return {"t": "kv", "id": "likely", "row": {"k": "likely", "v": held["likely"]}}


def bill_rows(store, id: str) -> list:
    q = store.db.execute
    return q("SELECT tbl, id, body FROM records WHERE tbl IN ('bills','returns') AND id=?", (id,)).fetchall() + \
        q("SELECT tbl, id, body FROM records WHERE tbl='returns' AND json_extract(body,'$.billId')=?", (id,)).fetchall()


# --- totals, which a phone without all the records can't work out


def add_up(store, tbl: str, row: dict, device: str):
    """Keeps the stock and what each person owes beside the records they come from."""
    if tbl == "moves":
        k = "|".join(str(row.get(f) or "") for f in ("siteId", "itemId", "placeId", "exp"))
        old = store.body("stock", k) or {"k": k, **{f: row.get(f) or "" for f in ("siteId", "itemId", "placeId", "exp")}, "qty": 0}
        qty = old["qty"] + row["qty"]
        store.put("stock", k, now(), device, {**old, "qty": qty} if qty else None)
    elif tbl == "ledger" and row.get("partyId"):
        old = store.body("dues", row["partyId"]) or {"id": row["partyId"], "amount": 0}
        store.put("dues", row["partyId"], now(), device, {**old, "amount": old["amount"] + row["amount"]})


def rebuild(store):
    """Once, for a shop that was shared before totals were kept here."""
    for tbl in ("moves", "ledger"):
        for r in store.db.execute("SELECT body FROM records WHERE tbl=? ORDER BY seq", (tbl,)).fetchall():
            add_up(store, tbl, json.loads(r["body"]), "")


def drawer(store, until: int) -> dict:
    """The same sums as drawer() in ops.js, from every phone's records."""
    last = store.db.execute("SELECT body FROM records WHERE tbl='cash' AND updated<? AND json_extract(body,'$.kind')='close' ORDER BY updated DESC LIMIT 1", (until,)).fetchone()
    last = json.loads(last["body"]) if last else {}
    got = defaultdict(list)
    for r in store.db.execute("SELECT tbl, body FROM records WHERE tbl IN ('bills','returns','ledger','cash') AND updated>? AND updated<=?", (last.get("at", 0), until)):
        got[r["tbl"]].append(json.loads(r["body"]))
    cash = [c for c in got["cash"] if c.get("kind") != "close"]

    def paid(mode):
        return -sum(x["amount"] for x in got["ledger"] if x.get("kind") in ("payment", "paid") and x.get("mode") == mode)

    def by(mode):
        return sum(b["total"] for b in got["bills"] if b.get("mode") == mode) - sum(r["total"] for r in got["returns"] if r.get("mode") == mode)

    d = {"since": last.get("at", 0), "start": last.get("left", 0), "entries": sorted(cash, key=lambda c: -c["at"]),
         "sales": by("cash") + sum(b.get("paidNow", 0) for b in got["bills"] if b.get("mode") == "credit"), "payments": paid("cash"),
         "other": sum(c["amount"] for c in cash if c.get("mode") == "cash"), "upi": by("upi") + paid("upi") + sum(c["amount"] for c in cash if c.get("mode") == "upi"), "card": by("card")}
    return {**d, "expected": d["start"] + d["sales"] + d["payments"] + d["other"]}


def complete(store, tbl: str, row: dict) -> dict:
    """Fills in what the phone that made a record wasn't allowed to know: cost prices, and the cash expected."""
    if tbl == "cash" and row.get("kind") == "close" and row.get("expected") is None:
        d = drawer(store, int(row["at"]))
        return {**row, **{k: d[k] for k in ("expected", "sales", "payments", "other", "upi", "card")}}
    if tbl in ("bills", "returns") and any("cost" not in x for x in row.get("lines") or []):
        bill = (store.body("bills", row.get("billId") or "") or {}).get("lines") or [] if tbl == "returns" else []

        def cost(x):
            if isinstance(x.get("i"), int) and 0 <= x["i"] < len(bill):
                return bill[x["i"]].get("cost", 0)
            return (store.body("items", str(x.get("itemId"))) or {}).get("cost", 0)

        return {**row, "lines": [x if "cost" in x else {**x, "cost": cost(x)} for x in row["lines"]]}
    return row


# --- lookups


class NotAllowed(Exception):
    pass


def _need(ok: bool):
    if not ok:
        raise NotAllowed


def look(store, history: History, device: str, me: Person, signed_in: set[str], ask: dict) -> dict:
    """One question from a phone, under the same access rules. Single records are also pinned to it."""
    kind, id = ask.get("kind"), str(ask.get("id") or "")
    scope, held = current(store, history, device, me)
    q = store.db.execute

    def load(rows):
        return [json.loads(r["body"]) for r in rows if r["body"]]

    def shown(rows):
        return [{"t": r["tbl"], "id": r["id"], "row": v} for r in rows if r["body"] and (v := view(store, r["tbl"], r["id"], json.loads(r["body"]), me, held, signed_in))]

    def bills(where, args):
        rows = {t: load(q(f"SELECT body FROM records WHERE tbl='{t}' AND {where} ORDER BY updated DESC", args)) for t in ("bills", "returns")}
        return {t: [b if me.can("money") else _no_cost(b) for b in v] for t, v in rows.items()}

    if kind == "bill":
        row = store.body("bills", id) or store.body("returns", id)
        if not row:
            return {"rows": []}
        _need(may_open_bill(row, me))
        pin(store, device, scope, held, "bills", id)
        moves = q("SELECT tbl, id, body FROM records WHERE tbl='moves' AND json_extract(body,'$.docId')=?", (id,)).fetchall() if me.can("return") else []
        for r in shown(bill_rows(store, id)) if me.can("return") else []:
            if r["t"] == "returns" and r["id"] != id:
                moves += q("SELECT tbl, id, body FROM records WHERE tbl='moves' AND json_extract(body,'$.docId')=?", (r["id"],)).fetchall()
        return {"rows": shown(bill_rows(store, id)) + [{"t": "moves", "id": m["id"], "row": json.loads(m["body"])} for m in moves]}
    if kind == "party":
        row = store.body("parties", id)
        if not row:
            return {"rows": []}
        _need(may_open_party(row, me))
        pin(store, device, scope, held, "parties", id)
        rows = q("SELECT tbl, id, body FROM records WHERE tbl IN ('parties','dues') AND id=?", (id,)).fetchall()
        if me.can("khata"):
            rows += q("SELECT tbl, id, body FROM records WHERE tbl='ledger' AND json_extract(body,'$.partyId')=? ORDER BY updated DESC LIMIT 200", (id,)).fetchall()
        return {"rows": shown(rows)}
    if kind == "parties":
        who, text = ("supplier" if ask.get("who") == "supplier" else "customer"), str(ask.get("q") or "").strip().lower()
        _need(may_open_party({"kind": who}, me))
        # Someone who only bills finds a customer by asking for them, and can't page through the whole list.
        if not me.can("khata") and len(text) < 3:
            return {"parties": []}
        found = [p for p in load(q("SELECT body FROM records WHERE tbl='parties'")) if p.get("kind") == who and all(w in f"{p.get('name')} {p.get('phone')}".lower() for w in text.split())]
        if not me.can("khata"):
            return {"parties": [{"id": p["id"], "name": p["name"], "phone": "…" + str(p.get("phone") or "")[-4:] if p.get("phone") else ""} for p in sorted(found, key=lambda p: p["name"])[:8]]}
        sign, due = (-1 if who == "supplier" else 1), {d["id"]: d["amount"] for d in load(q("SELECT body FROM records WHERE tbl='dues'"))}
        out = sorted(({"id": p["id"], "name": p["name"], "phone": p.get("phone") or "", "due": sign * due.get(p["id"], 0)} for p in found), key=lambda p: (-p["due"], p["name"]))
        return {"parties": out[:500], "total": sum(max(0, p["due"]) for p in out)}
    if kind == "day":
        _need(me.can("bill", "return", "money"))
        got = bills("json_extract(body,'$.day')=?", (str(ask.get("day")),))
        return got if me.can("return", "money") else {t: [b for b in v if b.get("by") == me.id] for t, v in got.items()}
    if kind == "month":
        _need(me.can("money"))
        between = (f"{ask.get('month')}-01", f"{ask.get('month')}-31")
        return {**bills("json_extract(body,'$.day') BETWEEN ? AND ?", between), "cash": load(q("SELECT body FROM records WHERE tbl='cash' AND json_extract(body,'$.day') BETWEEN ? AND ?", between))}
    if kind == "item":
        _need(me.can("stock", "items", "money"))
        return {"moves": load(q("SELECT body FROM records WHERE tbl='moves' AND json_extract(body,'$.itemId')=? ORDER BY updated DESC, seq DESC LIMIT 30", (id,)))}
    if kind == "drawer":
        _need(me.can("money"))
        return drawer(store, now() + 60_000)
    if kind == "log":
        _need(me.owner)
        who, limit = str(ask.get("who") or "all"), min(max(int(ask.get("limit") or 100), 1), 5000)
        return {"log": load(q("SELECT body FROM records WHERE tbl='log' AND (?='all' OR json_extract(body,'$.by')=?) ORDER BY updated DESC LIMIT ?", (who, who, limit)))}
    if kind == "all":
        _need(me.owner)
        rows = q("SELECT seq, tbl, id, body FROM records WHERE seq>? ORDER BY seq LIMIT 1000", (int(ask.get("after") or 0),)).fetchall()
        return {"rows": [{"t": r["tbl"], "id": r["id"], "row": json.loads(r["body"])} for r in rows if r["body"]], "after": rows[-1]["seq"] if rows else 0, "more": len(rows) == 1000}
    raise NotAllowed
