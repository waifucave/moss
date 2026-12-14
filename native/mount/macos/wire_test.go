package main

// The link's own spelling of its two large messages (link.go, fs.go): a mount.write's request line and a mount.read's
// answer are the same bytes, and read the same, as encoding/json made and read them before.

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestAWriteLineIsTheLineEncodingJSONMade(t *testing.T) {
	for _, c := range []struct {
		path   string
		offset int64
		data   []byte
	}{
		{"project/big.bin", 0, bytes.Repeat([]byte{0x62}, 1<<20)},
		{"a <b> & \"c\"/é .txt", 1 << 40, []byte{0, 1, 2, 0xff, 0xfe}},
		{"x", 3, nil},
		{"", 7, []byte("hello")},
	} {
		before, _ := json.Marshal(map[string]any{"path": c.path, "offset": c.offset, "data": base64.StdEncoding.EncodeToString(c.data)})
		line, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": uint64(12345678901), "method": "mount.write", "params": json.RawMessage(before)})
		line = append(line, '\n')
		w := &writeParams{path: c.path, offset: c.offset, data: c.data}
		if got := w.json(); !bytes.Equal(got, before) {
			t.Fatalf("params for %q: %q, not %q", c.path, got[:min(len(got), 120)], before[:min(len(before), 120)])
		}
		if got := requestLine(12345678901, "mount.write", w.json()); !bytes.Equal(got, line) {
			t.Fatalf("line for %q differs from encoding/json's", c.path)
		}
	}
	// Any other request's line too (the same function makes every line).
	p, _ := json.Marshal(map[string]any{"path": "a/b", "offset": 5, "length": 1 << 20})
	want, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": uint64(2), "method": "mount.read", "params": json.RawMessage(p)})
	if got := requestLine(2, "mount.read", p); !bytes.Equal(got, append(want, '\n')) {
		t.Fatalf("a read's line: %q, not %q", got, want)
	}
}

func TestAnAnswerAsTheEngineWritesItIsHandedOnWhole(t *testing.T) {
	id, result, ok := plainAnswer([]byte(`{"jsonrpc":"2.0","id":42,"result":{"data":"aGk=","eof":true}}`))
	if !ok || id != 42 || string(result) != `{"data":"aGk=","eof":true}` {
		t.Fatalf("got %v %d %q", ok, id, result)
	}
	for _, other := range []string{
		`{"jsonrpc":"2.0","id":42,"error":{"code":-32000,"message":"x","data":{"errno":"ENOENT"}}}`,
		`{"jsonrpc":"2.0","method":"mount.invalidate","params":{"paths":[],"all":true}}`,
		`{"id":42,"jsonrpc":"2.0","result":{}}`,
		`{"jsonrpc":"2.0","id":,"result":{}}`,
		`{"jsonrpc":"2.0","id":99999999999999999999,"result":{}}`,
		`{"jsonrpc":"2.0","id":4`,
		`{"jsonrpc":"2.0","id":4,"result":null}`,
		`{"jsonrpc":"2.0","id":4,"result":"x"}`,
		`{"jsonrpc":"2.0","id":4,"result":[1]}`,
		`{"jsonrpc":"2.0","id":04,"result":{}}`,
		`{"jsonrpc":"2.0","id":-4,"result":{}}`,
		`{"jsonrpc":"2.0", "id":4,"result":{}}`,
	} {
		if _, _, ok := plainAnswer([]byte(other)); ok {
			t.Fatalf("%q was taken as a plain answer", other)
		}
	}
}

func TestAReadsAnswerReadsAsEncodingJSONReadIt(t *testing.T) {
	data := bytes.Repeat([]byte{1, 2, 3, 250}, 1000)
	b64 := base64.StdEncoding.EncodeToString(data)
	largest := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7, 0xff}, 1<<19)) // a 1 MiB piece, the most asked for
	for _, result := range []string{
		// The engine's own spellings: an empty read, a read at the end of the file, the largest piece.
		`{"data":"","eof":true}`,
		`{"data":"` + b64[:12] + `","eof":true,"attr":{"id":"f1","type":"file","size":9,"mode":420,"mtimeMs":1,"ctimeMs":1}}`,
		`{"data":"` + largest + `","eof":false}`,
		`{"data":"` + b64 + `","eof":false,"attr":{"id":"f1","type":"file","size":4000,"mode":420,"mtimeMs":1,"ctimeMs":1,"nlink":1}}`,
		`{"data":"` + b64 + `","eof":true}`,
		`{"data":"` + b64 + `"}`,
		// Other spellings: read whole by encoding/json, the same answer.
		`{"eof":true,"data":"` + b64 + `"}`,
		`{"data":"` + b64[:8] + `\/` + b64[10:] + `","eof":true}`,
		`{"data":"` + b64[:8] + `\u0041` + b64[9:] + `","eof":true}`,
		"{\"data\":\"" + b64[:8] + "\r" + b64[8:] + "\",\"eof\":true}", // a raw CR: not JSON, refused as before
		`{"data":"` + b64[:8] + `","data":"` + b64[8:16] + `","eof":true}`,
		`{"data":"` + b64[:8] + `","DATA":"` + b64[8:16] + `"}`,
		`{"data":null,"eof":true}`,
		`null`,
	} {
		var fast readAnswer
		read := fast.fromResult([]byte(result))
		var slow struct {
			Data string `json:"data"`
			EOF  bool   `json:"eof"`
			Attr *mattr `json:"attr"`
		}
		if err := json.Unmarshal([]byte(result), &slow); (err == nil) != read {
			t.Fatalf("%q...: read %v, encoding/json %v", result[:min(len(result), 40)], read, err)
		} else if err != nil {
			continue
		}
		got, gerr := fast.bytes()
		want, werr := base64.StdEncoding.DecodeString(slow.Data)
		if (gerr == nil) != (werr == nil) || !bytes.Equal(got, want) || fast.EOF != slow.EOF || (fast.Attr == nil) != (slow.Attr == nil) || (fast.Attr != nil && *fast.Attr != *slow.Attr) {
			t.Fatalf("%q...: read differently (%v %v)", result[:min(len(result), 40)], gerr, werr)
		}
	}
	// Not JSON at all, or not base64: refused (EIO), as before.
	var r readAnswer
	if r.fromResult([]byte(`{"data":"aGk=","eof":tru}`)) {
		t.Fatal("a broken answer was read")
	}
}

