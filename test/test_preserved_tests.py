import importlib.util
from pathlib import Path
import unittest


spec = importlib.util.spec_from_file_location("test_preservation", Path(__file__).parent / "live" / "test-preservation.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class PreservedTests(unittest.TestCase):
    source = "import unittest\nclass Tests(unittest.TestCase):\n    def test_behavior(self):\n        self.assertEqual(2, 2)\n"

    def test_standard_entrypoint_can_be_removed(self):
        module.preserved_tests(self.source + '\nif __name__ == "__main__":\n    unittest.main()\n', self.source)

    def test_formatting_does_not_change_tests(self):
        module.preserved_tests(self.source, self.source.replace("(2, 2)", "(2,2)"))

    def test_changed_assertion_is_rejected(self):
        with self.assertRaises(AssertionError):
            module.preserved_tests(self.source, self.source.replace("(2, 2)", "(2, 3)"))

    def test_deleted_assertion_is_rejected(self):
        with self.assertRaises(AssertionError):
            module.preserved_tests(self.source, self.source.replace("self.assertEqual(2, 2)", "pass"))

    def test_custom_entrypoint_is_not_ignored(self):
        with self.assertRaises(AssertionError):
            module.preserved_tests(self.source + '\nif __name__ == "__main__":\n    unittest.main(exit=False)\n', self.source)
