package main

// The kernel side on macOS, in C through cgo: the NFS mount made ONTO THE POINT'S HANDLE (fmount(2), proven as the
// ordinary user on macOS 15 and 26 by lane FS's probe), the mount read back from the mount table without touching it
// (getfsstat, MNT_NOWAIT), and the unmount from inside the held `home` folder. The argument blob is this file's own
// encoder, written from the structure mount_nfs's assemble_mount_args builds (Apple's NFS project, APSL 2.0: read, not
// copied); the constants come from the SDK's <nfs/nfs.h>.

/*
#cgo CFLAGS: -Wall -Wextra -Werror
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/param.h>
#include <sys/stat.h>
#include <unistd.h>
#include <nfs/nfs.h>

struct xb { uint8_t *b; size_t n, cap; };

static int grow(struct xb *x, size_t more) {
  if (x->n + more <= x->cap) return 0;
  size_t cap = (x->n + more) * 2 + 64;
  uint8_t *b = realloc(x->b, cap);
  if (!b) return -1;
  x->b = b; x->cap = cap;
  return 0;
}
static void put32(struct xb *x, uint32_t v) {
  if (grow(x, 4)) return;
  x->b[x->n++] = v >> 24; x->b[x->n++] = v >> 16; x->b[x->n++] = v >> 8; x->b[x->n++] = v;
}
static void at32(struct xb *x, size_t off, uint32_t v) {
  x->b[off] = v >> 24; x->b[off + 1] = v >> 16; x->b[off + 2] = v >> 8; x->b[off + 3] = v;
}
static void putbytes(struct xb *x, const char *s, size_t len) {
  put32(x, (uint32_t)len);
  if (grow(x, len + 3)) return;
  memcpy(x->b + x->n, s, len);
  x->n += len;
  while (x->n % 4) x->b[x->n++] = 0;
}
static void putstr(struct xb *x, const char *s) { putbytes(x, s, strlen(s)); }
static void putbitmap(struct xb *x, const uint32_t *w, int len) {
  while (len > 0 && w[len - 1] == 0) len--;
  put32(x, (uint32_t)len);
  for (int i = 0; i < len; i++) put32(x, w[i]);
}
#define SETBIT(m, b) ((m)[(b) / 32] |= 1u << ((b) % 32))

// The mount: vers=3, tcp, soft, intr, timeo=30 (above the helper's 2 s deadline), retrans=2, deadtimeout=10,
// dumbtimer, locallocks, noresvport, rdirplus, nosuid, nodev, noexec, nobrowse; onto the descriptor `fd`.
static int moss_fmount(int fd, int port, const char *exportpath, const char *mntfrom) {
  struct xb x = {0};
  uint32_t mattrs[NFS_MATTR_BITMAP_LEN] = {0};
  uint32_t mask[NFS_MFLAG_BITMAP_LEN] = {0}, val[NFS_MFLAG_BITMAP_LEN] = {0};
  int mntflags = MNT_NOSUID | MNT_NODEV | MNT_NOEXEC | MNT_DONTBROWSE;
  SETBIT(mattrs, NFS_MATTR_FLAGS);
  SETBIT(mattrs, NFS_MATTR_NFS_VERSION);
  SETBIT(mattrs, NFS_MATTR_LOCK_MODE);
  SETBIT(mattrs, NFS_MATTR_SOCKET_TYPE);
  SETBIT(mattrs, NFS_MATTR_NFS_PORT);
  SETBIT(mattrs, NFS_MATTR_MOUNT_PORT);
  SETBIT(mattrs, NFS_MATTR_REQUEST_TIMEOUT);
  SETBIT(mattrs, NFS_MATTR_SOFT_RETRY_COUNT);
  SETBIT(mattrs, NFS_MATTR_DEAD_TIMEOUT);
  SETBIT(mattrs, NFS_MATTR_FS_LOCATIONS);
  SETBIT(mattrs, NFS_MATTR_MNTFLAGS);
  SETBIT(mattrs, NFS_MATTR_MNTFROM);
  SETBIT(mask, NFS_MFLAG_SOFT); SETBIT(val, NFS_MFLAG_SOFT);
  SETBIT(mask, NFS_MFLAG_INTR); SETBIT(val, NFS_MFLAG_INTR);
  SETBIT(mask, NFS_MFLAG_RESVPORT);
  SETBIT(mask, NFS_MFLAG_DUMBTIMER); SETBIT(val, NFS_MFLAG_DUMBTIMER);
  SETBIT(mask, NFS_MFLAG_RDIRPLUS); SETBIT(val, NFS_MFLAG_RDIRPLUS);
  put32(&x, NFS_ARGSVERSION_XDR);
  size_t argslen = x.n; put32(&x, 0);
  put32(&x, NFS_XDRARGS_VERSION_0);
  putbitmap(&x, mattrs, NFS_MATTR_BITMAP_LEN);
  size_t attrslen = x.n; put32(&x, 0);
  putbitmap(&x, mask, NFS_MFLAG_BITMAP_LEN);
  putbitmap(&x, val, NFS_MFLAG_BITMAP_LEN);
  put32(&x, 3);
  put32(&x, NFS_LOCK_MODE_LOCAL);
  putstr(&x, "tcp4");
  put32(&x, (uint32_t)port);
  put32(&x, (uint32_t)port);
  put32(&x, 3); put32(&x, 0);
  put32(&x, 2);
  put32(&x, 10); put32(&x, 0);
  put32(&x, 1);
  put32(&x, 1);
  putstr(&x, "localhost");
  put32(&x, 1);
  putstr(&x, "127.0.0.1");
  put32(&x, 0);
  int comps = 0;
  for (const char *p = exportpath; *p;) { while (*p == '/') p++; if (!*p) break; comps++; while (*p && *p != '/') p++; }
  put32(&x, (uint32_t)comps);
  for (const char *p = exportpath; *p;) {
    while (*p == '/') p++;
    if (!*p) break;
    const char *s = p;
    while (*p && *p != '/') p++;
    putbytes(&x, s, (size_t)(p - s));
  }
  put32(&x, 0);
  put32(&x, (uint32_t)mntflags);
  putstr(&x, mntfrom);
  if (!x.b) return ENOMEM;
  at32(&x, argslen, (uint32_t)(x.n - argslen + 4));
  at32(&x, attrslen, (uint32_t)(x.n - attrslen - 4));
  int r = fmount("nfs", fd, mntflags, x.b);
  int e = errno;
  free(x.b);
  return r == 0 ? 0 : e;
}

// Our entry in the mount table, read without touching any mount: type nfs and this mount-from name.
static int moss_find(const char *mntfrom, fsid_t *fsid, char *on, size_t onlen) {
  int n = getfsstat(NULL, 0, MNT_NOWAIT);
  if (n <= 0) return -1;
  struct statfs *all = calloc((size_t)n + 16, sizeof *all);
  if (!all) return -1;
  n = getfsstat(all, (int)(((size_t)n + 16) * sizeof *all), MNT_NOWAIT);
  int found = 0;
  for (int i = 0; i < n; i++) {
    if (strcmp(all[i].f_fstypename, "nfs") != 0 || strcmp(all[i].f_mntfromname, mntfrom) != 0) continue;
    if (fsid) *fsid = all[i].f_fsid;
    if (on) strlcpy(on, all[i].f_mntonname, onlen);
    found++;
  }
  free(all);
  return found;
}

// The unmount, by the held `home` handle: from inside it, unmount(<name>, MNT_NOFOLLOW). If the point was renamed
// meanwhile, our entry (type, mount-from name and fsid) is found again and unmounted only if it still sits directly
// inside the held `home` (its real path, from the handle). Returns 0, or an errno; ESRCH when nothing of ours is left.
static int moss_unmount(int home, const char *name, const char *mntfrom, fsid_t want) {
  if (fchdir(home) != 0) return errno;
  if (unmount(name, MNT_NOFOLLOW) == 0) return 0;
  // Busy (a program's working folder is inside): forced, as the mount is ours and soft.
  if (errno == EBUSY && unmount(name, MNT_NOFOLLOW | MNT_FORCE) == 0) return 0;
  char homepath[MAXPATHLEN];
  if (fcntl(home, F_GETPATH, homepath) != 0) return errno;
  fsid_t fsid; char on[MAXPATHLEN];
  if (moss_find(mntfrom, &fsid, on, sizeof on) != 1) return ESRCH;
  if (memcmp(&fsid, &want, sizeof fsid) != 0) return ESRCH;
  size_t hl = strlen(homepath);
  if (strncmp(on, homepath, hl) != 0 || on[hl] != '/' || strchr(on + hl + 1, '/')) return EXDEV;
  if (unmount(on + hl + 1, MNT_NOFOLLOW) != 0) return errno;
  return 0;
}

// One folder opened relative to `at` (or the working folder for at < 0): no link followed, a folder, close-on-exec;
// its device, inode and owner. Returns the descriptor, or -errno.
static int moss_open_dir(int at, const char *name, uint64_t *dev, uint64_t *ino, uint32_t *uid) {
  int fd = openat(at < 0 ? AT_FDCWD : at, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) return -errno;
  struct stat st;
  if (fstat(fd, &st) != 0) { int e = errno; close(fd); return -e; }
  *dev = (uint64_t)st.st_dev; *ino = (uint64_t)st.st_ino; *uid = (uint32_t)st.st_uid;
  return fd;
}

static void fsid_parts(fsid_t f, int32_t *a, int32_t *b) { *a = f.val[0]; *b = f.val[1]; }
static fsid_t fsid_of(int32_t a, int32_t b) { fsid_t f; f.val[0] = a; f.val[1] = b; return f; }
*/
import "C"

