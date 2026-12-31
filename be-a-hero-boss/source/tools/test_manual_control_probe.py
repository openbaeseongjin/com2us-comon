import unittest
import numpy as np

from manual_control_probe import Corpus, Probe


class ProbeTest(unittest.TestCase):
    def setUp(self):
        rng = np.random.default_rng(4)
        self.x = rng.normal(0, 1, (40, 8))
        self.y = np.zeros((40, 12))
        self.mask = np.ones_like(self.y, dtype=bool)
        self.y[:10, 0] = 1
        self.y[:10, 1] = 1
        self.mask[10:, 1:3] = False
        self.y[:, 4] = 1
        self.y[:12, 5] = 1

    def test_support_mask_and_unsupported_logits(self):
        for balanced in (False, True):
            p = Probe(self.x, self.y, self.mask, class_balanced=balanced)
            self.assertTrue(p.support[5])
            self.assertFalse(p.support[6])
            self.assertFalse(p.loss_weight[:, 6].any())
            unsupported_weights = p.params[2][:, 6].copy()
            p.fit(self.x, self.y, epochs=4)
            np.testing.assert_array_equal(p.params[2][:, 6], unsupported_weights)

    def test_constant_prior_tied_precision(self):
        p = Probe(self.x, self.y, self.mask)
        result = p.evaluate(self.x, self.y, self.mask)["trainPrior"]
        self.assertAlmostEqual(result["attackPressed"]["averagePrecision"], 12 / 40)
        self.assertNotIn("heavyPressed", result)

    def test_no_validation_positive_is_not_zero_recall(self):
        p = Probe(self.x, self.y, self.mask)
        valid = self.y.copy()
        valid[:, 5] = 0
        result = p.evaluate(self.x, valid, self.mask)["neural"]
        self.assertIsNone(result["attackPressed"]["recall"])
        self.assertIsNone(result["attackPressed"]["averagePrecision"])

    def test_independent_seed_required(self):
        one = dict(seed=1, runId="a", rawSha256="aa", product={"build":"a","version":"1"}, verifiedCommit="v")
        other = dict(seed=2, runId="b", rawSha256="bb", product={"build":"b","version":"1"}, verifiedCommit="v")
        Corpus.compatible(one, other)
        with self.assertRaises(ValueError):
            Corpus.compatible(one, {**other, "seed": 1})
        with self.assertRaises(ValueError):
            Corpus.compatible(one, {**other, "verifiedCommit": "x"})


if __name__ == "__main__":
    unittest.main()
