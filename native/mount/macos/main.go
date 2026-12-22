//go:build darwin

// moss-mount on macOS: another computer's folder at `<scratch>/home/<Computer>` for a bot's session (lane FS; the
// contract is packages/protocol/src/mount.ts, Form B):
//
//		moss-mount --socket <engine's mount socket> --mount <point> --expect D:I,D:I,D:I --ready-fd 3   (the token on stdin)
//
//	 1. The token from stdin (nothing else); one connection to the engine's socket, never another; `mount.hello`.
//	 2. The scratch folder, `home` and the point opened one from the other, each O_NOFOLLOW|O_DIRECTORY, the user's own
//	    and the folder `--expect` names.
//	 3. A loopback NFSv3 server of its own on 127.0.0.1 (an unprivileged port), whose one export path carries the mount
//	    id; then fmount onto the point's handle. The server takes exactly one MOUNT; once the mount is made it needs
//	    exactly the kernel's one connection open (else it fails closed), and its listener stays bound but closes every
//	    new connection, so nothing else can talk NFS to the port while the helper lives. After the helper's death the
//	    engine unmounts at once (`moss-mount --unmount`, below).
//	 4. The mount read back from the mount table (type nfs, this mount-from name, on the point); then one byte on the
//	    ready descriptor.
//	 5. It serves until the engine ends the mount (mount.end, or the link closes) or it is told to stop, then unmounts
//	    from inside the held `home` and exits.
//
// It holds no policy: every NFS call becomes mount-link requests, and the engine judges each.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"crypto/rand"
	"encoding/hex"

	nfs "github.com/willscott/go-nfs"
)

const helperDeadline = 2000 * time.Millisecond

type args struct {
	socket, mount string
	expect        [3][2]uint64
	readyFD       int
}

func fail(format string, a ...any) int {
	fmt.Fprintf(os.Stderr, "moss-mount: "+format+"\n", a...)
	return 125
}

func parse() (args, error) {
	var a args
	a.readyFD = -1
	haveExpect := false
	v := os.Args[1:]
	for i := 0; i < len(v); i++ {
		next := func() (string, error) {
			if i+1 >= len(v) {
				return "", fmt.Errorf("%s needs a value", v[i])
			}
			i++
			return v[i], nil
		}
		var err error
		var s string
		switch v[i] {
		case "--socket":
			a.socket, err = next()
		case "--mount":
			a.mount, err = next()
		case "--trace":
			// CI's rows only (the engine passes it under its test trace seam): per-call lines while the helper lives.
			traceOn = true
		case "--ready-fd":
			s, err = next()
			if err == nil {
				a.readyFD, err = strconv.Atoi(s)
				if err == nil && a.readyFD < 3 {
					err = fmt.Errorf("the ready descriptor must be 3 or above")
				}
			}
		case "--expect":
			s, err = next()
			if err == nil {
				parts := strings.Split(s, ",")
				if len(parts) != 3 {
					err = fmt.Errorf("--expect names three folders")
				}
				for j := 0; err == nil && j < 3; j++ {
					di := strings.SplitN(parts[j], ":", 2)
					if len(di) != 2 {
						err = fmt.Errorf("--expect is <dev>:<ino>,…")
						break
					}
					if a.expect[j][0], err = strconv.ParseUint(di[0], 10, 64); err == nil {
						a.expect[j][1], err = strconv.ParseUint(di[1], 10, 64)
					}
				}
				haveExpect = err == nil
			}
		default:
			err = fmt.Errorf("unknown argument %q", v[i])
		}
		if err != nil {
			return a, err
		}
	}
	if a.socket == "" || a.mount == "" || !haveExpect || a.readyFD < 0 {
		return a, fmt.Errorf("usage: moss-mount --socket <path> --mount <scratch>/home/<Computer> --expect D:I,D:I,D:I --ready-fd N  (the token on stdin)")
	}
	return a, nil
}

