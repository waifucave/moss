# Third-party code

## go-nfs v0.0.4

[github.com/willscott/go-nfs](https://github.com/willscott/go-nfs) at v0.0.4, Apache-2.0 (its
`LICENSE` is kept beside it), without its examples and tests. `go.mod` replaces the module with
this copy. Changed files are marked at the top, and `helpers/` has one test file of
ours (`cachinghandler_moss_test.go`):

* `conn.go`: an error from a computer that is offline (EHOSTDOWN, EHOSTUNREACH, ETIMEDOUT)
  answers NFS3ERR_IO, whatever status the handler chose. Unpatched, a read in flight reported
  "Permission denied" and a lookup "No such file", which the macOS client then cached as a
  missing name until the directory changed, so the mount stayed broken after the link returned.
  Second, the requests of one connection run concurrently (at most 64 at a time), WRITE and
  COMMIT at most 4 at a time, and NULL and FSSTAT (answered here, never by the engine) at once
  as they are read. The kernel's client sends all of a mount's calls over one connection, and
  upstream handled them one after another, so a read waiting on the far computer held up every
  lookup behind it. Writes ran in line once (a writer met a far computer's drop sooner, review
  S5), but at a far computer's ordinary latency queued writes then ran out the kernel's
  per-request timeout; all at once, they outran the far computer's per-device slots for file
  calls (4 running, 32 waiting, the rest refused) and the refused ones were lost. A drop is now
  told by the engine (the link's liveness check). The loop never waits for a slot, so the
  helper's own statfs check is answered even while every slot is busy. Third, every NFS procedure served is counted, with the time spent on it
  (`Calls`, `CallNanos`; the S6 spike's NFS server reported them per workload on its status
  endpoint).
* `helpers/cachinghandler.go`: `FromHandle` walked every live handle on every call to keep the
  handle's ancestors recent in the LRU, which every NFS procedure pays: 2.3 µs with 100 handles,
  112 µs with 4,000, 5.1 ms with 100,000 (review B1). It now looks each ancestor up through the
  reverse map instead: about 0.3 µs at any size (`TestFromHandleCostIsFlat`).
* `mount.go`: a refused MOUNT answers without a root handle. Upstream built the handle for any
  status and crashed on the nil file system a refusing handler returns (the S6 spike's NFS server
  refused every MOUNT but the first with its one-time export path; moss-mount does the same:
  `handler.go`).
* `nfs_onlookup.go`: a lookup answers NFS3ERR_NOENT only when the name is really missing.
* `nfs_onread.go`: a read that comes back shorter than the size the client was given answers
  NFS3ERR_IO instead of a short read. Unpatched, macOS's NFS client padded such a read with
  zeros up to the size it held (FSKit's short-read corruption, in NFS: report §2), and it did so
  even when the reply's post-op attributes carried the new size, which was the first try.
* `nfs_onlink.go` (MOSS's macOS mount helper, 12-02): LINK answers NFS3ERR_NOTSUPP at once, in
  LINK3resfail's three-word shape. Upstream parsed LINK3args as a create's and answered with a
  two-word body, so the client read a malformed reply. Hard links are refused by the mount
  contract, so nothing else of the procedure is reached.
* `conn.go` and `nfs_onfsinfo.go` (MOSS's macOS mount helper, 12-02, the security review): the
  sizes are bounded. FSINFO advertises `MaxIO` (1 MiB) as rtmax/wtmax and the preferred sizes,
  so the client never sends a larger WRITE; a record announcing more than `MaxRecord` (MaxIO plus
  64 KiB of headers) ends the connection before anything is allocated (upstream allocated up to
  2 GiB on the announced length), and any call but WRITE above `MaxSmallRecord` (64 KiB) ends it
  too, so the 64 calls a connection runs at once stay small. A record in several fragments was
  already refused. A refused record now closes the connection (upstream left it open, unread).
* `xdrlimit.go`, `conn.go` and every handler that decodes (MOSS's macOS mount helper, 12-02, the
  security review's must-fix): no decode allocates more than its record still holds. Upstream's
  decoders allocated the announced length before reading (go-nfs-client's `xdr.ReadOpaque`: up to
  4 GiB from four bytes, read with one `Read`; rasky's `Unmarshal` with no limit: up to 2 GiB for
  any opaque, string or slice, the RPC credential included). The caps, call by call:
  - the RPC header (`readHeader`, conn.go): rpcvers, prog, vers, proc by hand; the credential and
    the verifier each at most 400 bytes (RFC 5531 MAX_AUTH_BYTES) and within the record;
  - a file handle (`readOpaque(…, 64)`, NFS3_FHSIZE): GETATTR, ACCESS, COMMIT, FSINFO, FSSTAT,
    PATHCONF, READLINK, SETATTR, LINK's file;
  - a path (`readOpaque(…, 1024)`, MNTPATHLEN): MOUNT's and UMNT's dirpath, SYMLINK's target;
  - every struct decoded by reflection (`readXDR`: rasky's `UnmarshalLimited` with the record's
    remaining bytes): the names and handles of LOOKUP, CREATE, MKDIR, MKNOD, REMOVE, RMDIR,
    RENAME, LINK, SYMLINK, READ's and READDIR(PLUS)'s arguments (counts are plain integers, no
    allocation), a WRITE's data (at most MaxIO by the record cap), SETATTR's fields, CREATE's
    verifier;
  - every opaque is read whole (`io.ReadFull`) with its XDR padding.
  A name longer than 255 bytes is then refused by the handlers' PathNameMax check; what it cost
  was at most the bytes the record carried.
* `conn.go`: a connection on which an NFS call (not NULL) succeeded is told so (`Trustable`): it
  presented a handle this run made. The helper's listener, at its bound of 8 connections, makes
  room by closing the oldest connection never so told.

* `nfs_onwrite.go`, `nfs_oncommit.go` and `errors.go` implement the NFSv3 stability requests.
  An UNSTABLE write lets the client request COMMIT. COMMIT, DATA_SYNC and FILE_SYNC wait for
  `mount.fsync` and pass failures back in the NFS reply. This sync covers the whole file.
  The engine sends a zero-byte `tree.writeAt` under the write grant. A current holder syncs
  data and metadata on the checked handle. Earlier holders perform their usual data sync.
