"""
The optional Godown server: one process and one SQLite file, so that several phones share a shop.

    python godown_server.py                 http on this computer only, for a tunnel or a web proxy
    python godown_server.py --lan           https for phones on the same Wi-Fi

It serves the app itself and merges what the phones record. Every phone keeps working without it.

Two kinds of record:
  facts    bills, returns, movements, payments... are only ever added. The first copy stays, whoever
           sends it again. They are taken from any linked phone, because a sale that has happened
           can't be refused.
  edits    items, places, people, settings: the newest change wins. They need the person who made them
           to have signed in through this server, and to be allowed to make them.

A phone is linked with a one-time code and then holds a random token. Only hashes of tokens are
stored. PIN hashes are kept here and are never sent to a phone.

A phone gets back only what the person signed in on it may see, and of that only what they are likely to
need. compartments.py holds both rules.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import threading
import time
import unicodedata
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from typing import Any

from fastapi import Body, FastAPI, Header, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

import compartments as parts

FACTS = {"bills", "returns", "receipts", "ledger", "moves", "log", "cash"}
COUNTED = {"moves": "qty", "ledger": "amount"}  # the server adds these up
# Who may make each edit: any one of these activities, or the owner.
EDITS = {"items": {"items", "stock"}, "places": {"stock"}, "parties": {"khata", "bill", "stock"}, "users": set(), "kv": set()}
PAGE = 1000
MAX_BODY = 8 * 1024 * 1024
JOIN_MINUTES = 10
SESSION_DAYS = 30
KEEP_BACKUPS = 30
LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

SCHEMA = """
CREATE TABLE IF NOT EXISTS records (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL, id TEXT NOT NULL,
  updated INTEGER NOT NULL, device TEXT NOT NULL, body TEXT, UNIQUE (tbl, id));
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, token TEXT NOT NULL UNIQUE, series TEXT NOT NULL UNIQUE,
  made INTEGER NOT NULL, seen INTEGER NOT NULL, removed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user TEXT NOT NULL, device TEXT NOT NULL, until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pins (id TEXT PRIMARY KEY, secret TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS codes (kind TEXT PRIMARY KEY, code TEXT NOT NULL, until INTEGER NOT NULL);
"""


class Refuse(Exception):
    """A refusal the app can translate. The key is the English text."""

    def __init__(self, key: str, status: int = 400, **values: Any):
        self.key, self.status, self.values = key, status, values


def now() -> int:
    return int(time.time() * 1000)


def digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def new_code() -> str:
    text = "".join(secrets.choice(LETTERS) for _ in range(8))
    return f"{text[:4]}-{text[4:]}"


def clean(code: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", str(code).upper())


def check_pin(pin: str, secret: dict) -> bool:
    got = hashlib.pbkdf2_hmac("sha256", unicodedata.normalize("NFC", pin).encode(), base64.b64decode(secret["salt"]), secret["iterations"])
    return hmac.compare_digest(got, base64.b64decode(secret["hash"]))


def good_secret(secret: Any) -> dict:
    try:
        ok = (len(base64.b64decode(secret["salt"], validate=True)) >= 16 and len(base64.b64decode(secret["hash"], validate=True)) == 32
              and isinstance(secret["iterations"], int) and 100_000 <= secret["iterations"] <= 5_000_000)
    except (KeyError, TypeError, ValueError):
        ok = False
    if not ok:
        raise Refuse("The server didn’t understand that.")
    return {k: secret[k] for k in ("salt", "iterations", "hash")}


class Throttle:
    """Five free tries, then 30 seconds more for each wrong one, up to 15 minutes."""

    def __init__(self):
        self._tries: dict[str, tuple[int, float]] = {}
        self._lock = threading.Lock()

    def check(self, key: str):
        wait = self._tries.get(key, (0, 0.0))[1] - time.monotonic()
        if wait > 0:
            raise Refuse("Too many wrong tries. Try again in {n} seconds.", 429, n=int(wait) + 1)

    def wrong(self, key: str):
        with self._lock:
            n = self._tries.get(key, (0, 0.0))[0] + 1
            self._tries[key] = (n, time.monotonic() + min((n - 4) * 30, 900) if n >= 5 else 0.0)

    def right(self, key: str):
        self._tries.pop(key, None)


class Store:
    def __init__(self, folder: Path):
        self.folder = Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.path = self.folder / "godown.db"
        self.lock = threading.RLock()
        self.db = sqlite3.connect(self.path, check_same_thread=False, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.executescript(SCHEMA + parts.INDEXES)
        if self.db.execute("PRAGMA user_version").fetchone()[0] < 1:
            with self.tx():
                parts.rebuild(self)
                self.db.execute("PRAGMA user_version=1")

    @contextmanager
    def tx(self):
        """All of it happens or none of it does. One writer at a time."""
        with self.lock:
            self.db.execute("BEGIN IMMEDIATE")
            try:
                yield self.db
            except BaseException:
                self.db.execute("ROLLBACK")
                raise
            self.db.execute("COMMIT")

    # --- records

    def get(self, tbl: str, id: str) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM records WHERE tbl=? AND id=?", (tbl, id)).fetchone()

    def body(self, tbl: str, id: str) -> dict | None:
        row = self.get(tbl, id)
        return json.loads(row["body"]) if row and row["body"] else None

    def put(self, tbl: str, id: str, updated: int, device: str, body: dict | None):
        # A new number each time, so phones that already have the older copy fetch this one.
        self.db.execute("DELETE FROM records WHERE tbl=? AND id=?", (tbl, id))
        self.db.execute("INSERT INTO records (tbl, id, updated, device, body) VALUES (?,?,?,?,?)",
                        (tbl, id, updated, device, json.dumps(body, ensure_ascii=False, separators=(",", ":")) if body is not None else None))

    @property
    def ready(self) -> bool:
        """The first phone's records have started to arrive. Until then the setup code still works."""
        return self.get("kv", "settings") is not None

    # --- phones and sessions

    def device(self, authorization: str | None) -> sqlite3.Row:
        kind, _, token = (authorization or "").partition(" ")
        row = self.db.execute("SELECT * FROM devices WHERE token=?", (digest(token),)).fetchone() if kind == "Bearer" and token else None
        if not row:
            raise Refuse("This server doesn’t know this phone.", 401)
        if row["removed"]:
            raise Refuse("This phone was removed from the shop.", 403)
        return row

    def add_device(self, name: str, wanted: str = "") -> dict:
        used = {r["series"] for r in self.db.execute("SELECT series FROM devices")}
        letters = [c for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZ"]
        # Never reused, even after a phone is removed: its bills keep their numbers.
        series = wanted if wanted and wanted not in used else next(s for s in letters + [a + b for a in letters for b in letters] if s not in used)
        id, token = secrets.token_hex(8), secrets.token_urlsafe(32)
        self.db.execute("INSERT INTO devices (id, name, token, series, made, seen) VALUES (?,?,?,?,?,?)",
                        (id, str(name).strip()[:40] or "Phone", digest(token), series, now(), now()))
        return {"device": id, "token": token, "series": series}

    def new_session(self, user: str, device: str) -> str:
        token = secrets.token_urlsafe(32)
        self.db.execute("DELETE FROM sessions WHERE until<? OR (user=? AND device=?)", (now(), user, device))
        self.db.execute("INSERT INTO sessions VALUES (?,?,?,?)", (digest(token), user, device, now() + SESSION_DAYS * 86_400_000))
        return token

    def session_user(self, token: str | None, device: str) -> dict | None:
        """The person behind a session, as they are now: switched off means no longer signed in."""
        row = self.db.execute("SELECT user FROM sessions WHERE token=? AND device=? AND until>?", (digest(token or ""), device, now())).fetchone()
        user = self.body("users", row["user"]) if row else None
        return user if user and user.get("active") else None

    def owner(self, token: str | None, device: str) -> dict:
        user = self.session_user(token, device)
        if not user:
            raise Refuse("Sign in again while the phone is online.", 401)
        if not user.get("owner"):
            raise Refuse("Your account can’t do this. Ask the owner.", 403)
        return user

    def set_pin(self, id: str, secret: dict, device: str, keep: str = "") -> int:
        at = now()
        self.db.execute("INSERT INTO pins VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET secret=excluded.secret, at=excluded.at", (id, json.dumps(secret), at))
        self.db.execute("DELETE FROM sessions WHERE user=? AND token<>?", (id, digest(keep)))
        user = self.get("users", id)
        if user and user["body"]:
            self.put("users", id, user["updated"], device, {**json.loads(user["body"]), "pinAt": at})
        return at

    # --- backups

    def backup(self) -> Path | None:
        """One copy a day. SQLite's own backup is safe while phones are syncing."""
        folder = self.folder / "backups"
        folder.mkdir(exist_ok=True)
        target = folder / f"godown-{date.today().isoformat()}.db"
        if target.exists():
            return None
        part = target.with_suffix(".part")
        part.unlink(missing_ok=True)
        with self.lock:
            copy = sqlite3.connect(part)
            self.db.backup(copy)
        ok = copy.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        copy.close()
        if not ok:
            raise RuntimeError("the backup copy failed its check")
        part.replace(target)
        for old in sorted(folder.glob("godown-????-??-??.db"))[:-KEEP_BACKUPS]:
            old.unlink()
        return target


def permitted(store: Store, tbl: str, id: str, row: dict | None, user: dict) -> dict | None | bool:
    """The edit as it may be stored, or False."""
    owner, can = user.get("owner"), set(user.get("can") or [])
    if tbl == "users":
        old = store.body("users", id)
        if row is None:
            return False
        if owner:
            # There is one owner, and nobody can be made another.
            row = {**row, "owner": bool(old["owner"]) if old else False}
            if row["owner"]:
                row["active"] = True
        elif id == user["id"] and old:
            row = {**old, "prefs": row.get("prefs") or {}, "updated": row["updated"]}
        else:
            return False
        pin = store.db.execute("SELECT at FROM pins WHERE id=?", (id,)).fetchone()
        row.pop("secret", None)
        return {**row, "pinAt": pin["at"] if pin else 0}
    if tbl == "kv":
        return row if owner and id == "settings" and row else False
    if not (owner or can & EDITS[tbl]):
        return False
    if row is None:
        return None if tbl == "places" else False
    old = store.body(tbl, id)
    if tbl == "parties" and not (owner or "khata" in can):
        # Their phone may hold only part of this record, so the rest is kept.
        row = {**(old or {}), **row, "limit": (old or {}).get("limit", 0)}
    if tbl == "items" and not (owner or "items" in can):
        # Receiving a delivery changes the cost, and nothing else.
        return {**old, "cost": row.get("cost", old.get("cost", 0)), "updated": row.get("updated")} if old else False
    return row


def take(store: Store, device: sqlite3.Row, change: Any, users: dict[str, dict | None]) -> dict | None:
    """Store one change. Returns a refusal, a correction for the phone, or None when all is well."""
    tbl, id, row, by = (change.get(k) for k in ("t", "id", "row", "by")) if isinstance(change, dict) else (None,) * 4
    bad = {"t": tbl, "id": id, "why": "bad"}
    if not isinstance(id, str) or not 0 < len(id) <= 80 or not (row is None or isinstance(row, dict)):
        return bad
    if tbl in FACTS:
        if row is None or row.get("id") != id or not isinstance(row.get("at"), (int, float)) or (tbl in COUNTED and not isinstance(row.get(COUNTED[tbl]), int)):
            return bad
        if not store.get(tbl, id):
            full = parts.complete(store, tbl, row)
            # A record that was completed here goes back to the phone it came from, if its person may see it.
            store.put(tbl, id, int(row["at"]), device["id"] if full is row else "", {**full, "device": device["id"]})
            parts.add_up(store, tbl, full, device["id"])
        return None
    if tbl not in EDITS or (row is not None and row.get("k" if tbl == "kv" else "id") != id):
        return bad
    user = users.get(by) if isinstance(by, str) else None
    if not user:
        return {"t": tbl, "id": id, "why": "signin"}
    value = row.get("v") if tbl == "kv" and row else row
    stamp = value.get("updated") if isinstance(value, dict) else change.get("at")
    # A phone whose clock runs ahead must not win for ever.
    stamp = min(int(stamp), now() + 60_000) if isinstance(stamp, (int, float)) else now()
    allowed = permitted(store, tbl, id, row, user)
    old = store.get(tbl, id)
    if allowed is False:
        return {"t": tbl, "id": id, "why": "forbidden", "row": json.loads(old["body"]) if old and old["body"] else None, "known": bool(old)}
    if old and old["updated"] > stamp:
        return {"t": tbl, "id": id, "why": "older", "row": json.loads(old["body"]) if old["body"] else None, "known": True}
    store.put(tbl, id, stamp, device["id"], allowed)
    if tbl == "parties" and not old:
        parts.add_customer(store, id, allowed.get("kind"))
    if tbl == "users" and not allowed["active"]:
        store.db.execute("DELETE FROM sessions WHERE user=?", (id,))
    return None


def create_app(data: Path, dist: Path, certificate: Path | None = None) -> FastAPI:
    store = Store(data)
    throttle = Throttle()
    history = parts.History(store)
    app = FastAPI(title="Godown server", docs_url=None, redoc_url=None, openapi_url=None)
    app.state.store = store
    app.add_middleware(GZipMiddleware, minimum_size=1000)
    with store.tx() as db:
        if not store.ready and not db.execute("SELECT 1 FROM codes WHERE kind='setup'").fetchone():
            db.execute("INSERT INTO codes VALUES ('setup', ?, 0)", (new_code(),))

    @app.exception_handler(Refuse)
    async def refused(_: Request, e: Refuse):
        return JSONResponse({"key": e.key, "vars": e.values}, e.status)

    @app.middleware("http")
    async def guard(request: Request, call_next):
        if request.method == "POST":
            size = request.headers.get("content-length", "")
            if not size.isdigit() or int(size) > MAX_BODY:
                return JSONResponse({"key": "The server didn’t understand that.", "vars": {}}, 413)
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        path = request.url.path
        response.headers["Cache-Control"] = "no-store" if path.startswith("/api/") else "max-age=31536000, immutable" if path.startswith("/assets/") else "no-cache"
        return response

    def use_code(kind: str, code: str):
        throttle.check(kind)
        row = store.db.execute("SELECT * FROM codes WHERE kind=?", (kind,)).fetchone()
        if not row or (row["until"] and row["until"] < now()) or not hmac.compare_digest(clean(row["code"]), clean(code)):
            throttle.wrong(kind)
            raise Refuse("That code isn’t right, or it has run out.", 403)
        throttle.right(kind)

    @app.get("/api/hello")
    def hello():
        return {"app": "godown-server", "ready": store.ready}

    @app.post("/api/setup")
    def setup(code: str = Body(), device: str = Body(), series: str = Body(), owner: dict = Body(), pins: list[dict] = Body()):
        """The first phone. The code works until that phone's records have arrived, so a dropped line can be retried."""
        with store.lock:
            if store.ready:
                raise Refuse("This server already has a shop. Join it with a code from the owner’s phone.", 409)
            use_code("setup", code)
            with store.tx() as db:
                for table in ("devices", "sessions", "pins", "records", "plans"):
                    db.execute(f"DELETE FROM {table}")
                made = store.add_device(device, series if re.fullmatch(r"[A-Z]{1,3}", series) else "")
                for p in pins:
                    db.execute("INSERT INTO pins VALUES (?,?,?)", (str(p["id"]), json.dumps(good_secret(p.get("secret"))), int(p.get("at") or 0)))
                if not (isinstance(owner.get("id"), str) and db.execute("SELECT 1 FROM pins WHERE id=?", (owner["id"],)).fetchone()):
                    raise Refuse("Make the owner’s account first.")
                store.put("users", owner["id"], 0, made["device"], {**owner, "owner": True, "active": True, "pinAt": 0})
                return {**made, "session": store.new_session(owner["id"], made["device"])}

    @app.post("/api/join")
    def join(code: str = Body(), device: str = Body()):
        with store.lock:
            use_code("join", code)
            with store.tx() as db:
                db.execute("DELETE FROM codes WHERE kind='join'")
                return store.add_device(device)

    @app.post("/api/invite")
    def invite(session: str = Body(embed=True), authorization: str | None = Header(None)):
        with store.tx() as db:
            store.owner(session, store.device(authorization)["id"])
            code = new_code()
            db.execute("INSERT INTO codes VALUES ('join', ?, ?) ON CONFLICT(kind) DO UPDATE SET code=excluded.code, until=excluded.until", (code, now() + JOIN_MINUTES * 60_000))
            return {"code": code, "minutes": JOIN_MINUTES}

    @app.post("/api/signin")
    def signin(user: str = Body(), pin: str = Body(), authorization: str | None = Header(None)):
        with store.lock:
            device = store.device(authorization)
            throttle.check("pin:" + user)
            row = store.db.execute("SELECT * FROM pins WHERE id=?", (user,)).fetchone()
            person = store.body("users", user)
        # Worked out outside the lock: it is slow on purpose.
        if not (row and person and person.get("active") and user != "recovery" and check_pin(pin, json.loads(row["secret"]))):
            throttle.wrong("pin:" + user)
            raise Refuse("That PIN isn’t right.", 403)
        throttle.right("pin:" + user)
        with store.tx():
            return {"session": store.new_session(user, device["id"]), "at": row["at"]}

    @app.post("/api/pin")
    def pin(id: str = Body(), secret: dict = Body(), session: str = Body(), authorization: str | None = Header(None)):
        """Your own PIN, or anyone's if you are the owner. It signs that person out everywhere else."""
        with store.tx():
            device = store.device(authorization)["id"]
            me = store.session_user(session, device)
            if not me:
                raise Refuse("Sign in again while the phone is online.", 401)
            if not (me.get("owner") or me["id"] == id):
                raise Refuse("Your account can’t do this. Ask the owner.", 403)
            return {"at": store.set_pin(id, good_secret(secret), device, keep=session)}

    @app.post("/api/recover")
    def recover(code: str = Body(), secret: dict = Body(), recovery: dict = Body(), authorization: str | None = Header(None)):
        with store.lock:
            device = store.device(authorization)
            throttle.check("recovery")
            row = store.db.execute("SELECT secret FROM pins WHERE id='recovery'").fetchone()
        if not row or not check_pin(clean(code), json.loads(row["secret"])):
            throttle.wrong("recovery")
            raise Refuse("That recovery code isn’t right.", 403)
        throttle.right("recovery")
        with store.tx() as db:
            owner = next(u for u in (json.loads(r["body"]) for r in db.execute("SELECT body FROM records WHERE tbl='users'")) if u.get("owner"))
            store.set_pin("recovery", good_secret(recovery), device["id"])
            at = store.set_pin(owner["id"], good_secret(secret), device["id"])
            throttle.right("pin:" + owner["id"])
            return {"at": at, "owner": owner["id"], "session": store.new_session(owner["id"], device["id"])}

    def signed_in(device: str) -> set[str]:
        return {r["user"] for r in store.db.execute("SELECT user FROM sessions WHERE device=? AND until>?", (device, now()))}

    @app.post("/api/sync")
    def sync(cursor: int = Body(), changes: list = Body(), sessions: dict = Body(), me: str = Body(""), scope: str = Body(""), authorization: str | None = Header(None)):
        """
        Take what this phone recorded, and hand back what others did since `cursor` that the person on it may
        see. When what the phone should hold is different (`scope`), it gets the whole of it instead, but only
        once it has nothing left to send: it then drops the rest.
        """
        if len(changes) > 2000:
            raise Refuse("The server didn’t understand that.", 413)
        with store.tx() as db:
            device = store.device(authorization)
            db.execute("UPDATE devices SET seen=? WHERE id=?", (now(), device["id"]))
            users = {}
            for id, token in sessions.items():
                person = store.session_user(token if isinstance(token, str) else "", device["id"])
                users[id] = person if person and person["id"] == id else None
            answers = [a for a in (take(store, device, c, users) for c in changes) if a]
            # Read again: one of these changes may have been to the person's own account.
            person = store.session_user(sessions.get(me), device["id"]) if me and isinstance(sessions.get(me), str) else None
            who = parts.Person(person) if person and person["id"] == me else None
            wanted, held = parts.current(store, history, device["id"], who) if scope or not changes else (None, {"parties": [], "bills": []})
            here = signed_in(device["id"])
            for a in answers:
                # A refusal says what the record is now, so it must not show more than the phone may have.
                if a.get("known"):
                    seen = parts.view(store, a["t"], a["id"], a["row"], who, held, here)
                    a["known"], a["row"] = seen is not False, seen or None
            base = {"answers": answers, "known": bool(who)}
            if scope != wanted:
                if changes:
                    return {**base, "cursor": cursor, "scope": scope, "more": True, "rows": []}
                last = db.execute("SELECT coalesce(max(seq),0) FROM records").fetchone()[0]
                return {**base, "cursor": last, "scope": wanted, "more": False, "replace": True, "rows": parts.holding(store, who, held, here)}
            rows = db.execute("SELECT * FROM records WHERE seq>? ORDER BY seq LIMIT ?", (cursor, PAGE)).fetchall()
            out = []
            for r in rows:
                # A phone's own facts are not sent back to it. Edits are, because they may have been adjusted.
                if r["tbl"] in FACTS and r["device"] == device["id"]:
                    continue
                seen = parts.view(store, r["tbl"], r["id"], json.loads(r["body"]) if r["body"] else None, who, held, here)
                if seen is not False:
                    out.append({"t": r["tbl"], "id": r["id"], "row": seen})
            return {**base, "cursor": rows[-1]["seq"] if rows else cursor, "scope": scope, "more": len(rows) == PAGE, "rows": out}

    @app.post("/api/look")
    def look(ask: dict = Body(), me: str = Body(), session: str = Body(), authorization: str | None = Header(None)):
        """Something that isn't on the phone."""
        with store.tx():
            device = store.device(authorization)["id"]
            person = store.session_user(session, device)
            if not person or person["id"] != me:
                raise Refuse("Sign in again while the phone is online.", 401)
            try:
                return parts.look(store, history, device, parts.Person(person), signed_in(device), ask)
            except parts.NotAllowed:
                raise Refuse("Your account can’t do this. Ask the owner.", 403) from None
            except (TypeError, ValueError):
                raise Refuse("The server didn’t understand that.") from None

    @app.post("/api/phones")
    def phones(session: str = Body(), remove: str = Body(""), authorization: str | None = Header(None)):
        with store.tx() as db:
            me = store.device(authorization)["id"]
            store.owner(session, me)
            if remove and remove != me:
                db.execute("UPDATE devices SET removed=1 WHERE id=?", (remove,))
                db.execute("DELETE FROM sessions WHERE device=?", (remove,))
                db.execute("DELETE FROM plans WHERE device=?", (remove,))
            plans = {r["device"]: (r["user"], sum((store.body("parties", p) or {}).get("kind") == "customer" for p in json.loads(r["body"])["parties"])) for r in db.execute("SELECT * FROM plans")}
            return {"phones": [{"id": r["id"], "name": r["name"], "series": r["series"], "seen": r["seen"], "here": r["id"] == me,
                                "user": plans.get(r["id"], ("", 0))[0], "customers": plans.get(r["id"], ("", 0))[1]}
                               for r in db.execute("SELECT * FROM devices WHERE removed=0 ORDER BY made")]}

    if certificate:
        @app.get("/ca.crt")
        def ca():
            return FileResponse(certificate, media_type="application/x-x509-ca-cert", filename="godown-ca.crt")

        @app.get("/start")
        def start():
            return FileResponse(Path(__file__).with_name("start.html"), media_type="text/html")

    if (dist / "index.html").is_file():
        app.mount("/", StaticFiles(directory=dist, html=True))
    return app


def daily_backups(store: Store):
    while True:
        try:
            if made := store.backup():
                print(f"Backup: {made}", flush=True)
        except Exception as e:  # a full disk must not stop the shop
            print(f"BACKUP FAILED: {e}", flush=True)
        time.sleep(3600)


def main():
    here = Path(__file__).resolve().parent
    p = argparse.ArgumentParser(description="Share one Godown shop between several phones.")
    p.add_argument("--data", type=Path, default=here / "data", help="where the shop's records are kept")
    p.add_argument("--port", type=int, default=8790)
    p.add_argument("--lan", action="store_true", help="https for phones on the same Wi-Fi")
    a = p.parse_args()
    import uvicorn

    dist = here.parent / "dist"
    if not (dist / "index.html").is_file():
        raise SystemExit("The app isn't built yet. Run: npm install && npm run build")
    tls, addresses = {}, [f"http://localhost:{a.port}/"]
    if a.lan:
        from certificates import lan_addresses, make

        hosts = lan_addresses()
        cert, key, ca = make(a.data / "https", hosts)
        tls = {"ssl_certfile": str(cert), "ssl_keyfile": str(key)}
        addresses = [f"https://{h}:{a.port}/" for h in hosts]
    app = create_app(a.data, dist, ca if a.lan else None)
    store: Store = app.state.store
    print("Godown is at " + " or ".join(addresses))
    if a.lan:
        print("On each phone, first open " + " or ".join(f"{u}start" for u in addresses))
    row = store.db.execute("SELECT code FROM codes WHERE kind='setup'").fetchone()
    if row and not store.ready:
        print(f"Setup code for the first phone: {row['code']}")
    print(f"Records: {store.path}", flush=True)
    threading.Thread(target=daily_backups, args=(store,), daemon=True).start()
    uvicorn.run(app, host="0.0.0.0" if a.lan else "127.0.0.1", port=a.port, log_level="warning", server_header=False, **tls)


if __name__ == "__main__":
    main()
