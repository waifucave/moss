// davd serves one folder of the runner over WebDAV on the loopback address, for the probe
// (spikes/fs-mount-probe): the same stand-in for the far computer as nfsd. It logs every request
// with its Range header and the bytes it sent, so the probe can say whether the OS client fetched a
// whole file to read part of it. Announces {"port":…,"ctl":…}; ctl serves /stats, /reset, /delay?ms=N.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/net/webdav"
)

type counter struct {
	http.ResponseWriter
	n      int64
	status int
}

func (c *counter) WriteHeader(s int) { c.status = s; c.ResponseWriter.WriteHeader(s) }
func (c *counter) Write(p []byte) (int, error) {
	n, err := c.ResponseWriter.Write(p)
	c.n += int64(n)
	return n, err
}

type entry struct {
	Method string `json:"method"`
	Path   string `json:"path"`
	Range  string `json:"range,omitempty"`
	Status int    `json:"status"`
	Sent   int64  `json:"sent"`
	Got    int64  `json:"got"`
}

func main() {
	root := flag.String("root", "", "the folder to serve")
	delay := flag.Duration("delay", 0, "added to every request")
	flag.Parse()
	if *root == "" {
		flag.Usage()
		os.Exit(2)
	}
	var delayNs atomic.Int64
	delayNs.Store(int64(*delay))
	var mu sync.Mutex
	var log1 []entry
	var sent, got atomic.Int64
	dav := &webdav.Handler{FileSystem: webdav.Dir(*root), LockSystem: webdav.NewMemLS()}
	srv := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if d := delayNs.Load(); d > 0 {
			time.Sleep(time.Duration(d))
		}
		c := &counter{ResponseWriter: w, status: 200}
		dav.ServeHTTP(c, r)
		sent.Add(c.n)
		if r.ContentLength > 0 {
			got.Add(r.ContentLength)
		}
		mu.Lock()
		if len(log1) < 20000 {
			log1 = append(log1, entry{r.Method, r.URL.Path, r.Header.Get("Range"), c.status, c.n, r.ContentLength})
		}
		mu.Unlock()
	})
	ctl, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/stats", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		methods := map[string]int{}
		for _, e := range log1 {
			methods[e.Method]++
		}
		tail := log1
		if len(tail) > 60 {
			tail = tail[len(tail)-60:]
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"sentBytes": sent.Load(), "gotBytes": got.Load(), "requests": len(log1), "methods": methods, "last": tail})
	})
	mux.HandleFunc("/reset", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		log1 = nil
		mu.Unlock()
		sent.Store(0)
		got.Store(0)
		fmt.Fprintln(w, "{}")
	})
	mux.HandleFunc("/delay", func(w http.ResponseWriter, r *http.Request) {
		ms, _ := strconv.Atoi(r.URL.Query().Get("ms"))
		delayNs.Store(int64(time.Duration(ms) * time.Millisecond))
		fmt.Fprintln(w, "{}")
	})
	go func() { _ = http.Serve(ctl, mux) }()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	fmt.Printf("{\"port\":%d,\"ctl\":%d,\"pid\":%d}\n", l.Addr().(*net.TCPAddr).Port, ctl.Addr().(*net.TCPAddr).Port, os.Getpid())
	log.Fatal(http.Serve(l, srv))
}
