package main

// The file system go-nfs serves: nothing local behind it. Every operation is one or more mount-link requests to the
// engine; what is kept here is a short-lived mirror of attributes (the hello's lifetimes, or until the engine's
// mount.invalidate), because go-nfs asks for a path's attributes several times in one NFS call, and small files' data
// that came with a listing, served only while the file's attributes are still the ones it came with.

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	billy "github.com/go-git/go-billy/v5"
	nfs "github.com/willscott/go-nfs"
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
	// The owner's bits only: a macOS NFS mount is visible to every user of the Mac, and its files are the person's;
	// nothing of them is anyone else's to read (executable bits are moot: the mount is noexec).
	m := os.FileMode(i.a.Mode & 0o700)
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
	// Small files' data by path, valid only for the stamp it was read at (readdirPage, siblings).
	data       map[string]cdata
	dataBytes  int
	siblingsAt map[string]time.Time
	// Folders listed whole, with when (absent). Kept only where the engine watches (the hello's watch "mount"): a
	// miss is never kept elsewhere (the contract), a new name there must be seen at once.
	listed  map[string]listed
	watched bool
	// Writes the kernel sent UNSTABLE, answered and sent on (writebehind.go).
	wb       *writeBehind
	verfBase [8]byte
}

// wbLine is the served line's part for writes kept behind (the mount's one linkFS).
var wbLine = func() string { return "" }

func newLinkFS(l *link, ttl time.Duration, writable func() bool, watched bool) *linkFS {
	f := &linkFS{l: l, uid: uint32(os.Getuid()), gid: uint32(os.Getgid()), ttl: ttl, writable: writable, attrs: map[string]cached{},
		data: map[string]cdata{}, siblingsAt: map[string]time.Time{}, listed: map[string]listed{}, watched: watched}
	f.wb = newWriteBehind(f.send)
	_, _ = rand.Read(f.verfBase[:])
	wbLine = f.wb.line
	return f
}

// send writes b at off to the other computer, 1 MiB a request; the attributes each answers with are kept.
func (f *linkFS) send(p string, off int64, b []byte) error {
	done := 0
	for done < len(b) {
		end := done + 1<<20
		if end > len(b) {
			end = len(b)
		}
		var r struct {
			Attr *mattr `json:"attr"`
		}
		err := f.l.call("mount.write", map[string]any{"path": p, "offset": off + int64(done), "data": base64.StdEncoding.EncodeToString(b[done:end])}, &r)
		if err == nil && r.Attr != nil {
			f.wrote(p, *r.Attr)
		} else {
			f.changed(p)
		}
		if err != nil {
			return err
		}
		done = end
	}
	return nil
}

// WriteBehind takes a write the kernel sent UNSTABLE (nfs.WriteBehinder): queued, answered at once with the verifier
// it was taken under; a file whose write failed is written through (nfs.ErrWriteThrough: the stable path, the real
// result).
func (f *linkFS) WriteBehind(name string, off int64, b []byte) ([8]byte, error) {
	if err := f.mustWrite("write", name); err != nil {
		return [8]byte{}, err
	}
	p, err := rel(name)
	if err != nil || p == "" {
		return [8]byte{}, pathErr("write", name, syscall.EINVAL)
	}
	e, err := f.wb.write(p, off, b)
	if errors.Is(err, errWriteThrough) {
		return [8]byte{}, nfs.ErrWriteThrough
	}
	return f.verf(e), err
}

// WriteVerifier is the current verifier (nfs.WriteVerifier): this process's, changed once for each failed write.
func (f *linkFS) WriteVerifier() [8]byte { return f.verf(f.wb.verifier()) }

func (f *linkFS) verf(epoch uint64) [8]byte {
	v := f.verfBase
	binary.BigEndian.PutUint64(v[:], binary.BigEndian.Uint64(v[:])^epoch)
	return v
}

// Commit waits for the file's writes kept behind (nfs.Committer): the first failure among them, if one failed.
func (f *linkFS) Commit(name string) error {
	p, err := rel(name)
	if err != nil {
		return pathErr("commit", name, err)
	}
	f.wb.commit(p)
	if err := f.wb.failure(p); err != nil {
		fmt.Fprintf(os.Stderr, "moss-mount: COMMIT of %q answers a changed verifier (a write failed: %v)\n", p, err)
	}
	return nil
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

// wrote keeps the attributes a write answered with (its size and times as the far computer has them now), so the
// kernel's next questions about the file (WRITE's own attributes before and after, its GETATTR) are answered here, not
// by a round trip each: a write changes the file, never its folder's names, so the listing is kept. The data kept for a
// small file goes. Writes answer out of order (four at a time): an answer older than the one kept (a smaller size, no
// newer time) never replaces it.
func (f *linkFS) wrote(p string, a mattr) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.dropDataLocked(p)
	if f.ttl <= 0 {
		delete(f.attrs, p)
		return
	}
	if c, ok := f.attrs[p]; ok && c.a.ID == a.ID && c.a.Size > a.Size && c.a.MtimeMs >= a.MtimeMs {
		f.attrs[p] = cached{c.a, time.Now()}
		return
	}
	f.attrs[p] = cached{a, time.Now()}
}

