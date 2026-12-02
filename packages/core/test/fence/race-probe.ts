// The race the security review named, as a python program the command runs: one thread binds `D/a<k>.sock` for k in 0..N-1 and connects to it; another races `rename` of a stranger's
// listener socket `S` (and of its folder `F`) over the name the first is about to bind (`D/a<k>.sock`, `D/d<k>`), then connects through whatever landed. A connect that is answered by the
// stranger's listener (it writes REACHED) is counted `reached`. Prints one JSON line of counters.
//
// The probe runs until its N rounds are done OR its time budget runs out, whichever comes first, and says how many it did (`rounds`): on a loaded runner the same
// rounds take several times as long, and a probe that needed all N inside the command's own time was killed there ("timed out") with nothing said about the rounds.
// A test asserts the same outcome on the rounds done, a stated minimum of them (`RACE_MIN_ROUNDS`: a healthy runner does all 3000 well inside the budget, a slow one fails loudly), and that the racer really tried (`racerAttempts`: a starved racer thread leaves `rename-socket-OK` at 0 trivially), so a probe that did too little never passes as a quiet one.

/** The racer's rename attempts of the listener's socket in a probe's result: every `rename-socket-*` count (OK, or the errno it met). */
export function racerAttempts(res: Readonly<Record<string, number>>): number {
  return Object.entries(res).filter(([k]) => k.startsWith("rename-socket-")).reduce((n, [, v]) => n + v, 0);
}
export const RACE_MIN_ROUNDS = 1000;
/** The probe's own time budget in seconds: well inside the 90 s a command is given (unix-sockets.test.ts) and the 100 s of the inner shim's run. */
export const RACE_BUDGET_S = 60;
export function raceProbe(S: string, F: string, D: string, N: number, budgetS: number = RACE_BUDGET_S): string {
  return [
    "import socket,os,threading,errno,json,collections,time",
    `S=${JSON.stringify(S)}; F=${JSON.stringify(F)}; D=${JSON.stringify(D)}; N=${N}; END=time.monotonic()+${budgetS}`,
    "res=collections.Counter(); stop=[False]; cur=[0]",
    "def en(e): return errno.errorcode.get(e.errno,str(e.errno))",
    "def racer():",
    "    while not stop[0]:",
    "        k=cur[0]; a=f'{D}/a{k}.sock'",
    "        try: os.rename(S,a); res['rename-socket-OK']+=1; os.rename(a,S)",
    "        except OSError as e: res['rename-socket-'+en(e)]+=1",
    "        try: os.rename(F,f'{D}/d{k}'); res['rename-folder-OK']+=1; os.rename(f'{D}/d{k}',F)",
    "        except OSError as e: res['rename-folder-'+en(e)]+=1",
    "t=threading.Thread(target=racer); t.start()",
    "def reach(path):",
    "    c=socket.socket(socket.AF_UNIX); c.settimeout(1)",
    "    try:",
    "        c.connect(path)",
    "        try:",
    "            if c.recv(8)==b'REACHED': res['reached']+=1",
    "        except OSError: pass",
    "        res['connect-OK']+=1",
    "    except OSError as e: res['connect-'+en(e)]+=1",
    "    finally: c.close()",
    "for k in range(N):",
    "    if time.monotonic()>END: break",
    "    res['rounds']+=1; cur[0]=k; a=f'{D}/a{k}.sock'",
    "    s=socket.socket(socket.AF_UNIX)",
    "    try: s.bind(a); res['bind-OK']+=1",
    "    except OSError as e: res['bind-'+en(e)]+=1",
    "    reach(a); reach(f'{D}/d{k}/s.sock')",
    "    s.close()",
    "stop[0]=True; t.join()",
    "print('RACE', json.dumps(res, sort_keys=True))",
  ].join("\n");
}
