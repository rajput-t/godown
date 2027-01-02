"""What each account's phone holds and can look up, and that stock, dues and cash still add up."""
import json
import random
import sqlite3
from datetime import date

import backtest
import compartments as parts
import godown_server as g
import guess
import pytest
from test_server import Phone, add, edit, fact, secret, shop  # noqa: F401

TODAY = date.today().isoformat()
DAY = 86_400_000


def person(shop, id, can):
    _, _, first = shop
    first.sync(edit("users", id, name=id, owner=False, active=True, can=can, prefs={}))
    assert first.post("pin", id=id, secret=secret("1234"), session=first.sessions["own"]).status_code == 200
    phone, _ = add(shop)
    assert phone.signin(id, "1234").status_code == 200
    phone.sync()
    return phone


def bill(id, by, party="", at=None, **more):
    at = at or g.now() - 1000
    return fact("bills", id, at=at, no=id, day=more.pop("day", TODAY), by=by, partyId=party, mode="cash", total=900, paidNow=900, lines=[{"itemId": "i", "qty": 1000, "net": 900, "cost": 700}], **more)


@pytest.fixture
def busy(shop):  # noqa: F811
    """A shop with an item, a supplier, 120 customers of whom a few come every day, and money owed."""
    _, _, first = shop
    first.sync(edit("items", "i", name="Soap", price=900, cost=700, codes=["1"]), edit("parties", "sup", kind="supplier", name="Agency", phone="111", gstin="G"),
               *[edit("parties", f"c{n}", kind="customer", name=f"Customer {n}", phone=f"98000{n:05}", limit=5000 if n == 1 else 0) for n in range(120)])
    now = g.now()
    facts = [bill(f"b{n}-{d}", "own", f"c{n}", at=now - d * DAY - 1000, day=date.fromordinal(date.today().toordinal() - d).isoformat()) for n in range(5) for d in range(1, 41)]
    facts += [bill(f"once{n}", "own", f"c{n}", at=now - 90 * DAY, day="2020-01-01") for n in range(5, 120)]
    facts += [fact("ledger", f"l{n}", partyId=f"c{n}", amount=100 * n, kind="bill", by="own") for n in range(120)] + [fact("ledger", "ls", partyId="sup", amount=-5000, kind="receipt", by="own")]
    facts += [fact("moves", "m1", siteId="main", itemId="i", placeId="", exp="", qty=50000, by="own"), fact("log", "g1", kind="price", by="own", note="x"), fact("cash", "e1", day=TODAY, kind="expense", amount=-300, mode="cash", by="own"), fact("receipts", "r1", lines=[], by="own")]
    first.sync(*facts)
    return shop


def test_a_cashier_holds_the_price_list_likely_customers_and_their_own_bills(busy):
    _, _, first = busy
    ravi = person(busy, "ravi2", ["bill"])
    assert ravi.has["items", "i"] == {"id": "i", "updated": 10, "name": "Soap", "price": 900, "codes": ["1"]}  # no cost price
    assert ravi.has["stock", "main|i||"]["qty"] == 50000
    assert {"c0", "c1", "c2", "c3", "c4"} <= ravi.ids("parties") and "sup" not in ravi.ids("parties")
    assert len(ravi.ids("parties")) <= parts.BILLING[1]
    assert ravi.ids("dues") == {"c1"}  # the only one with a limit to check
    for t in ("bills", "returns", "ledger", "moves", "receipts", "log", "cash"):
        assert not ravi.ids(t), t
    first.sync(bill("new", "own", "c0"), fact("log", "g2", kind="x", by="own"))
    ravi.sync(bill("mine", "ravi2", "c0"))
    assert not ravi.ids("bills") and not ravi.ids("log")


def test_every_lookup_keeps_to_the_account(busy):
    can = {"bill": ["bill"], "khata": ["khata"], "stock": ["stock"], "return": ["return"], "money": ["money"], "none": []}
    allowed = {
        "bill": {"bill", "khata", "return", "money"} - {"bill"}, "party": {"bill", "khata"}, "parties": {"bill", "khata"}, "day": {"bill", "return", "money"},
        "month": {"money"}, "item": {"stock", "money"}, "drawer": {"money"}, "log": set(), "all": set(),
    }
    ask = {"bill": {"id": "b0-1"}, "party": {"id": "c50"}, "parties": {"q": "customer"}, "day": {"day": TODAY}, "month": {"month": TODAY[:7]}, "item": {"id": "i"}}
    for who, rights in can.items():
        phone = person(busy, "u" + who, rights)
        for kind, people in allowed.items():
            status = phone.look(kind, **ask.get(kind, {})).status_code
            assert status == (200 if who in people else 403), (who, kind, status)
        assert phone.look("nonsense").status_code == 403
    assert all(busy[2].look(kind, **ask.get(kind, {})).status_code == 200 for kind in allowed)


def test_costs_reach_only_those_who_need_them(busy):
    for who, rights, sees in (("a", ["return"], False), ("b", ["khata"], False), ("c", ["money"], True)):
        phone = person(busy, who, rights)
        got = phone.look("bill", id="b0-1").json()["rows"]
        assert ("cost" in str(got)) is sees and ("cost" in str(phone.has)) is sees


