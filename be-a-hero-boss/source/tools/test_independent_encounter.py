"""An independent repeat must not import old results or mix environments."""
import json
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

api=runpy.run_path(str(Path(__file__).with_name("independent-encounter.py")))


class Identity(unittest.TestCase):
    @patch("torch.cuda.get_device_name",return_value="Tesla T4")
    def test_run_identity(self,_):
        with tempfile.TemporaryDirectory() as temp:
            home=Path(temp)/api["RUN_ID"]
            a=api["bind"](home,"study-A",api["BASE_RULES"])
            self.assertFalse(a["promotionEligible"])
            self.assertFalse(a["oldResultsReused"])
            self.assertEqual(api["bind"](home,"study-A",api["BASE_RULES"]),a)
            for args in ((home,"different-study",api["BASE_RULES"]),
                         (home,"study-A","different-control"),
                         (home.parent/"combat-study-01","study-A",api["BASE_RULES"])):
                with self.assertRaises(ValueError):api["bind"](*args)
            (home/"identity.json").unlink()
            (home/"previous").touch()
            with self.assertRaisesRegex(ValueError,"existing evidence"):
                api["bind"](home,"study-A",api["BASE_RULES"])


if __name__ == "__main__":
    unittest.main()
