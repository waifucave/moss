// A program of its own for test/unhandled-rejections.test.ts: it imports only the guard (no engine), rejects a promise
// nothing handles, and says a line 200 ms later if it is still running. Run with `guard` to install the guard first.
import { installUnhandledRejectionGuard } from "../../src/unhandled-rejections";

if (process.argv[2] === "guard") installUnhandledRejectionGuard();
void Promise.reject(new Error("nothing handles this"));
setTimeout(() => console.log("still running"), 200);
