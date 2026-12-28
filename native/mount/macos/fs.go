package main

// The file system go-nfs serves: nothing local behind it. Every operation is one or more mount-link requests to the
// engine; what is kept here is a short-lived mirror of attributes (the hello's lifetimes, or until the engine's
// mount.invalidate), because go-nfs asks for a path's attributes several times in one NFS call; small files' data
// that came with a listing, served only while the file's attributes are still the ones it came with; and a folder's
// whole listing for the entry lifetime, because go-nfs asks for the listing again for every READDIRPLUS page.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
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
	// The attribute lifetimes: short where nothing is watched (the hello's attrTtlMs), long while the engine watches
	// the whole mount (watchedMaxMs). Which one applies follows `watched`: mount.unwatched falls back to the short
	// one at once, mount.watching brings the long one back (the contract's CACHING).
	short, long time.Duration
	writable    func() bool
	mu          sync.Mutex
	attrs       map[string]cached
	// Small files' data by path, valid only for the stamp it was read at (every listing brings it).
	data      map[string]cdata
	dataBytes int
	// Folders whose listing pages were asked for one at a time (a name's stat, a small file's read), in this window.
	pageWalks map[string]*pageWalk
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
	// Every drop, numbered (the engine's notes and this mount's own changes): an answer asked for before a drop that
	// covers its path is never kept. The engine answers asynchronously and sends a note at once
	// (packages/core/src/mount/link.ts), so an answer made before a change can arrive after the note for it.
	ep       uint64
	dropLog  []dropRec
	logFloor uint64
	// Names answered "not there", all and AppleDouble (`._*`): printed at the end with MOSS_MOUNT_STATS=1.
	misses, missesAD atomic.Int64
	n                fsCounts
}

// fsCounts: print-only counters for CI's cost rows (MOSS_MOUNT_STATS=1, stats.go); they change nothing served.
type fsCounts struct {
	walks, walkPages, walkFirstNs, walkFirstMaxNs, walkNs, walkMaxNs atomic.Int64
	keptServed, verifierHits, verifierMisses, rewalks, folderChanged atomic.Int64
	siblingPages, siblingBusy, lockWaits, lockWaitNs                 atomic.Int64
}

func maxTo(a *atomic.Int64, v int64) {
	for o := a.Load(); v > o && !a.CompareAndSwap(o, v); o = a.Load() {
	}
}

// lock takes f.mu, counting the waits (MOSS_MOUNT_STATS=1).
func (f *linkFS) lock() {
	if !statsOn {
		f.mu.Lock()
		return
	}
	if f.mu.TryLock() {
		return
	}
	t := time.Now()
	f.mu.Lock()
	f.n.lockWaits.Add(1)
	f.n.lockWaitNs.Add(int64(time.Since(t)))
}

// statsLine: the counters, for stats.go's print at the helper's end.
func (f *linkFS) statsLine() string {
	ms := func(a *atomic.Int64) int64 { return a.Load() / int64(time.Millisecond) }
	n := &f.n
	return fmt.Sprintf("misses=%d appleDouble=%d walks=%d pages=%d firstPageMs=%d/max%d walkMs=%d/max%d keptServed=%d "+
		"verifierHits=%d verifierMisses=%d rewalks=%d folderChanged=%d siblingPages=%d siblingBusy=%d lockWaits=%d lockWaitMs=%d",
		f.misses.Load(), f.missesAD.Load(), n.walks.Load(), n.walkPages.Load(), ms(&n.walkFirstNs), ms(&n.walkFirstMaxNs),
		ms(&n.walkNs), ms(&n.walkMaxNs), n.keptServed.Load(), n.verifierHits.Load(), n.verifierMisses.Load(),
		n.rewalks.Load(), n.folderChanged.Load(), n.siblingPages.Load(), n.siblingBusy.Load(), n.lockWaits.Load(), ms(&n.lockWaitNs))
}

type dropRec struct {
	ep uint64
	p  string
	// A write's own answer through this mount (wrote): it overtakes answers asked before it, never another write's,
	// whose answers wrote orders itself.
	write bool
}

// dropsKept: the most drops remembered; an answer older than all of them is never kept.
const dropsKept = 4096

// epochNow: where the drops stand, taken before a request; its answer is kept only if staleLocked says no.
func (f *linkFS) epochNow() uint64 {
	f.lock()
	defer f.mu.Unlock()
	return f.ep
}

