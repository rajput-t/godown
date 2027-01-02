"""
Checks the guesses against what then happened: for each of the last days, guess from the days before it only.

    python backtest.py                  a made-up shop
    python backtest.py --data data      your own shop's records (read only, nothing is sent anywhere)
"""

from __future__ import annotations

import argparse
import json
import random
import sqlite3
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

import guess


def made_up_shop(seed: int = 1, customers: int = 300, days: int = 200) -> dict[str, set[int]]:
    """Regulars, weekly and monthly shoppers, and people who come now and then. Visits are noisy and people stop coming."""
    r, end, out = random.Random(seed), date(2026, 12, 31).toordinal(), {}
    for n in range(customers):
        kind = r.choices(["daily", "weekly", "monthly", "gap", "rare"], [8, 22, 20, 15, 35])[0]
        p, wd, dom, gap = r.uniform(0.3, 0.8), r.randrange(7), r.choice([1, 2, 5, 7, 10]), r.randint(3, 12)
        here, gone, nxt, seen = end - days + r.randint(0, days // 2), end - (r.randint(0, days // 2) if r.random() < 0.2 else 0), 0, set()
        for d in range(here, gone + 1):
            day = date.fromordinal(d)
            come = {"daily": r.random() < p, "weekly": r.random() < (0.75 if day.weekday() == wd else 0.03), "monthly": r.random() < (0.45 if abs(day.day - dom) <= 1 else 0.02),
                    "gap": d >= nxt, "rare": r.random() < 0.015}[kind]
            if come:
                seen.add(d)
                nxt = d + max(1, round(r.gauss(gap, 1.2)))
        if seen:
            out[f"c{n}"] = seen
    return out


def from_records(folder: Path) -> dict[str, set[int]]:
    db = sqlite3.connect(f"file:{(folder / 'godown.db').as_posix()}?mode=ro", uri=True)
    out = defaultdict(set)
    for (body,) in db.execute("SELECT body FROM records WHERE tbl='bills'"):
        b = json.loads(body)
        if b.get("partyId"):
            out[b["partyId"]].add(date.fromisoformat(b["day"]).toordinal())
    db.close()
    return dict(out)


def measure(visits: dict[str, set[int]], test_days: int = 30, size: int | None = None, share: float = 0.9, most: int = 80) -> dict:
    """The share of visits whose customer was already on the phone, for the same number of records each way."""
    end, hit, total, held = max(max(v) for v in visits.values()), defaultdict(int), 0, 0
    for today in range(end - test_days + 1, end + 1):
        past = {c: p for c, v in visits.items() if (p := {d for d in v if d < today})}
        came = {c for c in past if today in visits[c]}
        ranked = guess.rank(past, today)
        picked = [c for c, _ in ranked[:size]] if size else guess.choose(ranked, share, most)
        k = len(picked)
        lists = {"model": picked, "most recent": sorted(past, key=lambda c: -max(past[c]))[:k], "most often": sorted(past, key=lambda c: -len(past[c]))[:k],
                 "often lately": sorted(past, key=lambda c: -sum(0.5 ** ((today - d) / 30) for d in past[c]))[:k]}
        for name, ids in lists.items():
            hit[name] += len(came & set(ids))
        total, held = total + len(came), held + k
    return {"visits": total, "customers": len(visits), "held": held / test_days, **{n: h / max(total, 1) for n, h in hit.items()}}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--data", type=Path)
    a = p.parse_args()
    shops = {"your shop": from_records(a.data)} if a.data else {f"made-up shop {s}": made_up_shop(s) for s in (1, 2, 3)}
    for name, visits in shops.items():
        if len({d for v in visits.values() for d in v}) < 40:
            print(f"{name}: too little history with named customers to check yet")
            continue
        for who, share, most in (("billing", 0.9, 80), ("credit accounts", 0.97, 150)):
            m = measure(visits, share=share, most=most)
            print(f"{name}, {who}: holds {m['held']:.0f} of {m['customers']} customers; already there for " + ", ".join(f"{k} {m[k]:.0%}" for k in ("model", "most recent", "most often", "often lately")))