func readToken() (string, error) {
	line, err := bufio.NewReaderSize(os.Stdin, 128).ReadString('\n')
	if err != nil {
		return "", fmt.Errorf("the token: %v", err)
	}
	t := strings.TrimRight(line, "\r\n")
	if len(t) != 64 || strings.Trim(t, "0123456789abcdef") != "" {
		return "", fmt.Errorf("the token on stdin must be 64 lowercase hex characters")
	}
	return t, nil
}

// openFolder opens one folder relative to `at` (-1: the working folder) through no link, and checks it is the user's
// own and the folder the engine recorded (device and inode).
func openFolder(at int, name, what string, want [2]uint64) (int, error) {
	fd, dev, ino, uid, err := openDir(at, name)
	if err != nil {
		return -1, fmt.Errorf("%s (a folder reached through no link): %v", what, err)
	}
	if uid != uint32(os.Getuid()) {
		syscall.Close(fd)
		return -1, fmt.Errorf("%s isn't the user's own", what)
	}
	if dev != want[0] || ino != want[1] {
		syscall.Close(fd)
		return -1, fmt.Errorf("%s isn't the folder the engine made", what)
	}
	return fd, nil
}

// splitPoint: a mount point's scratch folder and computer name (`<scratch>/home/<Computer>`, clean and absolute).
func splitPoint(point string) (scratch, computer string, err error) {
	if !filepath.IsAbs(point) || filepath.Clean(point) != point {
		return "", "", fmt.Errorf("the mount point must be a clean absolute path")
	}
	homeDir, computer := filepath.Split(point)
	homeDir = filepath.Clean(homeDir)
	scratch, homeName := filepath.Split(homeDir)
	if homeName != "home" || computer == "" {
		return "", "", fmt.Errorf("the mount point must be <scratch>/home/<Computer>")
	}
	return filepath.Clean(scratch), computer, nil
}

// unmountMode is `moss-mount --unmount`, the engine's own unmount when a helper has died or its link has closed (and
// at an engine start, for a mount it finds at a point): the SAME unmount the helper makes at its end, from a `home`
// opened here through no link and checked against what the engine recorded:
//
//	moss-mount --unmount --mount <point> --expect <scratch D:I>,<home D:I> --fsid <val0>:<val1> --from <f_mntfromname>
//
// Exit 0: unmounted; 3: nothing of ours is mounted (already gone); 125: refused, the reason on stderr's first line.
func unmountMode(v []string) int {
	var point, expectS, fsidS, from string
	for i := 0; i < len(v); i++ {
		if i+1 >= len(v) {
			return fail("%s needs a value", v[i])
		}
		switch v[i] {
		case "--mount":
			point = v[i+1]
		case "--expect":
			expectS = v[i+1]
		case "--fsid":
			fsidS = v[i+1]
		case "--from":
			from = v[i+1]
		default:
			return fail("unknown argument %q", v[i])
		}
		i++
	}
	if point == "" || expectS == "" || fsidS == "" || from == "" {
		return fail("usage: moss-mount --unmount --mount <scratch>/home/<Computer> --expect D:I,D:I --fsid A:B --from <mount-from name>")
	}
	scratch, _, err := splitPoint(point)
	if err != nil {
		return fail("%v", err)
	}
	var expect [2][2]uint64
	parts := strings.Split(expectS, ",")
	if len(parts) != 2 {
		return fail("--expect names two folders: the scratch folder and its home")
	}
	for j := 0; j < 2; j++ {
		di := strings.SplitN(parts[j], ":", 2)
		if len(di) != 2 {
			return fail("--expect is <dev>:<ino>,<dev>:<ino>")
		}
		var e1, e2 error
		expect[j][0], e1 = strconv.ParseUint(di[0], 10, 64)
		expect[j][1], e2 = strconv.ParseUint(di[1], 10, 64)
		if e1 != nil || e2 != nil {
			return fail("--expect is <dev>:<ino>,<dev>:<ino>")
		}
	}
	var fsid [2]int32
	fp := strings.SplitN(fsidS, ":", 2)
	if len(fp) != 2 {
		return fail("--fsid is <val0>:<val1>")
	}
	for j := 0; j < 2; j++ {
		x, err := strconv.ParseInt(fp[j], 10, 32)
		if err != nil {
			return fail("--fsid is <val0>:<val1>, each a signed 32-bit number")
		}
		fsid[j] = int32(x)
	}
	if !strings.HasPrefix(from, "localhost:/moss-") {
		return fail("--from isn't a mount of moss-mount's")
	}
	s, err := openFolder(-1, scratch, "the scratch folder", expect[0])
	if err != nil {
		return fail("%v", err)
	}
	home, err := openFolder(s, "home", "the scratch folder's home", expect[1])
	syscall.Close(s)
	if err != nil {
		return fail("%v", err)
	}
	defer syscall.Close(home)
	switch err := unmountIn(home, from, fsid, true); err {
	case nil:
		return 0
	case syscall.ESRCH:
		return 3
	case syscall.EBUSY:
		return fail("something else is mounted over this computer's folder: left as it is")
	default:
		return fail("the unmount: %v", err)
	}
}

