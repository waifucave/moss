// A tiny child for exit-line.test.ts: it installs the exit line, sets a step and ends the way its first argument says.
import { installExitLine, noteWritten, stepStarts } from "./exit-line";

const mode = process.argv[2] ?? "clean";
installExitLine({
  cleanup: mode === "twice"
    ? async () => { await new Promise((r) => setTimeout(r, 300)); console.error("fixture: cleanup finished"); }
    : () => { console.error("fixture: cleanup ran"); },
});
stepStarts(178, "the link drop-and-return row");
console.error("fixture: working");

if (mode === "reject") { void Promise.reject(new Error("the link would not come back")); setTimeout(() => {}, 5_000); }
else if (mode === "throw") { setTimeout(() => { throw new TypeError("a late failure"); }, 10); setTimeout(() => {}, 5_000); }
else if (mode === "exit") { console.error("fixture: about to leave"); process.exit(1); }
else if (mode === "reported") { console.error("acceptance: FAIL: the row said so itself"); noteWritten(); process.exit(1); }
else if (mode === "loud") {
  for (let i = 1; i <= 50; i++) console.error(`line ${i}`);
  console.log(`${"x".repeat(500)}`);
  process.exit(3);
} else if (mode === "twice") {
  // The cleanup takes a while and writes a last line; a second rejection lands inside it.
  void Promise.reject(new Error("first failure"));
  setTimeout(() => { void Promise.reject(new Error("second failure")); }, 100);
  setTimeout(() => {}, 5_000);
} else if (mode === "kill") process.kill(process.pid, "SIGKILL");
// "clean": the process ends by itself with code 0.
