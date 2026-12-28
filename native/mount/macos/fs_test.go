package main

// Listings and small files' data (fs.go), through go-nfs's own READDIRPLUS code with this helper's handler, against a
// fake engine on an in-process pipe (no socket, no mount): one walk serves a listing's pages, a change between pages
// gets a new cookie verifier (the client starts over), the engine's notes drop a kept listing, a stat asks for no
// file's data, and a small file's read brings its folder's small files in one call per page.

import (
	"bufio"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	nfs "github.com/willscott/go-nfs"
)

// ---- the fake engine: an in-memory tree answering the mount link's requests

type fnode struct {
	id   int
	dir  bool
	data []byte
	mt   float64
}

type fcall struct {
	method, path, cookie string
	inline               bool
}

type fakeEngine struct {
	mu      sync.Mutex
	nodes   map[string]*fnode
	next    int
	calls   []fcall
	syncErr string
	before  func(method, path string) // run before a request is answered (outside the lock)
	// run after a request's answer is made and before it is sent (outside the lock): an engine that sends a note
	// while an answer made before the change is still on its way.
	after func(method, path string)
}

func newFakeEngine() *fakeEngine {
	return &fakeEngine{nodes: map[string]*fnode{"": {id: 1, dir: true, mt: 1000}}, next: 2}
}

func (e *fakeEngine) add(p string, dir bool, data []byte) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.nodes[p] = &fnode{id: e.next, dir: dir, data: data, mt: 1000}
	e.next++
}

func (e *fakeEngine) attrOf(n *fnode) map[string]any {
	t, mode := "file", 0o644
	if n.dir {
		t, mode = "dir", 0o755
	}
	return map[string]any{"id": strconv.Itoa(n.id), "type": t, "size": len(n.data), "mode": mode, "mtimeMs": n.mt, "ctimeMs": n.mt, "nlink": 1}
}

func (e *fakeEngine) children(dir string) []string {
	var out []string
	for p := range e.nodes {
		if p == "" {
			continue
		}
		if parentOf(p) == dir {
			out = append(out, p[strings.LastIndex(p, "/")+1:])
		}
	}
	sort.Strings(out)
	return out
}

// count: the calls of `method` (for `path` when not "*"), and how many of them asked for data inline.
func (e *fakeEngine) count(method, p string) (n, inline int) {
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, c := range e.calls {
		if c.method == method && (p == "*" || c.path == p) {
			n++
			if c.inline {
				inline++
			}
		}
	}
	return
}

func (e *fakeEngine) total() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return len(e.calls)
}