// Through a link, each answer form reads as it read before: the engine's spelling by the new path, any other the old way.
func TestEachAnswerFormReadsThroughALinkAsBefore(t *testing.T) {
	helper, engine := net.Pipe()
	defer engine.Close()
	var notes []string
	was := applyNote
	applyNote = func(n note) { notes = append(notes, n.method) }
	defer func() { applyNote = was }()
	l := startLink(helper, bufio.NewReader(helper), 5*time.Second, 4)
	r := bufio.NewReader(engine)
	// answer answers the next request with lines; %d in a line is the request's id.
	answer := func(lines ...string) {
		go func() {
			line, err := r.ReadBytes('\n')
			if err != nil {
				return
			}
			var m struct {
				ID uint64 `json:"id"`
			}
			_ = json.Unmarshal(line, &m)
			for _, s := range lines {
				_, _ = engine.Write([]byte(strings.ReplaceAll(s, "%d", jsonID(m.ID)) + "\n"))
			}
		}()
	}
	data := base64.StdEncoding.EncodeToString([]byte("hello"))
	for _, c := range []struct {
		name  string
		lines []string
		want  string
		err   error
	}{
		{"the engine's spelling", []string{`{"jsonrpc":"2.0","id":%d,"result":{"data":"` + data + `","eof":true}}`}, "hello", nil},
		{"an empty read", []string{`{"jsonrpc":"2.0","id":%d,"result":{"data":"","eof":true}}`}, "", nil},
		{"a key after the result", []string{`{"jsonrpc":"2.0","id":%d,"result":{"data":"` + data + `"},"x":1}`}, "hello", nil},
		{"an error after the result", []string{`{"jsonrpc":"2.0","id":%d,"result":{"data":"` + data + `"},"error":{"code":-32000,"message":"m","data":{"errno":"ENOENT"}}}`}, "", syscall.ENOENT},
		{"an error answer", []string{`{"jsonrpc":"2.0","id":%d,"error":{"code":-32000,"message":"m","data":{"errno":"EACCES"}}}`}, "", syscall.EACCES},
		{"keys in another order", []string{`{"id":%d,"jsonrpc":"2.0","result":{"data":"` + data + `"}}`}, "hello", nil},
		{"a null result", []string{`{"jsonrpc":"2.0","id":%d,"result":null}`}, "", nil},
		{"a note before the answer", []string{`{"jsonrpc":"2.0","method":"mount.invalidate","params":{"paths":[],"all":true}}`, `{"jsonrpc":"2.0","id":%d,"result":{"data":"` + data + `"}}`}, "hello", nil},
		{"data not base64", []string{`{"jsonrpc":"2.0","id":%d,"result":{"data":"@@@@"}}`}, "", errEIO},
	} {
		answer(c.lines...)
		var got readAnswer
		err := l.call("mount.read", map[string]any{"path": "f", "offset": 0, "length": 5}, &got)
		if err == nil {
			b, derr := got.bytes()
			if derr != nil {
				err = errEIO
			} else if string(b) != c.want {
				t.Fatalf("%s: read %q", c.name, b)
			}
		}
		if !errors.Is(err, c.err) && !(c.err == errEIO && err != nil) {
			t.Fatalf("%s: %v, not %v", c.name, err, c.err)
		}
	}
	if len(notes) != 1 {
		t.Fatalf("notes applied: %d", len(notes))
	}
	// A call that reads no result: any answer is a yes, as before; a result handed on is checked whole.
	answer(`{"jsonrpc":"2.0","id":%d,"result":"ok"}`)
	if err := l.call("mount.release", map[string]any{"path": "f"}, nil); err != nil {
		t.Fatalf("a bare result: %v", err)
	}
	answer(`{"jsonrpc":"2.0","id":%d,"result":{"a":1},"x":2}`)
	if err := l.call("mount.release", map[string]any{"path": "f"}, nil); err != nil {
		t.Fatalf("a key after the result: %v", err)
	}
	// A lost link still gives EIO.
	engine.Close()
	if err := l.call("mount.read", map[string]any{"path": "f"}, &readAnswer{}); err != syscall.EIO {
		t.Fatalf("a lost link: %v", err)
	}
}

// errEIO marks a case whose answer must not read (EIO from the call or from the data's decode).
var errEIO = errors.New("EIO")

func jsonID(id uint64) string { b, _ := json.Marshal(id); return string(b) }
