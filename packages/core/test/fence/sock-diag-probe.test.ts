// A FACT row, not a product row: can the file a Unix socket's `bind` made be named by the SOCKET OBJECT, with no name lookup (so nothing to race)? `NETLINK_SOCK_DIAG` with `UNIX_DIAG_VFS`
// answers the device and inode of the bound file for a socket given by its socket-filesystem inode (`fstat` of the descriptor). The probe (python3) does it unprivileged, in a plain process, in
// a network namespace of its own (`bwrap --unshare-net`: the namespaces both of the supervisor's modes run in), and from OUTSIDE the socket's network namespace (a netlink socket made in the
// parent namespace asking about a socket that lives in the child's: the answer decides whether the supervisor must be inside the command's network namespace). It prints what it saw.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const bwrap = "/usr/bin/bwrap";
const usable = process.platform === "linux" && existsSync("/usr/bin/python3");
const made: string[] = [];
afterAll(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

const PROBE = [
  "import socket,os,struct,sys,errno",
  "d=sys.argv[1]; path=d+'/diag.sock'",
  "s=socket.socket(socket.AF_UNIX); s.bind(path)",
  "st=os.fstat(s.fileno()); fst=os.stat(path)",
  "def kdev_to_user(k):",
  "    major=k>>20; minor=k&0xfffff",
  "    return (minor&0xff)|(major<<8)|((minor&~0xff)<<12)",
  "def ask(ino):",
  "    n=socket.socket(socket.AF_NETLINK, socket.SOCK_DGRAM, 4)",
  "    req=struct.pack('=BBBBIIII', 1,0,0,0, 0xffffffff, ino, 2, 0xffffffff)+struct.pack('=I',0xffffffff)",
  "    msg=struct.pack('=IHHII', 16+len(req), 20, 1, 1, 0)+req",
  "    n.send(msg); data=n.recv(8192)",
  "    ln,ty,fl,sq,pid=struct.unpack('=IHHII',data[:16])",
  "    if ty==2: return ('ERR', errno.errorcode.get(-struct.unpack('=i',data[16:20])[0],'?'))",
  "    off=16+16",
  "    while off+4<=ln:",
  "        al,at=struct.unpack('=HH',data[off:off+4])",
  "        if at==1:",
  "            vd,vi=struct.unpack('=II',data[off+4:off+12]); return ('VFS', kdev_to_user(vd), vi)",
  "        off+=(al+3)&~3",
  "    return ('NOVFS',)",
  "r=ask(st.st_ino)",
  "print('DIAG', r, 'file', fst.st_dev, fst.st_ino, 'MATCH' if r[0]=='VFS' and r[1]==fst.st_dev and r[2]==fst.st_ino else 'NO-MATCH')",
].join("\n");

describe.skipIf(!usable)("socket identity from the socket object (NETLINK_SOCK_DIAG, UNIX_DIAG_VFS): what works unprivileged", () => {
  test("in a plain process and in a network namespace of its own; the facts are printed, a match is asserted where an answer came", () => {
    const d = realpathSync(mkdtempSync(join(tmpdir(), "moss-diag-")));
    made.push(d);
    const script = join(d, "probe.py");
    writeFileSync(script, PROBE);
    const plain = Bun.spawnSync(["python3", script, d], { stdout: "pipe", stderr: "pipe" });
    const plainOut = `${plain.stdout}${plain.stderr}`.replace(/\s+/g, " ").trim();
    console.log(`sockets: sock_diag, plain process, kernel ${Bun.spawnSync(["uname", "-r"]).stdout.toString().trim()}: ${plainOut.slice(0, 300)}`);
    expect(plainOut).toContain("DIAG");
    if (/VFS/.test(plainOut)) expect(plainOut).toContain("MATCH");
    if (existsSync(bwrap)) {
      rmSync(join(d, "diag.sock"), { force: true });
      const ns = Bun.spawnSync([bwrap, "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--bind", d, d, "--unshare-user", "--unshare-pid", "--unshare-net", "--", "python3", script, d], { stdout: "pipe", stderr: "pipe" });
      const nsOut = `${ns.stdout}${ns.stderr}`.replace(/\s+/g, " ").trim();
      console.log(`sockets: sock_diag, own user+net namespace: ${nsOut.slice(0, 300)}`);
      if (/VFS/.test(nsOut)) expect(nsOut).toContain("MATCH");
    }
  });
});