import (
	"syscall"
	"unsafe"
)

// openDir opens one folder relative to `at` (-1: the working folder) through no link: its descriptor, device, inode
// and owner.
func openDir(at int, name string) (fd int, dev, ino uint64, uid uint32, err error) {
	cn := C.CString(name)
	defer C.free(unsafe.Pointer(cn))
	var d, i C.uint64_t
	var u C.uint32_t
	r := int(C.moss_open_dir(C.int(at), cn, &d, &i, &u))
	if r < 0 {
		return -1, 0, 0, 0, syscall.Errno(-r)
	}
	return r, uint64(d), uint64(i), uint32(u), nil
}

func fmountNFS(fd int, port int, export, mntfrom string) error {
	ce, cf := C.CString(export), C.CString(mntfrom)
	defer C.free(unsafe.Pointer(ce))
	defer C.free(unsafe.Pointer(cf))
	if e := C.moss_fmount(C.int(fd), C.int(port), ce, cf); e != 0 {
		return syscall.Errno(e)
	}
	return nil
}

// findMount: how many entries of ours the mount table holds, and (when exactly one) its fsid and mount point.
func findMount(mntfrom string) (int, [2]int32, string) {
	cf := C.CString(mntfrom)
	defer C.free(unsafe.Pointer(cf))
	var fsid C.fsid_t
	on := make([]byte, C.MAXPATHLEN)
	n := int(C.moss_find(cf, &fsid, (*C.char)(unsafe.Pointer(&on[0])), C.size_t(len(on))))
	var a, b C.int32_t
	C.fsid_parts(fsid, &a, &b)
	end := 0
	for end < len(on) && on[end] != 0 {
		end++
	}
	return n, [2]int32{int32(a), int32(b)}, string(on[:end])
}

func unmountByHome(home int, name, mntfrom string, fsid [2]int32) error {
	cn, cf := C.CString(name), C.CString(mntfrom)
	defer C.free(unsafe.Pointer(cn))
	defer C.free(unsafe.Pointer(cf))
	if e := C.moss_unmount(C.int(home), cn, cf, C.fsid_of(C.int32_t(fsid[0]), C.int32_t(fsid[1]))); e != 0 {
		return syscall.Errno(e)
	}
	return nil
}