// openChain opens the scratch folder, `home` and the point, one from the other, through no link; each the user's
// own and the folder the engine made.
func openChain(point string, expect [3][2]uint64) (home, pt int, err error) {
	scratch, computer, err := splitPoint(point)
	if err != nil {
		return -1, -1, err
	}
	open := openFolder
	s, err := open(-1, scratch, "the scratch folder", expect[0])
	if err != nil {
		return -1, -1, err
	}
	defer syscall.Close(s)
	h, err := open(s, "home", "the scratch folder's home", expect[1])
	if err != nil {
		return -1, -1, err
	}
	p, err := open(h, computer, "the mount point", expect[2])
	if err != nil {
		syscall.Close(h)
		return -1, -1, err
	}
	return h, p, nil
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "--unmount" {
		os.Exit(unmountMode(os.Args[2:]))
	}
	os.Exit(run())
}

func run() int {
	a, err := parse()
	if err != nil {
		return fail("%v", err)
	}
	ready := os.NewFile(uintptr(a.readyFD), "ready")
	syscall.CloseOnExec(a.readyFD)
	token, err := readToken()
	if err != nil {
		return fail("%v", err)
	}
	conn, err := net.Dial("unix", a.socket)
	if err != nil {
		return fail("the engine's socket: %v", err)
	}
	widenBuffers(conn)
	result, reader, err := helloOn(conn, token, helperDeadline)
	token = ""
	if err != nil {
		return fail("%v", err)
	}
	var hello struct {
		MountID    string `json:"mountId"`
		Writable   bool   `json:"writable"`
		DeadlineMs int    `json:"deadlineMs"`
		Inflight   int    `json:"inflight"`
		Watch      string `json:"watch"`
		Cache      struct {
			AttrTtlMs    int `json:"attrTtlMs"`
			EntryTtlMs   int `json:"entryTtlMs"`
			WatchedMaxMs int `json:"watchedMaxMs"`
		} `json:"cache"`
	}
	if json.Unmarshal(result, &hello) != nil || hello.MountID == "" || strings.Trim(hello.MountID, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") != "" {
		return fail("the engine's hello isn't one")
	}
	deadline := time.Duration(hello.DeadlineMs+500) * time.Millisecond
	if deadline < helperDeadline {
		deadline = helperDeadline
	}
	l := startLink(conn, reader, deadline, hello.Inflight)
	var writable atomic.Bool
	writable.Store(hello.Writable)
	// A folder's listing is kept for the NFS client's pages for the entry lifetime the hello names, watched or not.
	// Attributes: the short lifetime where nothing is watched, the long one while the whole mount is (it follows the
	// engine's mount.unwatched and mount.watching from here on).
	fs := newLinkFS(l, time.Duration(hello.Cache.AttrTtlMs)*time.Millisecond, time.Duration(hello.Cache.WatchedMaxMs)*time.Millisecond,
		time.Duration(hello.Cache.EntryTtlMs)*time.Millisecond, writable.Load, hello.Watch == "mount")
	ended := make(chan string, 1)
	applyNote = func(n note) {
		switch n.method {
		case "mount.writable":
			var v struct {
				Writable bool `json:"writable"`
			}
			if json.Unmarshal(n.params, &v) == nil {
				writable.Store(v.Writable)
			}
		case "mount.end":
			select {
			case ended <- "the engine ended the mount":
			default:
			}
		default:
			fs.note(n)
		}
	}

	home, point, err := openChain(a.mount, a.expect)
	if err != nil {
		return fail("%v", err)
	}
	// The server: its own export path, carrying the mount id (the engine reads it back), and 128 random bits.
	nonce := make([]byte, 16)
	if _, err := rand.Read(nonce); err != nil {
		return fail("randomness: %v", err)
	}
	export := "/moss-" + hello.MountID + "-" + hex.EncodeToString(nonce)
	mntfrom := "localhost:" + export
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return fail("the loopback listener: %v", err)
	}
	g := &gate{Listener: ln}
	h := newHandler(fs, export)
	go func() { _ = nfs.Serve(g, h) }()
	port := ln.Addr().(*net.TCPAddr).Port

	h.expecting.Store(true)
	err = fmountNFS(point, port, export, mntfrom)
	h.expecting.Store(false)
	syscall.Close(point)
	if err != nil {
		g.closeAll()
		return fail("the mount was refused (%v): this computer's folder is unavailable here", err)
	}
	// The kernel's client keeps exactly one connection (its MOUNT call's own ends with the call). Any other still open
	// is another program's, accepted while the port was open: fail closed.
	for i := 0; i < 20 && g.live() > 1; i++ {
		time.Sleep(50 * time.Millisecond)
	}
	if !h.mounted.Load() || h.refused.Load() > 0 || g.live() != 1 {
		var fsid [2]int32
		if n, f, _ := findMount(mntfrom); n == 1 {
			fsid = f
		}
		_ = unmountByHome(home, mntfrom, fsid)
		g.closeAll()
		return fail("another program reached the mount's server while it was mounting: nothing is mounted")
	}
	n, fsid, on := findMount(mntfrom)
	if n != 1 || on != a.mount {
		_ = unmountByHome(home, mntfrom, fsid)
		return fail("the mount table doesn't show this mount at %s", a.mount)
	}
	if _, err := ready.Write([]byte{1}); err != nil {
		_ = unmountByHome(home, mntfrom, fsid)
		return fail("the ready descriptor: %v", err)
	}
	ready.Close()
	if testHook != nil {
		testHook(g)
	}
	statsStart()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	broken := make(chan string, 1)
	go watch(g, mntfrom, broken)
	code := 0
	select {
	case <-stop:
	case <-ended:
	case <-l.done:
	case why := <-broken:
		// Never a dead mount reported live: the helper ends (the engine sees it exit) and says why.
		fmt.Fprintf(os.Stderr, "moss-mount: %s: the live folder ended\n", why)
		code = 1
	}
	// CI's cost rows only (MOSS_MOUNT_STATS=1): what the kernel asked for that wasn't there, the link's calls and the
	// file system's own counters (stats.go).
	statsPrint(os.Stderr, fs.statsLine())
	if err := unmountByHome(home, mntfrom, fsid); err != nil && err != syscall.ESRCH {
		fmt.Fprintf(os.Stderr, "moss-mount: the unmount: %v\n", err)
		return 1
	}
	return code
}

