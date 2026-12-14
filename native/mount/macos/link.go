package main

// The mount link to the engine (packages/protocol/src/mount.ts): NDJSON JSON-RPC 2.0 over the Unix socket the engine
// listens on for this one mount. Requests go out concurrently (at most the hello's `inflight`), answers come back in
// any order matched by id, and every call is bounded by the helper's deadline: no answer by then is EIO. Never
// retried here: a request that timed out may still have been carried out on the holder.

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const lineMax = 8 << 20

// traceAnswerMin: the smallest line from the engine whose parse is traced (a read's piece).
const traceAnswerMin = 256 << 10

type rpcError struct {
	Data struct {
		Errno string `json:"errno"`
	} `json:"data"`
}

type message struct {
	ID     *uint64         `json:"id,omitempty"`
	Method string          `json:"method,omitempty"`
	Params json.RawMessage `json:"params,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  *rpcError       `json:"error,omitempty"`
}

type answer struct {
	result json.RawMessage
	err    error
}

type note struct {
	method string
	params json.RawMessage
}

type link struct {
	c        net.Conn
	wmu      sync.Mutex
	pmu      sync.Mutex
	pending  map[uint64]chan answer
	next     atomic.Uint64
	closed   atomic.Bool
	deadline time.Duration
	slots    chan struct{}
	done     chan struct{}
}

var errnoOf = map[string]syscall.Errno{
	"ENOENT": syscall.ENOENT, "EEXIST": syscall.EEXIST, "EACCES": syscall.EACCES, "EPERM": syscall.EPERM,
	"EROFS": syscall.EROFS, "ENOTDIR": syscall.ENOTDIR, "EISDIR": syscall.EISDIR, "ENOTEMPTY": syscall.ENOTEMPTY,
	"EINVAL": syscall.EINVAL, "EFBIG": syscall.EFBIG, "EXDEV": syscall.EXDEV, "ENOSPC": syscall.ENOSPC,
	"EIO": syscall.EIO, "ETIMEDOUT": syscall.ETIMEDOUT, "ENOTSUP": syscall.ENOTSUP, "ESTALE": syscall.ESTALE,
	"ENAMETOOLONG": syscall.ENAMETOOLONG, "ELOOP": syscall.ELOOP,
}

func errnoFrom(e *rpcError) error {
	if n, ok := errnoOf[e.Data.Errno]; ok {
		return n
	}
	return syscall.EIO
}

// helloOn sends the hello on a fresh connection and reads its answer, before anything else runs.
func helloOn(c net.Conn, token string, deadline time.Duration) (json.RawMessage, *bufio.Reader, error) {
	params, _ := json.Marshal(map[string]any{
		"protocol": map[string]int{"major": 1, "minor": 3}, "token": token, "os": "macos", "mechanism": "nfs3",
	})
	line, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 0, "method": "mount.hello", "params": json.RawMessage(params)})
	_ = c.SetDeadline(time.Now().Add(deadline))
	if _, err := c.Write(append(line, '\n')); err != nil {
		return nil, nil, fmt.Errorf("the hello: %w", err)
	}
	r := bufio.NewReaderSize(c, 1<<20)
	raw, err := readLine(r)
	if err != nil {
		return nil, nil, fmt.Errorf("the hello's answer: %w", err)
	}
	_ = c.SetDeadline(time.Time{})
	var m message
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, nil, fmt.Errorf("the hello's answer: %w", err)
	}
	if m.Error != nil {
		return nil, nil, fmt.Errorf("the engine refused the hello (%s)", m.Error.Data.Errno)
	}
	return m.Result, r, nil
}

func readLine(r *bufio.Reader) ([]byte, error) {
	var out []byte
	for {
		chunk, more, err := r.ReadLine()
		if err != nil {
			return nil, err
		}
		out = append(out, chunk...)
		if len(out) > lineMax {
			return nil, errors.New("a line past the limit")
		}
		if !more {
			return out, nil
		}
	}
}

func startLink(c net.Conn, r *bufio.Reader, deadline time.Duration, inflight int) *link {
	if inflight < 1 || inflight > 256 {
		inflight = 32
	}
	l := &link{c: c, pending: map[uint64]chan answer{}, deadline: deadline, slots: make(chan struct{}, inflight), done: make(chan struct{})}
	l.next.Store(1)
	go l.read(r)
	return l
}

func (l *link) read(r *bufio.Reader) {
	defer func() {
		l.closed.Store(true)
		l.pmu.Lock()
		for id, ch := range l.pending {
			ch <- answer{err: syscall.EIO}
			delete(l.pending, id)
		}
		l.pmu.Unlock()
		close(l.done)
	}()
	for {
		raw, err := readLine(r)
		if err != nil {
			return
		}
		var m message
		p0 := time.Time{}
		if traceOn && len(raw) >= traceAnswerMin {
			p0 = time.Now()
		}
		if json.Unmarshal(raw, &m) != nil {
			continue
		}
		if !p0.IsZero() {
			traceLine("link answer parse %dus bytes %d", time.Since(p0).Microseconds(), len(raw))
		}
		if m.ID != nil {
			l.pmu.Lock()
			ch := l.pending[*m.ID]
			delete(l.pending, *m.ID)
			l.pmu.Unlock()
			if ch != nil {
				if m.Error != nil {
					ch <- answer{err: errnoFrom(m.Error)}
				} else {
					ch <- answer{result: m.Result}
				}
			}
			continue
		}
		// Notes are applied in order, before any later answer is handed out (the contract's mount.unwatched rule).
		applyNote(note{m.Method, m.Params})
	}
}

// applyNote is set by main once the file system exists.
var applyNote = func(note) {}

// call sends one request and waits for its answer, within the deadline (waiting for a slot included).
func (l *link) call(method string, params any, out any) error {
	if l.closed.Load() {
		return syscall.EIO
	}
	asked := time.Now()
	until := asked.Add(l.deadline)
	select {
	case l.slots <- struct{}{}:
	case <-time.After(l.deadline):
		return syscall.EIO
	}
	defer func() { <-l.slots }()
	// The trace (`--trace`, CI's rows only): this call's slot wait, its line made, written, the wait for its answer and
	// the answer's unmarshal, printed when it ends.
	var tr struct {
		slot, made, sent, answered time.Time
		size, answer               int
	}
	if traceOn {
		tr.slot = time.Now()
		defer func() {
			if tr.answered.IsZero() {
				return
			}
			traceLine("link %s end %d slot %dus marshal %dus write %dus wait %dus unmarshal %dus bytes %d answer %d", method, time.Now().UnixMilli(),
				tr.slot.Sub(asked).Microseconds(), tr.made.Sub(tr.slot).Microseconds(), tr.sent.Sub(tr.made).Microseconds(),
				tr.answered.Sub(tr.sent).Microseconds(), time.Since(tr.answered).Microseconds(), tr.size, tr.answer)
		}()
	}
	if statsOn {
		statsSlotWait(time.Since(asked))
		began := statsCallBegin()
		defer statsCallEnd(method, params, began)
	}
	id := l.next.Add(1)
	ch := make(chan answer, 1)
	l.pmu.Lock()
	l.pending[id] = ch
	l.pmu.Unlock()
	p, err := json.Marshal(params)
	if err != nil {
		return syscall.EINVAL
	}
	line, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": json.RawMessage(p)})
	if traceOn {
		tr.made, tr.size = time.Now(), len(line)+1
	}
	l.wmu.Lock()
	_ = l.c.SetWriteDeadline(until)
	_, werr := l.c.Write(append(line, '\n'))
	l.wmu.Unlock()
	if werr != nil {
		// Part of a line may have gone: the link can't frame anything after it; it ends, and the mount with it.
		l.c.Close()
		return syscall.EIO
	}
	if traceOn {
		tr.sent = time.Now()
	}
	select {
	case a := <-ch:
		if traceOn {
			tr.answered, tr.answer = time.Now(), len(a.result)
		}
		if a.err != nil {
			return a.err
		}
		if out != nil {
			if json.Unmarshal(a.result, out) != nil {
				return syscall.EIO
			}
		}
		return nil
	case <-time.After(time.Until(until)):
		l.pmu.Lock()
		delete(l.pending, id)
		l.pmu.Unlock()
		return syscall.EIO
	}
}
