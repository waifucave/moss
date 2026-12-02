package main

// The file system go-nfs serves: nothing local behind it. Every operation is one or more mount-link requests to the
// engine; the only thing kept here is a short-lived mirror of attributes (the hello's lifetimes, or until the
// engine's mount.invalidate), because go-nfs asks for a path's attributes several times in one NFS call.

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"os"
	"path"
	"strings"
	"sync"
	"syscall"
	"time"

	billy "github.com/go-git/go-billy/v5"
	nfsfile "github.com/willscott/go-nfs/file"
)

type mattr struct {
	ID      string  `json:"id"`
	Type    string  `json:"type"`
	Size    int64   `json:"size"`
	Mode    uint32  `json:"mode"`
	MtimeMs float64 `json:"mtimeMs"`
	CtimeMs float64 `json:"ctimeMs"`
}

type info struct {
	name string
	a    mattr
	uid  uint32
	gid  uint32
}

func (i *info) Name() string { return i.name }
func (i *info) Size() int64  { return i.a.Size }
func (i *info) Mode() os.FileMode {
	m := os.FileMode(i.a.Mode & 0o777)
	switch i.a.Type {
	case "dir":
		m |= os.ModeDir
	case "symlink":
		m |= os.ModeSymlink
	}
	return m
}
func (i *info) ModTime() time.Time { return time.UnixMilli(int64(i.a.MtimeMs)) }
func (i *info) IsDir() bool        { return i.a.Type == "dir" }
func (i *info) Sys() any {
	var id uint64
	for _, c := range i.a.ID {
		id = id*10 + uint64(c-'0')
	}
	// No owner travels: every file is the mounting user's.
	return nfsfile.FileInfo{Nlink: 1, UID: i.uid, GID: i.gid, Fileid: id}
}

type cached struct {
	a  mattr
	at time.Time
}

type linkFS struct {
	l        *link
	uid, gid uint32
	ttl      time.Duration
	writable func() bool
	mu       sync.Mutex
	attrs    map[string]cached
}

func newLinkFS(l *link, ttl time.Duration, writable func() bool) *linkFS {
	return &linkFS{l: l, uid: uint32(os.Getuid()), gid: uint32(os.Getgid()), ttl: ttl, writable: writable, attrs: map[string]cached{}}
}

// rel turns go-nfs's path ("/a/b", "a/b", "" or "/") into the contract's ("a/b", "" for the root), refusing `.` and `..`.
func rel(p string) (string, error) {
	p = strings.Trim(p, "/")
	if p == "" || p == "." {
		return "", nil
	}
	for _, s := range strings.Split(p, "/") {
		if s == "" || s == "." || s == ".." {
			return "", syscall.EINVAL
		}
	}
	return p, nil
}

func pathErr(op, p string, err error) error {
	if err == nil {
		return nil
	}
	return &os.PathError{Op: op, Path: p, Err: err}
}

func (f *linkFS) put(p string, a mattr) {
	if f.ttl <= 0 {
		return
	}
	f.mu.Lock()
	f.attrs[p] = cached{a, time.Now()}
	f.mu.Unlock()
}

func (f *linkFS) drop(p string) {
	f.mu.Lock()
	delete(f.attrs, p)
	f.mu.Unlock()
}

func (f *linkFS) dropUnder(p string) {
	f.mu.Lock()
	for k := range f.attrs {
		if p == "" || k == p || strings.HasPrefix(k, p+"/") {
			delete(f.attrs, k)
		}
	}
	f.mu.Unlock()
}

func (f *linkFS) changed(p string) {
	f.dropUnder(p)
}

func (f *linkFS) mustWrite(op, p string) error {
	if !f.writable() {
		return pathErr(op, p, syscall.EROFS)
	}
	return nil
}

