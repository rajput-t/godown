import base64
import hashlib
import sqlite3
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).parents[1]))
import godown_server as g  # noqa: E402

ROUNDS = 100_000


def secret(pin):
    salt = b"0123456789abcdef"
    return {"salt": base64.b64encode(salt).decode(), "iterations": ROUNDS, "hash": base64.b64encode(hashlib.pbkdf2_hmac("sha256", pin.encode(), salt, ROUNDS)).decode()}


OWNER = {"id": "own", "name": "Asha", "owner": True, "active": True, "can": [], "prefs": {}, "updated": 1}


class Phone:
    def __init__(self, client, made):
        self.client, self.made, self.cursor, self.sessions, self.scope, self.me, self.has = client, made, 0, {}, "", "", {}
        if "session" in made:
            self.sessions["own"], self.me = made["session"], "own"

    def post(self, path, **body):
        return self.client.post("/api/" + path, json=body, headers={"Authorization": "Bearer " + self.made["token"]})

    def sync(self, *changes):
        """One exchange after another, as the app does, until there is nothing more. `has` is what the phone then holds."""
        answers, rows, changes = [], [], list(changes)
        while True:
            r = self.post("sync", cursor=self.cursor, scope=self.scope, me=self.me, changes=changes, sessions=self.sessions)
            assert r.status_code == 200, r.text
            got = r.json()
            self.cursor, self.scope, changes = got["cursor"], got["scope"], []
            if got.get("replace"):
                self.has, rows = {}, []
            for x in got["rows"]:
                self.has.pop((x["t"], x["id"]), None) if x["row"] is None else self.has.update({(x["t"], x["id"]): x["row"]})
            answers, rows = answers + got["answers"], rows + got["rows"]
            if not got["more"]:
                return {"answers": answers, "rows": rows, "known": got["known"]}

    def ids(self, t):
        return {id for (table, id) in self.has if table == t}

    def signin(self, user, pin):
        r = self.post("signin", user=user, pin=pin)
        if r.status_code == 200:
            self.sessions[user], self.me = r.json()["session"], user
        return r

    def look(self, kind, **ask):
        return self.post("look", ask={"kind": kind, **ask}, me=self.me, session=self.sessions.get(self.me, ""))


def edit(t, id, by="own", updated=10, **row):
    body = {"id": id, "updated": updated, **row}
    return {"t": t, "id": id, "by": by, "at": updated, "row": {"k": id, "v": {**row, "updated": updated}} if t == "kv" else body}


def fact(t, id, **row):
    at = row.pop("at", g.now() - 1000)
    return {"t": t, "id": id, "by": "ravi", "at": at, "row": {"id": id, "at": at, **row}}


@pytest.fixture
def shop(tmp_path):
    app = g.create_app(tmp_path, tmp_path / "none")
    client = TestClient(app)
    store = app.state.store
    code = store.db.execute("SELECT code FROM codes WHERE kind='setup'").fetchone()["code"]
    start = {"code": code, "device": "Counter", "series": "A", "owner": OWNER, "pins": [{"id": "own", "secret": secret("246810"), "at": 0}, {"id": "recovery", "secret": secret("ABCD"), "at": 0}]}
    first = Phone(client, client.post("/api/setup", json=start).json())
    first.sync(edit("users", "own", **{k: v for k, v in OWNER.items() if k not in ("id", "updated")}), edit("kv", "settings", name="Shop"),
               edit("users", "ravi", name="Ravi", owner=False, active=True, can=["bill"], prefs={}))
    assert first.post("pin", id="ravi", secret=secret("1234"), session=first.sessions["own"]).status_code == 200
    store.start = start
    return client, store, first


def add(shop):
    client, _, first = shop
    code = first.post("invite", session=first.sessions["own"]).json()["code"]
    return Phone(client, client.post("/api/join", json={"code": code.lower(), "device": "Back"}).json()), code


def test_setup_can_be_retried_until_records_arrive_and_then_closes(tmp_path):
    app = g.create_app(tmp_path, tmp_path / "none")
    client, store = TestClient(app), app.state.store
    code = store.db.execute("SELECT code FROM codes").fetchone()["code"]
    body = {"code": code, "device": "x", "series": "A", "owner": OWNER, "pins": [{"id": "own", "secret": secret("246810"), "at": 0}]}
    assert client.post("/api/setup", json={**body, "code": "AAAA-AAAA"}).status_code == 403
    lost = Phone(client, client.post("/api/setup", json=body).json())
    kept = Phone(client, client.post("/api/setup", json=body).json())
    assert lost.post("sync", cursor=0, changes=[], sessions={}).status_code == 401
    kept.sync(edit("kv", "settings", name="Shop"))
    assert client.get("/api/hello").json()["ready"]
    assert client.post("/api/setup", json=body).status_code == 409


