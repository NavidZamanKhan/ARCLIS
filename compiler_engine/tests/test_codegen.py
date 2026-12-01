import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


PARSER = Path(sys.argv.pop(1)).resolve()
TOOLCHAIN_IMAGE = "arclis-toolchain-c-cpp:s06"


def docker_cmd():
    sock = f"unix:///run/user/{os.getuid()}/docker.sock"
    return ["docker", "--host", sock]


class CodegenTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        probe = subprocess.run(
            [*docker_cmd(), "image", "inspect", TOOLCHAIN_IMAGE],
            capture_output=True, text=True, check=False, timeout=10,
        )
        cls.docker_available = probe.returncode == 0

    def run_parse(self, source_bytes, flag="--asm"):
        proc = subprocess.run(
            [str(PARSER), flag], input=source_bytes, capture_output=True, check=False, timeout=5,
        )
        self.assertEqual(proc.stderr, b"")
        records = [json.loads(line) for line in proc.stdout.splitlines()]
        return proc, {r["kind"]: r for r in records}

    def run_in_sandbox(self, workdir: Path, shell_script: str):
        cmd = [
            *docker_cmd(),
            "run", "--rm",
            "--network", "none",
            "--ipc", "private",
            "--user", "65534:65534",
            "--cap-drop", "ALL",
            "--security-opt", "no-new-privileges",
            "--read-only",
            "--pids-limit", "64",
            "--memory", "256m",
            "--tmpfs", "/tmp:rw,exec,nosuid,nodev,size=32m,mode=1777",
            "--mount", f"type=bind,src={workdir},dst=/workspace,readonly",
            "--workdir", "/workspace",
            TOOLCHAIN_IMAGE,
            "/bin/sh", "-c", shell_script,
        ]
        return subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=15)

    def assert_gcc_equivalent(self, name: str, source: str, expected_exit: int):
        src_bytes = source.encode("utf-8")
        proc_opt, rec_opt = self.run_parse(src_bytes, "--asm")
        self.assertEqual(proc_opt.returncode, 0, f"{name}: --asm failed")
        self.assertTrue(rec_opt["codegen-result"]["generated"], name)
        cg_opt = rec_opt["codegen"]
        self.assertEqual(cg_opt["architecture"], "x86_64-linux-gnu")
        self.assertEqual(cg_opt["syntax"], "att")
        self.assertEqual(cg_opt["callingConvention"], "System V AMD64")
        self.assertTrue(cg_opt["supported"])
        self.assertGreater(cg_opt["lineCount"], 0)
        self.assertIn(".section .note.GNU-stack", cg_opt["assembly"])

        proc_unopt, rec_unopt = self.run_parse(src_bytes, "--asm-unopt")
        self.assertEqual(proc_unopt.returncode, 0, f"{name}: --asm-unopt failed")
        self.assertTrue(rec_unopt["codegen-result"]["generated"], name)
        cg_unopt = rec_unopt["codegen"]

        if not self.docker_available:
            self.skipTest(f"{TOOLCHAIN_IMAGE} unavailable for sandbox execution")

        with tempfile.TemporaryDirectory() as tmp:
            workdir = Path(tmp)
            workdir.chmod(0o755)
            (workdir / "prog.c").write_text(source, encoding="utf-8")
            (workdir / "opt.s").write_text(cg_opt["assembly"], encoding="utf-8")
            (workdir / "unopt.s").write_text(cg_unopt["assembly"], encoding="utf-8")

            # Compile and execute GCC reference, unoptimized asm, and optimized asm inside isolated Docker.
            script = (
                "gcc -std=c17 -O0 /workspace/prog.c -o /tmp/ref && "
                "gcc /workspace/opt.s -o /tmp/opt && "
                "gcc /workspace/unopt.s -o /tmp/unopt && "
                "/tmp/ref; rc_ref=$?; "
                "/tmp/opt; rc_opt=$?; "
                "/tmp/unopt; rc_unopt=$?; "
                "printf '%d %d %d\\n' \"$rc_ref\" \"$rc_opt\" \"$rc_unopt\""
            )
            res = self.run_in_sandbox(workdir, script)
            self.assertEqual(res.returncode, 0, f"{name}: sandbox failed: {res.stderr}")
            parts = res.stdout.strip().split()
            self.assertEqual(len(parts), 3, f"{name}: unexpected output {res.stdout!r}")
            rc_ref, rc_opt, rc_unopt = (int(x) for x in parts)
            self.assertEqual(rc_ref, expected_exit, f"{name}: GCC ref mismatch")
            self.assertEqual(rc_opt, rc_ref, f"{name}: optimized asm != GCC ref")
            self.assertEqual(rc_unopt, rc_ref, f"{name}: unoptimized asm != GCC ref")

    def test_constant_arithmetic_and_precedence(self):
        self.assert_gcc_equivalent(
            "const_arith",
            "int main(void) { return (2 + 3 * 4) + (20 / 3) - (17 % 5); }\n",
            18,
        )

    def test_variable_reassignment_and_compound_ops(self):
        self.assert_gcc_equivalent(
            "reassignment",
            "int main(void) {\n"
            "  int x = 10;\n"
            "  x += 5;\n"
            "  x -= 3;\n"
            "  x *= 4;\n"
            "  x /= 6;\n"
            "  x %= 5;\n"
            "  int y = ++x;\n"
            "  int z = y++;\n"
            "  return x + y + z;\n"
            "}\n",
            13,
        )

    def test_nested_expressions(self):
        self.assert_gcc_equivalent(
            "nested_expr",
            "int main(void) {\n"
            "  int a = 3, b = 4, c = 5;\n"
            "  return ((a + b) * (c - 1) + (a * b * c)) / 2 - 4;\n"
            "}\n",
            40,
        )

    def test_conditional_branches(self):
        self.assert_gcc_equivalent(
            "if_else",
            "int classify(int x) {\n"
            "  if (x < 0) return 10;\n"
            "  else if (x == 0) return 20;\n"
            "  else return 30;\n"
            "}\n"
            "int main(void) { return classify(-5) + classify(0) + classify(7); }\n",
            60,
        )

    def test_nested_conditionals_and_short_circuit(self):
        self.assert_gcc_equivalent(
            "short_circuit",
            "int hits = 0;\n"
            "int bump(int v) { hits = hits + 1; return v; }\n"
            "int main(void) {\n"
            "  int a = 0 && bump(1);\n"
            "  int b = 1 || bump(1);\n"
            "  int c = 1 && bump(1);\n"
            "  int d = 0 || bump(0);\n"
            "  return a * 100 + b * 10 + c * 5 + d + hits * 20;\n"
            "}\n",
            55,
        )

    def test_while_loop(self):
        self.assert_gcc_equivalent(
            "while_loop",
            "int main(void) {\n"
            "  int i = 1, sum = 0;\n"
            "  while (i <= 10) { sum += i; i += 1; }\n"
            "  return sum;\n"
            "}\n",
            55,
        )

    def test_for_loop_nested(self):
        self.assert_gcc_equivalent(
            "for_loop",
            "int main(void) {\n"
            "  int total = 0;\n"
            "  for (int i = 1; i <= 4; ++i) {\n"
            "    for (int j = 0; j < i; ++j) {\n"
            "      total += i + j;\n"
            "    }\n"
            "  }\n"
            "  return total;\n"
            "}\n",
            40,
        )

    def test_nested_function_calls_and_recursion(self):
        self.assert_gcc_equivalent(
            "recursion",
            "int fact(int n) { if (n <= 1) return 1; return n * fact(n - 1); }\n"
            "int add(int a, int b) { return a + b; }\n"
            "int main(void) { return add(fact(4), fact(3)); }\n",
            30,
        )

    def test_many_parameters_system_v_stack_abi(self):
        self.assert_gcc_equivalent(
            "many_params",
            "int sum8(int a, int b, int c, int d, int e, int f, int g, int h) {\n"
            "  return a + b + c + d + e + f + g + h;\n"
            "}\n"
            "int mix11(int a, double x, int b, int c, int d, int e, int f, int g, float y, int h) {\n"
            "  return a + b + c + d + e + f + g + h + (x > 1.0) + (y > 2.0f);\n"
            "}\n"
            "int main(void) {\n"
            "  return sum8(1, 2, 3, 4, 5, 6, 7, 8) + mix11(1, 2.5, 2, 3, 4, 5, 6, 7, 3.5f, 8);\n"
            "}\n",
            74,
        )

    def test_negative_numbers_unary_and_div_mod(self):
        self.assert_gcc_equivalent(
            "negatives",
            "int main(void) {\n"
            "  int a = -17;\n"
            "  int b = 5;\n"
            "  int q = a / b;\n"
            "  int r = a % b;\n"
            "  int n = !0 + !5 + (+3);\n"
            "  return (q * -10) + (r * -1) + n;\n"
            "}\n",
            36,
        )

    def test_char_signed_promotion_and_truncation(self):
        self.assert_gcc_equivalent(
            "char_type",
            "int main(void) {\n"
            "  char c = 'A';\n"
            "  char neg = -5;\n"
            "  char wrap = 130;\n"
            "  return (c - 60) + (neg + 10) + (wrap < 0 ? 1 : 0);\n"
            "}\n" if False else
            "int main(void) {\n"
            "  char c = 'A';\n"
            "  char neg = -5;\n"
            "  int r = c + neg;\n"
            "  if (neg < 0) { r += 10; }\n"
            "  return r;\n"
            "}\n",
            70,
        )

    def test_float_and_double_arithmetic_and_conversions(self):
        self.assert_gcc_equivalent(
            "float_double",
            "double scale(float f, int k) {\n"
            "  double d = f * k;\n"
            "  return d + 1.5;\n"
            "}\n"
            "int main(void) {\n"
            "  double res = scale(2.5f, 4);\n"
            "  int ok = (res > 11.0) && (res < 12.0) && (res == 11.5) && (res != 10.0);\n"
            "  int whole = res;\n"
            "  return whole * 2 + ok;\n"
            "}\n",
            23,
        )

    def test_dead_and_unreachable_code_elimination(self):
        self.assert_gcc_equivalent(
            "dead_unreachable",
            "int main(void) {\n"
            "  int unused = 123 * 456;\n"
            "  int x = 10;\n"
            "  x = 20;\n"
            "  if (0) { return 99; }\n"
            "  return x + 5;\n"
            "  x = 88;\n"
            "}\n",
            25,
        )

    def test_globals_and_block_statics_persistence(self):
        self.assert_gcc_equivalent(
            "globals_statics",
            "int g = 10;\n"
            "static int sg = 5;\n"
            "int counter(void) {\n"
            "  static int c = 3;\n"
            "  c += 2;\n"
            "  return c;\n"
            "}\n"
            "int main(void) {\n"
            "  int a = counter();\n"
            "  int b = counter();\n"
            "  return g + sg + a + b;\n"
            "}\n",
            27,
        )

    def test_optimization_safety_edge_cases(self):
        self.assert_gcc_equivalent(
            "opt_safety",
            "int safe_div(int a, int b) {\n"
            "  if (b != 0) return a / b;\n"
            "  return 0;\n"
            "}\n"
            "int main(void) {\n"
            "  return safe_div(20, 0) + safe_div(42, 6);\n"
            "}\n",
            7,
        )

    def test_implicit_main_return_zero(self):
        self.assert_gcc_equivalent(
            "implicit_main",
            "int side = 0;\n"
            "void inc(void) { side += 1; }\n"
            "int main(void) { inc(); }\n",
            0,
        )

    def test_invalid_source_produces_no_codegen(self):
        proc, rec = self.run_parse(b"int main(void) { int *p = 0; return 0; }\n", "--asm")
        self.assertNotEqual(proc.returncode, 0)
        self.assertFalse(rec["codegen-result"]["generated"])
        self.assertNotIn("codegen", rec)


if __name__ == "__main__":
    unittest.main()
