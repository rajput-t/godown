"""
Guesses what a person will need today, from the shop's own history. No libraries and nothing leaves the
computer. It only ranks records: what an account may see is decided in godown_server.py, before this.

The chance that a customer comes in today is how often they come, corrected by three habits: the day of the
week, the time of the month (wages), and the usual gap since their last visit. Each correction is pulled
towards "no effect" until there is enough history behind it. Older visits count for less.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import date
from itertools import combinations

DAYS = 180
HALF_LIFE = 45
PARTS = {"morning": range(0, 11), "day": range(11, 16), "evening": range(16, 24)}


def part_of(hour: int) -> str:
    return next(p for p, hours in PARTS.items() if hour in hours)


class Days:
    """The days before `today` that history covers, weighted so that recent ones count more."""

    def __init__(self, today: int, first: int):
        self.today, self.first = today, max(first, today - DAYS)
        self.weight = {d: 0.5 ** ((today - d) / HALF_LIFE) for d in range(self.first, today)}
        self.like = [self._weekday, self._month_time]
        self.total = [sum(w for d, w in self.weight.items() if same(d)) for same in self.like]
        self._since: dict[int, float] = {}

    def _weekday(self, d: int) -> bool:
        return (d - self.today) % 7 == 0

    def _month_time(self, d: int) -> bool:
        gap = abs(date.fromordinal(d).day - date.fromordinal(self.today).day)
        return min(gap, 30 - gap) <= 1

    def since(self, d: int) -> float:
        if d not in self._since:
            self._since[d] = sum(w for x, w in self.weight.items() if x >= d)
        return self._since[d]

    def chance(self, visits: set[int]) -> float:
        """How likely something that happened on these days is to happen today."""
        seen = sorted(d for d in visits if d in self.weight)
        if not seen:
            return 0.0
        rate = (sum(self.weight[d] for d in seen) + 0.05) / (self.since(max(self.first, seen[0] - 7)) + 1)
        p = rate
        for same, total in zip(self.like, self.total):
            p *= (sum(self.weight[d] for d in seen if same(d)) + 3 * rate) / (total + 3) / rate
        gaps, waited = [b - a for a, b in zip(seen, seen[1:])], self.today - seen[-1]
        open_, ended = sum(g >= waited - 1 for g in gaps), sum(abs(g - waited) <= 1 for g in gaps) / 3
        p *= (ended + 3 * rate) / (open_ + 3) / rate
        return min(p, 0.95)


def rank(events: dict[str, set[int]], today: int, mine: dict[str, set[int]] | None = None) -> list[tuple[str, float]]:
    """Most likely first. What this person dealt with themselves counts extra."""
    if not events:
        return []
    days = Days(today, min(min(v) for v in events.values() if v))
    out = [(id, days.chance(v) * (1.5 if mine and id in mine else 1)) for id, v in events.items()]
    return sorted((x for x in out if x[1] > 0), key=lambda x: (-x[1], x[0]))


def choose(ranked: list[tuple[str, float]], share: float, most: int) -> list[str]:
    """The shortest list that should cover this share of today's visits."""
    left, out = share * sum(p for _, p in ranked), []
    for id, p in ranked[:most]:
        if left <= 0:
            break
        out.append(id)
        left -= p
    return out


def bought_together(baskets: list[list[str]], keep: int = 4) -> dict[str, list[str]]:
    """For each item, what usually goes on the same bill more often than its own popularity explains."""
    single, pair = Counter(), Counter()
    for b in baskets:
        ids = sorted(set(b))[:30]
        single.update(ids)
        pair.update(combinations(ids, 2))
    near = defaultdict(list)
    for (a, b), n in pair.items():
        if n >= 3 and n * len(baskets) > 1.2 * single[a] * single[b]:
            near[a].append((n / (single[a] + 5), b))
            near[b].append((n / (single[b] + 5), a))
    return {a: [b for _, b in sorted(v, key=lambda x: (-x[0], x[1]))[:keep]] for a, v in near.items()}