func (f *linkFS) attr(p string) (mattr, error) {
	f.mu.Lock()
	c, ok := f.attrs[p]
	f.mu.Unlock()
	if ok && time.Since(c.at) < f.ttl {
		return c.a, nil
	}
	var r struct {
		Attr *mattr `json:"attr"`
	}
	if err := f.l.call("mount.getattr", map[string]any{"path": p}, &r); err != nil {
		return mattr{}, err
	}
	if r.Attr == nil {
		return mattr{}, syscall.ENOENT
	}
	f.put(p, *r.Attr)
	return *r.Attr, nil
}

func (f *linkFS) infoOf(p string, a mattr) *info {
	name := path.Base("/" + p)
	if p == "" {
		name = "/"
	}
	return &info{name: name, a: a, uid: f.uid, gid: f.gid}
}

// ---- billy.Basic

func (f *linkFS) Lstat(name string) (os.FileInfo, error) {
	p, err := rel(name)
	if err != nil {
		return nil, pathErr("lstat", name, err)
	}
	a, err := f.attr(p)
	if err != nil {
		return nil, pathErr("lstat", name, err)
	}
	return f.infoOf(p, a), nil
}

// Stat is Lstat: a link inside the mount is served as a link (the kernel's client follows it itself).
func (f *linkFS) Stat(name string) (os.FileInfo, error) { return f.Lstat(name) }

func (f *linkFS) Join(elem ...string) string { return path.Join(elem...) }

func (f *linkFS) Open(name string) (billy.File, error) { return f.OpenFile(name, os.O_RDONLY, 0) }

func (f *linkFS) Create(name string) (billy.File, error) {
	return f.OpenFile(name, os.O_RDWR|os.O_CREATE|os.O_TRUNC, 0o644)
}

func (f *linkFS) OpenFile(name string, flag int, perm os.FileMode) (billy.File, error) {
	p, err := rel(name)
	if err != nil || p == "" {
		return nil, pathErr("open", name, syscall.EINVAL)
	}
	if flag&(os.O_WRONLY|os.O_RDWR|os.O_CREATE|os.O_TRUNC) != 0 {
		if err := f.mustWrite("open", name); err != nil {
			return nil, err
		}
	}
	if flag&os.O_CREATE != 0 {
		var r struct {
			Attr mattr `json:"attr"`
		}
		err := f.l.call("mount.create", map[string]any{"path": p, "exclusive": flag&os.O_EXCL != 0, "executable": perm&0o111 != 0}, &r)
		f.changed(p)
		if err != nil {
			return nil, pathErr("create", name, err)
		}
	} else if _, err := f.attr(p); err != nil {
		return nil, pathErr("open", name, err)
	}
	if flag&os.O_TRUNC != 0 {
		if err := f.truncate(p, 0); err != nil {
			return nil, pathErr("truncate", name, err)
		}
	}
	return &file{fs: f, name: name, p: p}, nil
}

func (f *linkFS) truncate(p string, size int64) error {
	err := f.l.call("mount.setattr", map[string]any{"path": p, "size": size}, nil)
	f.changed(p)
	return err
}

func (f *linkFS) Rename(from, to string) error {
	if err := f.mustWrite("rename", from); err != nil {
		return err
	}
	a, err1 := rel(from)
	b, err2 := rel(to)
	if err1 != nil || err2 != nil || a == "" || b == "" {
		return pathErr("rename", from, syscall.EINVAL)
	}
	err := f.l.call("mount.rename", map[string]any{"from": a, "to": b}, nil)
	f.changed(a)
	f.changed(b)
	f.changed(path.Dir("/" + a)[1:])
	f.changed(path.Dir("/" + b)[1:])
	return pathErr("rename", from, err)
}

func (f *linkFS) Remove(name string) error {
	if err := f.mustWrite("remove", name); err != nil {
		return err
	}
	p, err := rel(name)
	if err != nil || p == "" {
		return pathErr("remove", name, syscall.EINVAL)
	}
	a, err := f.attr(p)
	if err != nil {
		return pathErr("remove", name, err)
	}
	method := "mount.unlink"
	if a.Type == "dir" {
		method = "mount.rmdir"
	}
	err = f.l.call(method, map[string]any{"path": p}, nil)
	f.changed(p)
	f.changed(path.Dir("/" + p)[1:])
	return pathErr("remove", name, err)
}

