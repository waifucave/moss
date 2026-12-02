package main

// The NFS side's policy-free surface: exactly ONE MOUNT (the export path the helper chose, and only while it is
// mounting), file handles that name a path only for this run (a random run key in every handle, so a handle from one
// helper means nothing on another's port), and a listener that is closed as soon as the kernel's client is connected.

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/binary"
	"errors"
	"log"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"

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

// gate is the listener the server takes connections from: it hands out connections only while the helper is
// mounting, and is closed for good once the mount is made (the kernel's client is connected by then), so nothing
// else can talk NFS to the port afterwards.
type gate struct {
	net.Listener
	open     atomic.Bool
	accepted atomic.Int64
}

func (g *gate) Accept() (net.Conn, error) {
	for {
		c, err := g.Listener.Accept()
		if err != nil {
			return nil, err
		}
		if !g.open.Load() {
			c.Close()
			continue
		}
		g.accepted.Add(1)
		return c, nil
	}
}
