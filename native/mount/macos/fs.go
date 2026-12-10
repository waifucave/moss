package main

// The file system go-nfs serves: nothing local behind it. Every operation is one or more mount-link requests to the
// engine; what is kept here is a short-lived mirror of attributes (the hello's lifetimes, or until the engine's
// mount.invalidate), because go-nfs asks for a path's attributes several times in one NFS call; small files' data
// that came with a listing, served only while the file's attributes are still the ones it came with; and a folder's
// whole listing for the entry lifetime, because go-nfs asks for the listing again for every READDIRPLUS page.

import (
	"encoding/base64"
	"encoding/json"
	"hash/fnv"
	"io"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unicode"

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
	// Small files' data by path, valid only for the stamp it was read at (siblings with data).
	data      map[string]cdata
	dataBytes int
	// Folders whose listing pages were asked for, attributes only (a name's stat), and with small files' data (a small
	// file about to be read), in this window.
	attrWalks map[string]*dataWalk
	dataWalks map[string]*dataWalk
	// Folders listed whole, with when (absent). Kept only where the engine watches (the hello's watch "mount"): a
	// miss is never kept elsewhere (the contract), a new name there must be seen at once.
	listed  map[string]listed
	watched bool
	// Folders' whole listings as one walk read them, for the hello's entry lifetime at most (from the walk's start),
	// so the NFS client's pages of one listing cost one walk; dropped with the folder's names (drop, dropUnder) and on
	// any change made through this mount in the folder. Walks still running, so a drop during one keeps it from being
	// kept.
	entryTTL   time.Duration
	dirs       map[string]keptDir
	dirEntries int
	walks      map[*walkMark]struct{}
	// When small files were last being read through this mount (readsToTurnOn of them within readsRecentFor): while
	// that is recent, listings ask for small files' data too (a program reading a tree goes on to the next folder's
	// files); otherwise attributes only. A few reads (git's HEAD and config) don't turn it on.
	readsAt   time.Time
	readTimes []time.Time // when each of the last readsToTurnOn small files was read from its start
	lastRead  string
	// Names answered "not there", all and AppleDouble (`._*`): printed at the end with MOSS_MOUNT_STATS=1.
	misses, missesAD atomic.Int64
}

// readsRecentFor: how long after small files were being read listings keep asking for small files' data; and how many
// small-file reads within it mean a program is reading a tree.
const readsRecentFor = 2 * time.Second
const readsToTurnOn = 16

func (f *linkFS) readsRecent() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return !f.readsAt.IsZero() && time.Since(f.readsAt) < readsRecentFor
}

// smallRead: a small file read from its start (NFSv3 has no opens: one count per file read through, the same file
// read again at once counted once). On when the last readsToTurnOn of them all fall within readsRecentFor (a sliding
// window).
func (f *linkFS) smallRead(p string, off int64) {
	if off != 0 {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if p == f.lastRead {
		return
	}
	f.lastRead = p
	now := time.Now()
	f.readTimes = append(f.readTimes, now)
	if len(f.readTimes) > readsToTurnOn {
		f.readTimes = f.readTimes[len(f.readTimes)-readsToTurnOn:]
	}
	if len(f.readTimes) == readsToTurnOn && now.Sub(f.readTimes[0]) < readsRecentFor {
		f.readsAt = now
	}
}

// miss counts a name answered "not there".
func (f *linkFS) miss(p string) {
	f.misses.Add(1)
	if strings.HasPrefix(path.Base("/"+p), "._") {
		f.missesAD.Add(1)
	}
}

func newLinkFS(l *link, ttl, entryTTL time.Duration, writable func() bool, watched bool) *linkFS {
	return &linkFS{l: l, uid: uint32(os.Getuid()), gid: uint32(os.Getgid()), ttl: ttl, writable: writable, attrs: map[string]cached{},
		data: map[string]cdata{}, attrWalks: map[string]*dataWalk{}, dataWalks: map[string]*dataWalk{}, listed: map[string]listed{},
		watched: watched, entryTTL: entryTTL, dirs: map[string]keptDir{}, walks: map[*walkMark]struct{}{}}
}

func parentOf(p string) string { return strings.Trim(path.Dir("/"+p), "/") }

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
	// The folder's kept listing carries this file's size and times: it goes (its names don't change).
	f.dropDirLocked(parentOf(p))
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
	delete(f.listed, parentOf(p))
	f.dropDirLocked(p)
	f.dropDirLocked(parentOf(p))
	for _, m := range []map[string]*dataWalk{f.dataWalks, f.attrWalks} {
		for _, k := range []string{p, parentOf(p)} {
			f.forgetWalkLocked(m[k])
			delete(m, k)
		}
	}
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
	delete(f.listed, parentOf(p))
	for k := range f.data {
		if p == "" || k == p || strings.HasPrefix(k, p+"/") {
			f.dropDataLocked(k)
		}
	}
	for k := range f.dirs {
		if p == "" || k == p || strings.HasPrefix(k, p+"/") {
			f.dropDirLocked(k)
		}
	}
	for w := range f.walks {
		if p == "" || w.p == p || strings.HasPrefix(w.p, p+"/") {
			w.stale = true
		}
	}
	for _, m := range []map[string]*dataWalk{f.dataWalks, f.attrWalks} {
		for k, dw := range m {
			if p == "" || k == p || strings.HasPrefix(k, p+"/") {
				f.forgetWalkLocked(dw)
				delete(m, k)
			}
		}
		f.forgetWalkLocked(m[parentOf(p)])
		delete(m, parentOf(p))
	}
	f.dropDirLocked(parentOf(p))
	f.mu.Unlock()
}

