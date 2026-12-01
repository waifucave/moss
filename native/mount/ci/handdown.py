# CI only: starts moss-mount the way the runtime's launcher hook does (the contract's Form A): a socket already
# connected to the engine's side and the token on a pipe, both handed down as descriptors, never as paths.
#   python3 handdown.py <engine socket> -- <moss-mount> <args…>     (the token: the first line of stdin)
# The launcher's argv gets "--link-fd N --token-fd M" put in front of its own arguments.
import os, socket, sys

sock_path = sys.argv[1]
assert sys.argv[2] == "--"
cmd = sys.argv[3:]
token = sys.stdin.readline().strip()
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.connect(sock_path)
r, w = os.pipe()
os.write(w, (token + "\n").encode())
os.close(w)
link = s.detach()
os.set_inheritable(link, True)
os.set_inheritable(r, True)
os.execv(cmd[0], [cmd[0], "--link-fd", str(link), "--token-fd", str(r)] + cmd[1:])
