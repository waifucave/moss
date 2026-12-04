package main

// Write-behind (lane MNM, the Mac's write speed): a WRITE the kernel sends UNSTABLE is answered at once and sent on to
// the other computer here, at most wbSends at a time and wbBound bytes waiting; COMMIT (the kernel's close and fsync)
// answers only once every write of the file has landed, with the first failure if one failed, so a program learns of
// a lost write at close or fsync, never "whole" when it isn't. The kernel resends what wasn't committed when the
// verifier changes; the verifier is this process's (go-nfs's Server.ID), and a helper's mount never outlives it.
//
// What a program reads is what it wrote: a read of a file with writes still waiting waits for them; its size is
// answered through them (the largest end written); truncate, rename, remove, chmod and times wait for them first; a
// write that overlaps one still waiting waits for it, so two writes of the same bytes land in the order sent.

import (
	"strings"
	"sync"
)

const (
	wbSends = 4        // at once to the other computer: its slots for one computer's file calls (tree/service.ts)
	wbBound = 16 << 20 // bytes waiting at most; a write beyond it waits (the kernel waits for its answer)
)

type wbRange struct{ off, end int64 }

type wbFile struct {
	waiting map[int]wbRange // the writes not yet landed, by number
	end     int64           // the largest end of a write not yet landed
	err     error           // the first failure since the last COMMIT
}

type writeBehind struct {
	mu    sync.Mutex
	cond  *sync.Cond
	bytes int64
	next  int
	files map[string]*wbFile
	sends chan struct{}
	send  func(p string, off int64, b []byte) error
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

// write queues b at off for p (copied), waiting while the bound is reached or a write of the same bytes waits.
func (w *writeBehind) write(p string, off int64, b []byte) {
	n := int64(len(b))
	end := off + n
	data := append([]byte(nil), b...)
	w.mu.Lock()
	for {
		f := w.files[p]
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
	w.mu.Unlock()
	go func() {
		w.sends <- struct{}{}
		err := w.send(p, off, data)
		<-w.sends
		w.mu.Lock()
		w.bytes -= n
		if g := w.files[p]; g != nil {
			delete(g.waiting, id)
			if err != nil && g.err == nil {
				g.err = err
			}
			if len(g.waiting) == 0 {
				g.end = 0
				if g.err == nil {
					delete(w.files, p)
				}
			} else {
				g.end = 0
				for _, r := range g.waiting {
					if r.end > g.end {
						g.end = r.end
					}
				}
			}
		}
		w.cond.Broadcast()
		w.mu.Unlock()
	}()
}

func under(k, p string) bool { return p == "" || k == p || strings.HasPrefix(k, p+"/") }

// flush waits until no write of p, or of anything under it, is waiting. The failures stay for COMMIT.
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

// commit waits for p's writes and answers the first failure since the last commit (then forgets it).
func (w *writeBehind) commit(p string) error {
	w.flush(p)
	w.mu.Lock()
	defer w.mu.Unlock()
	f := w.files[p]
	if f == nil {
		return nil
	}
	err := f.err
	f.err = nil
	if len(f.waiting) == 0 {
		delete(w.files, p)
	}
	return err
}

// moved carries a failure not yet committed from one name to another (a rename after its writes landed).
func (w *writeBehind) moved(from, to string) {
	w.mu.Lock()
	defer w.mu.Unlock()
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