// testHook is set only in a build with the `testhooks` tag (CI's rows; never a release build).
var testHook func(g *gate)

// watch tells when the mount is dead while the helper lives, from what only the kernel decides, never from the
// connections (it can't tell the kernel's from a stranger's, and needn't): every 2 s, whether our entry is still in
// the mount table (the system ends a dead soft mount after its dead timeout); every 30 s, whether a statfs of the
// mount answers within 10 s (the kernel asks this helper over its own connection, reconnecting if it must; FSSTAT is
// answered here, never by the engine, and at once even when every slot is busy, so a slow far computer doesn't count;
// a check that waits while requests are in flight is busy, not broken). A stranger's connection changes neither.
func watch(_ *gate, mntfrom string, broken chan<- string) {
	last := time.Now()
	said := ""
	for range time.Tick(2 * time.Second) {
		n, _, on := findMount(mntfrom)
		if n != 1 {
			broken <- "the system ended the mount"
			return
		}
		if time.Since(last) < 30*time.Second {
			continue
		}
		last = time.Now()
		if line := servedLine(); line != said {
			said = line
			fmt.Fprintf(os.Stderr, "moss-mount: served: %s\n", line)
		}
		answered := make(chan error, 1)
		go func() {
			var st syscall.Statfs_t
			answered <- syscall.Statfs(on, &st)
		}()
		select {
		case err := <-answered:
			if err == nil {
				continue
			}
			broken <- fmt.Sprintf("the mount doesn't answer (%v)", err)
		case <-time.After(10 * time.Second):
			// Requests still in flight: the mount is busy (a far computer slow to answer, writes waiting for its slots),
			// never judged dead for that. The mount table above still tells a mount the system ended.
			if n := nfs.Inflight.Load(); n > 0 {
				fmt.Fprintf(os.Stderr, "moss-mount: the statfs check waited 10 s with %d request(s) in flight: busy, not ended\n", n)
				continue
			}
			broken <- "the mount doesn't answer"
		}
		return
	}
}