def test_someone_who_only_bills_cannot_page_through_the_customers(busy):
    ravi = person(busy, "ravi2", ["bill"])
    assert ravi.look("parties", q="cu").json() == {"parties": []}
    found = ravi.look("parties", q="customer").json()["parties"]
    assert len(found) == 8 and "due" not in found[0] and found[0]["phone"].startswith("…") and len(found[0]["phone"]) == 5
    assert ravi.look("parties", who="supplier", q="agency").status_code == 403
    assert ravi.look("party", id="sup").status_code == 403


def test_a_customer_who_is_looked_up_stays_and_is_kept_up_to_date(busy):
    _, _, first = busy
    meena = person(busy, "meena", ["bill"])
    away = next(f"c{n}" for n in range(119, 0, -1) if f"c{n}" not in meena.ids("parties"))
    assert [r["id"] for r in meena.look("party", id=away).json()["rows"]] == [away]
    first.sync(edit("parties", away, updated=99, kind="customer", name="Renamed"))
    meena.sync()
    assert meena.has["parties", away]["name"] == "Renamed"
    first.sync(edit("parties", "fresh", kind="customer", name="New today"))
    meena.sync()
    assert "fresh" in meena.ids("parties")


def test_credit_accounts_hold_what_is_owed_and_can_list_everyone(busy):
    k = person(busy, "kavi", ["khata"])
    assert k.has["dues", "sup"]["amount"] == -5000 and k.has["parties", "sup"]["phone"] == "111"
    assert {p for p in k.ids("ledger")} <= {f"l{n}" for n in range(120)} | {"ls"}
    got = k.look("parties", who="customer").json()
    assert len(got["parties"]) == 120 and got["parties"][0]["id"] == "c119" and got["total"] == sum(100 * n for n in range(120))
    assert k.look("parties", who="supplier").json()["total"] == 5000


def test_stock_helpers_get_supplier_names_and_change_only_costs(busy):
    _, store, _ = busy
    s = person(busy, "sunil", ["stock"])
    assert s.ids("parties") == {"sup"} and set(s.has["parties", "sup"]) == {"id", "kind", "name", "updated"}
    assert not s.ids("dues") and s.has["items", "i"]["cost"] == 700
    s.sync(edit("items", "i", "sunil", updated=50, name="Mine", price=1, cost=650))
    assert store.body("items", "i") == {"id": "i", "updated": 50, "name": "Soap", "price": 900, "cost": 650, "codes": ["1"]}
    # Their copy of the supplier is partial. Sending it back must not lose the rest.
    s.sync(edit("parties", "sup", "sunil", updated=60, kind="supplier", name="Agency Ltd"))
    assert store.body("parties", "sup")["gstin"] == "G"


def test_a_refused_edit_does_not_show_a_hidden_record(busy):
    ravi = person(busy, "ravi2", ["bill"])
    away = next(f"c{n}" for n in range(119, 0, -1) if f"c{n}" not in ravi.ids("parties"))
    answers = ravi.sync(edit("parties", away, "ravi2", updated=1, name="x"), edit("items", "i", "ravi2", updated=1, price=1), edit("parties", "sup", "ravi2", updated=1, name="x"))["answers"]
    assert [a["known"] for a in answers] == [False, True, False]
    assert answers[0]["row"] is None and answers[2]["row"] is None and "cost" not in answers[1]["row"]


def test_another_person_or_lost_rights_empty_the_phone(busy):
    _, _, first = busy
    phone = person(busy, "boss", ["money", "khata"])
    assert phone.ids("bills") and phone.ids("ledger") and phone.ids("cash")
    first.sync(edit("users", "boss", updated=50, name="boss", owner=False, active=True, can=["bill"], prefs={}))
    assert phone.sync()["known"]
    assert not phone.ids("bills") and not phone.ids("ledger") and not phone.ids("cash")
    first.sync(edit("users", "boss", updated=60, name="boss", owner=False, active=False, can=["bill"], prefs={}))
    assert not phone.sync()["known"]
    assert {t for t, _ in phone.has} == {"users", "kv"}
    assert phone.look("day", day=TODAY).status_code == 401


def test_nothing_leaves_the_phone_before_it_has_all_been_sent(shop):  # noqa: F811
    _, _, first = shop
    first.scope = ""
    got = first.post("sync", cursor=0, scope="", me="own", changes=[bill("b", "own")], sessions=first.sessions).json()
    assert got["more"] and "replace" not in got and got["rows"] == []
    assert first.post("sync", cursor=0, scope="", me="own", changes=[], sessions=first.sessions).json()["replace"]