// ---- billy.Dir

func (f *linkFS) ReadDir(name string) ([]os.FileInfo, error) {
	p, err := rel(name)
	if err != nil {
		return nil, pathErr("readdir", name, err)
	}
	var out []os.FileInfo
	cookie := ""
	for {
		params := map[string]any{"path": p, "limit": 1024}
		if cookie != "" {
			params["cookie"] = cookie
		}
		var r struct {
			Entries []struct {
				Name string `json:"name"`
				Attr mattr  `json:"attr"`
			} `json:"entries"`
			Cookie string `json:"cookie"`
		}
		if err := f.l.call("mount.readdir", params, &r); err != nil {
			return nil, pathErr("readdir", name, err)
		}
		for _, e := range r.Entries {
			if e.Name == "" || e.Name == "." || e.Name == ".." || strings.Contains(e.Name, "/") {
				return nil, pathErr("readdir", name, syscall.EIO)
			}
			child := e.Name
			if p != "" {
				child = p + "/" + e.Name
			}
			f.put(child, e.Attr)
			out = append(out, &info{name: e.Name, a: e.Attr, uid: f.uid, gid: f.gid})
		}
		if r.Cookie == "" || len(out) > 1_000_000 {
			break
		}
		cookie = r.Cookie
	}
	return out, nil
}

func (f *linkFS) MkdirAll(name string, perm os.FileMode) error {
	if err := f.mustWrite("mkdir", name); err != nil {
		return err
	}
	p, err := rel(name)
	if err != nil || p == "" {
		return pathErr("mkdir", name, syscall.EINVAL)
	}
	// go-nfs makes one folder at a time (its parent exists): an exact mkdir, never a walk that creates parents.
	err = f.l.call("mount.mkdir", map[string]any{"path": p}, nil)
	f.changed(path.Dir("/" + p)[1:])
	return pathErr("mkdir", name, err)
}

// ---- billy.Symlink

func (f *linkFS) Symlink(target, link string) error {
	if err := f.mustWrite("symlink", link); err != nil {
		return err
	}
	p, err := rel(link)
	if err != nil || p == "" {
		return pathErr("symlink", link, syscall.EINVAL)
	}
	err = f.l.call("mount.symlink", map[string]any{"path": p, "target": target}, nil)
	f.changed(path.Dir("/" + p)[1:])
	return pathErr("symlink", link, err)
}

func (f *linkFS) Readlink(link string) (string, error) {
	p, err := rel(link)
	if err != nil {
		return "", pathErr("readlink", link, err)
	}
	var r struct {
		Target string `json:"target"`
	}
	if err := f.l.call("mount.readlink", map[string]any{"path": p}, &r); err != nil {
		return "", pathErr("readlink", link, err)
	}
	return r.Target, nil
}

// ---- billy.TempFile, billy.Chroot: not served.

func (f *linkFS) TempFile(dir, prefix string) (billy.File, error) { return nil, syscall.ENOTSUP }
func (f *linkFS) Chroot(p string) (billy.Filesystem, error)       { return nil, syscall.ENOTSUP }
func (f *linkFS) Root() string                                    { return "/" }

// ---- billy.Change

func (f *linkFS) Chmod(name string, mode os.FileMode) error {
	if err := f.mustWrite("chmod", name); err != nil {
		return err
	}
	p, err := rel(name)
	if err != nil {
		return pathErr("chmod", name, err)
	}
	err = f.l.call("mount.setattr", map[string]any{"path": p, "executable": mode&0o111 != 0}, nil)
	f.changed(p)
	return pathErr("chmod", name, err)
}