func (e *fakeEngine) answer(method string, params map[string]any) (any, string) {
	p, _ := params["path"].(string)
	_, inline := params["inlineMax"]
	cookie, _ := params["cookie"].(string)
	if e.before != nil {
		e.before(method, p)
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.calls = append(e.calls, fcall{method, p, cookie, inline})
	switch method {
	case "mount.readdir":
		n, ok := e.nodes[p]
		if !ok || !n.dir {
			return nil, "ENOENT"
		}
		names := e.children(p)
		from, _ := strconv.Atoi(cookie)
		limit := 1024
		if l, ok := params["limit"].(float64); ok {
			limit = int(l)
		}
		max := -1
		if m, ok := params["inlineMax"].(float64); ok {
			max = int(m)
		}
		var entries []map[string]any
		i := from
		for ; i < len(names) && len(entries) < limit; i++ {
			c := e.nodes[joinRel(p, names[i])]
			ent := map[string]any{"name": names[i], "attr": e.attrOf(c)}
			if !c.dir && len(c.data) <= max {
				ent["data"] = base64.StdEncoding.EncodeToString(c.data)
			}
			entries = append(entries, ent)
		}
		res := map[string]any{"entries": entries}
		if i < len(names) {
			res["cookie"] = strconv.Itoa(i)
		}
		return res, ""
	case "mount.getattr":
		if n, ok := e.nodes[p]; ok {
			return map[string]any{"attr": e.attrOf(n)}, ""
		}
		return map[string]any{"attr": nil}, ""
	case "mount.create", "mount.mkdir":
		if _, ok := e.nodes[p]; !ok {
			e.nodes[p] = &fnode{id: e.next, dir: method == "mount.mkdir", mt: 2000}
			e.next++
		}
		return map[string]any{"attr": e.attrOf(e.nodes[p])}, ""
	case "mount.fsync":
		if e.syncErr != "" {
			return nil, e.syncErr
		}
		if _, ok := e.nodes[p]; !ok {
			return nil, "ENOENT"
		}
		return map[string]any{"ok": true}, ""
	case "mount.write":
		n, ok := e.nodes[p]
		if !ok {
			return nil, "ENOENT"
		}
		d, _ := base64.StdEncoding.DecodeString(params["data"].(string))
		off := int(params["offset"].(float64))
		for len(n.data) < off+len(d) {
			n.data = append(n.data, 0)
		}
		copy(n.data[off:], d)
		n.mt += 1000
		return map[string]any{"attr": e.attrOf(n)}, ""
	case "mount.read":
		n, ok := e.nodes[p]
		if !ok {
			return nil, "ENOENT"
		}
		off, length := int(params["offset"].(float64)), int(params["length"].(float64))
		end := off + length
		if end > len(n.data) {
			end = len(n.data)
		}
		if off > end {
			off = end
		}
		return map[string]any{"data": base64.StdEncoding.EncodeToString(n.data[off:end]), "eof": end == len(n.data), "attr": e.attrOf(n)}, ""
	}
	return map[string]any{"ok": true}, ""
}

// serve answers the link's requests on c until it closes (each on its own goroutine, as the engine does).
func (e *fakeEngine) serve(c net.Conn) {
	var wmu sync.Mutex
	r := bufio.NewReaderSize(c, 1<<20)
	for {
		line, err := r.ReadBytes('\n')
		if err != nil {
			return
		}
		var m struct {
			ID     uint64         `json:"id"`
			Method string         `json:"method"`
			Params map[string]any `json:"params"`
		}
		if json.Unmarshal(line, &m) != nil {
			continue
		}
		go func() {
			res, errno := e.answer(m.Method, m.Params)
			if e.after != nil {
				p, _ := m.Params["path"].(string)
				e.after(m.Method, p)
			}
			var out []byte
			if errno != "" {
				out, _ = json.Marshal(map[string]any{"jsonrpc": "2.0", "id": m.ID, "error": map[string]any{"code": -32000, "message": errno, "data": map[string]any{"errno": errno, "message": errno}}})
			} else {
				out, _ = json.Marshal(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": res})
			}
			wmu.Lock()
			c.Write(append(out, '\n'))
			wmu.Unlock()
		}()
	}
}

// ---- an NFS client of go-nfs's server, on an in-process pipe: READDIRPLUS only

type pipeListener struct {
	conns chan net.Conn
	done  chan struct{}
	once  sync.Once
}

func (l *pipeListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.conns:
		return c, nil
	case <-l.done:
		return nil, net.ErrClosed
	}
}
func (l *pipeListener) Close() error   { l.once.Do(func() { close(l.done) }); return nil }
func (l *pipeListener) Addr() net.Addr { return &net.UnixAddr{Name: "pipe", Net: "unix"} }

type rig struct {
	t      *testing.T
	e      *fakeEngine
	fs     *linkFS
	h      *handler
	client net.Conn
	xid    uint32
}

func newRig(t *testing.T, entryTTL time.Duration) *rig {
	// Attributes kept 5 s (the window of a folder's listing asked for with data, too), so a slow runner's rows don't
	// cross a lifetime; listings for the row's entry lifetime; nothing watched.
	return newRigWith(t, 5*time.Second, 300*time.Second, entryTTL, false)
}

// newRigWith: attributes `short` where unwatched, `long` while the whole mount is watched; listings `entryTTL`.
func newRigWith(t *testing.T, short, long, entryTTL time.Duration, watched bool) *rig {
	t.Helper()
	e := newFakeEngine()
	a, b := net.Pipe()
	go e.serve(b)
	l := startLink(a, bufio.NewReader(a), 2*time.Second, 32)
	f := newLinkFS(l, short, long, entryTTL, func() bool { return true }, watched)
	h := newHandler(f, "/test")
	ln := &pipeListener{conns: make(chan net.Conn, 1), done: make(chan struct{})}
	go func() { _ = nfs.Serve(ln, h) }()
	cs, ss := net.Pipe()
	ln.conns <- ss
	t.Cleanup(func() { cs.Close(); ln.Close(); a.Close(); b.Close() })
	return &rig{t: t, e: e, fs: f, h: h, client: cs}
}

type dirEntry struct {
	name   string
	cookie uint64
}

const nfsBadCookie = 10003

// readdirplus: one READDIRPLUS call for folder p (DirCount 8,192, MaxCount 4,096: go-nfs puts at most seven entries
// in such a page). The NFS status, the verifier, the entries, eof.
func (r *rig) readdirplus(p string, cookie, verf uint64) (uint32, uint64, []dirEntry, bool) {
	r.t.Helper()
	var parts []string
	if p != "" {
		parts = strings.Split(p, "/")
	}
	fh := r.h.ToHandle(r.fs, parts)
	r.xid++
	var b []byte
	u32 := func(v uint32) { b = binary.BigEndian.AppendUint32(b, v) }
	u64 := func(v uint64) { b = binary.BigEndian.AppendUint64(b, v) }
	u32(r.xid)
	u32(0)      // call
	u32(2)      // rpc version
	u32(100003) // NFS
	u32(3)
	u32(uint32(nfs.NFSProcedureReadDirPlus))
	u32(0) // AUTH_NULL credential
	u32(0)
	u32(0) // AUTH_NULL verifier
	u32(0)
	u32(uint32(len(fh)))
	b = append(b, fh...)
	for len(b)%4 != 0 {
		b = append(b, 0)
	}
	u64(cookie)
	u64(verf)
	u32(8192)
	u32(4096)
	rec := binary.BigEndian.AppendUint32(nil, uint32(len(b))|1<<31)
	r.client.SetDeadline(time.Now().Add(5 * time.Second))
	if _, err := r.client.Write(append(rec, b...)); err != nil {
		r.t.Fatalf("write: %v", err)
	}
	var hdr [4]byte
	if _, err := io.ReadFull(r.client, hdr[:]); err != nil {
		r.t.Fatalf("read: %v", err)
	}
	body := make([]byte, binary.BigEndian.Uint32(hdr[:])&^(1<<31))
	if _, err := io.ReadFull(r.client, body); err != nil {
		r.t.Fatalf("read: %v", err)
	}
	at := 0
	g32 := func() uint32 { v := binary.BigEndian.Uint32(body[at:]); at += 4; return v }
	g64 := func() uint64 { v := binary.BigEndian.Uint64(body[at:]); at += 8; return v }
	opaque := func() []byte {
		n := int(g32())
		v := body[at : at+n]
		at += (n + 3) &^ 3
		return v
	}
	if x := g32(); x != r.xid {
		r.t.Fatalf("xid %d, want %d", x, r.xid)
	}
	if g32() != 1 || g32() != 0 {
		r.t.Fatal("not an accepted reply")
	}
	g32()
	opaque() // the reply's verifier
	if g32() != 0 {
		r.t.Fatal("the call was not executed")
	}
	status := g32()
	if status != 0 {
		return status, 0, nil, false
	}
	if g32() == 1 {
		at += 84 // the folder's attributes
	}
	v := g64()
	var out []dirEntry
	for more := g32() == 1; more; more = g32() == 1 {
		g64() // file id
		name := string(opaque())
		c := g64()
		if g32() == 1 {
			at += 84
		}
		if g32() == 1 {
			opaque()
		}
		out = append(out, dirEntry{name, c})
	}
	return 0, v, out, g32() == 1
}

// list reads a whole listing page by page as a client does, from cookie 0; the names, pages and the verifier.
func (r *rig) list(p string) ([]string, int, uint64) {
	r.t.Helper()
	var names []string
	cookie, verf, pages := uint64(0), uint64(0), 0
	for {
		st, v, ents, eof := r.readdirplus(p, cookie, verf)
		if st != 0 {
			r.t.Fatalf("READDIRPLUS %s at cookie %d: status %d", p, cookie, st)
		}
		pages++
		verf = v
		for _, e := range ents {
			if e.name != "." && e.name != ".." {
				names = append(names, e.name)
			}
			cookie = e.cookie
		}
		if eof || len(ents) == 0 {
			return names, pages, verf
		}
	}
}

func (r *rig) folder(p string, files int, size int) {
	r.e.add(p, true, nil)
	for i := 0; i < files; i++ {
		r.e.add(fmt.Sprintf("%s/f%04d", p, i), false, []byte(strings.Repeat("x", size)))
	}
}

// ---- the rows

func TestOneWalkServesEveryPageOfAListing(t *testing.T) {
	r := newRig(t, time.Second)
	r.folder("d", 60, 10)
	names, pages, _ := r.list("d")
	walks, inline := r.e.count("mount.readdir", "d")
	t.Logf("60 names in %d READDIRPLUS pages: %d mount.readdir of the folder", pages, walks)
	if len(names) != 60 || names[0] != "f0000" || names[59] != "f0059" {
		t.Fatalf("listing: %d names %v", len(names), names)
	}
	if pages < 5 {
		t.Fatalf("only %d pages: the row needs a listing of several", pages)
	}
	if walks != 1 {
		t.Fatalf("%d walks of the folder for one listing of %d pages, want 1", walks, pages)
	}
	if inline != walks {
		t.Fatalf("a walk's call without small files' data (%d of %d with it)", inline, walks)
	}
}

func TestAWholeFolderListedForAStatServesTheNextListing(t *testing.T) {
	r := newRig(t, time.Second)
	r.folder("d", 60, 10)
	// As the kernel does: the folder looked up before its names (a listing is kept with its folder's attributes).
	if _, err := r.fs.Lstat("d"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.fs.Lstat("d/f0000"); err != nil {
		t.Fatal(err)
	}
	r.list("d")
	r.list("d")
	if walks, inline := r.e.count("mount.readdir", "d"); walks != 1 || inline != 1 {
		t.Fatalf("a stat, then two listings within the entry lifetime: %d calls (%d with data), want 1 (1)", walks, inline)
	}
}

func TestAChangeBetweenPagesMakesTheClientStartOver(t *testing.T) {
	r := newRig(t, time.Second)
	r.folder("d", 30, 10)
	st, v1, ents, eof := r.readdirplus("d", 0, 0)
	if st != 0 || eof || len(ents) == 0 {
		t.Fatalf("first page: status %d eof %v", st, eof)
	}
	last := ents[len(ents)-1].cookie
	// The same listing goes on under its verifier, from the kept walk.
	if st, v, _, _ := r.readdirplus("d", last, v1); st != 0 || v != v1 {
		t.Fatalf("second page of the same listing: status %d verifier %x, want %x", st, v, v1)
	}
	f, err := r.fs.OpenFile("d/new", os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	f.Close()
	// A name came: the next page under the old verifier is refused, so the client starts the listing over.
	if st, _, _, _ := r.readdirplus("d", last, v1); st != nfsBadCookie {
		t.Fatalf("a page after a change through the mount: status %d, want NFS3ERR_BAD_COOKIE", st)
	}
	names, _, v2 := r.list("d")
	if v2 == v1 {
		t.Fatal("the changed listing kept the old verifier")
	}
	if len(names) != 31 || !contains(names, "new") {
		t.Fatalf("the new listing: %d names", len(names))
	}
}

func TestEveryChangeThroughTheMountDropsTheFolderListing(t *testing.T) {
	r := newRig(t, time.Second)
	r.folder("d", 20, 10)
	r.e.add("d/sub", true, nil)
	r.e.add("e", true, nil)
	changes := map[string]func() error{
		"create": func() error {
			f, err := r.fs.Create("d/c")
			if f != nil {
				f.Close()
			}
			return err
		},
		"mkdir":   func() error { return r.fs.MkdirAll("d/m", 0o755) },
		"remove":  func() error { return r.fs.Remove("d/f0001") },
		"rmdir":   func() error { return r.fs.Remove("d/sub") },
		"symlink": func() error { return r.fs.Symlink("f0000", "d/l") },
		"chtimes": func() error { return r.fs.Chtimes("d/f0002", time.Now(), time.Now()) },
		"chmod":   func() error { return r.fs.Chmod("d/f0003", 0o755) },
		"write": func() error {
			f, err := r.fs.OpenFile("d/f0004", os.O_RDWR, 0)
			if err != nil {
				return err
			}
			_, err = f.(*file).WriteAt([]byte("more"), 10)
			return err
		},
		"truncate":    func() error { return r.fs.truncate("d/f0005", 2) },
		"rename from": func() error { return r.fs.Rename("d/f0006", "e/x") },
		"rename to":   func() error { return r.fs.Rename("e/y", "d/f0007") },
	}
	for name, change := range changes {
		_, _, v := r.list("d")
		if r.fs.keptListing("d", v) == nil {
			t.Fatalf("%s: the listing wasn't kept", name)
		}
		if err := change(); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if r.fs.keptListing("d", v) != nil {
			t.Fatalf("%s through the mount left the folder's listing kept", name)
		}
	}
}

func TestTheEngineNotesDropAKeptListing(t *testing.T) {
	type row struct {
		dir string
		n   note
	}
	rows := map[string]row{
		"invalidate the folder":   {"d", note{"mount.invalidate", json.RawMessage(`{"paths":["d"]}`)}},
		"invalidate a name in it": {"d", note{"mount.invalidate", json.RawMessage(`{"paths":["d/f0003"]}`)}},
		"invalidate all":          {"d", note{"mount.invalidate", json.RawMessage(`{"paths":[],"all":true}`)}},
		"unwatched at it":         {"d", note{"mount.unwatched", json.RawMessage(`{"path":"d"}`)}},
		"unwatched the whole":     {"d", note{"mount.unwatched", json.RawMessage(`{"path":""}`)}},
		"unwatched above it":      {"d/sub", note{"mount.unwatched", json.RawMessage(`{"path":"d"}`)}},
	}
	for name, row := range rows {
		r := newRig(t, time.Second)
		r.folder("d", 20, 10)
		r.e.add("d/sub", true, nil)
		r.e.add("d/sub/g", false, []byte("g"))
		dir, n := row.dir, row.n
		_, v, ents, _ := r.readdirplus(dir, 0, 0)
		if r.fs.keptListing(dir, v) == nil {
			t.Fatalf("%s: not kept", name)
		}
		r.fs.note(n)
		if r.fs.keptListing(dir, v) != nil {
			t.Fatalf("%s: the kept listing of %s survived the note", name, dir)
		}
		// The next page walks again; the names are the same, so the listing goes on under the same verifier.
		if len(ents) > 0 {
			if st, v2, _, _ := r.readdirplus(dir, ents[len(ents)-1].cookie, v); st != 0 || v2 != v {
				t.Fatalf("%s: the page after: status %d", name, st)
			}
		}
		if walks, _ := r.e.count("mount.readdir", dir); walks != 2 {
			t.Fatalf("%s: %d walks, want 2 (one before the note, one after)", name, walks)
		}
	}
}

func TestAListingIsKeptNoLongerThanTheEntryLifetime(t *testing.T) {
	r := newRig(t, 80*time.Millisecond)
	r.folder("d", 20, 10)
	_, v, _, _ := r.readdirplus("d", 0, 0)
	if r.fs.keptListing("d", v) == nil {
		t.Fatal("not kept")
	}
	time.Sleep(100 * time.Millisecond)
	if r.fs.keptListing("d", v) != nil {
		t.Fatal("kept past the entry lifetime")
	}
	r0 := newRig(t, 0)
	r0.folder("d", 20, 10)
	if _, v, _, _ := r0.readdirplus("d", 0, 0); r0.fs.keptListing("d", v) != nil {
		t.Fatal("kept with an entry lifetime of 0")
	}
}

func TestAWalkDuringAChangeIsNotKept(t *testing.T) {
	r := newRig(t, time.Second)
	r.folder("d", 20, 10)
	once := sync.Once{}
	r.e.before = func(method, p string) {
		if method == "mount.readdir" && p == "d" {
			once.Do(func() { r.fs.note(note{"mount.invalidate", json.RawMessage(`{"paths":["d"]}`)}) })
		}
	}
	_, v, _, _ := r.readdirplus("d", 0, 0)
	if r.fs.keptListing("d", v) != nil {
		t.Fatal("a walk the engine invalidated while it ran was kept")
	}
}

// git status: every name stat'ed, then the files the index can't vouch for read. The stats' one listing call brings
// the small files' data too, so the reads cost nothing more.
// The engine's note for a change can arrive while an answer made before the change is on its way: that answer is
// served, never kept, so the next stat and read see the change.
func TestAnAnswerMadeBeforeANoteIsNotKept(t *testing.T) {
	r := newRig(t, 5*time.Second)
	r.folder("d", 3, 10)
	once := sync.Once{}
	r.e.after = func(method, p string) {
		if method != "mount.readdir" || p != "d" {
			return
		}
		once.Do(func() {
			r.e.mu.Lock()
			r.e.nodes["d/f0001"].data = []byte("yyyyyyyyyyyyyyyyyyyy")
			r.e.nodes["d/f0001"].mt += 1000
			r.e.mu.Unlock()
			r.fs.note(note{"mount.invalidate", json.RawMessage(`{"paths":["d/f0001"]}`)})
		})
	}
	if _, err := r.fs.ReadDir("d"); err != nil {
		t.Fatal(err)
	}
	a, err := r.fs.Lstat("d/f0001")
	if err != nil || a.Size() != 20 {
		t.Fatalf("after the note, the file's size: %v (%v), want 20 (the listing's 10 was made before the change)", a.Size(), err)
	}
	h, err := r.fs.Open("d/f0001")
	if err != nil {
		t.Fatal(err)
	}
	b := make([]byte, 64)
	n, _ := h.(*file).ReadAt(b, 0)
	if string(b[:n]) != "yyyyyyyyyyyyyyyyyyyy" {
		t.Fatalf("read %q after the note", b[:n])
	}
}

func TestAStatAndTheReadsAfterItShareOneCall(t *testing.T) {
	r := newRig(t, time.Second)
	r.folder("d", 50, 10)
	var paths []string
	for i := 0; i < 50; i++ {
		p := fmt.Sprintf("d/f%04d", i)
		paths = append(paths, p)
		if _, err := r.fs.Lstat(p); err != nil {
			t.Fatal(err)
		}
	}
	readAll(t, r.fs, paths)
	n, inline := r.e.count("mount.readdir", "d")
	ga, _ := r.e.count("mount.getattr", "*")
	reads, _ := r.e.count("mount.read", "*")
	t.Logf("50 stats, then 50 reads: %d listing call(s) (%d with data), %d getattr, %d mount.read", n, inline, ga, reads)
	if n != 1 || inline != 1 || ga != 0 || reads != 0 {
		t.Fatalf("50 stats then 50 reads: %d listing calls (%d with data), %d getattr, %d reads; want 1 (1), 0, 0", n, inline, ga, reads)
	}
}

func TestStatsOfALargeFolderCostOneCallPerPage(t *testing.T) {
	r := newRig(t, time.Second)
	r.folder("big", 2500, 10)
	for i := 0; i < 2500; i++ {
		if _, err := r.fs.Lstat(fmt.Sprintf("big/f%04d", i)); err != nil {
			t.Fatal(err)
		}
	}
	n, inline := r.e.count("mount.readdir", "big")
	ga, _ := r.e.count("mount.getattr", "*")
	t.Logf("2,500 stats in one folder: %d listing calls (%d with data), %d getattr", n, inline, ga)
	if n != 3 || inline != 3 || ga != 0 {
		t.Fatalf("2,500 stats: %d listing calls (%d with data), %d getattr; want 3 (3), 0", n, inline, ga)
	}
	// A name that isn't there: the pages already asked for this window aren't asked again.
	if _, err := r.fs.Lstat("big/._f0001"); err == nil {
		t.Fatal("a missing name was found")
	}
	if n2, _ := r.e.count("mount.readdir", "big"); n2 != n {
		t.Fatalf("a miss after the whole folder was listed asked %d more pages", n2-n)
	}
}

func TestALateNameAskedFirstCostsOnePageAndItsOwnCall(t *testing.T) {
	r := newRig(t, time.Second)
	r.folder("big", 2500, 10)
	if _, err := r.fs.Lstat("big/f2400"); err != nil {
		t.Fatal(err)
	}
	n, _ := r.e.count("mount.readdir", "big")
	ga, _ := r.e.count("mount.getattr", "big/f2400")
	if n != 1 || ga != 1 {
		t.Fatalf("a late name's stat: %d listing pages and %d getattr, want 1 and 1", n, ga)
	}
	// The next late name: its stat asks the next page (not it: its own getattr), its read the page after (it).
	readAll(t, r.fs, []string{"big/f2401"})
	if n, _ := r.e.count("mount.readdir", "big"); n != 3 {
		t.Fatalf("a late small file's stat and read: %d listing pages in all, want 3 (one each ask)", n)
	}
	if reads, _ := r.e.count("mount.read", "big/f2401"); reads != 0 {
		t.Fatalf("a late small file's read: %d reads of its own, want 0 (its page brought it)", reads)
	}
}

// readAll opens and reads every file named, as grep does.
func readAll(t *testing.T, f *linkFS, paths []string) {
	t.Helper()
	for _, p := range paths {
		if _, err := f.Lstat(p); err != nil {
			t.Fatal(err)
		}
		h, err := f.Open(p)
		if err != nil {
			t.Fatal(err)
		}
		b := make([]byte, 4096)
		n, err := h.(*file).ReadAt(b, 0)
		if err != nil && err != io.EOF {
			t.Fatalf("%s: %v", p, err)
		}
		if n != 10 {
			t.Fatalf("%s: read %d bytes", p, n)
		}
	}
}

func TestReadingSmallFilesCostsOneCallPerFolder(t *testing.T) {
	r := newRig(t, time.Second)
	var paths []string
	for d := 0; d < 5; d++ {
		dir := fmt.Sprintf("s/d%d", d)
		if d == 0 {
			r.e.add("s", true, nil)
		}
		r.folder(dir, 100, 10)
		for i := 0; i < 100; i++ {
			paths = append(paths, fmt.Sprintf("%s/f%04d", dir, i))
		}
	}
	// grep -r: the listings (their data with them), then every file read.
	for d := 0; d < 5; d++ {
		if _, err := r.fs.ReadDir(fmt.Sprintf("s/d%d", d)); err != nil {
			t.Fatal(err)
		}
	}
	readAll(t, r.fs, paths)
	reads, _ := r.e.count("mount.read", "*")
	for d := 0; d < 5; d++ {
		n, inline := r.e.count("mount.readdir", fmt.Sprintf("s/d%d", d))
		if n != 1 || inline != 1 {
			t.Fatalf("folder %d: %d listing calls (%d with data), want 1 (1)", d, n, inline)
		}
	}
	t.Logf("500 small files in 5 folders: %d mount.read, 1 listing call a folder (with data)", reads)
	if reads != 0 {
		t.Fatalf("%d small files read one by one", reads)
	}
}

func TestReadingSmallFilesOfALargeFolderCostsOneCallPerPage(t *testing.T) {
	r := newRig(t, time.Second)
	r.folder("big", 2500, 10)
	if _, err := r.fs.ReadDir("big"); err != nil {
		t.Fatal(err)
	}
	if n, inline := r.e.count("mount.readdir", "big"); n != 3 || inline != 3 {
		t.Fatalf("the listing: %d pages (%d with data), want 3 (3)", n, inline)
	}
	var paths []string
	for i := 0; i < 2500; i++ {
		paths = append(paths, fmt.Sprintf("big/f%04d", i))
	}
	readAll(t, r.fs, paths)
	reads, _ := r.e.count("mount.read", "*")
	n, inline := r.e.count("mount.readdir", "big")
	t.Logf("2,500 small files in one folder: %d listing calls (%d with data), %d mount.read", n, inline, reads)
	if n != 3 || reads != 0 {
		t.Fatalf("2,500 small files: %d pages (want 3, the listing's), %d read one by one (want 0)", n, reads)
	}
}

// grep -r: each folder listed, then its files read: one listing call a folder, its small files' data with it.
func TestGrepCostsOneListingCallPerFolder(t *testing.T) {
	r := newRig(t, time.Second)
	r.e.add("s", true, nil)
	for d := 0; d < 5; d++ {
		r.folder(fmt.Sprintf("s/d%d", d), 100, 10)
	}
	for d := 0; d < 5; d++ {
		dir := fmt.Sprintf("s/d%d", d)
		r.list(dir)
		var paths []string
		for i := 0; i < 100; i++ {
			paths = append(paths, fmt.Sprintf("%s/f%04d", dir, i))
		}
		readAll(t, r.fs, paths)
	}
	total, inline := r.e.count("mount.readdir", "*")
	reads, _ := r.e.count("mount.read", "*")
	t.Logf("grep over 5 folders of 100 small files: %d listing calls (%d with data), %d mount.read", total, inline, reads)
	for d := 0; d < 5; d++ {
		if n, in := r.e.count("mount.readdir", fmt.Sprintf("s/d%d", d)); n != 1 || in != 1 {
			t.Fatalf("folder %d: %d listing calls (%d with data), want 1 (1)", d, n, in)
		}
	}
	if reads != 0 {
		t.Fatalf("%d small files read one by one", reads)
	}
}

// A kept listing is never served beside newer folder attributes: the NFS client files a listing under the folder's
// attributes sent with it, so a name made on the other computer after the walk, once the folder's attributes are
// asked for again (their own lifetime is shorter than the listing's), must be in the listing and must not be
// answered "not there".
func TestAKeptListingIsNeverOlderThanItsFolderAttributes(t *testing.T) {
	// Attributes 2 s, listings 8 s: a runner that stalls up to about 5 s between the steps still sees the listing kept
	// and the folder's attributes asked for again.
	r := newRigWith(t, 2*time.Second, 300*time.Second, 8*time.Second, false)
	r.folder("d", 5, 10)
	r.list("d") // the listing, kept 8 s, with the folder's attributes as of its walk
	// The other computer makes two names in d (its time changes); nothing is said.
	r.e.add("d/out.o", false, []byte("o"))
	r.e.add("d/late", false, []byte("l"))
	r.e.mu.Lock()
	r.e.nodes["d"].mt += 1000
	r.e.mu.Unlock()
	time.Sleep(2200 * time.Millisecond) // the folder's attributes are asked for again; the listing is still kept
	if _, err := r.fs.Lstat("d/late"); err != nil {
		t.Fatalf("a name made after the listing, the folder's attributes newer than it: %v (answered from the old listing)", err)
	}
	names, _, _ := r.list("d")
	if !contains(names, "out.o") {
		t.Fatalf("the folder's new attributes came with its old listing: %d names, no out.o", len(names))
	}
}

func TestAMissIsAnsweredFromAFreshWholeListing(t *testing.T) {
	// A lifetime no stalled runner outlasts between the listing and the lookups; the row waits it out once.
	r := newRig(t, 3*time.Second)
	r.folder("d", 20, 10)
	r.list("d")
	for i := 0; i < 20; i++ {
		if _, err := r.fs.Lstat(fmt.Sprintf("d/._f%04d", i)); err == nil {
			t.Fatal("a missing name was found")
		}
	}
	all, _ := r.e.count("mount.getattr", "*")
	root, _ := r.e.count("mount.getattr", "") // READDIRPLUS's `..`
	if all-root != 0 {
		t.Fatalf("20 misses in a folder listed whole just now: %d getattr, want 0", all-root)
	}
	if r.fs.misses.Load() != 20 || r.fs.missesAD.Load() != 20 {
		t.Fatalf("misses counted %d (AppleDouble %d), want 20 (20)", r.fs.misses.Load(), r.fs.missesAD.Load())
	}
	// A name made on the other computer after the listing: found once the listing is older than the entry lifetime.
	r.e.add("d/late", false, []byte("x"))
	if _, err := r.fs.Lstat("d/late"); err == nil {
		t.Fatal("a name made after the listing was found within its lifetime: the listing wasn't used")
	}
	time.Sleep(3100 * time.Millisecond)
	if _, err := r.fs.Lstat("d/late"); err != nil {
		t.Fatalf("a name made on the other computer, the listing older than its lifetime: %v", err)
	}
}

// The other computer's disk may be case-insensitive: a name that equals a listed one but for case (or isn't ASCII)
// is asked for, never answered "not there" from the listing.
func TestANameDifferingOnlyByCaseIsAskedFor(t *testing.T) {
	r := newRig(t, 5*time.Second)
	r.e.add("d", true, nil)
	r.e.add("d/readme", false, []byte("x"))
	r.list("d")
	r.fs.Lstat("d/README")
	r.fs.Lstat("d/re\u0301sume\u0301")
	if n, _ := r.e.count("mount.getattr", "d/README"); n != 1 {
		t.Fatalf("README beside a listed readme: %d getattr, want 1", n)
	}
	if n, _ := r.e.count("mount.getattr", "d/re\u0301sume\u0301"); n != 1 {
		t.Fatalf("a name outside ASCII: %d getattr, want 1", n)
	}
	if _, err := r.fs.Lstat("d/other"); err == nil {
		t.Fatal("a missing name was found")
	}
	if n, _ := r.e.count("mount.getattr", "d/other"); n != 0 {
		t.Fatalf("a plain miss: %d getattr, want 0", n)
	}
}

func TestAnInvalidateDropsTheListingAMissIsAnsweredFrom(t *testing.T) {
	r := newRig(t, time.Second)
	r.folder("d", 20, 10)
	r.list("d")
	r.e.add("d/new", false, []byte("x"))
	r.fs.note(note{"mount.invalidate", json.RawMessage(`{"paths":["d/new"]}`)})
	if _, err := r.fs.Lstat("d/new"); err != nil {
		t.Fatalf("a name the engine said changed, its folder's listing kept: %v", err)
	}
	// A change through the mount drops it too.
	r.list("d")
	f, err := r.fs.Create("d/made")
	if err != nil {
		t.Fatal(err)
	}
	f.Close()
	if _, err := r.fs.Lstat("d/made"); err != nil {
		t.Fatalf("a name made through the mount: %v", err)
	}
}

func TestAWholeFolderStattedPageByPageAnswersMisses(t *testing.T) {
	r := newRig(t, time.Second)
	r.folder("big", 2500, 10)
	// As the kernel does: the folder looked up before its names (a listing is kept with its folder's attributes).
	if _, err := r.fs.Lstat("big"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2500; i++ {
		if _, err := r.fs.Lstat(fmt.Sprintf("big/f%04d", i)); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 2500; i += 100 {
		if _, err := r.fs.Lstat(fmt.Sprintf("big/._f%04d", i)); err == nil {
			t.Fatal("a missing name was found")
		}
	}
	n, _ := r.e.count("mount.readdir", "big")
	ga, _ := r.e.count("mount.getattr", "*")
	if n != 3 || ga != 0 {
		t.Fatalf("2,500 stats then 25 misses: %d listing pages, %d getattr; want 3, 0", n, ga)
	}
}

// The engine's watch ends (the holder restarted, its watcher overflowed): from then on the short lifetimes, so a change
// on the other computer that no note will report is seen once they run out, never after the long ones; a watch armed
// again brings the long ones back.
func TestUnwatchedFallsBackToTheShortLifetimes(t *testing.T) {
	r := newRigWith(t, 150*time.Millisecond, time.Hour, time.Second, true)
	r.folder("d", 3, 10)
	if a, err := r.fs.Lstat("d/f0001"); err != nil || a.Size() != 10 {
		t.Fatalf("watched: %v %v", a, err)
	}
	r.fs.note(note{"mount.unwatched", json.RawMessage(`{"path":""}`)})
	if a, err := r.fs.Lstat("d/f0001"); err != nil || a.Size() != 10 {
		t.Fatalf("after unwatched: %v %v", a, err)
	}
	// Changed on the other computer with no note (nothing watches it any more).
	r.e.mu.Lock()
	r.e.nodes["d/f0001"].data = []byte("yyyyyyyyyyyyyyyyyyyy")
	r.e.nodes["d/f0001"].mt += 1000
	r.e.mu.Unlock()
	time.Sleep(400 * time.Millisecond)
	if a, err := r.fs.Lstat("d/f0001"); err != nil || a.Size() != 20 {
		t.Fatalf("a change after mount.unwatched, past the short lifetime: size %v (%v), want 20", a.Size(), err)
	}
	// Watched again: the long lifetimes, so what is kept now is answered without a call past the short one.
	r.fs.note(note{"mount.watching", json.RawMessage(`{}`)})
	if _, err := r.fs.Lstat("d/f0002"); err != nil {
		t.Fatal(err)
	}
	before := r.e.total()
	time.Sleep(400 * time.Millisecond)
	if _, err := r.fs.Lstat("d/f0002"); err != nil {
		t.Fatal(err)
	}
	if after := r.e.total(); after != before {
		t.Fatalf("after mount.watching, a stat within the long lifetime asked the engine (%d calls)", after-before)
	}
}

// mount.watching brings the long lifetimes back for what is asked for from then on, never for what was kept while
// nothing watched (a change no note reported may already have made it stale).
func TestWhatWasKeptUnwatchedIsNotServedUnderTheLongLifetime(t *testing.T) {
	r := newRigWith(t, 150*time.Millisecond, time.Hour, time.Second, false)
	r.folder("d", 3, 10)
	if a, err := r.fs.Lstat("d/f0001"); err != nil || a.Size() != 10 {
		t.Fatalf("unwatched: %v %v", a, err)
	}
	// Changed on the other computer with no note, then the engine arms a whole-mount watch.
	r.e.mu.Lock()
	r.e.nodes["d/f0001"].data = []byte("yyyyyyyyyyyyyyyyyyyy")
	r.e.nodes["d/f0001"].mt += 1000
	r.e.mu.Unlock()
	r.fs.note(note{"mount.watching", json.RawMessage(`{}`)})
	time.Sleep(300 * time.Millisecond)
	if a, err := r.fs.Lstat("d/f0001"); err != nil || a.Size() != 20 {
		t.Fatalf("after mount.watching, what was kept unwatched: size %v (%v), want 20", a.Size(), err)
	}
}

func TestDataIsStillCheckedByItsStamp(t *testing.T) {
	r := newRig(t, time.Second)
	r.folder("d", 3, 10)
	readAll(t, r.fs, []string{"d/f0000"})
	// The file changes on the other computer and the engine says so: its next read is the new data.
	r.e.mu.Lock()
	r.e.nodes["d/f0001"].data = []byte("yyyyyyyyyy")
	r.e.nodes["d/f0001"].mt += 1000
	r.e.mu.Unlock()
	r.fs.note(note{"mount.invalidate", json.RawMessage(`{"paths":["d/f0001"]}`)})
	h, err := r.fs.Open("d/f0001")
	if err != nil {
		t.Fatal(err)
	}
	b := make([]byte, 64)
	n, _ := h.(*file).ReadAt(b, 0)
	if string(b[:n]) != "yyyyyyyyyy" {
		t.Fatalf("read %q after the change", b[:n])
	}
}

func contains(s []string, x string) bool {
	for _, v := range s {
		if v == x {
			return true
		}
	}
	return false
}
