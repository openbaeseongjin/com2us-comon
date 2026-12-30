"""Per-seat PPO trajectory access with bounded decoding memory."""
import gzip
import json
import zlib
from itertools import islice


class Steps:
    """Re-index a gzip stream in independently readable recurrent windows."""

    width = 16

    def __init__(self, episode):
        self.count = episode["count"]
        self.blocks = []
        with gzip.open(episode["file"], "rb") as src:
            for start in range(0, self.count, self.width):
                rows = list(islice(src, min(self.width, self.count - start)))
                if len(rows) != min(self.width, self.count - start):
                    raise ValueError("Short trajectory")
                self.blocks.append(zlib.compress(b"".join(rows), 1))
            if src.read(1):
                raise ValueError("Extra trajectory records")

    def __len__(self):
        return self.count

    def __iter__(self):
        for data in self.blocks:
            yield from map(json.loads, zlib.decompress(data).splitlines())

    def __getitem__(self, key):
        if isinstance(key, slice):
            lo, hi, stride = key.indices(self.count)
            if stride != 1:
                return [self[i] for i in range(lo, hi, stride)]
            result = []
            for block in range(lo // self.width, (hi + self.width - 1) // self.width):
                lines = zlib.decompress(self.blocks[block]).splitlines()
                offset = block * self.width
                result.extend(map(json.loads, lines[max(lo - offset, 0):hi - offset]))
            return result
        if key < 0:
            key += self.count
        if not 0 <= key < self.count:
            raise IndexError(key)
        return self[key:key + 1][0]


def trajectories(report, learn):
    if any(m["illegal"] for m in report["metrics"]):
        raise ValueError("Engine rejected a command")
    rows = report["episodes"]
    if sorted(ep["seat"] for ep in rows) != sorted(learn):
        raise ValueError("Wrong training seats")
    for ep in rows:
        if ep["count"] != report["ticks"] - report["startTick"]:
            raise ValueError("Missing ticks")
        if ep["terminal"] != (report["winner"] is not None):
            raise ValueError("Winner / terminal mismatch")
        yield {**ep, "steps": Steps(ep)}
