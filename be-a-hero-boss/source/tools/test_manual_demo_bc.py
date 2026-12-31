import unittest
from manual_demo_bc import gate, targets, verify_replay, select_success_ticks


class PreflightTest(unittest.TestCase):
    def sample(self, seed=1):
        return {
            "seed": seed, "runId": str(seed), "rawSha256": str(seed) * 64,
            "matchId": "local-1", "ticks": 42, "winner": None, "truncated": True,
            "product": {"version": "1", "build": "build", "sourceBase": "revision",
                        "gameKit": "kit", "pace": 10},
            "won": False, "ownKillPickupForgeChain": True, "milestones": [1, 1, 1, 0], "forgeLabels": 1,
            "useful": {"field": 30}, "selectedSuccessHeads": [30, 30, 30, 30, 0, 0],
        }

    def test_segment_does_not_claim_victory(self):
        a, b = self.sample(), self.sample(2)
        self.assertEqual(gate([a], [b], "segment"), [])
        self.assertTrue(any("human win" in x for x in gate([a], [b], "full")))
        self.assertTrue(any("Duplicate seed" in x for x in gate([a], [a], "segment")))
        a["ownKillPickupForgeChain"] = False
        self.assertTrue(any("forge chain" in x for x in gate([a], [b], "segment")))

    def test_exact_forge_event_does_not_label_preceding_travel(self):
        row = {"tick": 9, "milestones": [False, False, True, False],
               "status": "exact", "labelMask": [True] * 6, "factors": [6, "item:sword", 0, None, 0, 0]}
        goals = {"labels": [], "missed": [{"startTick": 1, "outcomeTick": 9}]}
        self.assertEqual(select_success_ticks([row], goals, "segment", False), {9})
        self.assertEqual(select_success_ticks([{**row, "status": "lossy"}], goals, "segment", False), set())
        self.assertEqual(select_success_ticks([{**row, "milestones": [False] * 4}], goals, "segment", False), set())
        self.assertEqual(select_success_ticks([row], goals, "full", False), set())

    def test_censored_auxiliary(self):
        rows = [{"milestones": [False, True, False, False]}]
        ys, mask = targets(rows, {"truncated": True}, 0)
        self.assertEqual(ys, [0, 1, 0, 0] * 3)
        self.assertEqual(mask, [False, True, False, False] * 3)
        self.assertEqual(targets(rows, {"truncated": False}, 0)[1], [True] * 12)

    def test_replay_requires_identity_and_exact_ticks(self):
        info = self.sample()
        cert = {**info, **info["product"], "schema": "bearo-demo-replay-verification-v1",
                "exactPreStates": 42, "exactAllInputs": 42, "tickRate": 20,
                "recorderCommit": "a", "verifierCommit": "b"}
        self.assertTrue(verify_replay(info, cert))
        self.assertFalse(verify_replay(info, {**cert, "exactAllInputs": 41}))
        self.assertFalse(verify_replay(info, {**cert, "rawSha256": "wrong"}))


if __name__ == "__main__":
    unittest.main()