def test_a_new_phone_gets_names_only_until_someone_signs_in(shop):
    client, _, first = shop
    first.sync(fact("bills", "b1", no="A2627-00001", total=900, by="own"), edit("items", "i", name="Soap", price=10, cost=8), edit("parties", "p", kind="customer", name="Gita"))
    second, code = add(shop)
    assert second.made["series"] != first.made["series"]
    second.sync()
    assert set(second.has) == {("users", "own"), ("users", "ravi"), ("kv", "settings"), ("kv", "likely")}
    assert second.has["users", "ravi"]["can"] == []
    assert "secret" not in str(second.has) and "hash" not in str(second.has)
    assert client.post("/api/join", json={"code": code, "device": "again"}).status_code == 403


def test_facts_are_kept_once_and_never_changed(shop):
    _, store, first = shop
    second, _ = add(shop)
    bill = fact("bills", "b1", total=900)
    first.sync(bill, bill)
    first.sync(bill)  # the answer was lost, so it is sent again
    second.sync(fact("bills", "b1", total=1))
    assert store.body("bills", "b1")["total"] == 900
    assert store.db.execute("SELECT count(*) FROM records WHERE tbl='bills'").fetchone()[0] == 1
    assert not [r for r in first.sync()["rows"] if r["t"] == "bills"]


def test_the_newest_edit_wins_and_the_loser_is_told(shop):
    _, store, first = shop
    second, _ = add(shop)
    assert second.signin("own", "246810").status_code == 200
    first.sync(edit("items", "i", updated=200, price=20))
    answer = second.sync(edit("items", "i", updated=100, price=10))["answers"][0]
    assert answer["why"] == "older" and answer["row"]["price"] == 20
    second.sync(edit("items", "i", updated=300, price=30))
    first.sync()
    assert first.has["items", "i"]["price"] == 30
    far = int(time.time() * 1000) + 10**10
    second.sync(edit("items", "i", updated=far, price=40))
    assert store.get("items", "i")["updated"] < far


def test_edits_need_a_checked_sign_in_and_the_right_activity(shop):
    _, store, first = shop
    second, _ = add(shop)
    # claiming to be the owner, with no session or with someone else's
    assert second.sync(edit("items", "i", price=1))["answers"][0]["why"] == "signin"
    second.signin("ravi", "1234")
    second.sessions["own"] = second.sessions["ravi"]
    assert second.sync(edit("items", "i", price=1))["answers"][0]["why"] == "signin"
    del second.sessions["own"]
    why = [a["why"] for a in second.sync(edit("items", "i", "ravi", price=1), edit("kv", "settings", "ravi", name="Mine"), edit("users", "new", "ravi", owner=True, active=True, can=[]))["answers"]]
    assert why == ["forbidden"] * 3
    second.sync(edit("users", "ravi", "ravi", updated=50, name="Boss", owner=True, active=True, can=["money"], prefs={"lang": "hi"}))
    ravi = store.body("users", "ravi")
    assert (ravi["name"], ravi["owner"], ravi["can"], ravi["prefs"]) == ("Ravi", False, ["bill"], {"lang": "hi"})
    first.sync(edit("parties", "p", name="Gita", limit=500))
    second.sync(edit("parties", "p", "ravi", updated=60, name="Gita", phone="98", limit=99999))
    assert store.body("parties", "p") == {"id": "p", "updated": 60, "name": "Gita", "phone": "98", "limit": 500}
    # a sale is taken even so
    assert not second.sync(fact("bills", "b9", total=1))["answers"]


def test_switching_someone_off_and_changing_a_pin_end_their_sessions(shop):
    _, store, first = shop
    second, _ = add(shop)
    second.signin("ravi", "1234")
    first.post("pin", id="ravi", secret=secret("9999"), session=first.sessions["own"])
    assert second.sync(edit("parties", "p", "ravi", name="G"))["answers"][0]["why"] == "signin"
    assert store.body("users", "ravi")["pinAt"] > 0
    assert second.signin("ravi", "1234").status_code == 403
    assert second.signin("ravi", "9999").status_code == 200
    assert second.post("pin", id="own", secret=secret("0000"), session=second.sessions["ravi"]).status_code == 403
    first.sync(edit("users", "ravi", updated=99, name="Ravi", active=False, can=["bill"], prefs={}))
    assert second.sync(edit("parties", "p", "ravi", name="G"))["answers"][0]["why"] == "signin"
    assert second.signin("ravi", "9999").status_code == 403