func (f *linkFS) logDropLocked(p string, write bool) {
	f.ep++
	f.dropLog = append(f.dropLog, dropRec{f.ep, p, write})
	if len(f.dropLog) > dropsKept {
		f.logFloor = f.dropLog[len(f.dropLog)-dropsKept-1].ep
		f.dropLog = append([]dropRec(nil), f.dropLog[len(f.dropLog)-dropsKept:]...)
	}
}

// staleLocked: whether a drop since `since` covers x (x itself, anything above it, or a name in it); `writes`: a
// write's own drop counts too.
func (f *linkFS) staleLocked(x string, since uint64, writes bool) bool {
	if since < f.logFloor {
		return true
	}
	for i := len(f.dropLog) - 1; i >= 0 && f.dropLog[i].ep > since; i-- {
		if f.dropLog[i].write && !writes {
			continue
		}
		p := f.dropLog[i].p
		if p == "" || x == p || strings.HasPrefix(x, p+"/") || x == parentOf(p) {
			return true
		}
	}
	return false
}

// miss counts a name answered "not there".
func (f *linkFS) miss(p string) {
	f.misses.Add(1)
	if strings.HasPrefix(path.Base("/"+p), "._") {
		f.missesAD.Add(1)
	}
}

func newLinkFS(l *link, short, long, entryTTL time.Duration, writable func() bool, watched bool) *linkFS {
	return &linkFS{l: l, uid: uint32(os.Getuid()), gid: uint32(os.Getgid()), short: short, long: long, writable: writable, attrs: map[string]cached{},
		data: map[string]cdata{}, pageWalks: map[string]*pageWalk{}, listed: map[string]listed{},
		watched: watched, entryTTL: entryTTL, dirs: map[string]keptDir{}, walks: map[*walkMark]struct{}{}}
}

// ttlLocked: the attribute lifetime that applies now.
func (f *linkFS) ttlLocked() time.Duration {
	if f.watched && f.long > 0 {
		return f.long
	}
	return f.short
}

