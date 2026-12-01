//go:build linux

// fused mounts one folder of the runner with FUSE (go-fuse's loopback), for the probe
// (spikes/fs-mount-probe): the same stand-in for the far computer as nfsd, with -delay added to
// every request the kernel sends. Two ways to mount:
//
//   - through fuse3's setuid fusermount3 (the default): the mount is in the caller's mount namespace;
//   - -direct: mount(2) itself, no fusermount3, which works only where the process holds
//     CAP_SYS_ADMIN over its mount namespace (inside `unshare -Urm`): then only that namespace sees it.
//
// Announces {"ctl":…,"mnt":…} once mounted; ctl serves /stats, /reset, /delay?ms=N on 127.0.0.1.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/hanwen/go-fuse/v2/fs"
	"github.com/hanwen/go-fuse/v2/fuse"
)

type counts struct {
	mu   sync.Mutex
	ops  map[string]int64
	read atomic.Int64
	wrote atomic.Int64
}

type slow struct {
	fuse.RawFileSystem
	d *atomic.Int64
	c *counts
	// own: when set, every node is reported as owned by this user and group (the namespace's own ids), never by
	// whatever the far disk says. The kernel refuses a write into a folder whose owner it can't map into the
	// mount's user namespace (EACCES), so a far owner outside the namespace's one-id map breaks every write.
	own *fuse.Owner
}

func (s slow) entry(st fuse.Status, o *fuse.EntryOut) fuse.Status {
	if s.own != nil && st == fuse.OK {
		o.Attr.Owner = *s.own
	}
	return st
}
func (s slow) attr(st fuse.Status, o *fuse.AttrOut) fuse.Status {
	if s.own != nil && st == fuse.OK {
		o.Attr.Owner = *s.own
	}
	return st
}

func (s slow) w(op string) {
	s.c.mu.Lock()
	s.c.ops[op]++
	s.c.mu.Unlock()
	if d := s.d.Load(); d > 0 {
		time.Sleep(time.Duration(d))
	}
}

