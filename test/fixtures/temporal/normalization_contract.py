"""Independent behavior audit for the live combined-quality fixture."""
import sys
import unittest

sys.path.insert(0, sys.argv.pop(1))
import alpha
import beta


class NormalizationContract(unittest.TestCase):
    def test_both_public_apis(self):
        for module in (alpha, beta):
            for value, expected in ((0, 7), (1, 15), (-1, -1), (0.5, 11), (100, 807)):
                with self.subTest(module=module.__name__, value=value):
                    self.assertEqual(module.normalize(value), expected)


if __name__ == '__main__':
    unittest.main(verbosity=2)
