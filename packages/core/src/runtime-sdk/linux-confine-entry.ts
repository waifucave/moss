// The SDK applies the worker's Landlock and seccomp policy before exec.
// On failure it returns the refusal code. There is no unconfined fallback.
import { linuxConfineMain } from "@waifucave/clover-agent-runtime";

export function runLinuxConfine(): never {
  process.exit(linuxConfineMain(process.argv));
}

if (import.meta.main) runLinuxConfine();