func (s slow) Lookup(c <-chan struct{}, h *fuse.InHeader, n string, o *fuse.EntryOut) fuse.Status {
	s.w("lookup")
	return s.entry(s.RawFileSystem.Lookup(c, h, n, o), o)
}
func (s slow) GetAttr(c <-chan struct{}, i *fuse.GetAttrIn, o *fuse.AttrOut) fuse.Status {
	s.w("getattr")
	return s.attr(s.RawFileSystem.GetAttr(c, i, o), o)
}
func (s slow) SetAttr(c <-chan struct{}, i *fuse.SetAttrIn, o *fuse.AttrOut) fuse.Status {
	s.w("setattr")
	return s.attr(s.RawFileSystem.SetAttr(c, i, o), o)
}
func (s slow) Mkdir(c <-chan struct{}, i *fuse.MkdirIn, n string, o *fuse.EntryOut) fuse.Status {
	s.w("mkdir")
	return s.entry(s.RawFileSystem.Mkdir(c, i, n, o), o)
}
func (s slow) Unlink(c <-chan struct{}, h *fuse.InHeader, n string) fuse.Status {
	s.w("unlink")
	return s.RawFileSystem.Unlink(c, h, n)
}
func (s slow) Rmdir(c <-chan struct{}, h *fuse.InHeader, n string) fuse.Status {
	s.w("rmdir")
	return s.RawFileSystem.Rmdir(c, h, n)
}
func (s slow) Rename(c <-chan struct{}, i *fuse.RenameIn, a, b string) fuse.Status {
	s.w("rename")
	return s.RawFileSystem.Rename(c, i, a, b)
}
func (s slow) Link(c <-chan struct{}, i *fuse.LinkIn, n string, o *fuse.EntryOut) fuse.Status {
	s.w("link")
	return s.entry(s.RawFileSystem.Link(c, i, n, o), o)
}
func (s slow) Symlink(c <-chan struct{}, h *fuse.InHeader, to, n string, o *fuse.EntryOut) fuse.Status {
	s.w("symlink")
	return s.entry(s.RawFileSystem.Symlink(c, h, to, n, o), o)
}
func (s slow) Readlink(c <-chan struct{}, h *fuse.InHeader) ([]byte, fuse.Status) {
	s.w("readlink")
	return s.RawFileSystem.Readlink(c, h)
}
func (s slow) Create(c <-chan struct{}, i *fuse.CreateIn, n string, o *fuse.CreateOut) fuse.Status {
	s.w("create")
	return s.entry(s.RawFileSystem.Create(c, i, n, o), &o.EntryOut)
}
func (s slow) Open(c <-chan struct{}, i *fuse.OpenIn, o *fuse.OpenOut) fuse.Status {
	s.w("open")
	return s.RawFileSystem.Open(c, i, o)
}
func (s slow) Read(c <-chan struct{}, i *fuse.ReadIn, buf []byte) (fuse.ReadResult, fuse.Status) {
	s.w("read")
	r, st := s.RawFileSystem.Read(c, i, buf)
	if r != nil {
		s.c.read.Add(int64(r.Size()))
	}
	return r, st
}
func (s slow) Write(c <-chan struct{}, i *fuse.WriteIn, data []byte) (uint32, fuse.Status) {
	s.w("write")
	n, st := s.RawFileSystem.Write(c, i, data)
	s.c.wrote.Add(int64(n))
	return n, st
}
func (s slow) Writev(c <-chan struct{}, i *fuse.WriteIn, data [][]byte) (uint32, fuse.Status) {
	s.w("write")
	n, st := s.RawFileSystem.Writev(c, i, data)
	s.c.wrote.Add(int64(n))
	return n, st
}
func (s slow) OpenDir(c <-chan struct{}, i *fuse.OpenIn, o *fuse.OpenOut) fuse.Status {
	s.w("opendir")
	return s.RawFileSystem.OpenDir(c, i, o)
}
func (s slow) ReadDir(c <-chan struct{}, i *fuse.ReadIn, o *fuse.DirEntryList) fuse.Status {
	s.w("readdir")
	return s.RawFileSystem.ReadDir(c, i, o)
}
func (s slow) ReadDirPlus(c <-chan struct{}, i *fuse.ReadIn, o *fuse.DirEntryList) fuse.Status {
	s.w("readdirplus")
	return s.RawFileSystem.ReadDirPlus(c, i, o)
}
func (s slow) Statx(c <-chan struct{}, i *fuse.StatxIn, o *fuse.StatxOut) fuse.Status {
	s.w("statx")
	st := s.RawFileSystem.Statx(c, i, o)
	if s.own != nil && st == fuse.OK {
		o.Statx.Uid, o.Statx.Gid = s.own.Uid, s.own.Gid
	}
	return st
}
func (s slow) StatFs(c <-chan struct{}, h *fuse.InHeader, o *fuse.StatfsOut) fuse.Status {
	s.w("statfs")
	return s.RawFileSystem.StatFs(c, h, o)
}

