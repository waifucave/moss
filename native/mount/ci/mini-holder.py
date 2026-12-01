# CI only: the smallest engine side a mount needs to come up (packages · linux's proof on the INSTALLED launcher): it
# answers mount.hello and the root's mount.getattr (an empty folder) over a Unix socket, one connection, and refuses
# everything else with EIO. The token is the first line of stdin.
#   python3 mini-holder.py <socket path>
import json, os, socket, sys

path = sys.argv[1]
token = sys.stdin.readline().strip()
srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
srv.bind(path)
os.chmod(path, 0o666)
srv.listen(1)
print("mini-holder: listening", flush=True)
conn, _ = srv.accept()
f = conn.makefile("rwb")
attr = {"id": "1", "type": "dir", "size": 0, "mode": 0o755, "mtimeMs": 0, "ctimeMs": 0, "nlink": 1}
for line in f:
    msg = json.loads(line)
    if "id" not in msg:
        continue
    m, p = msg.get("method"), msg.get("params") or {}
    if m == "mount.hello" and p.get("token") == token:
        res = {"mountId": "mini-mount-0001", "computer": "Mini", "writable": False, "watch": "none", "deadlineMs": 1500,
               "ioMax": 1048576, "cache": {"attrTtlMs": 1000, "entryTtlMs": 1000, "negativeTtlMs": 0, "watchedMaxMs": 300000}, "inflight": 32}
        out = {"jsonrpc": "2.0", "id": msg["id"], "result": res}
    elif m == "mount.mounted" and p.get("source") == "host-mount:mini-mount-0001" and p.get("fstype") == "fuse.host-mount":
        print("mini-holder: mounted at " + str(p.get("mountPoint")), flush=True)
        out = {"jsonrpc": "2.0", "id": msg["id"], "result": {"ok": True}}
    elif m == "mount.getattr" and p.get("path") == "":
        out = {"jsonrpc": "2.0", "id": msg["id"], "result": {"attr": attr}}
    elif m == "mount.readdir" and p.get("path") == "":
        out = {"jsonrpc": "2.0", "id": msg["id"], "result": {"entries": []}}
    else:
        out = {"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32000, "message": "no", "data": {"errno": "EIO", "message": "no"}}}
    f.write((json.dumps(out) + "\n").encode())
    f.flush()