func (f *linkFS) drop(p string) {
	f.mu.Lock()
	delete(f.attrs, p)
	f.dropDataLocked(p)
	// A name that changed changes its folder's listing (a new or gone name) and, for a folder, its own.
	delete(f.listed, p)
	delete(f.listed, strings.Trim(path.Dir("/"+p), "/"))
	f.mu.Unlock()
}

func (f *linkFS) dropUnder(p string) {
	f.mu.Lock()
	for k := range f.attrs {
		if p == "" || k == p || strings.HasPrefix(k, p+"/") {
			delete(f.attrs, k)
		}
	}
	for k := range f.listed {
		if p == "" || k == p || strings.HasPrefix(k, p+"/") {
			delete(f.listed, k)
		}
	}
	delete(f.listed, strings.Trim(path.Dir("/"+p), "/"))
	for k := range f.data {
		if p == "" || k == p || strings.HasPrefix(k, p+"/") {
			f.dropDataLocked(k)
		}
	}
	f.mu.Unlock()
}

func (f *linkFS) dropDataLocked(p string) {
	if d, ok := f.data[p]; ok {
		f.dataBytes -= len(d.b)
		delete(f.data, p)
	}
}

// attrKept: the attributes kept for p while they are good, without asking the engine.
func (f *linkFS) attrKept(p string) (mattr, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	c, ok := f.attrs[p]
	if ok && time.Since(c.at) < f.ttl {
		return c.a, true
	}
	return mattr{}, false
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

// attr is the file's attributes, its size answered through writes still kept behind (the largest end written).
func (f *linkFS) attr(p string) (mattr, error) {
	a, err := f.attrHeld(p)
	if err == nil && a.Type == "file" {
		if e := f.wb.pendingEnd(p); e > a.Size {
			a.Size = e
		}
	}
	return a, err
}

func (f *linkFS) attrHeld(p string) (mattr, error) {
	f.mu.Lock()
	c, ok := f.attrs[p]
	f.mu.Unlock()
	if ok && time.Since(c.at) < f.ttl {
		return c.a, nil
	}
	// Not kept: the folder's first listing page brings this name's attributes and its neighbours' in one round trip
	// (the kernel looks up a tree's names one by one; at most once per folder per 5 s).
	if p != "" && f.ttl > 0 {
		f.siblings(p)
		if a, ok := f.attrKept(p); ok {
			return a, nil
		}
		if f.absent(p) {
			return mattr{}, syscall.ENOENT
		}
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
	f.wb.flush(p)
	err := f.l.call("mount.setattr", map[string]any{"path": p, "size": size}, nil)
	if err == nil {
		// Truncated: a write that failed before is no longer the file's (it is being written again).
		f.wb.forget(p)
	}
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
	f.wb.flush(a)
	f.wb.flush(b)
	err := f.l.call("mount.rename", map[string]any{"from": a, "to": b}, nil)
	if err == nil {
		f.wb.moved(a, b)
	}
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
	// Its writes kept behind land first; a failure kept for it goes with it.
	f.wb.flush(p)
	a, err := f.attr(p)
	if err != nil {
		return pathErr("remove", name, err)
	}
	method := "mount.unlink"
	if a.Type == "dir" {
		method = "mount.rmdir"
	}
	err = f.l.call(method, map[string]any{"path": p}, nil)
	if err == nil {
		f.wb.forget(p)
	}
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
		page, next, err := f.readdirPage(p, cookie)
		if err != nil {
			return nil, pathErr("readdir", name, err)
		}
		out = append(out, page...)
		if next == "" || len(out) > 1_000_000 {
			break
		}
		cookie = next
	}
	return out, nil
}

// readdirPage: one page of a folder's listing (at most 1,024 entries), small files' data inline and kept by stamp.
func (f *linkFS) readdirPage(p, cookie string) ([]os.FileInfo, string, error) {
	params := map[string]any{"path": p, "limit": 1024, "inlineMax": inlineMax}
	if cookie != "" {
		params["cookie"] = cookie
	}
	var r struct {
		Entries []struct {
			Name string  `json:"name"`
			Attr mattr   `json:"attr"`
			Data *string `json:"data"`
		} `json:"entries"`
		Cookie string `json:"cookie"`
	}
	if err := f.l.call("mount.readdir", params, &r); err != nil {
		return nil, "", err
	}
	out := make([]os.FileInfo, 0, len(r.Entries))
	for _, e := range r.Entries {
		if e.Name == "" || e.Name == "." || e.Name == ".." || strings.Contains(e.Name, "/") {
			return nil, "", syscall.EIO
		}
		child := e.Name
		if p != "" {
			child = p + "/" + e.Name
		}
		f.put(child, e.Attr)
		if e.Data != nil && e.Attr.Type == "file" {
			if d, err := base64.StdEncoding.DecodeString(*e.Data); err == nil && int64(len(d)) == e.Attr.Size {
				f.putData(child, e.Attr, d)
			}
		}
		out = append(out, &info{name: e.Name, a: e.Attr, uid: f.uid, gid: f.gid})
	}
	// The whole folder in one page: which names it has, as of now (a miss within the attribute lifetime needs no call).
	if cookie == "" && r.Cookie == "" && f.ttl > 0 {
		names := make(map[string]struct{}, len(r.Entries))
		for _, e := range r.Entries {
			names[e.Name] = struct{}{}
		}
		f.mu.Lock()
		if len(f.listed) >= 4096 {
			f.listed = map[string]listed{}
		}
		f.listed[p] = listed{names, time.Now()}
		f.mu.Unlock()
	}
	return out, r.Cookie, nil
}

type listed struct {
	names map[string]struct{}
	at    time.Time
}

// absent: in a watched mount, p's folder was listed whole within the attribute lifetime and p wasn't in it (the
// engine's invalidate notes drop the listing when a name comes or goes). The kernel asks for many names that aren't
// there (the AppleDouble `._<name>` beside every file a tool opens): each would be a call. Never where unwatched.
func (f *linkFS) absent(p string) bool {
	parent, name := path.Split("/" + p)
	parent = strings.Trim(parent, "/")
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.watched {
		return false
	}
	l, ok := f.listed[parent]
	if !ok || time.Since(l.at) >= f.ttl {
		return false
	}
	_, there := l.names[name]
	return !there
}

// ---- small files' data, kept by stamp (id, size, modification time): a sibling that changed is never served from it.

const inlineMax = 64 * 1024
const dataMax = 64 << 20

type cdata struct {
	stamp string
	b     []byte
	at    time.Time
}

// dataMaxAge: kept data is asked for again after this long (the contract's watchedMaxMs, the longest lifetime anything here
// has). A rule or permission that changed on the other computer changes no file's stamp.
const dataMaxAge = 300 * time.Second

func stampOf(a mattr) string {
	return a.ID + ":" + strconv.FormatInt(a.Size, 10) + ":" + strconv.FormatFloat(a.MtimeMs, 'f', -1, 64)
}

func (f *linkFS) putData(p string, a mattr, b []byte) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if old, ok := f.data[p]; ok {
		f.dataBytes -= len(old.b)
	}
	if f.dataBytes+len(b) > dataMax {
		f.data = map[string]cdata{}
		f.dataBytes = 0
	}
	f.data[p] = cdata{stampOf(a), b, time.Now()}
	f.dataBytes += len(b)
}

