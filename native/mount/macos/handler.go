package main

// The NFS side's policy-free surface: exactly ONE MOUNT (the export path the helper chose, and only while it is
// mounting), file handles that name a path only for this run (a random run key in every handle, so a handle from one
// helper means nothing on another's port), and a listener that takes no connection once the kernel's client is
// connected (see gate).

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/binary"
	"errors"
	"io/fs"
	"log"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	billy "github.com/go-git/go-billy/v5"
	nfs "github.com/willscott/go-nfs"
)

type handler struct {
	fs        *linkFS
	export    []byte
	expecting atomic.Bool
	mounted   atomic.Bool
	refused   atomic.Int64
	key       [8]byte
	mu        sync.Mutex
	ids       map[string]uint64
	paths     map[uint64][]string
	next      uint64
}

func newHandler(fs *linkFS, export string) *handler {
	h := &handler{fs: fs, export: []byte(export), ids: map[string]uint64{}, paths: map[uint64][]string{}, next: 1}
	if _, err := rand.Read(h.key[:]); err != nil {
		panic(err)
	}
	return h
}

// Mount: the right export path, once, and only while the helper itself is mounting. Anything else is refused and
// counted; a refused MOUNT while mounting means someone else reached the port first, and the helper fails closed.
func (h *handler) Mount(ctx context.Context, conn net.Conn, req nfs.MountRequest) (nfs.MountStatus, billy.Filesystem, []nfs.AuthFlavor) {
	if subtle.ConstantTimeCompare(req.Dirpath, h.export) != 1 || !h.expecting.Load() || !h.mounted.CompareAndSwap(false, true) {
		n := h.refused.Add(1)
		log.Printf("a MOUNT was refused (%d so far)", n)
		return nfs.MountStatusErrAcces, nil, nil
	}
	return nfs.MountStatusOk, h.fs, []nfs.AuthFlavor{nfs.AuthFlavorNull}
}

func (h *handler) Change(billy.Filesystem) billy.Change { return h.fs }

// FSStat: answered here, never asked (the contract): a large, mostly free disk.
func (h *handler) FSStat(ctx context.Context, f billy.Filesystem, s *nfs.FSStat) error {
	s.TotalSize, s.FreeSize, s.AvailableSize = 1<<44, 1<<43, 1<<43
	s.TotalFiles, s.FreeFiles, s.AvailableFiles = 1<<32, 1<<31, 1<<31
	return nil
}

// ToHandle: the run key and a number for the path, 16 bytes.
func (h *handler) ToHandle(f billy.Filesystem, p []string) []byte {
	k := strings.Join(p, "/")
	h.mu.Lock()
	id, ok := h.ids[k]
	if !ok {
		id = h.next
		h.next++
		h.ids[k] = id
		h.paths[id] = append([]string(nil), p...)
	}
	h.mu.Unlock()
	b := make([]byte, 16)
	copy(b, h.key[:])
	binary.BigEndian.PutUint64(b[8:], id)
	return b
}

var errStale = errors.New("not a handle of this mount")

func (h *handler) FromHandle(fh []byte) (billy.Filesystem, []string, error) {
	if len(fh) != 16 || subtle.ConstantTimeCompare(fh[:8], h.key[:]) != 1 {
		return nil, nil, errStale
	}
	id := binary.BigEndian.Uint64(fh[8:])
	h.mu.Lock()
	p, ok := h.paths[id]
	h.mu.Unlock()
	if !ok {
		return nil, nil, errStale
	}
	return h.fs, append([]string(nil), p...), nil
}

func (h *handler) InvalidateHandle(f billy.Filesystem, fh []byte) error {
	if len(fh) != 16 {
		return syscall.EINVAL
	}
	id := binary.BigEndian.Uint64(fh[8:])
	h.mu.Lock()
	if p, ok := h.paths[id]; ok {
		delete(h.ids, strings.Join(p, "/"))
		delete(h.paths, id)
	}
	h.mu.Unlock()
	return nil
}

func (h *handler) HandleLimit() int { return 1 << 22 }