// servedLine is the NFS procedures served so far, each with its count and mean time ("Write 120 x 35 ms"), for the
// engine's log every 30 s while it changes: where a live folder's time goes, read rather than guessed.
func servedLine() string {
	parts := []string{}
	for p := nfs.NFSProcedureNull; p <= nfs.NFSProcedureCommit; p++ {
		n := nfs.Calls[p].Load()
		if n == 0 {
			continue
		}
		parts = append(parts, fmt.Sprintf("%s %d x %d ms", p, n, nfs.CallNanos[p].Load()/n/int64(time.Millisecond)))
	}
	return strings.Join(parts, ", ")
}

// linkBuffer: the helper's send and receive buffers on its link to the engine. A Mac's local socket starts at 8 KiB
// (net.local.stream.sendspace), and a stream's sender may queue only its own send buffer's worth in the receiver: a
// 1 MiB write (1.4 MB of base64 on the line) then crossed in about 171 pieces, each a wakeup of the engine. Bytes and
// their order are the socket's as before; only how much may wait in it at once changes.
const linkBuffer = 4 << 20

func widenBuffers(c net.Conn) {
	u, ok := c.(*net.UnixConn)
	if !ok {
		return
	}
	snd0, rcv0 := socketBuffers(u)
	_ = u.SetWriteBuffer(linkBuffer)
	_ = u.SetReadBuffer(linkBuffer)
	if traceOn {
		snd1, rcv1 := socketBuffers(u)
		traceLine("socket sndbuf %d rcvbuf %d then sndbuf %d rcvbuf %d", snd0, rcv0, snd1, rcv1)
	}
}

// socketBuffers reads SO_SNDBUF and SO_RCVBUF (sizes only; -1 when unread).
func socketBuffers(u *net.UnixConn) (snd, rcv int) {
	snd, rcv = -1, -1
	rc, err := u.SyscallConn()
	if err != nil {
		return
	}
	_ = rc.Control(func(fd uintptr) {
		if v, err := syscall.GetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_SNDBUF); err == nil {
			snd = v
		}
		if v, err := syscall.GetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_RCVBUF); err == nil {
			rcv = v
		}
	})
	return
}
