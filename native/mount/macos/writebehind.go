package main

// Write-behind (lane MNM, the Mac's write speed): a WRITE the kernel sends UNSTABLE is answered at once and sent on to
// the other computer here, at most wbSends at a time and wbBound bytes waiting; COMMIT (the kernel's close and fsync)
// answers only once every write of the file has landed. The kernel resends what wasn't committed when the verifier
// changes; the verifier is this process's (go-nfs's Server.ID), and a helper's mount never outlives it.
//
// A write that fails on the other computer changes the verifier and puts the file in write-through until it is
// truncated, removed or renamed over: its writes go straight to the other computer and are answered with the real
// result. The macOS client drops a failed COMMIT's error with the buffer (nfs_bio.c: NB_ERROR, then nfs_buf_release
// invalidates it), but a changed verifier keeps the buffer dirty and makes it write it again (STALEWRITEVERF,
// nfs_buf_check_write_verifier); a failed WRITE is the error its close and fsync return (NWRITEERR). So a lost write
// is sent again, and if the other computer still refuses it the command's close or fsync fails: never reported whole.
//
// What a program reads is what it wrote: a read of a file with writes still waiting waits for them; its size is
// answered through them (the largest end written); truncate, rename, remove, chmod and times wait for them first; a
// write that overlaps one still waiting waits for it, so two writes of the same bytes land in the order sent.

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var errWriteThrough = errors.New("written through")

const (
	wbSends = 4        // at once to the other computer: its slots for one computer's file calls (tree/service.ts)
	wbBound = 16 << 20 // bytes waiting at most; a write beyond it waits (the kernel waits for its answer)
)

type wbRange struct{ off, end int64 }

type wbFile struct {
	waiting map[int]wbRange // the writes not yet landed, by number
	end     int64           // the largest end of a write not yet landed
	err     error           // the first failure: the file is written through until truncated, removed or renamed over
}

type writeBehind struct {
	mu    sync.Mutex
	cond  *sync.Cond
	bytes int64
	next  int
	files map[string]*wbFile
	epoch uint64 // the verifier's change count: one more for each file whose write failed
	sends chan struct{}
	send  func(p string, off int64, b []byte) error
	// Counts for the helper's "served:" line: the writes taken, the time they waited to be taken (the bound or an
	// overlap), the sends and their time, the most at once, and the failures.
	taken, waitNs, sent, sendNs, failed atomic.Int64
	inFlight, mostInFlight              atomic.Int64
}

func newWriteBehind(send func(p string, off int64, b []byte) error) *writeBehind {
	w := &writeBehind{files: map[string]*wbFile{}, sends: make(chan struct{}, wbSends), send: send}
	w.cond = sync.NewCond(&w.mu)
	return w
}

func overlaps(f *wbFile, off, end int64) bool {
	for _, r := range f.waiting {
		if r.off < end && off < r.end {
			return true
		}
	}
	return false
}

// failure is p's kept failure, if a write of it failed.
func (w *writeBehind) failure(p string) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if f := w.files[p]; f != nil {
		return f.err
	}
	return nil
}

