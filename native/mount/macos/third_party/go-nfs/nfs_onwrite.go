package nfs

import (
	"bytes"
	"context"
	"errors"
	"io"
	"math"
	"os"

	"github.com/go-git/go-billy/v5"
	"github.com/willscott/go-nfs-client/nfs/xdr"
)

// writeStability is the level of durability requested with the write
type writeStability uint32

const (
	unstable writeStability = 0
	dataSync writeStability = 1
	fileSync writeStability = 2
)

type writeArgs struct {
	Handle []byte
	Offset uint64
	Count  uint32
	How    uint32
	Data   []byte
}

func onWrite(ctx context.Context, w *response, userHandle Handler) error {
	w.errorFmt = wccDataErrorFormatter
	var req writeArgs
	if err := readXDR(w.req.Body, &req); err != nil {
		return &NFSStatusError{NFSStatusInval, err}
	}

	fs, path, err := userHandle.FromHandle(req.Handle)
	if err != nil {
		return &NFSStatusError{NFSStatusStale, err}
	}
	if !billy.CapabilityCheck(fs, billy.WriteCapability) {
		return &NFSStatusError{NFSStatusROFS, os.ErrPermission}
	}
	if len(req.Data) > math.MaxInt32 || req.Count > math.MaxInt32 {
		return &NFSStatusError{NFSStatusFBig, os.ErrInvalid}
	}
	if req.How != uint32(unstable) && req.How != uint32(dataSync) && req.How != uint32(fileSync) {
		return &NFSStatusError{NFSStatusInval, os.ErrInvalid}
	}

	// stat first for pre-op wcc.
	fullPath := fs.Join(path...)
	info, err := fs.Stat(fullPath)
	if err != nil {
		if os.IsNotExist(err) {
			return &NFSStatusError{NFSStatusNoEnt, err}
		}
		return &NFSStatusError{NFSStatusAccess, err}
	}
	if !info.Mode().IsRegular() {
		return &NFSStatusError{NFSStatusInval, os.ErrInvalid}
	}
	preOpCache := ToFileAttribute(info, fullPath).AsCache()

	// MOSS: a write the kernel sends UNSTABLE, to a file system that keeps writes behind, is answered at once as UNSTABLE
	// with the verifier it was taken under; it is made durable by COMMIT (WriteBehinder, Committer). ErrWriteThrough:
	// the file system takes this one as a stable write (below).
	if wb, ok := fs.(WriteBehinder); ok && req.How == uint32(unstable) {
		n := req.Count
		if len(req.Data) < int(n) {
			n = uint32(len(req.Data))
		}
		verf, err := wb.WriteBehind(fullPath, int64(req.Offset), req.Data[:n])
		if err != nil && !errors.Is(err, ErrWriteThrough) {
			return &NFSStatusError{statusFromWriteError(err), err}
		}
		if err == nil {
			writer := bytes.NewBuffer([]byte{})
			if err := xdr.Write(writer, uint32(NFSStatusOk)); err != nil {
				return &NFSStatusError{NFSStatusServerFault, err}
			}
			if err := WriteWcc(writer, preOpCache, tryStat(fs, path)); err != nil {
				return &NFSStatusError{NFSStatusServerFault, err}
			}
			if err := xdr.Write(writer, n); err != nil {
				return &NFSStatusError{NFSStatusServerFault, err}
			}
			if err := xdr.Write(writer, unstable); err != nil {
				return &NFSStatusError{NFSStatusServerFault, err}
			}
			if err := xdr.Write(writer, verf); err != nil {
				return &NFSStatusError{NFSStatusServerFault, err}
			}
			if err := w.Write(writer.Bytes()); err != nil {
				return &NFSStatusError{NFSStatusServerFault, err}
			}
			return nil
		}
	}

	// now the actual op.
	file, err := fs.OpenFile(fs.Join(path...), os.O_RDWR, info.Mode().Perm())
	if err != nil {
		return &NFSStatusError{NFSStatusAccess, err}
	}
	if req.Offset > 0 {
		if _, err := file.Seek(int64(req.Offset), io.SeekStart); err != nil {
			return &NFSStatusError{NFSStatusIO, err}
		}
	}
	end := req.Count
	if len(req.Data) < int(end) {
		end = uint32(len(req.Data))
	}
	writtenCount, err := file.Write(req.Data[:end])
	if err != nil {
		Log.Errorf("Error writing: %v", err)
		return &NFSStatusError{statusFromWriteError(err), err}
	}
	if err := file.Close(); err != nil {
		Log.Errorf("error closing: %v", err)
		return &NFSStatusError{statusFromWriteError(err), err}
	}

	writer := bytes.NewBuffer([]byte{})
	if err := xdr.Write(writer, uint32(NFSStatusOk)); err != nil {
		return &NFSStatusError{NFSStatusServerFault, err}
	}

	if err := WriteWcc(writer, preOpCache, tryStat(fs, path)); err != nil {
		return &NFSStatusError{NFSStatusServerFault, err}
	}
	if err := xdr.Write(writer, uint32(writtenCount)); err != nil {
		return &NFSStatusError{NFSStatusServerFault, err}
	}
	if err := xdr.Write(writer, fileSync); err != nil {
		return &NFSStatusError{NFSStatusServerFault, err}
	}
	if err := xdr.Write(writer, verifierOf(fs, w)); err != nil {
		return &NFSStatusError{NFSStatusServerFault, err}
	}

	if err := w.Write(writer.Bytes()); err != nil {
		return &NFSStatusError{NFSStatusServerFault, err}
	}
	return nil
}

// WriteBehinder (MOSS): a file system that takes an UNSTABLE write to send on later, answering the verifier it was
// taken under; COMMIT makes it durable. ErrWriteThrough: take it as a stable write instead.
type WriteBehinder interface {
	WriteBehind(name string, off int64, b []byte) ([8]byte, error)
}

// ErrWriteThrough (MOSS): a WriteBehinder's answer for a write it does not keep behind.
var ErrWriteThrough = errors.New("written through")

// Committer (MOSS): COMMIT waits for a file's writes kept behind.
type Committer interface {
	Commit(name string) error
}

// WriteVerifier (MOSS): the file system's current write verifier, answered by every WRITE and COMMIT. A changed one
// tells the client that what it had not committed is lost, and it writes that again.
type WriteVerifier interface {
	WriteVerifier() [8]byte
}

func verifierOf(fs interface{}, w *response) [8]byte {
	if v, ok := fs.(WriteVerifier); ok {
		return v.WriteVerifier()
	}
	return w.Server.ID
}
