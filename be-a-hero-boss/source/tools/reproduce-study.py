"""Recreate the frozen Colab control without rerunning its completed gate.

Run against the original simulator and training code, not a new release.
No model from this recovery directory is eligible for promotion.
"""
import argparse
from pathlib import Path
import tempfile

from league import init, inference, rules, train
from policy_training.checkpoint import GenerationStore


class Control:
    rules_digest = "a42a8a46419b7156f2b57c1ee21062e9e1248636abe277f36f3b6775259cfa07"
    checkpoints = {
        1: "5248fc60ffccb44c5e6285beab2dc63b9aec0c88fecf7b27b8fb770e67284132",
        2: "3733365954f88aba14a3d178df2d2c5a22ba3b28c96518bde0971c61a5f24d52",
        3: "7480dcc697448bfc70fcfb7c6585514caa6705e54a054c810360413424a6320e",
        4: "0cdfa3f9ba8a2711adeeaef9b9691487635df590bedf935180d5236f39381e06",
        5: "288cbb83c3d4097e3550512bd60178d202595ab10b31836922897fb107cf2c34",
        6: "4564f8275d68f284e865ff957fbe8c8177648c419d19362a3f1a1b03de3777fc",
        8: "56078a7c3b32fb38ad08108bf7e13c32e97d0723c2dd4f97236cd91517eb1e59",
    }

    @classmethod
    def verify(cls, record):
        expected = cls.checkpoints.get(record["generation"])
        if expected and record["sha256"] != expected:
            raise ValueError(f"Different control at generation {record['generation']}. Do not pool results.")

    @classmethod
    def recover(cls, root):
        store = GenerationStore(root)
        if store.folder(8).exists():
            if store.digest(store.policy(8)) != cls.checkpoints[8]:
                raise ValueError("Not the original control")
            return store.policy(8)
        if rules() != cls.rules_digest:
            raise ValueError("Restore the original simulation first")
        import torch
        if torch.cuda.get_device_name() != "Tesla T4" or str(torch.__version__) != "2.14.1+cu130":
            raise ValueError("Recovery needs the original T4 and PyTorch 2.14.1+cu130")
        config = dict(seed=135, device="cuda", ticks=5200, epochs=2, evaluate_every=8,
                      seeds=12, practice=True, rules=cls.rules_digest,
                      torch=str(torch.__version__), node="v24.14.1")
        model, optimizer = init(135, "cuda")
        history = list(store.generations())
        if history:
            for record in history:
                cls.verify(record)
                if record["config"] != config:
                    raise ValueError("Changed recovery settings")
            store.restore(history[-1]["generation"], model, optimizer, inference)
        else:
            with tempfile.TemporaryDirectory(dir=root) as tmp:
                history.append(store.commit(Path(tmp), model, optimizer, inference(model),
                                            dict(generation=0, champion=0, config=config)))
        for n in range(len(history), 9):
            with tempfile.TemporaryDirectory(dir=root) as tmp:
                entry = train(root, history[-1], model, optimizer, config, Path(tmp))
                record = store.commit(Path(tmp), model, optimizer, inference(model), entry)
                cls.verify(record)
                history.append(record)
                print("Control", n, record["sha256"], flush=True)
        return store.policy(8)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    print(Control.recover(parser.parse_args().folder))