// dropDirLocked: p's kept listing goes, and a walk of p still running isn't kept when it ends.
func (f *linkFS) dropDirLocked(p string) {
	if d, ok := f.dirs[p]; ok {
		f.dirEntries -= len(d.list)
		delete(f.dirs, p)
	}
	for w := range f.walks {
		if w.p == p {
			w.stale = true
		}
	}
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

func (f *linkFS) attr(p string) (mattr, error) {
	f.mu.Lock()
	c, ok := f.attrs[p]
	f.mu.Unlock()
	if ok && time.Since(c.at) < f.ttl {
		return c.a, nil
	}
	// Not kept: the folder's first listing page brings this name's attributes and its neighbours' in one round trip
	// (the kernel looks up a tree's names one by one; at most once per folder per 5 s). Attributes only: a stat never
	// needs a file's data, and each small file inlined is one more open and read on the other computer.
	if p != "" && f.ttl > 0 {
		if f.absent(p) {
			f.miss(p)
			return mattr{}, syscall.ENOENT
		}
		f.siblings(p)
		if a, ok := f.attrKept(p); ok {
			return a, nil
		}
		if f.absent(p) {
			f.miss(p)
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
		f.miss(p)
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
	// A listing kept within the entry lifetime (a walk, or a whole folder in one page asked for by a stat or a read)
	// serves a new listing too: go-nfs asks for the walk again at every listing's first page. A copy: go-nfs sorts it.
	// While small files are being read through this mount, a listing lacking their data is walked again with it.
	withData := f.readsRecent()
	if l := f.freshListing(p); l != nil && !(withData && f.lacksData(p, l)) {
		return l, nil
	}
	start := time.Now()
	w := f.startWalk(p)
	defer f.endWalk(w)
	var out []os.FileInfo
	cookie := ""
	for {
		// A plain listing (ls, find, git's look for new files, an editor's tree) needs no file's data, unless small
		// files are being read through this mount right now (grep -r goes on to this folder's files).
		page, next, err := f.readdirPage(p, cookie, withData)
		if err != nil {
			return nil, pathErr("readdir", name, err)
		}
		out = append(out, page.infos...)
		if next == "" || len(out) > 1_000_000 {
			break
		}
		cookie = next
	}
	// In go-nfs's order (it sorts a listing by name), so a kept listing and a new walk of the same names carry the
	// same cookies and the same verifier.
	sort.Slice(out, func(i, j int) bool { return out[i].Name() < out[j].Name() })
	f.keepDir(p, w, start, out)
	return out, nil
}

// ---- a folder's listing kept for the NFS client's pages (go-nfs's CachingHandler: handler.go)

type keptDir struct {
	list  []os.FileInfo
	names map[string]struct{} // by foldKey
	v     uint64
	at    time.Time
}

type walkMark struct {
	p     string
	stale bool
}

func (f *linkFS) startWalk(p string) *walkMark {
	w := &walkMark{p: p}
	f.mu.Lock()
	f.walks[w] = struct{}{}
	f.mu.Unlock()
	return w
}

func (f *linkFS) endWalk(w *walkMark) {
	f.mu.Lock()
	delete(f.walks, w)
	f.mu.Unlock()
}

// freshListing: a copy of p's kept listing while it is younger than the entry lifetime; nil otherwise.
func (f *linkFS) freshListing(p string) []os.FileInfo {
	f.mu.Lock()
	defer f.mu.Unlock()
	d, ok := f.dirs[p]
	if !ok || time.Since(d.at) >= f.entryTTL {
		return nil
	}
	return append([]os.FileInfo(nil), d.list...)
}

// At most this many listings and entries kept (beyond them, the expired go first, then all).
const keptDirsMax = 1024
const keptEntriesMax = 200_000

func (f *linkFS) keepDir(p string, w *walkMark, start time.Time, list []os.FileInfo) {
	if f.entryTTL <= 0 || len(list) > keptEntriesMax {
		return
	}
	kept := append([]os.FileInfo(nil), list...)
	v := verifierOf(p, kept)
	names := make(map[string]struct{}, len(kept))
	for _, c := range kept {
		names[foldKey(c.Name())] = struct{}{}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if w.stale {
		return
	}
	if len(f.dirs) >= keptDirsMax || f.dirEntries+len(kept) > keptEntriesMax {
		for k, d := range f.dirs {
			if time.Since(d.at) >= f.entryTTL {
				f.dropDirLocked(k)
			}
		}
		if len(f.dirs) >= keptDirsMax || f.dirEntries+len(kept) > keptEntriesMax {
			f.dirs = map[string]keptDir{}
			f.dirEntries = 0
		}
	}
	if old, ok := f.dirs[p]; ok {
		f.dirEntries -= len(old.list)
	}
	f.dirs[p] = keptDir{kept, names, v, start}
	f.dirEntries += len(kept)
}

// keptListing: p's listing as the walk that made verifier v read it, while it is younger than the entry lifetime and
// nothing has dropped it; nil otherwise (go-nfs then walks again).
func (f *linkFS) keptListing(p string, v uint64) []os.FileInfo {
	f.mu.Lock()
	defer f.mu.Unlock()
	d, ok := f.dirs[p]
	if !ok || d.v != v || time.Since(d.at) >= f.entryTTL {
		return nil
	}
	return d.list
}

// verifierOf: the cookie verifier of a listing (sorted by name): its folder and its names. The NFS client's cookies are
// positions in that order, so they mean the same in any listing with the same names: a listing walked again with
// the same names (its kept copy expired or dropped) goes on under the same verifier, and one whose names changed
// gets another, so the client's next page is refused (NFS3ERR_BAD_COOKIE) and it starts the listing over rather
// than mix two. Never 0 (a client sends 0 for "none").
func verifierOf(p string, list []os.FileInfo) uint64 {
	h := fnv.New64a()
	h.Write([]byte(p))
	for _, c := range list {
		h.Write([]byte{0})
		h.Write([]byte(c.Name()))
	}
	v := h.Sum64()
	if v == 0 {
		v = 1
	}
	return v
}

type dirPage struct {
	infos []os.FileInfo
	names map[string]struct{}
}

// readdirPage: one page of a folder's listing (at most 1,024 entries), its attributes kept; with `withData`, small
// files' data inline too, kept by stamp.
func (f *linkFS) readdirPage(p, cookie string, withData bool) (dirPage, string, error) {
	params := map[string]any{"path": p, "limit": 1024}
	if withData {
		params["inlineMax"] = inlineMax
	}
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
	// A first page may be the whole folder: then it is kept as the folder's listing, unless a drop overtook it.
	var w *walkMark
	start := time.Now()
	if cookie == "" && f.entryTTL > 0 {
		w = f.startWalk(p)
		defer f.endWalk(w)
	}
	if err := f.l.call("mount.readdir", params, &r); err != nil {
		return dirPage{}, "", err
	}
	out := dirPage{infos: make([]os.FileInfo, 0, len(r.Entries)), names: make(map[string]struct{}, len(r.Entries))}
	for _, e := range r.Entries {
		if e.Name == "" || e.Name == "." || e.Name == ".." || strings.Contains(e.Name, "/") {
			return dirPage{}, "", syscall.EIO
		}
		child := e.Name
		if p != "" {
			child = p + "/" + e.Name
		}
		f.put(child, e.Attr)
		if withData && e.Data != nil && e.Attr.Type == "file" {
			if d, err := base64.StdEncoding.DecodeString(*e.Data); err == nil && int64(len(d)) == e.Attr.Size {
				f.putData(child, e.Attr, d)
			}
		}
		out.infos = append(out.infos, &info{name: e.Name, a: e.Attr, uid: f.uid, gid: f.gid})
		out.names[e.Name] = struct{}{}
	}
	// The whole folder in one page: which names it has, as of now (a miss within the attribute lifetime needs no call).
	if cookie == "" && r.Cookie == "" && f.ttl > 0 {
		f.mu.Lock()
		if len(f.listed) >= 4096 {
			f.listed = map[string]listed{}
		}
		f.listed[p] = listed{out.names, time.Now()}
		f.mu.Unlock()
		if w != nil {
			whole := append([]os.FileInfo(nil), out.infos...)
			sort.Slice(whole, func(i, j int) bool { return whole[i].Name() < whole[j].Name() })
			f.keepDir(p, w, start, whole)
		}
	}
	return out, r.Cookie, nil
}

type listed struct {
	names map[string]struct{}
	at    time.Time
}

// foldKey: a name with every letter at the smallest of its Unicode simple case folds, so two names that a
// case-insensitive disk (a Mac's APFS, Windows) takes for one have one key.
func foldKey(s string) string {
	var b strings.Builder
	for _, r := range s {
		m := r
		for f := unicode.SimpleFold(r); f != r; f = unicode.SimpleFold(f) {
			if f < m {
				m = f
			}
		}
		b.WriteRune(m)
	}
	return b.String()
}

// mayBeThere: whether a name might be one of a listing's names on the other computer's disk, which may be
// case-insensitive and (APFS) normalization-insensitive: any name with a letter outside ASCII, or one that equals a
// listed name but for case, is asked for.
func mayBeThere(name string, folded map[string]struct{}) bool {
	for i := 0; i < len(name); i++ {
		if name[i] >= 0x80 {
			return true
		}
	}
	_, there := folded[foldKey(name)]
	return there
}

// absent: in a watched mount, p's folder was listed whole within the attribute lifetime and p wasn't in it (the
// engine's invalidate notes drop the listing when a name comes or goes); or, watched or not, p's folder's WHOLE
// listing (every page) was read within the entry lifetime and p isn't in it (the contract's CACHING: a listing is
// good for entryTtlMs, and that one is dropped on every invalidate and on this mount's own changes in the folder).
// The kernel asks for many names that aren't there (the AppleDouble `._<name>` beside every file `ls -l` or a copy
// looks at): each would be a call.
func (f *linkFS) absent(p string) bool {
	parent, name := path.Split("/" + p)
	parent = strings.Trim(parent, "/")
	f.mu.Lock()
	defer f.mu.Unlock()
	if d, ok := f.dirs[parent]; ok && time.Since(d.at) < f.entryTTL {
		return !mayBeThere(name, d.names)
	}
	if !f.watched {
		return false
	}
	l, ok := f.listed[parent]
	if !ok || time.Since(l.at) >= f.ttl {
		return false
	}
	folded := make(map[string]struct{}, len(l.names))
	for n := range l.names {
		folded[foldKey(n)] = struct{}{}
	}
	return !mayBeThere(name, folded)
}

// lacksData: whether a listing lacks a small file's data that could have come with it.
func (f *linkFS) lacksData(p string, list []os.FileInfo) bool {
	for _, c := range list {
		i, ok := c.(*info)
		if !ok || i.a.Type != "file" || i.a.Size == 0 || i.a.Size > inlineMax {
			continue
		}
		if f.dataOf(joinRel(p, c.Name()), i.a) == nil {
			return true
		}
	}
	return false
}

func joinRel(dir, name string) string {
	if dir == "" {
		return name
	}
	return dir + "/" + name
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

// siblingsWindow: how long one ask for a folder's listing page serves its names (the attribute lifetime, at most 5 s):
// after that a miss lists the folder again (one call) instead of asking for each name.
func (f *linkFS) siblingsWindow() time.Duration {
	window := 5 * time.Second
	if f.ttl > 0 && f.ttl < window {
		window = f.ttl
	}
	return window
}

// siblings: a name whose attributes aren't kept (the kernel looks up a tree's names one by one): its folder's next
// listing page, attributes only (pagesUpTo), so its neighbours' are known too (`ls -la`
// of a large folder costs a call per page, not one per name). A name the pages already brought this window, or the
// pages with data did, is never asked for again here (its attributes expired or it isn't there: mount.getattr).
func (f *linkFS) siblings(p string) bool {
	f.mu.Lock()
	dw, ok := f.dataWalks[parentOf(p)]
	if ok && time.Since(dw.at) < f.siblingsWindow() {
		if _, seen := dw.names[path.Base("/"+p)]; seen {
			f.mu.Unlock()
			return false
		}
	}
	f.mu.Unlock()
	// Attributes only, unless small files are being read through this mount right now.
	return f.pagesUpTo(p, f.readsRecent())
}

// dataWalk: a folder's listing pages asked for in one window (attributes only, or with small files' data): the next
// page's cookie ("" with done: none left), the names those pages brought, and whether a fetch is under way.
type dataWalk struct {
	at    time.Time
	next  string
	done  bool
	busy  bool
	names map[string]struct{}
	// Every page's entries so far and the walk's mark: once the last page is in, the whole folder is kept as its
	// listing (keepDir), unless a drop overtook the walk.
	infos []os.FileInfo
	mark  *walkMark
}

// forgetWalkLocked: a page walk that is dropped or replaced is never kept as a listing.
func (f *linkFS) forgetWalkLocked(dw *dataWalk) {
	if dw != nil && dw.mark != nil {
		dw.mark.stale = true
		delete(f.walks, dw.mark)
	}
}

// dataPagesMax: the most pages one name asks for: one, the next not yet asked for this window. A program going
// through a folder in order reaches each page in turn; a late name asked for first costs that one page and then its
// own call, never a walk of the whole folder.
const dataPagesMax = 1

// siblingsData: a small file about to be read whose data isn't kept: its folder's next listing page with small
// files' data inline (pagesUpTo), so the files beside it are read without a call each. A
// program reading every file of a tree (grep -r, a first `git status` re-hashing what the index's stat data, taken on
// the other computer, can't vouch for) costs a call per folder (per page of a large folder), not per file.
func (f *linkFS) siblingsData(p string) bool { return f.pagesUpTo(p, true) }

// pagesUpTo: p's folder's next listing page not yet asked for this window (dataPagesMax), with small files' data or
// not, from the first. A later ask in the same window (the attribute lifetime, at most 5 s) goes on from the page after the last one
// asked for; a name already brought this window (its data refused, too large or changed since; its attributes
// expired; or not there) is never asked for again: it is asked for by itself. Whether a page was asked for now.
func (f *linkFS) pagesUpTo(p string, withData bool) bool {
	parent, name := parentOf(p), path.Base("/"+p)
	window := f.siblingsWindow()
	f.mu.Lock()
	walks := f.attrWalks
	if withData {
		walks = f.dataWalks
	}
	dw, ok := walks[parent]
	if !ok || time.Since(dw.at) >= window {
		if len(walks) >= 4096 {
			for k, old := range walks {
				f.forgetWalkLocked(old)
				delete(walks, k)
			}
		}
		f.forgetWalkLocked(dw)
		mark := &walkMark{p: parent}
		f.walks[mark] = struct{}{}
		dw = &dataWalk{at: time.Now(), names: map[string]struct{}{}, mark: mark}
		walks[parent] = dw
	}
	_, seen := dw.names[name]
	if seen || dw.done || dw.busy {
		f.mu.Unlock()
		return false
	}
	dw.busy = true
	cookie := dw.next
	f.mu.Unlock()
	asked := false
	for i := 0; i < dataPagesMax; i++ {
		page, next, err := f.readdirPage(parent, cookie, withData)
		if err != nil {
			break
		}
		asked = true
		f.mu.Lock()
		for n := range page.names {
			dw.names[n] = struct{}{}
		}
		dw.infos = append(dw.infos, page.infos...)
		dw.next, dw.done = next, next == ""
		var whole []os.FileInfo
		if dw.done && cookie != "" && len(dw.infos) <= keptEntriesMax {
			// The last page of several: the whole folder, kept as its listing from the walk's start.
			whole = append([]os.FileInfo(nil), dw.infos...)
		}
		mark, start := dw.mark, dw.at
		f.mu.Unlock()
		if whole != nil {
			sort.Slice(whole, func(i, j int) bool { return whole[i].Name() < whole[j].Name() })
			f.keepDir(parent, mark, start, whole)
		}
		_, found := page.names[name]
		if found || next == "" {
			break
		}
		cookie = next
	}
	f.mu.Lock()
	dw.busy = false
	f.mu.Unlock()
	return asked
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
	// A small file: from the data kept with its folder's listing, when it is the file as its attributes are now.
	if a, ok := h.fs.attrKept(h.p); ok && a.Type == "file" && a.Size > 0 && a.Size <= inlineMax {
		h.fs.smallRead(h.p, off)
		d := h.fs.dataOf(h.p, a)
		if d == nil {
			h.fs.siblingsData(h.p)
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
	done := 0
	for done < len(b) {
		end := done + 1<<20
		if end > len(b) {
			end = len(b)
		}
		var r struct {
			Attr *mattr `json:"attr"`
		}
		err := h.fs.l.call("mount.write", map[string]any{"path": h.p, "offset": off + int64(done), "data": base64.StdEncoding.EncodeToString(b[done:end])}, &r)
		if err == nil && r.Attr != nil {
			h.fs.wrote(h.p, *r.Attr)
		} else {
			h.fs.changed(h.p)
		}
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
