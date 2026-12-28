package main

import (
	"bytes"
	"encoding/binary"
	"io"
	"strings"
	"testing"
	"time"

	nfs "github.com/willscott/go-nfs"
)

// Use the kernel client's NFSv3 requests over the rig's pipe. A WRITE has four bytes
// at offset one. A COMMIT covers the same range. The holder syncs the whole file.
func (r *rig) saveCall(p string, proc nfs.NFSProcedure, how uint32) (uint32, []byte) {
	r.t.Helper()
	fh := r.h.ToHandle(r.fs, strings.Split(p, "/"))
	r.xid++
	var b []byte
	put := func(v uint32) { b = binary.BigEndian.AppendUint32(b, v) }
	for _, v := range []uint32{r.xid, 0, 2, 100003, 3, uint32(proc), 0, 0, 0, 0, uint32(len(fh))} {
		put(v)
	}
	b = append(b, fh...)
	b = binary.BigEndian.AppendUint64(b, 1)
	put(4)
	if proc == nfs.NFSProcedureWrite {
		put(how)
		put(4)
		b = append(b, "save"...)
	}
	rec := binary.BigEndian.AppendUint32(nil, uint32(len(b))|1<<31)
	r.client.SetDeadline(time.Now().Add(5 * time.Second))
	if _, err := r.client.Write(append(rec, b...)); err != nil {
		r.t.Fatal(err)
	}
	var hdr [4]byte
	if _, err := io.ReadFull(r.client, hdr[:]); err != nil {
		r.t.Fatal(err)
	}
	body := make([]byte, binary.BigEndian.Uint32(hdr[:])&^(1<<31))
	if _, err := io.ReadFull(r.client, body); err != nil {
		r.t.Fatal(err)
	}
	get := binary.BigEndian.Uint32
	if len(body) < 36 || get(body) != r.xid || get(body[4:]) != 1 || get(body[8:]) != 0 || get(body[16:]) != 0 || get(body[20:]) != 0 {
		r.t.Fatal("expected an accepted RPC with an NFS status and cache attributes")
	}
	return get(body[24:]), body[28:]
}

func TestWriteStabilityAndCommitReachTheHolder(t *testing.T) {
	const path = "folder/note"
	for _, how := range []uint32{0, 1, 2} {
		r := newRig(t, time.Second)
		r.e.add("folder", true, nil)
		r.e.add(path, false, []byte("abcdef"))
		status, reply := r.saveCall(path, nfs.NFSProcedureWrite, how)
		if status != 0 || len(reply) < 16 {
			t.Fatalf("WRITE(%d) status %d, reply length %d", how, status, len(reply))
		}
		tail := reply[len(reply)-16:]
		wantSync, committed := 0, uint32(0)
		if how != 0 {
			wantSync, committed = 1, 2
		}
		if n, _ := r.e.count("mount.fsync", path); n != wantSync || binary.BigEndian.Uint32(tail) != 4 || binary.BigEndian.Uint32(tail[4:]) != committed {
			t.Fatalf("WRITE(%d) returned %v after %d syncs", how, tail[:8], n)
		}
		status, reply = r.saveCall(path, nfs.NFSProcedureCommit, 0)
		if status != 0 || !bytes.Equal(reply[len(reply)-8:], tail[8:]) {
			t.Fatalf("COMMIT status %d or changed verifier", status)
		}
		if n, _ := r.e.count("mount.fsync", path); n != wantSync+1 {
			t.Fatalf("got %d syncs after COMMIT", n)
		}
		r.e.mu.Lock()
		data := string(r.e.nodes[path].data)
		r.e.mu.Unlock()
		if data != "asavef" {
			t.Fatalf("file changed on sync: %q", data)
		}
	}
}

func TestHolderSyncErrorsReachTheNFSClient(t *testing.T) {
	for errno, want := range map[string]uint32{"EIO": 5, "ENOSPC": 28, "EROFS": 30, "ETIMEDOUT": 5} {
		r := newRig(t, time.Second)
		r.e.add("note", false, nil)
		r.e.mu.Lock()
		r.e.syncErr = errno
		r.e.mu.Unlock()
		for _, proc := range []nfs.NFSProcedure{nfs.NFSProcedureWrite, nfs.NFSProcedureCommit} {
			status, body := r.saveCall("note", proc, 2)
			if status != want || !bytes.Equal(body, make([]byte, 8)) {
				t.Fatalf("%s with %s got status %d and %d bytes, want %d and two absent attributes", proc, errno, status, len(body), want)
			}
		}
	}
}
