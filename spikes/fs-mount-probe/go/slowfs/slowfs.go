// Package slowfs is the probe's stand-in for "the other computer": a plain folder of this runner,
// served with an artificial delay per operation (the link's round trip) and counted, so a probe can
// say how many requests and bytes crossed. It is a billy.Filesystem (+ Change, + Link) for go-nfs.
//
// A path whose name contains "SLOW" waits SlowExtra more on every read, so a probe can have a read
// in flight at a known moment (to freeze or kill the server under it).
package slowfs

import (
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	billy "github.com/go-git/go-billy/v5"
)

// Stats counts what crossed "the link".
type Stats struct {
	mu        sync.Mutex
	Ops       map[string]int64 `json:"ops"`
	ReadBytes atomic.Int64     `json:"-"`
	WroteByte atomic.Int64     `json:"-"`
}

func (s *Stats) add(op string) {
	s.mu.Lock()
	s.Ops[op]++
	s.mu.Unlock()
}

// Snapshot returns the counters as a plain map.
func (s *Stats) Snapshot() map[string]any {
	s.mu.Lock()
	ops := map[string]int64{}
	for k, v := range s.Ops {
		ops[k] = v
	}
	s.mu.Unlock()
	return map[string]any{"ops": ops, "readBytes": s.ReadBytes.Load(), "writeBytes": s.WroteByte.Load()}
}

// Reset clears the counters.
func (s *Stats) Reset() {
	s.mu.Lock()
	s.Ops = map[string]int64{}
	s.mu.Unlock()
	s.ReadBytes.Store(0)
	s.WroteByte.Store(0)
}

// FS serves Root.
type FS struct {
	Root      string
	DelayNs   atomic.Int64
	SlowExtra time.Duration
	Stats     *Stats
}

// New serves root with no delay.
func New(root string) *FS {
	return &FS{Root: root, SlowExtra: 3 * time.Second, Stats: &Stats{Ops: map[string]int64{}}}
}

func (f *FS) wait(op, name string) {
	f.Stats.add(op)
	if d := f.DelayNs.Load(); d > 0 {
		time.Sleep(time.Duration(d))
	}
}

func (f *FS) real(name string) string {
	clean := filepath.Clean("/" + filepath.FromSlash(name))
	return filepath.Join(f.Root, clean)
}

type file struct {
	*os.File
	name string
	fs   *FS
	slow bool
}

func (x *file) Name() string { return x.name }
func (x *file) Read(p []byte) (int, error) {
	x.fs.wait("read", x.name)
	if x.slow {
		time.Sleep(x.fs.SlowExtra)
	}
	n, err := x.File.Read(p)
	x.fs.Stats.ReadBytes.Add(int64(n))
	return n, err
}
func (x *file) ReadAt(p []byte, off int64) (int, error) {
	x.fs.wait("read", x.name)
	if x.slow {
		time.Sleep(x.fs.SlowExtra)
	}
	n, err := x.File.ReadAt(p, off)
	x.fs.Stats.ReadBytes.Add(int64(n))
	return n, err
}
func (x *file) Write(p []byte) (int, error) {
	x.fs.wait("write", x.name)
	n, err := x.File.Write(p)
	x.fs.Stats.WroteByte.Add(int64(n))
	return n, err
}
func (x *file) Lock() error   { return nil }
func (x *file) Unlock() error { return nil }

var _ io.ReaderAt = (*file)(nil)

func (f *FS) wrap(name string, o *os.File) billy.File {
	return &file{File: o, name: name, fs: f, slow: strings.Contains(name, "SLOW")}
}

func (f *FS) Create(name string) (billy.File, error) {
	return f.OpenFile(name, os.O_RDWR|os.O_CREATE|os.O_TRUNC, 0o644)
}
func (f *FS) Open(name string) (billy.File, error) { return f.OpenFile(name, os.O_RDONLY, 0) }
func (f *FS) OpenFile(name string, flag int, perm os.FileMode) (billy.File, error) {
	f.wait("open", name)
	if flag&os.O_CREATE != 0 {
		_ = os.MkdirAll(filepath.Dir(f.real(name)), 0o755)
	}
	o, err := os.OpenFile(f.real(name), flag, perm)
	if err != nil {
		return nil, err
	}
	return f.wrap(name, o), nil
}
func (f *FS) Stat(name string) (os.FileInfo, error) {
	f.wait("stat", name)
	return os.Stat(f.real(name))
}
func (f *FS) Lstat(name string) (os.FileInfo, error) {
	f.wait("lstat", name)
	return os.Lstat(f.real(name))
}
func (f *FS) Rename(from, to string) error {
	f.wait("rename", from)
	return os.Rename(f.real(from), f.real(to))
}
func (f *FS) Remove(name string) error {
	f.wait("remove", name)
	return os.Remove(f.real(name))
}
func (f *FS) Join(elem ...string) string { return filepath.ToSlash(filepath.Join(elem...)) }
func (f *FS) TempFile(dir, prefix string) (billy.File, error) {
	f.wait("tempfile", dir)
	o, err := os.CreateTemp(f.real(dir), prefix)
	if err != nil {
		return nil, err
	}
	rel, _ := filepath.Rel(f.Root, o.Name())
	return f.wrap(filepath.ToSlash(rel), o), nil
}
func (f *FS) ReadDir(name string) ([]os.FileInfo, error) {
	f.wait("readdir", name)
	ents, err := os.ReadDir(f.real(name))
	if err != nil {
		return nil, err
	}
	out := make([]os.FileInfo, 0, len(ents))
	for _, e := range ents {
		if i, err := e.Info(); err == nil {
			out = append(out, i)
		}
	}
	return out, nil
}
func (f *FS) MkdirAll(name string, perm os.FileMode) error {
	f.wait("mkdir", name)
	return os.MkdirAll(f.real(name), perm)
}

// Symlink makes the link as text: the server never follows it (the client may, on its own disk).
func (f *FS) Symlink(target, link string) error {
	f.wait("symlink", link)
	return os.Symlink(target, f.real(link))
}
func (f *FS) Readlink(link string) (string, error) {
	f.wait("readlink", link)
	return os.Readlink(f.real(link))
}
func (f *FS) Chroot(string) (billy.Filesystem, error) { return nil, billy.ErrNotSupported }
func (f *FS) Root() string                            { return "/" }

// billy.Change
func (f *FS) Chmod(name string, mode os.FileMode) error {
	f.wait("chmod", name)
	return os.Chmod(f.real(name), mode)
}
func (f *FS) Lchown(string, int, int) error { return nil }
func (f *FS) Chown(string, int, int) error  { return nil }
func (f *FS) Chtimes(name string, atime, mtime time.Time) error {
	f.wait("chtimes", name)
	return os.Chtimes(f.real(name), atime, mtime)
}

// nfs.UnixChange: hard links pass; device nodes, fifos and sockets are refused.
func (f *FS) Mknod(string, uint32, uint32, uint32) error { return os.ErrPermission }
func (f *FS) Mkfifo(string, uint32) error                 { return os.ErrPermission }
func (f *FS) Socket(string) error                         { return os.ErrPermission }
func (f *FS) Link(path, link string) error {
	f.wait("link", link)
	return os.Link(f.real(path), f.real(link))
}