func main() {
	root := flag.String("root", "", "the folder to serve")
	mnt := flag.String("mnt", "", "where to mount it")
	delay := flag.Duration("delay", 0, "added to every request")
	direct := flag.Bool("direct", false, "mount(2) directly (inside a user+mount namespace), never fusermount3")
	opts := flag.String("o", "", "comma-separated mount options (noexec,nosuid,nodev,…)")
	ttl := flag.Duration("ttl", time.Second, "kernel entry and attribute cache time")
	ns := flag.Bool("ns", false, "launcher: make a user + mount namespace of our own, mount there by mount(2), run the command after -- in it, unmount when it ends")
	nsmap := flag.String("nsmap", "self", "the namespace's one-id map: self (uid->same uid, CAP_SYS_ADMIN kept by an ambient capability for the mount only) or root (uid->0)")
	owner := flag.Bool("owner", false, "report every node as owned by this process's own uid and gid")
	debug := flag.Bool("debug", false, "log every kernel request and its answer to stderr")
	statRoot := flag.Bool("statroot", false, "stat the mount root once mounted, before the command: the kernel's root inode starts with owner 0, which a self-mapped namespace can't name, until a GETATTR replaces it")
	flag.Parse()
	if *root == "" || *mnt == "" {
		flag.Usage()
		os.Exit(2)
	}
	if *ns && os.Getenv("FSP_NS_CHILD") != "1" {
		os.Exit(enterNamespace(*nsmap))
	}
	if *ns {
		*direct = true
	}
	lroot, err := fs.NewLoopbackRoot(*root)
	if err != nil {
		log.Fatal(err)
	}
	t := *ttl
	o := &fs.Options{EntryTimeout: &t, AttrTimeout: &t, NegativeTimeout: &t}
	o.MountOptions = fuse.MountOptions{FsName: "fsprobe", Name: "fsprobe", DirectMount: *direct, DirectMountStrict: *direct, Debug: *debug}
	var flags uintptr
	for _, x := range strings.Split(*opts, ",") {
		switch x {
		case "":
		case "noexec":
			flags |= syscall.MS_NOEXEC
		case "nosuid":
			flags |= syscall.MS_NOSUID
		case "nodev":
			flags |= syscall.MS_NODEV
		}
		if x != "" {
			o.MountOptions.Options = append(o.MountOptions.Options, x)
		}
	}
	if *direct {
		o.MountOptions.DirectMountFlags = flags
		o.MountOptions.Options = nil
	}
	var d atomic.Int64
	d.Store(int64(*delay))
	c := &counts{ops: map[string]int64{}}
	raw := slow{RawFileSystem: fs.NewNodeFS(lroot, o), d: &d, c: c}
	if *owner {
		raw.own = &fuse.Owner{Uid: uint32(os.Getuid()), Gid: uint32(os.Getgid())}
		// READDIRPLUS entries would carry the far owners; with it off the kernel takes attributes from LOOKUP.
		o.MountOptions.DisableReadDirPlus = true
	}
	srv, err := fuse.NewServer(raw, *mnt, &o.MountOptions)
	if err != nil {
		fmt.Printf("{\"error\":%q}\n", err.Error())
		os.Exit(1)
	}
	go srv.Serve()
	if err := srv.WaitMount(); err != nil {
		fmt.Printf("{\"error\":%q}\n", err.Error())
		os.Exit(1)
	}

	ctl, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/stats", func(w http.ResponseWriter, r *http.Request) {
		c.mu.Lock()
		ops := map[string]int64{}
		for k, v := range c.ops {
			ops[k] = v
		}
		c.mu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]any{"ops": ops, "readBytes": c.read.Load(), "writeBytes": c.wrote.Load(), "delayMs": time.Duration(d.Load()).Milliseconds()})
	})
	mux.HandleFunc("/reset", func(w http.ResponseWriter, r *http.Request) {
		c.mu.Lock()
		c.ops = map[string]int64{}
		c.mu.Unlock()
		c.read.Store(0)
		c.wrote.Store(0)
		fmt.Fprintln(w, "{}")
	})
	mux.HandleFunc("/delay", func(w http.ResponseWriter, r *http.Request) {
		ms, _ := strconv.Atoi(r.URL.Query().Get("ms"))
		d.Store(int64(time.Duration(ms) * time.Millisecond))
		fmt.Fprintln(w, "{}")
	})
	go func() { _ = http.Serve(ctl, mux) }()
	fmt.Printf("{\"ctl\":%d,\"mnt\":%q,\"pid\":%d}\n", ctl.Addr().(*net.TCPAddr).Port, *mnt, os.Getpid())

	if *ns {
		if *statRoot {
			if _, err := os.Stat(*mnt); err != nil {
				fmt.Fprintf(os.Stderr, "fused: stat of the mount root: %v\n", err)
			}
		}
		os.Exit(runInside(srv, flag.Args()))
	}

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-sig
		_ = srv.Unmount()
		os.Exit(0)
	}()
	srv.Wait()
}