func (f *linkFS) dataOf(p string, a mattr) []byte {
	f.mu.Lock()
	defer f.mu.Unlock()
	if d, ok := f.data[p]; ok && d.stamp == stampOf(a) && time.Since(d.at) < dataMaxAge {
		return d.b
	}
	return nil
}

// siblings: a small file about to be read whose data isn't kept: its folder's FIRST listing page, small files inline
// (one round trip), so the files beside it are read without a call each. A program reading every file of a tree (a
// first `git status` re-hashing what the index's stat data, taken on the other computer, can't vouch for) costs a call
// per folder instead of per file. At most once per folder per 5 s.
// Whether the listing was asked for now.
func (f *linkFS) siblings(p string) bool {
	parent := path.Dir("/" + p)[1:]
	// Once per folder for as long as what it brought is good (the attribute lifetime, at most 5 s): after that a
	// miss lists the folder again (one call) instead of asking for each name.
	window := 5 * time.Second
	if f.ttl > 0 && f.ttl < window {
		window = f.ttl
	}
	f.mu.Lock()
	if t, ok := f.siblingsAt[parent]; ok && time.Since(t) < window {
		f.mu.Unlock()
		return false
	}
	if len(f.siblingsAt) >= 4096 {
		f.siblingsAt = map[string]time.Time{}
	}
	f.siblingsAt[parent] = time.Now()
	f.mu.Unlock()
	_, _, err := f.readdirPage(parent, "")
	return err == nil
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
	f.wb.flush(p)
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
	f.wb.flush(p)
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
		// Somewhere is no longer watched: misses are no longer kept anywhere, for the rest of this mount.
		f.mu.Lock()
		f.watched = false
		f.mu.Unlock()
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
	// What a program reads is what it wrote: its writes kept behind land first.
	h.fs.wb.flush(h.p)
	// A small file: from the data kept with its folder's listing, when it is the file as its attributes are now.
	if a, ok := h.fs.attrKept(h.p); ok && a.Type == "file" && a.Size > 0 && a.Size <= inlineMax {
		d := h.fs.dataOf(h.p, a)
		if d == nil {
			h.fs.siblings(h.p)
			d = h.fs.dataOf(h.p, a)
		}
		if d != nil {
			if off >= int64(len(d)) {
				return 0, io.EOF
			}
			n := copy(b, d[off:])
			if off+int64(n) >= int64(len(d)) {
				return n, io.EOF
			}
			return n, nil
		}
	}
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
	// A write the kernel sent stable comes after the file's writes kept behind (the same bytes land in the order sent);
	// a file whose write failed is written through here, the other computer's answer the WRITE's.
	h.fs.wb.flush(h.p)
	if err := h.fs.send(h.p, off, b); err != nil {
		return 0, pathErr("write", h.name, err)
	}
	return len(b), nil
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