// write queues b at off for p (copied), waiting while the bound is reached or a write of the same bytes waits, and
// answers the verifier epoch it was taken under. A file whose write failed is written through: errWriteThrough.
func (w *writeBehind) write(p string, off int64, b []byte) (uint64, error) {
	n := int64(len(b))
	end := off + n
	data := append([]byte(nil), b...)
	t0 := time.Now()
	w.mu.Lock()
	for {
		f := w.files[p]
		if f != nil && f.err != nil {
			w.mu.Unlock()
			return 0, errWriteThrough
		}
		if (w.bytes == 0 || w.bytes+n <= wbBound) && (f == nil || !overlaps(f, off, end)) {
			break
		}
		w.cond.Wait()
	}
	f := w.files[p]
	if f == nil {
		f = &wbFile{waiting: map[int]wbRange{}}
		w.files[p] = f
	}
	id := w.next
	w.next++
	f.waiting[id] = wbRange{off, end}
	if end > f.end {
		f.end = end
	}
	w.bytes += n
	epoch := w.epoch
	w.mu.Unlock()
	w.taken.Add(1)
	w.waitNs.Add(int64(time.Since(t0)))
	go func() {
		w.sends <- struct{}{}
		k := w.inFlight.Add(1)
		for m := w.mostInFlight.Load(); k > m && !w.mostInFlight.CompareAndSwap(m, k); m = w.mostInFlight.Load() {
		}
		t1 := time.Now()
		err := w.send(p, off, data)
		w.sendNs.Add(int64(time.Since(t1)))
		w.sent.Add(1)
		w.inFlight.Add(-1)
		<-w.sends
		w.mu.Lock()
		w.bytes -= n
		if g := w.files[p]; g != nil {
			delete(g.waiting, id)
			if err != nil && g.err == nil {
				g.err = err
				w.epoch++
				w.failed.Add(1)
				fmt.Fprintf(os.Stderr, "moss-mount: a write kept behind failed (%q at %d): %v; the verifier changed (the client writes again what it had not committed) and the file is written through until it is truncated or removed\n", p, off, err)
			}
			g.end = 0
			for _, r := range g.waiting {
				if r.end > g.end {
					g.end = r.end
				}
			}
			if len(g.waiting) == 0 && g.err == nil {
				delete(w.files, p)
			}
		}
		w.cond.Broadcast()
		w.mu.Unlock()
	}()
	return epoch, nil
}

// verifier is the current epoch: a COMMIT's answer (after its file's writes landed) and a stable write's.
func (w *writeBehind) verifier() uint64 {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.epoch
}

func under(k, p string) bool { return p == "" || k == p || strings.HasPrefix(k, p+"/") }

// flush waits until no write of p, or of anything under it, is waiting.
func (w *writeBehind) flush(p string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for {
		busy := false
		for k, f := range w.files {
			if under(k, p) && len(f.waiting) > 0 {
				busy = true
				break
			}
		}
		if !busy {
			return
		}
		w.cond.Wait()
	}
}

// commit waits for p's writes and answers the verifier epoch: a changed one if one of them failed.
func (w *writeBehind) commit(p string) uint64 {
	w.flush(p)
	return w.verifier()
}

// forget ends write-through of p and of everything under it (truncated, removed, or a name renamed over), once
// their writes landed.
func (w *writeBehind) forget(p string) {
	w.flush(p)
	w.mu.Lock()
	defer w.mu.Unlock()
	for k, f := range w.files {
		if under(k, p) && len(f.waiting) == 0 {
			delete(w.files, k)
		}
	}
}

// moved carries write-through from one name to another (a rename, after its writes landed); the new name's own is
// dropped (renamed over).
func (w *writeBehind) moved(from, to string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	delete(w.files, to)
	if f := w.files[from]; f != nil && len(f.waiting) == 0 {
		delete(w.files, from)
		if f.err != nil {
			w.files[to] = f
		}
	}
}

// pendingEnd is the largest end of p's writes still waiting (0 when none): its size is answered through them.
func (w *writeBehind) pendingEnd(p string) int64 {
	w.mu.Lock()
	defer w.mu.Unlock()
	if f := w.files[p]; f != nil {
		return f.end
	}
	return 0
}

// line is the helper's "served:" part for writes kept behind (empty before the first).
func (w *writeBehind) line() string {
	t, s := w.taken.Load(), w.sent.Load()
	if t == 0 {
		return ""
	}
	l := fmt.Sprintf("kept behind %d x waited %d ms", t, w.waitNs.Load()/t/int64(time.Millisecond))
	if s > 0 {
		l += fmt.Sprintf(", sent %d x %d ms, at most %d at once", s, w.sendNs.Load()/s/int64(time.Millisecond), w.mostInFlight.Load())
	}
	if f := w.failed.Load(); f > 0 {
		l += fmt.Sprintf(", %d file(s) failed", f)
	}
	return l
}
