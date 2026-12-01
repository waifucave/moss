// nfsd serves one folder of the runner as an NFSv3 export on the loopback address, for the probe
// (spikes/fs-mount-probe). It stands for "the other computer": the folder is the far disk, -delay is
// the link's round trip per operation. It prints one line for the process that started it:
//
//	{"port":49823,"export":"/<one-time token>","ctl":49824}
//
// The export lets exactly one MOUNT in, with that path (as S6's helper did). ctl serves GET /stats,
// POST /reset and POST /delay?ms=N on 127.0.0.1.
package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"strconv"
	"sync/atomic"
	"time"

	billy "github.com/go-git/go-billy/v5"
	nfs "github.com/willscott/go-nfs"
	nfshelper "github.com/willscott/go-nfs/helpers"

	"fsprobe/slowfs"
)

type gate struct {
	nfs.Handler
	path    string
	mounted atomic.Bool
	refused atomic.Int64
}

func (g *gate) Mount(ctx context.Context, conn net.Conn, req nfs.MountRequest) (nfs.MountStatus, billy.Filesystem, []nfs.AuthFlavor) {
	if subtle.ConstantTimeCompare(req.Dirpath, []byte(g.path)) != 1 || !g.mounted.CompareAndSwap(false, true) {
		g.refused.Add(1)
		return nfs.MountStatusErrAcces, nil, nil
	}
	return g.Handler.Mount(ctx, conn, req)
}

func main() {
	root := flag.String("root", "", "the folder to serve (the far computer's disk)")
	delay := flag.Duration("delay", 0, "added to every operation (the link's round trip)")
	open := flag.Bool("open", false, "accept any MOUNT path, any number of times (to show what an ungated export allows)")
	flag.Parse()
	if *root == "" {
		flag.Usage()
		os.Exit(2)
	}
	fsys := slowfs.New(*root)
	fsys.DelayNs.Store(int64(*delay))
	tok := make([]byte, 16)
	_, _ = rand.Read(tok)
	g := &gate{Handler: nfshelper.NewNullAuthHandler(fsys), path: "/" + base64.RawURLEncoding.EncodeToString(tok)}
	var h nfs.Handler = g
	if *open {
		h = nfshelper.NewNullAuthHandler(fsys)
	}

	ctl, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/stats", func(w http.ResponseWriter, r *http.Request) {
		s := fsys.Stats.Snapshot()
		s["mounted"] = g.mounted.Load()
		s["mountsRefused"] = g.refused.Load()
		s["delayMs"] = time.Duration(fsys.DelayNs.Load()).Milliseconds()
		_ = json.NewEncoder(w).Encode(s)
	})
	mux.HandleFunc("/reset", func(w http.ResponseWriter, r *http.Request) { fsys.Stats.Reset(); fmt.Fprintln(w, "{}") })
	mux.HandleFunc("/delay", func(w http.ResponseWriter, r *http.Request) {
		ms, _ := strconv.Atoi(r.URL.Query().Get("ms"))
		fsys.DelayNs.Store(int64(time.Duration(ms) * time.Millisecond))
		fmt.Fprintln(w, "{}")
	})
	go func() { _ = http.Serve(ctl, mux) }()

	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	export := g.path
	if *open {
		export = "/"
	}
	fmt.Printf("{\"port\":%d,\"export\":%q,\"ctl\":%d,\"pid\":%d}\n", l.Addr().(*net.TCPAddr).Port, export, ctl.Addr().(*net.TCPAddr).Port, os.Getpid())
	log.Fatal(nfs.Serve(l, nfshelper.NewCachingHandler(h, 1<<20)))
}
