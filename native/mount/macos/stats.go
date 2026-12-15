package main

// Print-only measures for CI's cost rows (MOSS_MOUNT_STATS=1; never set in production): every mount-link call's
// method, path, start and end; how the calls overlapped (the time with at least one in flight, the most at once, the
// waits for a slot); and the NFS procedures the kernel asked for, with the ones that took 2 ms or more on the timeline.
// Nothing here changes what is asked for or served.

import (
	"fmt"
	"io"
	"os"
	"runtime"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	nfs "github.com/willscott/go-nfs"
)

var statsOn = os.Getenv("MOSS_MOUNT_STATS") == "1"

// traceOn (`--trace`, which the engine passes only under its test trace seam; never in production): one line per NFS
// procedure, per mount-link call and per piece's data decoded or encoded, while the helper lives, so CI's large-file row
// can split each command's time by hop. Durations, sizes, counts and procedure or method names only: never a path or
// data. The engine forwards them into its log as `mount trace: … helper …`.
var traceOn bool

func traceLine(format string, a ...any) {
	fmt.Fprintf(os.Stderr, "moss-mount trace: "+format+"\n", a...)
}

// statsTraceMax: the most timeline lines kept (calls and slow NFS procedures together).
const statsTraceMax = 1500

type traceRec struct {
	link       bool
	what, path string
	start, end time.Duration
}

type statsState struct {
	mu          sync.Mutex
	t0          time.Time
	trace       []traceRec
	dropped     int
	calls       int
	sum         time.Duration
	inflight    int
	maxInflight int
	busySince   time.Time
	busy        time.Duration
	slotWaits   int
	slotWait    time.Duration
	nfsN        [nfs.NFSProcedureCommit + 1]int64
	nfsTime     [nfs.NFSProcedureCommit + 1]time.Duration
	nfsSlow     [nfs.NFSProcedureCommit + 1]int64
	nfsWhole    [nfs.NFSProcedureCommit + 1]time.Duration
}

var st statsState

// statsStart: the timeline's zero (the mount is ready), and the NFS server's hook (for the stats, the trace or both).
func statsStart() {
	if !statsOn && !traceOn {
		return
	}
	st.mu.Lock()
	st.t0 = time.Now()
	st.mu.Unlock()
	nfs.Served = func(proc uint32, start time.Time, d, whole time.Duration) {
		if proc > uint32(nfs.NFSProcedureCommit) {
			return
		}
		if traceOn {
			// Its end (ms since the epoch), its whole time from the request read to the reply handed on (a slot's wait
			// included), and its handling alone.
			traceLine("nfs %s end %d whole %dus handled %dus", nfs.NFSProcedure(proc).String(), time.Now().UnixMilli(), whole.Microseconds(), d.Microseconds())
		}
		if !statsOn {
			return
		}
		st.mu.Lock()
		defer st.mu.Unlock()
		st.nfsN[proc]++
		st.nfsTime[proc] += d
		st.nfsWhole[proc] += whole
		if d >= 2*time.Millisecond {
			st.nfsSlow[proc]++
			st.keepLocked(traceRec{false, nfs.NFSProcedure(proc).String(), "", start.Sub(st.t0), start.Add(d).Sub(st.t0)})
		}
	}
}

func (s *statsState) keepLocked(r traceRec) {
	if len(s.trace) >= statsTraceMax {
		s.dropped++
		return
	}
	s.trace = append(s.trace, r)
}

// statsSlotWait: a call waited this long for one of the link's slots.
func statsSlotWait(d time.Duration) {
	if !statsOn || d < time.Millisecond {
		return
	}
	st.mu.Lock()
	st.slotWaits++
	st.slotWait += d
	st.mu.Unlock()
}

// statsCallBegin: a call is on its way; its end is statsCallEnd's.
func statsCallBegin() time.Time {
	now := time.Now()
	st.mu.Lock()
	if st.inflight == 0 {
		st.busySince = now
	}
	st.inflight++
	if st.inflight > st.maxInflight {
		st.maxInflight = st.inflight
	}
	st.mu.Unlock()
	return now
}

func statsCallEnd(method string, params any, start time.Time) {
	now := time.Now()
	p := ""
	if w, ok := params.(*writeParams); ok {
		p = "/" + w.path
	} else if m, ok := params.(map[string]any); ok {
		if s, ok := m["path"].(string); ok {
			p = "/" + s
		} else if s, ok := m["from"].(string); ok {
			p = "/" + s
		}
		if _, ok := m["cookie"]; ok {
			p += " (a later page)"
		}
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	st.calls++
	st.sum += now.Sub(start)
	st.inflight--
	if st.inflight == 0 {
		st.busy += now.Sub(st.busySince)
	}
	if !st.t0.IsZero() {
		st.keepLocked(traceRec{true, strings.TrimPrefix(method, "mount."), p, start.Sub(st.t0), now.Sub(st.t0)})
	}
}

// statsPrint writes the measures at the helper's end: the link's calls, the NFS procedures, the file system's own
// counters (fsLine), then the timeline in start order.
func statsPrint(w io.Writer, fsLine string) {
	if !statsOn {
		return
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	ms := func(d time.Duration) int64 { return d.Milliseconds() }
	fmt.Fprintf(w, "moss-mount stats: link calls=%d sumMs=%d busyMs=%d maxInflight=%d slotWaits=%d slotWaitMs=%d\n",
		st.calls, ms(st.sum), ms(st.busy), st.maxInflight, st.slotWaits, ms(st.slotWait))
	parts := []string{}
	for p := nfs.NFSProcedureNull; p <= nfs.NFSProcedureCommit; p++ {
		if n := st.nfsN[p]; n > 0 {
			parts = append(parts, fmt.Sprintf("%s=%d/%dus/whole%dus/%dslow", p, n, st.nfsTime[p].Microseconds(), st.nfsWhole[p].Microseconds(), st.nfsSlow[p]))
		}
	}
	fmt.Fprintf(w, "moss-mount stats: nfs %s\n", strings.Join(parts, " "))
	// The helper's own CPU and memory over its life: a cost the kernel's client waits on without any call in flight.
	var ru syscall.Rusage
	_ = syscall.Getrusage(syscall.RUSAGE_SELF, &ru)
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	fmt.Fprintf(w, "moss-mount stats: cpu userMs=%d sysMs=%d gc=%d gcPauseUs=%d allocMB=%d heapMB=%d\n",
		ru.Utime.Sec*1000+int64(ru.Utime.Usec)/1000, ru.Stime.Sec*1000+int64(ru.Stime.Usec)/1000, m.NumGC,
		m.PauseTotalNs/1000, m.TotalAlloc>>20, m.HeapInuse>>20)
	if fsLine != "" {
		fmt.Fprintf(w, "moss-mount stats: fs %s\n", fsLine)
	}
	sort.SliceStable(st.trace, func(i, j int) bool { return st.trace[i].start < st.trace[j].start })
	for _, r := range st.trace {
		kind := "nfs "
		if r.link {
			kind = "link"
		}
		fmt.Fprintf(w, "moss-mount trace: %s %6d..%6d %4dms %s%s\n", kind, ms(r.start), ms(r.end), ms(r.end-r.start), r.what, r.path)
	}
	if st.dropped > 0 {
		fmt.Fprintf(w, "moss-mount trace: %d more not kept\n", st.dropped)
	}
}
