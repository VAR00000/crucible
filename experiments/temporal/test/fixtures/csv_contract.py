"""Independent acceptance cases for the original live CSV fixture contract.

Run with the configured Python and a source-workspace argument. This suite is
outside the author's workspace and does not replace its observed TDD evidence.
"""

import copy
import csv
import io
import sys
import unittest

sys.path.insert(0, sys.argv.pop(1))
from orders import export_orders


class OriginalCsvContract(unittest.TestCase):
    def rows(self, orders, customer, allowed_ids):
        text = export_orders(orders, customer, allowed_ids)
        self.assertIsInstance(text, str)
        self.assertTrue(text.endswith("\n"))
        self.assertNotIn("\r", text)
        return list(csv.reader(io.StringIO(text, newline="")))

    def test_filter_permissions_and_input_order(self):
        orders = [
            {"id": 7, "customer": "A", "total": 12},
            {"id": 2, "customer": "B", "total": 50},
            {"id": 1, "customer": "A", "total": 99},
            {"id": 3, "customer": "A", "total": 8},
        ]
        self.assertEqual(self.rows(orders, "A", {2, 3, 7}), [
            ["id", "customer", "total"], ["7", "A", "12"], ["3", "A", "8"]])

    def test_empty_and_excluded_results_keep_header(self):
        order = {"id": 1, "customer": "A", "total": 5}
        for orders, customer, allowed in [([], "A", {1}), ([order], "B", {1}), ([order], "A", set())]:
            with self.subTest(orders=orders, customer=customer, allowed=allowed):
                self.assertEqual(self.rows(orders, customer, allowed), [["id", "customer", "total"]])

    def test_csv_escaping_round_trips_each_field(self):
        order = {"id": 'ref,"7"\nnext', "customer": 'ACME, "Europe"\nBerlin', "total": '1,200 "EUR"\nnet'}
        self.assertEqual(self.rows([order], order["customer"], {order["id"]}), [
            ["id", "customer", "total"], ['ref,"7"\nnext', 'ACME, "Europe"\nBerlin', '1,200 "EUR"\nnet']])

    def test_all_matches_without_pagination(self):
        orders = [{"id": index, "customer": "A", "total": 4} for index in range(257)]
        self.assertEqual(self.rows(orders, "A", set(range(257))),
                         [["id", "customer", "total"]] + [[str(index), "A", "4"] for index in range(257)])

    def test_preserves_caller_objects(self):
        orders = [{"id": 2, "customer": "A", "total": 3}, {"id": 1, "customer": "B", "total": 8}]
        allowed = {1, 2}
        before = copy.deepcopy(orders)
        identities = [id(order) for order in orders]
        self.rows(orders, "A", allowed)
        self.assertEqual(orders, before)
        self.assertEqual([id(order) for order in orders], identities)
        self.assertEqual(allowed, {1, 2})


if __name__ == "__main__":
    unittest.main(verbosity=2)