def test_totals_agree_with_the_records_in_any_order(shop):  # noqa: F811
    _, store, first = shop
    r, want_stock, want_due, changes = random.Random(3), {}, {}, []
    for n in range(300):
        i, p, q = f"i{r.randrange(4)}", r.choice(["", "A1"]), r.randint(-9, 9) * 500
        changes.append(fact("moves", f"m{n}", siteId="main", itemId=i, placeId=p, exp="", qty=q))
        want_stock[f"main|{i}|{p}|"] = want_stock.get(f"main|{i}|{p}|", 0) + q
        c, a = f"c{r.randrange(5)}", r.randint(-500, 500)
        changes.append(fact("ledger", f"l{n}", partyId=c, amount=a))
        want_due[c] = want_due.get(c, 0) + a
    r.shuffle(changes)
    first.sync(*changes[:350])
    first.sync(*changes[200:])  # part of it is sent twice
    rows = {t: {x["id"]: json.loads(x["body"]) for x in store.db.execute("SELECT id, body FROM records WHERE tbl=? AND body IS NOT NULL", (t,))} for t in ("stock", "dues")}
    assert {k: v["qty"] for k, v in rows["stock"].items()} == {k: v for k, v in want_stock.items() if v}
    assert {k: v["amount"] for k, v in rows["dues"].items()} == want_due
    assert first.sync({"t": "moves", "id": "bad", "row": {"id": "bad", "at": 5, "qty": "1"}})["answers"][0]["why"] == "bad"


def test_the_server_fills_in_costs_and_the_expected_cash(busy):
    _, store, first = busy
    ravi = person(busy, "ravi2", ["bill"])
    now = g.now()
    line = {"itemId": "i", "qty": 1000, "net": 900}
    ravi.sync(fact("cash", "open", at=now - 900, day=TODAY, kind="close", counted=0, left=1000, expected=0, by="ravi2"),
              fact("bills", "x1", at=now - 800, day=TODAY, no="x1", by="ravi2", mode="cash", total=900, paidNow=900, lines=[line]),
              fact("bills", "x2", at=now - 700, day=TODAY, no="x2", by="ravi2", mode="credit", total=900, paidNow=200, partyId="c0", lines=[line]),
              fact("returns", "x3", at=now - 600, day=TODAY, no="x3", by="ravi2", mode="cash", total=100, billId="x1", lines=[{**line, "i": 0}]),
              fact("ledger", "x4", at=now - 500, partyId="c0", amount=-50, kind="payment", mode="cash", by="ravi2"),
              fact("cash", "x5", at=now - 400, day=TODAY, kind="expense", amount=-30, mode="cash", by="ravi2"),
              fact("cash", "shut", at=now - 300, day=TODAY, kind="close", counted=1900, left=0, expected=None, by="ravi2"))
    assert store.body("bills", "x1")["lines"][0]["cost"] == 700 and store.body("returns", "x3")["lines"][0]["cost"] == 700
    assert store.body("cash", "shut")["expected"] == 1000 + 900 + 200 - 100 + 50 - 30
    assert "expected" not in str(ravi.sync()) and not [c for c in ravi.ids("cash") if c in ("open", "shut")]
    first.sync()
    assert first.has["cash", "shut"]["expected"] == 2020


def test_the_owner_can_fetch_every_record(busy):
    _, store, first = busy
    after, more, got = 0, True, set()
    while more:
        r = first.look("all", after=after).json()
        got |= {(x["t"], x["id"]) for x in r["rows"]}
        after, more = r["after"], r["more"]
    assert got == {(r["tbl"], r["id"]) for r in store.db.execute("SELECT tbl, id FROM records WHERE body IS NOT NULL")}


def test_a_shop_shared_before_totals_were_kept_is_added_up_once(tmp_path):
    g.Store(tmp_path).db.close()
    db = sqlite3.connect(tmp_path / "godown.db")
    db.execute("PRAGMA user_version=0")
    for n in range(3):
        db.execute("INSERT INTO records (tbl,id,updated,device,body) VALUES ('moves',?,1,'',?)", (f"m{n}", json.dumps({"id": f"m{n}", "at": 1, "siteId": "main", "itemId": "i", "placeId": "", "exp": "", "qty": 5})))
    db.commit()
    db.close()
    for _ in range(2):
        store = g.Store(tmp_path)
        assert store.body("stock", "main|i||")["qty"] == 15
        store.db.close()


def test_guesses_beat_simple_rules_on_made_up_shops():
    got = [backtest.measure(backtest.made_up_shop(s), test_days=20) for s in (1, 2)]
    for m in got:
        assert m["model"] > max(m["most recent"], m["most often"], m["often lately"]) + 0.05, m
        assert m["held"] < m["customers"] / 2


def test_guesses_follow_habits():
    today = date(2026, 12, 30).toordinal()
    weekly, other, daily = {today - 7 * n for n in range(1, 10)}, {today - 3 - 7 * n for n in range(9)}, {today - n for n in range(1, 60)}
    order = [id for id, _ in guess.rank({"other": other, "weekly": weekly, "daily": daily}, today)]
    assert set(order[:2]) == {"daily", "weekly"} and order[2] == "other"
    assert guess.rank({}, today) == [] and guess.choose([], 0.9, 5) == []
    near = guess.bought_together([["tea", "sugar"]] * 5 + [["soap"]] * 10 + [["tea", "soap"]])
    assert near["tea"] == ["sugar"] and "soap" not in near
