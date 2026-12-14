package main

// The link's own spelling of its two large messages (link.go, fs.go): a mount.write's request line and a mount.read's
// answer are the same bytes, and read the same, as encoding/json made and read them before.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"testing"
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
	} {
		if _, _, ok := plainAnswer([]byte(other)); ok {
			t.Fatalf("%q was taken as a plain answer", other)
		}
	}
}

func TestAReadsAnswerReadsAsEncodingJSONReadIt(t *testing.T) {
	data := bytes.Repeat([]byte{1, 2, 3, 250}, 1000)
	b64 := base64.StdEncoding.EncodeToString(data)
	for _, result := range []string{
		`{"data":"` + b64 + `","eof":false,"attr":{"id":"f1","type":"file","size":4000,"mode":420,"mtimeMs":1,"ctimeMs":1,"nlink":1}}`,
		`{"data":"` + b64 + `","eof":true}`,
		`{"data":"` + b64 + `"}`,
		// Other spellings: read whole by encoding/json, the same answer.
		`{"eof":true,"data":"` + b64 + `"}`,
		`{"data":"` + b64[:8] + `\/` + b64[10:] + `","eof":true}`,
	} {
		var fast readAnswer
		if !fast.fromResult([]byte(result)) {
			t.Fatalf("%q... not read", result[:40])
		}
		var slow struct {
			Data string `json:"data"`
			EOF  bool   `json:"eof"`
			Attr *mattr `json:"attr"`
		}
		if err := json.Unmarshal([]byte(result), &slow); err != nil {
			t.Fatal(err)
		}
		got, gerr := fast.bytes()
		want, werr := base64.StdEncoding.DecodeString(slow.Data)
		if (gerr == nil) != (werr == nil) || !bytes.Equal(got, want) || fast.EOF != slow.EOF || (fast.Attr == nil) != (slow.Attr == nil) || (fast.Attr != nil && *fast.Attr != *slow.Attr) {
			t.Fatalf("%q...: read differently (%v %v)", result[:40], gerr, werr)
		}
	}
	// Not JSON at all, or not base64: refused (EIO), as before.
	var r readAnswer
	if r.fromResult([]byte(`{"data":"aGk=","eof":tru}`)) {
		t.Fatal("a broken answer was read")
	}
}