func (f *linkFS) ttlNow() time.Duration {
	f.lock()
	defer f.mu.Unlock()
	return f.ttlLocked()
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

// put keeps an answer's attributes for p, unless a drop since its ask (`since`) covers p.
func (f *linkFS) put(p string, a mattr, since uint64) {
	f.lock()
	defer f.mu.Unlock()
	if f.ttlLocked() <= 0 || f.staleLocked(p, since, true) {
		return
	}
	f.attrs[p] = cached{a, time.Now()}
}

// wrote keeps the attributes a write answered with (its size and times as the far computer has them now), so the
// kernel's next questions about the file (WRITE's own attributes before and after, its GETATTR) are answered here, not
// by a round trip each: a write changes the file, never its folder's names, so the listing is kept. The data kept for a
// small file goes. Writes answer out of order (four at a time): an answer older than the one kept (a smaller size, no
// newer time) never replaces it.
func (f *linkFS) wrote(p string, a mattr, since uint64) {
	f.lock()
	defer f.mu.Unlock()
	stale := f.staleLocked(p, since, false)
	f.logDropLocked(p, true)
	f.dropDataLocked(p)
	// The folder's kept listing carries this file's size and times: it goes (its names don't change).
	f.dropDirLocked(parentOf(p))
	if f.ttlLocked() <= 0 || stale {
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
	f.lock()
	f.logDropLocked(p, false)
	delete(f.attrs, p)
	f.dropDataLocked(p)
	// A name that changed changes its folder's listing (a new or gone name) and, for a folder, its own.
	delete(f.listed, p)
	delete(f.listed, parentOf(p))
	f.dropDirLocked(p)
	f.dropDirLocked(parentOf(p))
	for _, k := range []string{p, parentOf(p)} {
		f.forgetWalkLocked(f.pageWalks[k])
		delete(f.pageWalks, k)
	}
	f.mu.Unlock()
}

func (f *linkFS) dropUnder(p string) {
	f.lock()
	f.logDropLocked(p, false)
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
	for k, pw := range f.pageWalks {
		if p == "" || k == p || strings.HasPrefix(k, p+"/") {
			f.forgetWalkLocked(pw)
			delete(f.pageWalks, k)
		}
	}
	f.forgetWalkLocked(f.pageWalks[parentOf(p)])
	delete(f.pageWalks, parentOf(p))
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
	f.lock()
	defer f.mu.Unlock()
	c, ok := f.attrs[p]
	if ok && time.Since(c.at) < f.ttlLocked() {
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
	f.lock()
	c, ok := f.attrs[p]
	ttl := f.ttlLocked()
	f.mu.Unlock()
	if ok && time.Since(c.at) < ttl {
		return c.a, nil
	}
	// Not kept: the folder's first listing page brings this name's attributes and its neighbours' in one round trip
	// (the kernel looks up a tree's names one by one; at most once per folder per 5 s). Attributes only: a stat never
	// needs a file's data, and each small file inlined is one more open and read on the other computer.
	if p != "" && ttl > 0 {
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
	since := f.epochNow()
	if err := f.l.call("mount.getattr", map[string]any{"path": p}, &r); err != nil {
		return mattr{}, err
	}
	if r.Attr == nil {
		f.miss(p)
		return mattr{}, syscall.ENOENT
	}
	f.put(p, *r.Attr, since)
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

// Sync waits for the holder, including when a previous write returned attributes we still have.
func (f *linkFS) Sync(name string) error {
	p, err := rel(name)
	if err != nil || p == "" {
		return pathErr("fsync", name, syscall.EINVAL)
	}
	if err := f.mustWrite("fsync", name); err != nil {
		return err
	}
	var result struct {
		OK bool `json:"ok"`
	}
	if err := f.l.call("mount.fsync", map[string]any{"path": p}, &result); err != nil {
		return pathErr("fsync", name, err)
	}
	if !result.OK {
		return pathErr("fsync", name, syscall.EIO)
	}
	return nil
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
	had := false
	if statsOn {
		f.lock()
		_, had = f.dirs[p]
		f.mu.Unlock()
	}
	if l := f.freshListing(p); l != nil {
		f.n.keptServed.Add(1)
		return l, nil
	}
	if had {
		f.n.rewalks.Add(1)
	}
	// The folder's attributes as of now, before the walk: kept with the listing, which is served only while they are
	// still the folder's (the NFS client files a listing under the folder's attributes sent beside it). go-nfs asks
	// for them in this same call anyway, so this costs no call of its own.
	dirA, dirErr := f.attr(p)
	start := time.Now()
	w := f.startWalk(p)
	defer f.endWalk(w)
	var out []os.FileInfo
	cookie := ""
	for {
		// Small files' data comes with every page: a program that lists a folder often reads its files next (grep -r),
		// and a call made anyway costs no more with it.
		page, next, err := f.readdirPage(p, cookie)
		if err != nil {
			return nil, pathErr("readdir", name, err)
		}
		if f.n.walkPages.Add(1); cookie == "" {
			d := int64(time.Since(start))
			f.n.walkFirstNs.Add(d)
			maxTo(&f.n.walkFirstMaxNs, d)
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
	f.keepDir(p, w, start, out, dirA, dirErr == nil)
	d := int64(time.Since(start))
	f.n.walks.Add(1)
	f.n.walkNs.Add(d)
	maxTo(&f.n.walkMaxNs, d)
	return out, nil
}

// ---- a folder's listing kept for the NFS client's pages (go-nfs's CachingHandler: handler.go)

type keptDir struct {
	list  []os.FileInfo
	names map[string]struct{} // by foldKey
	v     uint64
	at    time.Time
	// The folder's attributes when the walk began: the listing answers (its pages, a new listing, a miss) only
	// while the folder's attributes are still these (sameFolder).
	dirA mattr
}

func sameAttr(a, b mattr) bool {
	return a.ID == b.ID && a.Type == b.Type && a.Size == b.Size && a.MtimeMs == b.MtimeMs && a.CtimeMs == b.CtimeMs
}

// sameFolder: whether p's attributes now (kept while good, else asked for) are still `was`. A folder whose attributes
// changed (a name made or removed there, by anyone) has a listing newer than the one kept, and the NFS client would
// file the old listing under the new attributes, so a kept listing is served only after this says yes.
func (f *linkFS) sameFolder(p string, was mattr) bool {
	now, err := f.attr(p)
	return err == nil && sameAttr(now, was)
}

type walkMark struct {
	p     string
	stale bool
}

func (f *linkFS) startWalk(p string) *walkMark {
	w := &walkMark{p: p}
	f.lock()
	f.walks[w] = struct{}{}
	f.mu.Unlock()
	return w
}

func (f *linkFS) endWalk(w *walkMark) {
	f.lock()
	delete(f.walks, w)
	f.mu.Unlock()
}

// freshListing: a copy of p's kept listing while it is younger than the entry lifetime and the folder's attributes
// are still those of its walk; nil otherwise.
func (f *linkFS) freshListing(p string) []os.FileInfo {
	d, ok := f.listingFor(p)
	if !ok {
		return nil
	}
	return append([]os.FileInfo(nil), d.list...)
}

// listingFor: p's kept listing, checked against the folder's attributes now (dropped when they changed).
func (f *linkFS) listingFor(p string) (keptDir, bool) {
	f.lock()
	d, ok := f.dirs[p]
	fresh := ok && time.Since(d.at) < f.entryTTL
	f.mu.Unlock()
	if !fresh {
		return keptDir{}, false
	}
	if !f.sameFolder(p, d.dirA) {
		f.n.folderChanged.Add(1)
		f.lock()
		if cur, ok := f.dirs[p]; ok && cur.v == d.v && cur.at.Equal(d.at) {
			f.dropDirLocked(p)
		}
		f.mu.Unlock()
		return keptDir{}, false
	}
	return d, true
}

// At most this many listings and entries kept (beyond them, the expired go first, then all).
const keptDirsMax = 1024
const keptEntriesMax = 200_000

// keepDir keeps a whole listing of p (walked from `start`, its folder's attributes then `dirA`; not kept without them).
func (f *linkFS) keepDir(p string, w *walkMark, start time.Time, list []os.FileInfo, dirA mattr, haveA bool) {
	if f.entryTTL <= 0 || len(list) > keptEntriesMax || !haveA {
		return
	}
	kept := append([]os.FileInfo(nil), list...)
	v := verifierOf(p, kept)
	names := make(map[string]struct{}, len(kept))
	for _, c := range kept {
		names[foldKey(c.Name())] = struct{}{}
	}
	f.lock()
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
	f.dirs[p] = keptDir{kept, names, v, start, dirA}
	f.dirEntries += len(kept)
}

// keptListing: p's listing as the walk that made verifier v read it, while it is younger than the entry lifetime and
// nothing has dropped it; nil otherwise (go-nfs then walks again).
func (f *linkFS) keptListing(p string, v uint64) []os.FileInfo {
	d, ok := f.listingFor(p)
	if !ok || d.v != v {
		f.n.verifierMisses.Add(1)
		return nil
	}
	f.n.verifierHits.Add(1)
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

// readdirPage: one page of a folder's listing (at most 1,024 entries), its attributes kept, and small files' data
// inline, kept by stamp.
func (f *linkFS) readdirPage(p, cookie string) (dirPage, string, error) {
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
	// A first page may be the whole folder: then it is kept as the folder's listing, unless a drop overtook it.
	var w *walkMark
	start := time.Now()
	if cookie == "" && f.entryTTL > 0 {
		w = f.startWalk(p)
		defer f.endWalk(w)
	}
	since := f.epochNow()
	// The folder's attributes as kept before the ask: a whole folder in one page is kept with them (never without).
	dirA, haveA := f.attrKept(p)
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
		f.put(child, e.Attr, since)
		if e.Data != nil && e.Attr.Type == "file" {
			if d, err := base64.StdEncoding.DecodeString(*e.Data); err == nil && int64(len(d)) == e.Attr.Size {
				f.putData(child, e.Attr, d, since)
			}
		}
		out.infos = append(out.infos, &info{name: e.Name, a: e.Attr, uid: f.uid, gid: f.gid})
		out.names[e.Name] = struct{}{}
	}
	// The whole folder in one page: which names it has, as of now (a miss within the attribute lifetime needs no call).
	if cookie == "" && r.Cookie == "" && f.ttlNow() > 0 {
		f.lock()
		if len(f.listed) >= 4096 {
			f.listed = map[string]listed{}
		}
		// Only while the whole mount is watched: it answers misses, which the contract lets be kept only then.
		if f.watched && haveA && !f.staleLocked(p, since, true) {
			f.listed[p] = listed{out.names, time.Now(), dirA}
		}
		f.mu.Unlock()
		if w != nil {
			whole := append([]os.FileInfo(nil), out.infos...)
			sort.Slice(whole, func(i, j int) bool { return whole[i].Name() < whole[j].Name() })
			f.keepDir(p, w, start, whole, dirA, haveA)
		}
	}
	return out, r.Cookie, nil
}

type listed struct {
	names map[string]struct{}
	at    time.Time
	dirA  mattr // the folder's attributes when it was asked for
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
	// A whole listing, while its folder's attributes are still those it was walked under (listingFor): never a miss
	// from a listing older than the folder's attributes the client holds.
	if d, ok := f.listingFor(parent); ok {
		return !mayBeThere(name, d.names)
	}
	f.lock()
	l, ok := f.listed[parent]
	ok = ok && f.watched && time.Since(l.at) < f.ttlLocked()
	f.mu.Unlock()
	if !ok || !f.sameFolder(parent, l.dirA) {
		return false
	}
	folded := make(map[string]struct{}, len(l.names))
	for n := range l.names {
		folded[foldKey(n)] = struct{}{}
	}
	return !mayBeThere(name, folded)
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

func (f *linkFS) putData(p string, a mattr, b []byte, since uint64) {
	f.lock()
	defer f.mu.Unlock()
	if f.staleLocked(p, since, true) {
		return
	}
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
	f.lock()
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
	if ttl := f.ttlNow(); ttl > 0 && ttl < window {
		window = ttl
	}
	return window
}

// siblings: a name whose attributes aren't kept (the kernel looks up a tree's names one by one), or a small file about
// to be read whose data isn't kept: its folder's next listing page not yet asked for in this window, with small
// files' data inline, so the names beside it are known and the files beside it are read without a call each. A stat
// and the read after it share that one call per folder: `ls -la` of a large folder costs a call per page, not one
// per name, and a program reading every file of a tree (grep -r, a first `git status` re-hashing what the index's
// stat data, taken on the other computer, can't vouch for) a call per folder (per page of a large folder), not per
// file. A name the pages already brought this window (its data refused, too large or changed since; its attributes
// expired; or not there) is never asked for again here: it is asked for by itself. Whether a page was asked for now.
func (f *linkFS) siblings(p string) bool {
	parent, name := parentOf(p), path.Base("/"+p)
	window := f.siblingsWindow()
	f.lock()
	pw, ok := f.pageWalks[parent]
	if !ok || time.Since(pw.at) >= window {
		if len(f.pageWalks) >= 4096 {
			for k, old := range f.pageWalks {
				f.forgetWalkLocked(old)
				delete(f.pageWalks, k)
			}
		}
		f.forgetWalkLocked(pw)
		mark := &walkMark{p: parent}
		f.walks[mark] = struct{}{}
		pw = &pageWalk{at: time.Now(), names: map[string]struct{}{}, mark: mark}
		if c, ok := f.attrs[parent]; ok && time.Since(c.at) < f.ttlLocked() {
			pw.dirA, pw.haveA = c.a, true
		}
		f.pageWalks[parent] = pw
	}
	_, seen := pw.names[name]
	if seen || pw.done || pw.busy {
		if pw.busy && !seen {
			f.n.siblingBusy.Add(1)
		}
		f.mu.Unlock()
		return false
	}
	pw.busy = true
	cookie := pw.next
	f.mu.Unlock()
	asked := false
	// One page per ask: a program going through a folder in order reaches each page in turn; a late name asked for
	// first costs that one page and then its own call, never a walk of the whole folder.
	f.n.siblingPages.Add(1)
	page, next, err := f.readdirPage(parent, cookie)
	if err == nil {
		asked = true
		f.lock()
		for n := range page.names {
			pw.names[n] = struct{}{}
		}
		pw.infos = append(pw.infos, page.infos...)
		pw.next, pw.done = next, next == ""
		var whole []os.FileInfo
		if pw.done && cookie != "" && len(pw.infos) <= keptEntriesMax {
			// The last page of several: the whole folder, kept as its listing from the first page's ask.
			whole = append([]os.FileInfo(nil), pw.infos...)
		}
		mark, start, dirA, haveA := pw.mark, pw.at, pw.dirA, pw.haveA
		f.mu.Unlock()
		if whole != nil {
			sort.Slice(whole, func(i, j int) bool { return whole[i].Name() < whole[j].Name() })
			f.keepDir(parent, mark, start, whole, dirA, haveA)
		}
	}
	f.lock()
	pw.busy = false
	f.mu.Unlock()
	return asked
}

// pageWalk: a folder's listing pages asked for one at a time in one window: the next page's cookie ("" with done:
// none left), the names those pages brought, whether a fetch is under way, and every page's entries so far with the
// walk's mark (once the last page is in, the whole folder is kept as its listing, unless a drop overtook the walk).
type pageWalk struct {
	at    time.Time
	next  string
	done  bool
	busy  bool
	names map[string]struct{}
	infos []os.FileInfo
	mark  *walkMark
	// The folder's attributes as kept when its first page was asked for (the whole folder is kept only with them).
	dirA  mattr
	haveA bool
}

// forgetWalkLocked: a page walk that is dropped or replaced is never kept as a listing.
func (f *linkFS) forgetWalkLocked(pw *pageWalk) {
	if pw != nil && pw.mark != nil {
		pw.mark.stale = true
		delete(f.walks, pw.mark)
	}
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
		// Somewhere is no longer watched: from now on the short lifetimes everywhere (what was kept is good only as
		// long as they allow) and no miss kept, until the engine says the whole mount is watched again; what was kept
		// under the path goes now (the contract's mount.unwatched).
		f.lock()
		f.watched = false
		f.mu.Unlock()
		if json.Unmarshal(n.params, &v) == nil {
			f.dropUnder(v.Path)
		} else {
			f.dropUnder("")
		}
	case "mount.watching":
		// The whole mount is watched again: the long lifetimes apply from now, to what is asked for from now. What was
		// kept while unwatched may already be stale (a change no note reported), and a lifetime is checked when read,
		// so it all goes (a numbered drop: an answer on its way is not kept either).
		f.lock()
		f.watched = f.long > 0
		f.mu.Unlock()
		f.dropUnder("")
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
		var r readAnswer
		since := h.fs.epochNow()
		if err := h.fs.l.call("mount.read", map[string]any{"path": h.p, "offset": off + int64(done), "length": n}, &r); err != nil {
			return done, pathErr("read", h.name, err)
		}
		d0 := time.Now()
		d, err := r.bytes()
		if err != nil {
			return done, pathErr("read", h.name, syscall.EIO)
		}
		if traceOn {
			traceLine("readData decode %dus bytes %d", time.Since(d0).Microseconds(), len(d))
		}
		if r.Attr != nil {
			h.fs.put(h.p, *r.Attr, since)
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
		since := h.fs.epochNow()
		// The data is base64-encoded straight into the request's line (`writeParams`), the same line as before.
		err := h.fs.l.call("mount.write", &writeParams{path: h.p, offset: off + int64(done), data: b[done:end]}, &r)
		if err == nil && r.Attr != nil {
			h.fs.wrote(h.p, *r.Attr, since)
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

// readAnswer: a mount.read's answer. Its data, as the engine writes it first (`{"data":"<base64>",…}`), is taken from
// the line as it is and decoded once; the rest is read by encoding/json. Any other spelling (or data that isn't plain
// base64) is read whole by encoding/json, as before: the same answer either way.
type readAnswer struct {
	Data string `json:"data"`
	EOF  bool   `json:"eof"`
	Attr *mattr `json:"attr"`
	raw  []byte // the data's base64 as it came, when read from the line
}

var dataKey = []byte(`{"data":"`)

func (r *readAnswer) fromResult(result []byte) bool {
	if bytes.HasPrefix(result, dataKey) {
		end := bytes.IndexByte(result[len(dataKey):], '"')
		if end >= 0 {
			raw := result[len(dataKey) : len(dataKey)+end]
			after := result[len(dataKey)+end+1:]
			if bytes.IndexAny(raw, "\\\r") < 0 && len(after) > 0 && (after[0] == ',' || after[0] == '}') {
				rest := append([]byte{'{'}, bytes.TrimPrefix(after, []byte{','})...)
				var tail struct {
					Data *json.RawMessage `json:"data"` // a second "data" (encoding/json keeps the last): the old way
					EOF  bool             `json:"eof"`
					Attr *mattr           `json:"attr"`
				}
				if json.Unmarshal(rest, &tail) == nil && tail.Data == nil {
					*r = readAnswer{EOF: tail.EOF, Attr: tail.Attr, raw: raw}
					return true
				}
			}
		}
	}
	*r = readAnswer{}
	return json.Unmarshal(result, r) == nil
}

// bytes is the data decoded.
func (r *readAnswer) bytes() ([]byte, error) {
	if r.raw == nil {
		return base64.StdEncoding.DecodeString(r.Data)
	}
	d := make([]byte, base64.StdEncoding.DecodedLen(len(r.raw)))
	n, err := base64.StdEncoding.Decode(d, r.raw)
	return d[:n], err
}
