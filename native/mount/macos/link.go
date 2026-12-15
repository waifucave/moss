package main

// The mount link to the engine (packages/protocol/src/mount.ts): NDJSON JSON-RPC 2.0 over the Unix socket the engine
// listens on for this one mount. Requests go out concurrently (at most the hello's `inflight`), answers come back in
// any order matched by id, and every call is bounded by the helper's deadline: no answer by then is EIO. Never
// retried here: a request that timed out may still have been carried out on the holder.

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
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
	// line: the whole line, when the result was handed on unscanned (`plainAnswer`); a result that does not read is
	// read again from it the old way, so every spelling reads as encoding/json read it.
	line []byte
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
	linkReads = &countedReader{Reader: c}
	r := bufio.NewReaderSize(linkReads, 1<<20)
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
	var counted *countedReader
	if traceOn {
		counted = linkReads
	}
	for {
		reads0 := 0
		if counted != nil {
			reads0 = counted.reads
		}
		raw, err := readLine(r)
		if err != nil {
			return
		}
		reads := 0
		if counted != nil {
			reads = counted.reads - reads0
		}
		p0 := time.Time{}
		if traceOn && len(raw) >= traceAnswerMin {
			p0 = time.Now()
		}
		// An answer as the engine writes it (`{"jsonrpc":"2.0","id":N,"result":…}`): its result handed on as it is, not
		// scanned twice (the caller's unmarshal reads it, and checks it whole); anything else is parsed here as before.
		if id, result, ok := plainAnswer(raw); ok {
			if !p0.IsZero() {
				traceLine("link answer parse %dus bytes %d reads %d", time.Since(p0).Microseconds(), len(raw), reads)
			}
			l.pmu.Lock()
			ch := l.pending[id]
			delete(l.pending, id)
			l.pmu.Unlock()
			if ch != nil {
				ch <- answer{result: result, line: raw}
			}
			continue
		}
		var m message
		if json.Unmarshal(raw, &m) != nil {
			continue
		}
		if !p0.IsZero() {
			traceLine("link answer parse %dus bytes %d reads %d", time.Since(p0).Microseconds(), len(raw), reads)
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
	var p []byte
	var err error
	if w, ok := params.(*writeParams); ok {
		p = w.json()
	} else if p, err = json.Marshal(params); err != nil {
		return syscall.EINVAL
	}
	line := requestLine(id, method, p)
	if traceOn {
		tr.made, tr.size = time.Now(), len(line)
	}
	l.wmu.Lock()
	_ = l.c.SetWriteDeadline(until)
	_, werr := l.c.Write(line)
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
		if out == nil && a.line == nil {
			return nil // as before: a result nobody reads, parsed with its line
		}
		if decodeResult(a.result, out) {
			return nil
		}
		if a.line == nil {
			return syscall.EIO
		}
		// Handed on unscanned and it did not read (a key after the result, say): the line read whole, as before.
		var m message
		if json.Unmarshal(a.line, &m) != nil || m.ID == nil {
			return syscall.EIO
		}
		if m.Error != nil {
			return errnoFrom(m.Error)
		}
		if out != nil && !decodeResult(m.Result, out) {
			return syscall.EIO
		}
		return nil
	case <-time.After(time.Until(until)):
		l.pmu.Lock()
		delete(l.pending, id)
		l.pmu.Unlock()
		return syscall.EIO
	}
}

// ---- the wire's own spelling, without JSON's scanning of a megabyte that needs none (base64 has nothing to escape).
// Each line is byte for byte the line encoding/json made for the same message (a test holds it): no protocol change.

// requestLine is `{"id":N,"jsonrpc":"2.0","method":M,"params":P}` and its newline, as json.Marshal of that map with
// `params` a json.RawMessage writes it (its keys in order; P already compact, as json.Marshal made it).
func requestLine(id uint64, method string, params []byte) []byte {
	m, _ := json.Marshal(method)
	line := make([]byte, 0, len(params)+len(m)+48)
	line = append(line, `{"id":`...)
	line = strconv.AppendUint(line, id, 10)
	line = append(line, `,"jsonrpc":"2.0","method":`...)
	line = append(line, m...)
	line = append(line, `,"params":`...)
	line = append(line, params...)
	line = append(line, '}', '\n')
	return line
}

// writeParams: a mount.write's params, written as json.Marshal writes `{"data":…,"offset":…,"path":…}` (a map's keys
// in order), the data base64-encoded straight into the line.
type writeParams struct {
	path   string
	offset int64
	data   []byte
}

func (w *writeParams) json() []byte {
	p, _ := json.Marshal(w.path)
	out := make([]byte, 0, base64.StdEncoding.EncodedLen(len(w.data))+len(p)+48)
	out = append(out, `{"data":"`...)
	n := len(out)
	out = out[:n+base64.StdEncoding.EncodedLen(len(w.data))]
	base64.StdEncoding.Encode(out[n:], w.data)
	out = append(out, `","offset":`...)
	out = strconv.AppendInt(out, w.offset, 10)
	out = append(out, `,"path":`...)
	out = append(out, p...)
	return append(out, '}')
}

var answerHead = []byte(`{"jsonrpc":"2.0","id":`)
var resultKey = []byte(`,"result":`)

// plainAnswer reads an answer as the engine writes it (JSON.stringify of `{jsonrpc, id, result}`): its id and its
// result as they are. Anything else (an error, a note, another spelling) is not one: the reader parses it as before.
func plainAnswer(raw []byte) (uint64, json.RawMessage, bool) {
	if !bytes.HasPrefix(raw, answerHead) || len(raw) < len(answerHead)+len(resultKey)+3 || raw[len(raw)-1] != '}' {
		return 0, nil, false
	}
	i := len(answerHead)
	j := i
	for j < len(raw) && raw[j] >= '0' && raw[j] <= '9' {
		j++
	}
	if j == i || j-i > 19 || (raw[i] == '0' && j-i > 1) || !bytes.HasPrefix(raw[j:], resultKey) {
		return 0, nil, false
	}
	id, err := strconv.ParseUint(string(raw[i:j]), 10, 64)
	if err != nil {
		return 0, nil, false
	}
	result := raw[j+len(resultKey) : len(raw)-1]
	if len(result) == 0 || result[0] != '{' {
		// Only an object is handed on as it is (a null or a bare value goes the old way, read as it always was).
		return 0, nil, false
	}
	return id, json.RawMessage(result), true
}

// decodeResult reads a call's result into out (nil: only checked whole, for a result handed on unscanned).
func decodeResult(result json.RawMessage, out any) bool {
	if f, ok := out.(plainResult); ok {
		return f.fromResult(result)
	}
	if out != nil {
		return json.Unmarshal(result, out) == nil
	}
	return json.Valid(result)
}

// plainResult: a call's answer that reads its own result (a read's piece), checking it whole as json.Unmarshal would.
type plainResult interface {
	fromResult(result []byte) bool
}

// countedReader counts the socket reads under the link's buffered reader (print-only: under --trace, how many reads a
// large answer took to arrive). Only the link's one reading goroutine reads it.
type countedReader struct {
	io.Reader
	reads int
}

func (c *countedReader) Read(p []byte) (int, error) {
	c.reads++
	return c.Reader.Read(p)
}

// linkReads is the counted reader the hello made under the link's buffered reader (the helper has one link). The
// count between two lines is the socket reads the later line took to arrive, give or take what the 1 MiB buffer
// already held.
var linkReads *countedReader
