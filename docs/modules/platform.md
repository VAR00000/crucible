# Platform

Operating system, paths, processes and files.

## PLATFORM-001

**A process is its PID plus its creation identity.** Trust, signal or stop a recorded process only while its identity still matches: Windows reuses PIDs, and a reused one is somebody else's process.
check: test/process-identity.test.ts "native identity matches retained Windows ticks and distinguishes a terminated process"
check: test/process-identity.test.ts "Linux identity is the boot plus the process start time and distinguishes a terminated process"
check: test/codebase-memory-refresh.test.ts "a reused pid is never trusted or stopped: the runner is alive and stopped only while its recorded identity matches (#71)"

## PLATFORM-002

**Paths from different sources are compared by real location.** Use `samePath` or `insidePath`: a junction, an 8.3 name or letter case gives one place several spellings on Windows, and string equality sees different places.
check: test/path-identity.test.ts "path identity resolves junctions, 8.3 names and case, also for paths not created yet"

## PLATFORM-003

**No child process opens a console window.** Every spawn passes `windowsHide`. The owner works on the production machine, where each missing flag flashes a window over their work.
check: test/module-invariants.test.ts "every child process started from src/ hides its Windows console (PLATFORM-003)"

## PLATFORM-004

**A captured launch environment holds no secrets.** It records tool locations and named settings only, never tokens or the whole caller environment.
check: test/native-launch-environment.test.ts "native launch clears stale selectors and retains its captured environment without serializing credentials"

## PLATFORM-005

**Linux job records and locks stay out of the temporary directory.** They live in one directory per user and machine under the data root, the same for every way a process is started: systemd cleans `/tmp` while long jobs run, and a lost record makes a live process look unowned.
check: test/linux-job.test.ts "job records live under the per-user data root, whatever TMPDIR, XDG_RUNTIME_DIR or the start of the process"
