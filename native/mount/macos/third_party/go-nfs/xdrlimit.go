package nfs

// MOSS patch (the security review of 12-02): every decode of a request allocates at most the bytes LEFT in its
// record. Upstream's decoders allocated whatever length the wire announced before reading it (go-nfs-client's
// xdr.ReadOpaque: up to 4 GiB from four bytes, and read with one short-read-prone Read; rasky's Unmarshal with no
// limit: up to 2 GiB for an opaque or a slice, the RPC credential included, before any other check). Here:
//   - readOpaque: the length must fit the record's remaining bytes and the kind's own cap (a file handle 64 bytes,
//     RFC 1813's NFS3_FHSIZE; a path 1024, MNTPATHLEN and the nfspath of SYMLINK); read whole (io.ReadFull), with
//     its padding;
//   - readXDR: rasky's decoder limited to the record's remaining bytes for every opaque, string and slice it meets
//     by reflection (names, a WRITE's data, SETATTR's and READDIR's fields), so no single allocation exceeds what
//     the record still holds, itself at most MaxRecord;
//   - readHeader: the RPC call header by hand, each auth body (credential, verifier) at most 400 bytes (RFC 5531's
//     MAX_AUTH_BYTES) and within the record.

import (
	"io"

	xdr2 "github.com/rasky/go-xdr/xdr2"
	"github.com/willscott/go-nfs-client/nfs/rpc"
	"github.com/willscott/go-nfs-client/nfs/xdr"
)

const (
	maxHandleBytes = 64
	maxPathBytes   = 1024
	maxAuthBytes   = 400
)

// left: the bytes a request's reader still holds (its record's), or MaxSmallRecord for any other reader.
func left(r io.Reader) uint {
	if l, ok := r.(*io.LimitedReader); ok {
		if l.N <= 0 {
			return 0
		}
		return uint(l.N)
	}
	return MaxSmallRecord
}

// readOpaque: a variable-length opaque of at most `max` bytes, and never more than the record still holds.
func readOpaque(r io.Reader, max uint32) ([]byte, error) {
	n, err := xdr.ReadUint32(r)
	if err != nil {
		return nil, err
	}
	if n > max || uint(n) > left(r) {
		return nil, ErrInputInvalid
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(r, buf); err != nil {
		return nil, err
	}
	if pad := (4 - n%4) % 4; pad > 0 {
		var p [3]byte
		if _, err := io.ReadFull(r, p[:pad]); err != nil {
			return nil, err
		}
	}
	return buf, nil
}

// readXDR: rasky's decoder, no opaque, string or slice longer than the record still holds.
func readXDR(r io.Reader, v interface{}) error {
	lim := left(r)
	if lim == 0 {
		lim = 1 // 0 would mean "no limit"
	}
	_, err := xdr2.UnmarshalLimited(r, v, lim)
	return err
}

// readAuth: one opaque_auth (flavor and body), the body at most maxAuthBytes and within the record.
func readAuth(r io.Reader) (rpc.Auth, error) {
	flavor, err := xdr.ReadUint32(r)
	if err != nil {
		return rpc.Auth{}, err
	}
	body, err := readOpaque(r, maxAuthBytes)
	if err != nil {
		return rpc.Auth{}, err
	}
	return rpc.Auth{Flavor: flavor, Body: body}, nil
}

// readHeader: the RPC call header after the xid and message type (rpcvers, prog, vers, proc, cred, verf).
func readHeader(r io.Reader) (rpc.Header, error) {
	var h rpc.Header
	var err error
	for _, p := range []*uint32{&h.Rpcvers, &h.Prog, &h.Vers, &h.Proc} {
		if *p, err = xdr.ReadUint32(r); err != nil {
			return h, err
		}
	}
	if h.Cred, err = readAuth(r); err != nil {
		return h, err
	}
	if h.Verf, err = readAuth(r); err != nil {
		return h, err
	}
	return h, nil
}
