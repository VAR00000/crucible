"""Compare contributor tests, allowing removal of the standard direct-run entrypoint."""
import ast
import json
import sys


_ENTRYPOINT = ast.dump(ast.parse('if __name__ == "__main__":\n    unittest.main()').body[0])


def preserved_tests(before, after):
    def structure(source):
        tree = ast.parse(source)
        tree.body = [node for node in tree.body if ast.dump(node) != _ENTRYPOINT]
        return ast.dump(tree)

    if structure(before) != structure(after):
        raise AssertionError("Integration changed contributor test structure or assertions")


if __name__ == "__main__":
    request = json.load(sys.stdin)
    preserved_tests(request["before"], request["after"])
    print("Contributor test structure preserved; standard unittest entrypoint excluded.")