// No owner travels: a change to the mounting user's own ids is accepted as is, any other refused.
func (f *linkFS) Lchown(name string, uid, gid int) error {
	if (uid != -1 && uint32(uid) != f.uid) || (gid != -1 && uint32(gid) != f.gid) {
		return pathErr("chown", name, syscall.EPERM)
	}
	return nil
}
func (f *linkFS) Chown(name string, uid, gid int) error { return f.Lchown(name, uid, gid) }

func (f *linkFS) Chtimes(name string, atime, mtime time.Time) error {
	if err := f.mustWrite("chtimes", name); err != nil {
		return err
	}
	p, err := rel(name)
	if err != nil {
		return pathErr("chtimes", name, err)
	}
	err = f.l.call("mount.setattr", map[string]any{"path": p, "mtimeMs": mtime.UnixMilli(), "atimeMs": atime.UnixMilli()}, nil)
	f.changed(p)
	return pathErr("chtimes", name, err)
}

// ---- the engine's notes

func (f *linkFS) note(n note) {
	switch n.method {
	case "mount.invalidate":
		var v struct {
			Paths []string `json:"paths"`
			All   bool     `json:"all"`
		}
		if json.Unmarshal(n.params, &v) == nil {
			if v.All {
				f.dropUnder("")
			}
			for _, p := range v.Paths {
				f.drop(p)
			}
		}
	case "mount.unwatched":
		var v struct {
			Path string `json:"path"`
		}
		if json.Unmarshal(n.params, &v) == nil {
			f.dropUnder(v.Path)
		}
	}
}

// ---- one open file: reads and writes at an offset, nothing kept.

type file struct {
	fs   *linkFS
	name string
	p    string
	off  int64
}

func (h *file) Name() string { return h.name }

func (h *file) ReadAt(b []byte, off int64) (int, error) {
	done := 0
	for done < len(b) {
		n := len(b) - done
		if n > 1<<20 {
			n = 1 << 20
		}
		var r struct {
			Data string `json:"data"`
			EOF  bool   `json:"eof"`
			Attr *mattr `json:"attr"`
		}
		if err := h.fs.l.call("mount.read", map[string]any{"path": h.p, "offset": off + int64(done), "length": n}, &r); err != nil {
			return done, pathErr("read", h.name, err)
		}
		d, err := base64.StdEncoding.DecodeString(r.Data)
		if err != nil {
			return done, pathErr("read", h.name, syscall.EIO)
		}
		if r.Attr != nil {
			h.fs.put(h.p, *r.Attr)
		}
		done += copy(b[done:], d)
		if r.EOF || len(d) == 0 {
			return done, io.EOF
		}
	}
	return done, nil
}

func (h *file) Read(b []byte) (int, error) {
	n, err := h.ReadAt(b, h.off)
	h.off += int64(n)
	return n, err
}

func (h *file) WriteAt(b []byte, off int64) (int, error) {
	done := 0
	for done < len(b) {
		end := done + 1<<20
		if end > len(b) {
			end = len(b)
		}
		err := h.fs.l.call("mount.write", map[string]any{"path": h.p, "offset": off + int64(done), "data": base64.StdEncoding.EncodeToString(b[done:end])}, nil)
		h.fs.changed(h.p)
		if err != nil {
			return done, pathErr("write", h.name, err)
		}
		done = end
	}
	return done, nil
}

func (h *file) Write(b []byte) (int, error) {
	n, err := h.WriteAt(b, h.off)
	h.off += int64(n)
	return n, err
}

func (h *file) Seek(offset int64, whence int) (int64, error) {
	switch whence {
	case io.SeekStart:
		h.off = offset
	case io.SeekCurrent:
		h.off += offset
	case io.SeekEnd:
		a, err := h.fs.attr(h.p)
		if err != nil {
			return 0, err
		}
		h.off = a.Size + offset
	}
	return h.off, nil
}

func (h *file) Close() error              { return nil }
func (h *file) Lock() error               { return nil }
func (h *file) Unlock() error             { return nil }
func (h *file) Truncate(size int64) error { return h.fs.truncate(h.p, size) }