// go-nfs's CachingHandler: it asks for a folder's listing again for EVERY READDIR(PLUS) page, and asks here first for
// the listing a page's cookie verifier names. One walk serves all the pages of one listing while the file system keeps
// it (the entry lifetime, dropped on the engine's notes and on this mount's own changes there: fs.go's keepDir).
var _ nfs.CachingHandler = (*handler)(nil)

func (h *handler) VerifierFor(p string, contents []fs.FileInfo) uint64 {
	r, err := rel(p)
	if err != nil {
		r = p
	}
	return verifierOf(r, contents)
}

func (h *handler) DataForVerifier(p string, v uint64) []fs.FileInfo {
	r, err := rel(p)
	if err != nil {
		return nil
	}
	return h.fs.keptListing(r, v)
}

// gate is the listener the server takes connections from, kept BOUND for the helper's whole life and accepting:
// the kernel's client reconnects there after a reset or an idle drop, and finds this helper. What a connection can do
// rests on the run key, not on the gate: MOUNT answers once (already used by the kernel), and every other call needs a
// handle carrying the key, so a process that connects can do nothing but be told "stale". Holding the port guards it
// only WHILE THE HELPER LIVES: when the helper dies (a panic, a kill, the engine gone) the port is free and the mount
// would reconnect to whoever binds it next; that is closed by the ENGINE, which unmounts at once on the helper's exit
// or its link closing (`moss-mount --unmount`), never by this listener. Nothing keeps the port past the helper's own
// life: it never starts another process, and Go opens every descriptor close-on-exec.
type gate struct {
	net.Listener
	accepted atomic.Int64
	mu       sync.Mutex
	conns    []*tconn
}

// tconn is one accepted connection, marked done once it is closed or its peer has gone, and trusted once a call on
// it has succeeded with a handle this run made (go-nfs's conn.handle tells it: only the kernel's client has those).
type tconn struct {
	net.Conn
	done    atomic.Bool
	trusted atomic.Bool
	born    time.Time
}

// evictAfter: a connection younger than this is never evicted, so the kernel's new connection after a reset (not yet
// trusted until its first call) can't be pushed out by a flood of strangers arriving behind it.
const evictAfter = time.Second

func (c *tconn) Trust() { c.trusted.Store(true) }

func (c *tconn) Read(b []byte) (int, error) {
	n, err := c.Conn.Read(b)
	if err != nil {
		c.done.Store(true)
	}
	return n, err
}

func (c *tconn) Close() error {
	c.done.Store(true)
	return c.Conn.Close()
}

func (g *gate) Accept() (net.Conn, error) {
	for {
		c, err := g.Listener.Accept()
		if err != nil {
			return nil, err
		}
		g.accepted.Add(1)
		t := &tconn{Conn: c, born: time.Now()}
		g.mu.Lock()
		kept := g.conns[:0]
		for _, o := range g.conns {
			if !o.done.Load() {
				kept = append(kept, o)
			}
		}
		// At most maxConns open (each holds a goroutine and buffers). At the bound, the OLDEST connection that has
		// never presented a handle of this run makes room: strangers can't hold slots against the kernel's client,
		// which presents one on its first call. Only when every open connection is trusted is the new one refused.
		if len(kept) >= maxConns {
			evict := -1
			for i, o := range kept {
				if !o.trusted.Load() && time.Since(o.born) >= evictAfter {
					evict = i
					break
				}
			}
			if evict < 0 {
				g.conns = kept
				g.mu.Unlock()
				c.Close()
				continue
			}
			old := kept[evict]
			kept = append(kept[:evict], kept[evict+1:]...)
			old.Close()
		}
		g.conns = append(kept, t)
		g.mu.Unlock()
		return t, nil
	}
}

const maxConns = 8

// live: how many accepted connections are still open.
func (g *gate) live() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	n := 0
	for _, c := range g.conns {
		if !c.done.Load() {
			n++
		}
	}
	return n
}

// closeAll ends every accepted connection (failing closed).
func (g *gate) closeAll() {
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, c := range g.conns {
		c.Close()
	}
}