def test_the_owner_cannot_be_switched_off_or_doubled(shop):
    _, store, first = shop
    first.sync(edit("users", "own", updated=70, name="Asha", owner=False, active=False, can=[], prefs={}), edit("users", "two", updated=70, name="Two", owner=True, active=True, can=[], prefs={}))
    assert store.body("users", "own")["owner"] and store.body("users", "own")["active"]
    assert not store.body("users", "two")["owner"]


def test_guessing_is_slowed_down(shop):
    client, _, first = shop
    for _ in range(5):
        assert first.signin("ravi", "0000").status_code == 403
    assert first.signin("ravi", "1234").status_code == 429
    for _ in range(5):
        client.post("/api/join", json={"code": "AAAA-AAAA", "device": "x"})
    assert client.post("/api/join", json={"code": "AAAA-AAAA", "device": "x"}).status_code == 429


def test_a_removed_phone_is_shut_out_and_its_prefix_retired(shop):
    _, _, first = shop
    second, _ = add(shop)
    listed = first.post("phones", session=first.sessions["own"], remove=second.made["device"]).json()["phones"]
    assert [p["name"] for p in listed] == ["Counter"]
    assert second.post("sync", cursor=0, changes=[], sessions={}).status_code == 403
    third, _ = add(shop)
    assert third.made["series"] not in ("A", second.made["series"])


def test_recovery_code(shop):
    _, _, first = shop
    second, _ = add(shop)
    assert second.post("recover", code="WRONG", secret=secret("135791"), recovery=secret("NEW")).status_code == 403
    got = second.post("recover", code="ab-cd", secret=secret("135791"), recovery=secret("NEW")).json()
    assert got["owner"] == "own"
    second.sessions["own"] = got["session"]
    assert not second.sync(edit("items", "i", price=5))["answers"]
    assert first.sync(edit("items", "j", price=5))["answers"][0]["why"] == "signin"
    assert first.signin("own", "246810").status_code == 403


def test_nothing_works_without_a_token_and_junk_is_refused(shop):
    client, store, first = shop
    for path, body in {"sync": {"cursor": 0, "changes": [], "sessions": {}}, "invite": {"session": "x"}, "phones": {"session": "x"}, "signin": {"user": "own", "pin": "246810"}}.items():
        assert client.post("/api/" + path, json=body).status_code == 401
    junk = [None, 5, {}, {"t": "devices", "id": "x", "row": {}}, {"t": "bills", "id": "b", "row": None}, {"t": "bills", "id": "b", "row": {"id": "other", "at": 1}}, {"t": "items", "id": 7, "row": {}}]
    assert [a["why"] for a in first.sync(*junk)["answers"]] == ["bad"] * len(junk)
    assert client.get("/docs").status_code == 404


def test_places_can_be_removed_everywhere(shop):
    _, _, first = shop
    second, _ = add(shop)
    second.signin("ravi", "1234")
    first.sync(edit("places", "a1", code="A1"))
    second.sync()
    assert second.ids("places") == {"a1"}
    first.sync({"t": "places", "id": "a1", "by": "own", "at": 99, "row": None})
    assert second.sync()["rows"] == [{"t": "places", "id": "a1", "row": None}]


def test_daily_backup_is_whole_and_old_ones_go(shop):
    _, store, first = shop
    first.sync(fact("bills", "b1", total=900))
    folder = store.folder / "backups"
    folder.mkdir()
    for d in range(1, 32):
        (folder / f"godown-2020-01-{d:02}.db").write_bytes(b"")
    made = store.backup()
    assert store.backup() is None
    assert len(list(folder.glob("*.db"))) == g.KEEP_BACKUPS
    copy = sqlite3.connect(made)
    assert copy.execute("SELECT count(*) FROM records WHERE tbl='bills'").fetchone()[0] == 1
    copy.close()


def test_many_records_arrive_in_pages(shop):
    _, _, first = shop
    second, _ = add(shop)
    second.signin("ravi", "1234")
    second.sync()
    first.sync(*[edit("items", f"i{i}", name="x", price=1) for i in range(1500)])
    second.sync()
    assert len(second.ids("items")) == 1500
