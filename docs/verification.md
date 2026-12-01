# Final verification

The 27 November 2026 review used a clean source copy on Ubuntu 24.04 under
WSL 2, a new Python virtual environment, and a fresh frontend install. The
host provided Python 3.12.3, Node 24.22.3, Flex 2.6.4, Bison 3.8.2, and
rootless Docker 29.10.1 with systemd cgroup v2.

## Replay

Use the [local setup](../README.md#start-the-full-local-workspace) to build
the three execution images and both analyzer images. Load the documented
development environment and activate the Python virtual environment. Keep
loopback ports 5173 and 8000 free for Playwright's test servers.

```bash
python -m pip check
python backend/manage.py check
make -C compiler_engine/c all test CFLAGS='-std=c17 -Wall -Wextra -Wpedantic -Werror -O2'
(cd backend && ARCLIS_TEST_WORKER=1 python manage.py test)
(cd frontend && npm ci && npm test && npx playwright install chromium --only-shell && npm run test:e2e)
git fsck --full --no-dangling
git shortlog -sne HEAD
```

For the deployed profile, start the [restricted HTTPS demo](../README.md#run-the-restricted-https-deployment)
and point the smoke check at its public localhost certificate.

```bash
python deployment/smoke.py "$ARCLIS_DEPLOY_SECRETS_DIR/localhost.crt"
```

## Observed results

| Check | Result |
| --- | --- |
| Setup and packaging | Fresh Python and npm installs, all five toolchain image builds, `pip check`, and Django system checks passed. The npm runtime advisory count was zero at verification. |
| Educational C | Strict C17 build passed with zero unresolved Bison conflicts. All 55 fixtures and two C API tests passed. The C demo produced tokens, AST, symbols, and IR on the command line. |
| Backend | All 90 Docker-enabled tests passed. They cover the native and analyzer paths, resource controls, ownership and origins, input handling, cancellation, and cleanup. |
| Frontend | All 38 Vitest tests and the production build passed. All 17 committed Chromium workflows passed. |
| Academic demos | Four additional Chromium runs uploaded and ran the actual example files. C printed `OK`. C++, Java, and Python each returned `Total = 12` from two console inputs. The C and Python analysis views were checked. |
| Error walkthroughs | The changed C example produced a source-located semantic error and a separate native compile failure. The Python example exposed its free variable and produced the documented invalid-input and EOF errors. |
| Visual review | Chromium captures covered the desktop Graphite editor and C IR inspector, the 500 px Silver workspace and Quick Open, and the design-system preview. |
| Restricted deployment | Nginx syntax, both container health checks, certificate-validating HTTPS/WSS smoke tests, separated file-mounted secrets, disabled worker routes, and service limits passed. |
| Cleanup | The test servers stopped. No labeled execution containers or temporary job workspaces remained. |

The repository audit checked Git object integrity, tracked source organization,
and author and committer identities for Navid Zaman Khan and Sadman Sakib Khan.
Generated files, credentials, and local development records stay outside the
tracked submission. Use the Git history for contribution attribution.

## Quick Run and console remediation

The same WSL setup passed 91 Docker-enabled Django tests, 41 Vitest tests,
the production frontend build, and 25 Chromium workflows. The strict C17
build still passed all 55 compiler fixtures and two C API tests.

Chromium submitted the four audit programs from blank Quick Run drafts,
verified the submitted source and automatic entry filename, and typed into
xterm while each program was waiting. Every program produced the expected
output and exited with code zero. Additional runs verified immediate edits,
multiline paste and EOF, independent draft and project recovery, service
retry, source-linked diagnostics, and cancellation. A legacy Projects record
reopened on localhost, and the Quick Run layout fit at widths of 375, 500,
and 1440 pixels.

The restricted HTTPS/WSS smoke checks and Chromium's disabled Run and
Analyze controls passed on a separate loopback Compose instance.

## Known limits

- The custom compiler covers the documented C subset. Native toolchains
  handle the full Run path and C++ and Java diagnostics. Python Analyze
  uses CPython analysis APIs and has no educational IR output.
- Projects and preferences are stored in the current browser origin. Reload
  recovery depends on browser storage availability. Build and analysis
  results live in the current page session.
- The Vite build reports a roughly 930 kB gzipped Monaco entry chunk.
- The restricted deployment uses a self-signed certificate. Django's
  deploy check reports the two localhost HSTS warnings for subdomain scope
  and preload. Public execution is disabled pending a dedicated worker
  environment and stronger isolation review.

## N01-A Native Experience baseline

The N01-A checkpoint established functional, visual, and 5-sample CDP
performance baselines on `main` starting from commit `f65345f` with zero
production application modifications.

### Environment and parity

- Host: Ubuntu 24.04.5 LTS under WSL 2 (`Linux 6.6.87.2-microsoft-standard-WSL2`),
  Node `v24.22.3`, npm `11.19.1`, Python `3.12.3`, GCC `13.3.0`, Flex `2.6.4`,
  Bison `3.8.2`, rootless Docker `29.10.1` (`systemd / cgroup v2`), Chromium
  `159.0.8154.6` (`devicePixelRatio = 1`).
- Running loopback services verified for exact source parity (`diff -rq` = 0):
  Uvicorn on `127.0.0.1:8000` (from repo root) and production `vite preview`
  on `127.0.0.1:5173`.
- All five toolchain images present (`arclis-toolchain-{c-cpp,java,python}:s06`,
  `arclis-toolchain-c-analyzer:s18`, `arclis-toolchain-python-analyzer:s19`).

### Regression suites

| Suite | Command | Result |
| --- | --- | --- |
| Educational C17 engine | `make -C compiler_engine/c all test CFLAGS='-std=c17 -Wall -Wextra -Wpedantic -Werror -O2'` | 57/57 PASS (55 fixtures + 2 C API tests, 4.07 s) |
| Django + rootless Docker | `(cd backend && ARCLIS_TEST_WORKER=1 python manage.py test)` | 91/91 PASS (54.11 s runner / 57.94 s wall, 0 leftover containers) |
| Frontend Vitest (green) | `(cd frontend && npm test)` | 42/42 PASS across 8 files (4.63–6.12 s) |
| Frontend production build | `(cd frontend && npm run build)` | PASS (3.17 s; main chunk `3,698.43 kB` / `964.23 kB` gzip) |
| Frontend Playwright E2E (green) | `(cd frontend && npm run test:e2e)` | 36/36 PASS (31 existing + 5 new contract tests in `e2e/baseline-contracts.e2e.js`, 0 leftover containers) |
| Separated known-defect Vitest | `(cd frontend && npx vitest run --config vitest.known-defects.config.js)` | 4/4 expected failures (`ISS-002`, `ISS-005`, `ISS-008`, `ISS-012`) |
| Separated known-defect Playwright | `(cd frontend && npx playwright test -c playwright.known-defects.config.js)` | 8/8 expected failures (`ISS-001`, `ISS-002`, `ISS-004`, `ISS-007`, `ISS-008`, `ISS-012`, `ISS-014`, `ISS-015`) |

Known-defect tests stay isolated from the mandatory green suites and use
unweakened assertions; each test must be promoted into `src/**/*.test.jsx` or
`e2e/*.e2e.js` when its assigned checkpoint resolves the defect.

### Reproducible baseline harness

Run `frontend/e2e/capture-baselines.mjs` against a running production preview
and loopback backend to regenerate 36 multi-viewport Graphite/Silver
screenshots (`1920x1080`, `1440x900`, `1366x768`, `1024x768`, `500x900`) and
5-sample performance metrics outside the Git working tree:

```bash
node frontend/e2e/capture-baselines.mjs --out /tmp/arclis-n01a-baselines --samples 5
```

Visual baselines are stored outside Git and are never automatically
overwritten on failure.

### Performance baseline summary (5 samples, production build)

| Benchmark | Primary metric | Median | Min – Max | p95 |
| --- | --- | --- | --- | --- |
| Startup (cold) | FCP / DCL / Time-to-Editor-Interactive | `308` / `255.6` / `480.19 ms` (`CLS = 0`) | `292–420` / `254.3–347.9` / `475.27–728.55 ms` | `420` / `347.9` / `728.55 ms` |
| Startup (cold payload) | Initial JS transfer / decoded | `1,061,002 B` / `4,050,849 B` | `961,304–1,061,002 B` / `3,709,536–4,050,849 B` | `1,061,002 B` / `4,050,849 B` |
| Startup (warm reload) | FCP / DCL / Time-to-Editor-Interactive | `132` / `58.6` / `305.59 ms` (`CLS = 0`) | `84–220` / `36.3–193.2` / `232.47–378.9 ms` | `220` / `193.2` / `378.9 ms` |
| Editor typing (Quick Run, 12 lines, Inspector hidden) | Outside-Monaco DOM mutations / CDP script / Layouts | `399` (`210` in hidden Inspector) / `125.35 ms` / `60` | `209–475` / `114.55–184.33 ms` / `60–60` | `475` / `184.33 ms` / `60` |
| Editor typing (Quick Run, 500 lines, Inspector hidden) | Outside-Monaco DOM mutations / CDP script / Layouts | `304` (`160` in hidden Inspector) / `95.41 ms` / `61` | `133–456` / `77.86–153.49 ms` / `61–61` | `456` / `153.49 ms` / `61` |
| Editor typing (Projects, 12 lines, Inspector visible) | Outside-Monaco DOM mutations / CDP script / Layouts | `247` (`130` in Inspector) / `93.72 ms` / `73` | `57–494` / `71.08–116.36 ms` / `63–86` | `494` / `116.36 ms` / `86` |
| Editor typing (Projects, 500 lines, Inspector visible) | Outside-Monaco DOM mutations / CDP script / Layouts | `152` (`80` in Inspector) / `82.91 ms` / `69` | `0–437` / `67.68–100.83 ms` / `61–84` | `437` / `100.83 ms` / `84` |
| Splitter drag (25 pointermoves) | `localStorage('arclis.layout')` writes / p95 frame / Layouts | `25` / `16.8 ms` / `75` | `25–25` / `16.7–16.8 ms` / `75–75` | `25` / `16.8 ms` / `75` |
| Terminal stream (500 synthetic chunks) | Total / CDP script / Outside-Debug mutations | `139.77 ms` / `48.3 ms` / `108` | `134.03–151.52 ms` / `44.6–50.3 ms` / `108–108` | `151.52 ms` / `50.3 ms` / `108` |
| Terminal real Docker (200 lines + input) | Time to prompt / total interactive run | `888 ms` / `1,150 ms` | single bounded verification run | — |
| C Analysis (51 lines, 34 token pages) | Round-trip / 5-view switch + AST expand / stale invalidation | `851.06 ms` / `180.92 ms` / `63.72 ms` | `844.79–864.88` / `166.62–239.81` / `54.33–97.02 ms` | `864.88` / `239.81` / `97.02 ms` |

## Native Experience handover

The handover started at `9d4e18a`, which included the editor model and splitter
improvements. The remaining known-defect reproductions now run in the standard
Vitest and Playwright suites. They cover toolbar overlap, the navigator mode row,
Examples and View focus, Lab pagination and diagnostic grammar, and xterm
retention after Clear console.

The localhost production preview was built directly from the Windows checkout
under WSL. Chromium exercised the real Docker backend and checked Graphite,
Silver, and System appearance. Screenshots cover the workspace at 1920×1080,
1440×900, 1366×768, 1024×768, and 500×900. Browser checks also exercised
keyboard menus, focus restoration, reduced motion, forced colors, a 4,801-line
source file, a 120-character filename, and source links into Monaco.

Steady-state Quick Run typing produced zero outside-Monaco mutations in the
paired browser samples. Splitter tests recorded zero React commits and storage
writes during drag, then one persistence write on release. Five fresh Chromium
contexts per build produced overlapping startup timings. The main bundle still
includes Monaco for editor startup, and Vite still reports its chunk-size warning.

Automated WCAG 2.1 AA accessibility checks via `@axe-core/playwright` (`e2e/accessibility.e2e.js`)
and `prefers-reduced-motion: reduce` checks pass with zero critical or serious
violations across Graphite, Silver, Compiler Lab, Command Palette, Settings, and ARCLIS Kit.
