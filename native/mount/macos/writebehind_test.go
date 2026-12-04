package main

import (
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// A far computer that keeps each write's bytes by offset, takes `delay` a write, and fails writes at offsets in `fail`.
type farFile struct {
	mu      sync.Mutex
	data    map[string][]byte
	order   []int64
	delay   time.Duration
	fail    map[int64]bool
	at, max atomic.Int32
}

func (f *farFile) send(p string, off int64, b []byte) error {
	n := f.at.Add(1)
	for {
		m := f.max.Load()
		if n <= m || f.max.CompareAndSwap(m, n) {
			break
		}
	}
	defer f.at.Add(-1)
	time.Sleep(f.delay)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.fail[off] {
		return errors.New("refused")
	}
	f.data[fmt.Sprintf("%s@%d", p, off)] = append([]byte(nil), b...)
	f.order = append(f.order, off)
	return nil
}

func newFar(delay time.Duration) *farFile {
	return &farFile{data: map[string][]byte{}, fail: map[int64]bool{}, delay: delay}
}

func TestWritesKeptBehindLandBeforeCommitAnswers(t *testing.T) {
	far := newFar(20 * time.Millisecond)
	w := newWriteBehind(far.send)
	for i := int64(0); i < 12; i++ {
		_, _ = w.write("a.bin", i*10, []byte("0123456789"))
	}
	w.commit("a.bin")
	if len(far.data) != 12 {
		t.Fatalf("landed %d of 12 writes when COMMIT answered", len(far.data))
	}
	if m := far.max.Load(); m > wbSends || m < 2 {
		t.Fatalf("at most %d writes at once, want 2..%d", m, wbSends)
	}
	if w.pendingEnd("a.bin") != 0 {
		t.Fatal("a file with nothing waiting still answers a size through writes")
	}
}

func TestAFailedWriteChangesTheVerifierAndWritesTheFileThrough(t *testing.T) {
	far := newFar(time.Millisecond)
	far.fail[20] = true
	w := newWriteBehind(far.send)
	var taken []uint64
	for i := int64(0); i < 5; i++ {
		e, err := w.write("a.bin", i*10, []byte("0123456789"))
		if err != nil {
			t.Fatalf("write %d: %v", i, err)
		}
		taken = append(taken, e)
	}
	got := w.commit("a.bin")
	for _, e := range taken {
		if e == got {
			t.Fatal("COMMIT answered the verifier a write was taken under though one failed: the client would keep it as written")
		}
	}
	if _, err := w.write("a.bin", 20, []byte("0123456789")); err != errWriteThrough {
		t.Fatalf("the client's write again of the failed file was kept behind (%v): its error would be lost", err)
	}
	if e, err := w.write("b.bin", 0, []byte("x")); err != nil || e != got {
		t.Fatalf("another file is kept behind under the new verifier: %d %v (want %d)", e, err, got)
	}
	if w.commit("b.bin") != got {
		t.Fatal("a file whose writes landed answers a changed verifier")
	}
	w.forget("a.bin")
	if _, err := w.write("a.bin", 0, []byte("x")); err != nil {
		t.Fatalf("after a truncate the file is kept behind again: %v", err)
	}
}

func TestARenameCarriesTheFailure(t *testing.T) {
	far := newFar(time.Millisecond)
	far.fail[0] = true
	w := newWriteBehind(far.send)
	_, _ = w.write("a.bin", 0, []byte("x"))
	w.flush("a.bin")
	w.moved("a.bin", "b.bin")
	if w.failure("a.bin") != nil || w.failure("b.bin") == nil {
		t.Fatal("write-through did not move with the file")
	}
}

func TestTheSameBytesLandInTheOrderSent(t *testing.T) {
	far := newFar(5 * time.Millisecond)
	w := newWriteBehind(far.send)
	_, _ = w.write("a.bin", 0, []byte("first"))
	_, _ = w.write("a.bin", 2, []byte("second")) // overlaps the first: waits for it
	w.flush("a.bin")
	if len(far.order) != 2 || far.order[0] != 0 || far.order[1] != 2 {
		t.Fatalf("landed in the order %v, want [0 2]", far.order)
	}
}

func TestSizeIsAnsweredThroughWritesStillWaiting(t *testing.T) {
	far := newFar(50 * time.Millisecond)
	w := newWriteBehind(far.send)
	_, _ = w.write("a.bin", 100, []byte("0123456789"))
	if e := w.pendingEnd("a.bin"); e != 110 {
		t.Fatalf("size through the waiting write %d, want 110", e)
	}
	w.flush("a.bin")
	if e := w.pendingEnd("a.bin"); e != 0 {
		t.Fatalf("after the flush %d, want 0", e)
	}
}

func TestTheBoundMakesAWriteWait(t *testing.T) {
	far := newFar(30 * time.Millisecond)
	w := newWriteBehind(far.send)
	big := make([]byte, wbBound/2+1)
	_, _ = w.write("a.bin", 0, big)
	_, _ = w.write("a.bin", int64(len(big)), big) // over the bound with the first waiting: waits for it to land
	far.mu.Lock()
	landed := len(far.data)
	far.mu.Unlock()
	if landed < 1 {
		t.Fatal("a write past the bound was taken before the first landed")
	}
	w.flush("a.bin")
}

func TestFlushOfAFolderWaitsForEverythingUnderIt(t *testing.T) {
	far := newFar(20 * time.Millisecond)
	w := newWriteBehind(far.send)
	_, _ = w.write("d/x.bin", 0, []byte("x"))
	_, _ = w.write("d/e/y.bin", 0, []byte("y"))
	_, _ = w.write("other.bin", 0, []byte("z"))
	w.flush("d")
	far.mu.Lock()
	defer far.mu.Unlock()
	if len(far.data) < 2 {
		t.Fatalf("flush of d returned with %d writes landed", len(far.data))
	}
}
