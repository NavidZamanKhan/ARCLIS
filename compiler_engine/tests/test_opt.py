import json
import subprocess
import sys
import unittest
from pathlib import Path


PARSER = Path(sys.argv.pop(1)).resolve()


class OptimizerTests(unittest.TestCase):
    def run_opt(self, source):
        process = subprocess.run(
            [str(PARSER), "--opt"], input=source, capture_output=True, check=False, timeout=5,
        )
        self.assertEqual(process.stderr, b"")
        records = [json.loads(row) for row in process.stdout.splitlines()]
        by_kind = {r["kind"]: r for r in records}
        return process, records, by_kind

    def test_constant_folding_and_propagation(self):
        source = b"int main(void) { int a = 2 + 3 * 4; int b = a - 4; return b; }\n"
        process, _, by_kind = self.run_opt(source)
        self.assertEqual(process.returncode, 0)
        self.assertTrue(by_kind["optimization-result"]["generated"])
        opt = by_kind["optimization"]
        self.assertIn("constant-folding", opt["applied"])
        self.assertIn("constant-propagation", opt["applied"])
        self.assertLess(opt["stats"]["optimizedInstructions"], opt["stats"]["originalInstructions"])
        self.assertGreater(opt["stats"]["removed"], 0)
        # Original IR must remain untouched (still contains binary ops).
        orig_ops = [inst["op"] for inst in by_kind["ir"]["instructions"]]
        self.assertIn("binary", orig_ops)
        opt_ops = [inst["op"] for inst in opt["ir"]["instructions"]]
        self.assertNotIn("binary", opt_ops)
        ret = [inst for inst in opt["ir"]["instructions"] if inst["op"] == "return"][0]
        self.assertEqual(ret["value"]["text"], "10")

    def test_algebraic_simplification(self):
        source = b"int f(int x) { int y = x + 0; int z = y * 1; int w = z - z; return w + z / 1; }\n"
        _, _, by_kind = self.run_opt(source)
        opt = by_kind["optimization"]
        self.assertIn("algebraic-simplification", opt["applied"])
        self.assertGreater(opt["stats"]["removed"], 0)

    def test_branch_simplification_and_unreachable_code(self):
        source = (
            b"int main(void) {\n"
            b"  int x = 1;\n"
            b"  if (0) { x = 99; } else { x = 7; }\n"
            b"  return x;\n"
            b"  x = 42;\n"
            b"}\n"
        )
        _, _, by_kind = self.run_opt(source)
        opt = by_kind["optimization"]
        self.assertIn("branch-simplification", opt["applied"])
        self.assertIn("unreachable-code-elimination", opt["applied"])
        ret = [inst for inst in opt["ir"]["instructions"] if inst["op"] == "return"][0]
        self.assertEqual(ret["value"]["text"], "7")

    def test_side_effects_preserved_for_calls(self):
        source = (
            b"int g = 0;\n"
            b"int bump(void) { g = g + 1; return g; }\n"
            b"int main(void) { bump(); return g; }\n"
        )
        _, _, by_kind = self.run_opt(source)
        opt = by_kind["optimization"]
        calls = [inst for inst in opt["ir"]["instructions"] if inst["op"] == "call"]
        self.assertEqual(len(calls), 1)
        # Global g must NOT be constant-propagated across call bump()!
        ret = [inst for inst in opt["ir"]["instructions"] if inst["op"] == "return"][-1]
        self.assertNotEqual(ret["value"].get("kind"), "literal")

    def test_division_by_zero_and_signed_overflow_not_folded(self):
        source = (
            b"int div0(void) { return 10 / 0; }\n"
            b"int mod0(void) { return 10 % 0; }\n"
            b"int ovf(void) { return 2147483647 + 1; }\n"
            b"int min_div(void) { return (-2147483647 - 1) / -1; }\n"
        )
        _, _, by_kind = self.run_opt(source)
        opt = by_kind["optimization"]
        # None of those unsafe operations may be folded away.
        binaries = [inst for inst in opt["ir"]["instructions"] if inst["op"] == "binary"]
        ops = [inst["operator"] for inst in binaries]
        self.assertIn("/", ops)
        self.assertIn("%", ops)
        self.assertIn("+", ops)

    def test_loop_and_reassignment_safety(self):
        source = (
            b"int sum(int n) {\n"
            b"  int s = 0;\n"
            b"  int i = 0;\n"
            b"  while (i < n) { s += i; i = i + 1; }\n"
            b"  return s;\n"
            b"}\n"
        )
        _, _, by_kind = self.run_opt(source)
        opt = by_kind["optimization"]
        # Loop branch and return value must not be collapsed to constant 0.
        ops = [inst["op"] for inst in opt["ir"]["instructions"]]
        self.assertIn("branch-zero", ops)
        self.assertIn("jump", ops)
        ret = [inst for inst in opt["ir"]["instructions"] if inst["op"] == "return"][0]
        self.assertNotEqual(ret["value"].get("kind"), "literal")

    def test_noop_function_reports_no_optimizations(self):
        source = b"int add(int a, int b) { return a + b; }\n"
        _, _, by_kind = self.run_opt(source)
        opt = by_kind["optimization"]
        self.assertEqual(opt["applied"], [])
        self.assertEqual(opt["transformations"], [])
        self.assertEqual(opt["stats"]["removed"], 0)
        self.assertEqual(opt["stats"]["originalInstructions"], opt["stats"]["optimizedInstructions"])

    def test_floating_point_folding_and_comparison(self):
        source = b"int main(void) { double d = 1.5 + 2.5; return d > 3.0; }\n"
        _, _, by_kind = self.run_opt(source)
        opt = by_kind["optimization"]
        self.assertIn("constant-folding", opt["applied"])
        ret = [inst for inst in opt["ir"]["instructions"] if inst["op"] == "return"][0]
        self.assertEqual(ret["value"]["text"], "1")

    def test_invalid_source_skips_optimization(self):
        source = b"int main(void) { return unknown_var; }\n"
        process, _, by_kind = self.run_opt(source)
        self.assertNotEqual(process.returncode, 0)
        self.assertFalse(by_kind["optimization-result"]["generated"])
        self.assertNotIn("optimization", by_kind)


if __name__ == "__main__":
    unittest.main()
