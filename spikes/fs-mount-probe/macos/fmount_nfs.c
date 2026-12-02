// Lane FS, macOS runner only: can an NFS mount be made ONTO A HANDLE (fmount(2)), as an ordinary user, so the helper
// never reaches its mount point through a name a bot can change?
//
//   fmount_nfs <scratch> <computer> <port> <export> [<dev:ino>,<dev:ino>,<dev:ino>]
//
// It opens <scratch>, then home, then <computer>, each O_NOFOLLOW|O_DIRECTORY relative to the one before (checking the
// owner, and the dev:ino when given), builds the kernel's NFS mount arguments (the XDR form mount_nfs passes to
// mount(2)), and calls fmount("nfs", <the point's descriptor>, …). Then it reads the mount back from the mount table
// (getfsstat, MNT_NOWAIT) and unmounts from inside the held `home` folder (fchdir + unmount of the last name: the SDK
// declares no unmount-by-fsid). One line per result: "[fmount] key=value".
//
// The argument encoder is this file's own, written from the structure mount_nfs's assemble_mount_args builds (Apple's
// NFS project, APSL 2.0: read, not copied); the constants come from the SDK's own <nfs/nfs.h>.
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/param.h>
#include <sys/stat.h>
#include <unistd.h>
#include <nfs/nfs.h>

#ifndef NFS_MATTR_FS_LOCATIONS
#error "this SDK's <nfs/nfs.h> has no XDR mount attributes"
#endif

struct xb { uint8_t *b; size_t n, cap; };

static void grow(struct xb *x, size_t more) {
  if (x->n + more <= x->cap) return;
  x->cap = (x->n + more) * 2 + 64;
  x->b = realloc(x->b, x->cap);
  if (!x->b) { perror("realloc"); exit(3); }
}
static void put32(struct xb *x, uint32_t v) {
  grow(x, 4);
  x->b[x->n++] = v >> 24; x->b[x->n++] = v >> 16; x->b[x->n++] = v >> 8; x->b[x->n++] = v;
}
static void at32(struct xb *x, size_t off, uint32_t v) {
  x->b[off] = v >> 24; x->b[off + 1] = v >> 16; x->b[off + 2] = v >> 8; x->b[off + 3] = v;
}
static void putbytes(struct xb *x, const char *s, size_t len) {
  put32(x, (uint32_t)len);
  grow(x, len + 3);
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

// The SAFE options of the probe (soft, intr, timeo=30, retrans=2, deadtimeout=10, dumbtimer, locallocks,
// noresvport, rdirplus, vers=3, tcp) as attributes, in the order of their bit numbers (the kernel reads them so).
static struct xb args(int port, const char *exportpath, const char *mntfrom, int mntflags) {
  struct xb x = {0};
  uint32_t mattrs[NFS_MATTR_BITMAP_LEN] = {0};
  uint32_t mask[NFS_MFLAG_BITMAP_LEN] = {0}, val[NFS_MFLAG_BITMAP_LEN] = {0};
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
  SETBIT(mask, NFS_MFLAG_RESVPORT); // value 0: noresvport (a reserved port needs root)
  SETBIT(mask, NFS_MFLAG_DUMBTIMER); SETBIT(val, NFS_MFLAG_DUMBTIMER);
  SETBIT(mask, NFS_MFLAG_RDIRPLUS); SETBIT(val, NFS_MFLAG_RDIRPLUS);

  put32(&x, NFS_ARGSVERSION_XDR);
  size_t argslen = x.n; put32(&x, 0);
  put32(&x, NFS_XDRARGS_VERSION_0);
  putbitmap(&x, mattrs, NFS_MATTR_BITMAP_LEN);
  size_t attrslen = x.n; put32(&x, 0);
  putbitmap(&x, mask, NFS_MFLAG_BITMAP_LEN);
  putbitmap(&x, val, NFS_MFLAG_BITMAP_LEN);
  put32(&x, 3);                            // NFS_VERSION
  put32(&x, NFS_LOCK_MODE_LOCAL);          // LOCK_MODE (locallocks)
  putstr(&x, "tcp4");                      // SOCKET_TYPE
  put32(&x, (uint32_t)port);               // NFS_PORT
  put32(&x, (uint32_t)port);               // MOUNT_PORT
  put32(&x, 3); put32(&x, 0);              // REQUEST_TIMEOUT: timeo=30 deciseconds
  put32(&x, 2);                            // SOFT_RETRY_COUNT: retrans=2
  put32(&x, 10); put32(&x, 0);             // DEAD_TIMEOUT: 10 s
  // FS_LOCATIONS: one location, one server (localhost, 127.0.0.1), the export's path by components.
  put32(&x, 1);
  put32(&x, 1);
  putstr(&x, "localhost");
  put32(&x, 1);
  putstr(&x, "127.0.0.1");
  put32(&x, 0);                            // no server info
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
  put32(&x, 0);                            // no location info
  put32(&x, (uint32_t)mntflags);           // MNTFLAGS
  putstr(&x, mntfrom);                     // MNTFROM
  at32(&x, argslen, (uint32_t)(x.n - argslen + 4));
  at32(&x, attrslen, (uint32_t)(x.n - attrslen - 4));
  return x;
}

static int opendir_at(int at, const char *name, const char *what, long long dev, long long ino) {
  int fd = openat(at, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) { printf("[fmount] open.%s=refused errno=%d (%s)\n", what, errno, strerror(errno)); return -1; }
  struct stat st;
  fstat(fd, &st);
  if (st.st_uid != getuid()) { printf("[fmount] open.%s=not-the-users\n", what); close(fd); return -1; }
  if (dev >= 0 && ((long long)st.st_dev != dev || (long long)st.st_ino != ino)) {
    printf("[fmount] open.%s=not-the-folder-made (have %lld:%llu)\n", what, (long long)st.st_dev, (unsigned long long)st.st_ino);
    close(fd); return -1;
  }
  return fd;
}

int main(int argc, char **argv) {
  if (argc < 5) { fprintf(stderr, "usage: fmount_nfs <scratch> <computer> <port> <export> [d:i,d:i,d:i]\n"); return 2; }
  long long e[6]; for (int i = 0; i < 6; i++) e[i] = -1;
  if (argc > 5 && sscanf(argv[5], "%lld:%lld,%lld:%lld,%lld:%lld", &e[0], &e[1], &e[2], &e[3], &e[4], &e[5]) != 6) return 2;
  int s = opendir_at(AT_FDCWD, argv[1], "scratch", e[0], e[1]); if (s < 0) return 125;
  int h = opendir_at(s, "home", "home", e[2], e[3]); if (h < 0) return 125;
  int p = opendir_at(h, argv[2], "point", e[4], e[5]); if (p < 0) return 125;
  char from[MAXPATHLEN];
  snprintf(from, sizeof from, "localhost:%s", argv[4]);
  int flags = MNT_NOSUID | MNT_NODEV | MNT_NOEXEC | MNT_DONTBROWSE;
  struct xb x = args(atoi(argv[3]), argv[4], from, flags);
  printf("[fmount] blob=%zu bytes\n", x.n);
  if (fmount("nfs", p, flags, x.b) != 0) {
    printf("[fmount] fmount=failed errno=%d (%s)\n", errno, strerror(errno));
    return 125;
  }
  struct statfs sf;
  if (fstatfs(p, &sf) != 0) { printf("[fmount] fstatfs.handle=errno %d\n", errno); }
  // The handle was opened before the mount: it names the covered folder. The mount is read back by its path's statfs
  // from a fresh open through the same handles.
  int q = openat(h, argv[2], O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  struct statfs mf;
  if (q >= 0 && fstatfs(q, &mf) == 0) {
    printf("[fmount] mounted=type:%s from:%s on:%s owner:%u flags:0x%x\n", mf.f_fstypename, mf.f_mntfromname, mf.f_mntonname, mf.f_owner, mf.f_flags);
  } else {
    printf("[fmount] mounted=unreadable errno=%d\n", errno);
  }
  fflush(stdout);
  if (argc > 6 || getenv("FMOUNT_HOLD")) sleep((unsigned)atoi(getenv("FMOUNT_HOLD") ? getenv("FMOUNT_HOLD") : "5"));
  // The unmount, by handle: the mount table re-read without touching the mount (getfsstat, MNT_NOWAIT) for an entry
  // from this export on this point; then from INSIDE the held `home` folder (fchdir), unmount(<computer>): no name above
  // the point is walked again, so a `home` swapped for a link meanwhile can't redirect it.
  int n = getfsstat(NULL, 0, MNT_NOWAIT);
  struct statfs *all = calloc((size_t)n + 8, sizeof *all);
  n = getfsstat(all, (int)(((size_t)n + 8) * sizeof *all), MNT_NOWAIT);
  int found = 0;
  for (int i = 0; i < n; i++) {
    if (strcmp(all[i].f_fstypename, "nfs") == 0 && strcmp(all[i].f_mntfromname, from) == 0 && memcmp(&all[i].f_fsid, &mf.f_fsid, sizeof mf.f_fsid) == 0) found = 1;
  }
  printf("[fmount] table.entry=%s\n", found ? "found (type, from and fsid match)" : "MISSING");
#ifdef MNT_NOFOLLOW
  printf("[fmount] sdk.MNT_NOFOLLOW=0x%x\n", MNT_NOFOLLOW);
#else
  printf("[fmount] sdk.MNT_NOFOLLOW=absent\n");
#endif
  // Nothing of ours may hold the mount open (a descriptor on its root is EBUSY), nor the folder it covers.
  if (q >= 0) close(q);
  close(p);
  if (fchdir(h) != 0) { printf("[fmount] fchdir=errno %d\n", errno); return 1; }
  if (unmount(argv[2], MNT_NOFOLLOW) == 0) {
    printf("[fmount] unmount.byHandle=ok\n");
    return 0;
  }
  printf("[fmount] unmount.byHandle=failed errno=%d (%s)\n", errno, strerror(errno));
  // The point was renamed meanwhile (macOS allows it while mounted): find OUR entry again by fsid and type, and unmount
  // its path only if that path is still directly inside the held `home` (its real path, from the handle itself).
  char homepath[MAXPATHLEN];
  if (fcntl(h, F_GETPATH, homepath) != 0) { printf("[fmount] home.path=errno %d\n", errno); return 1; }
  n = getfsstat(all, (int)(((size_t)n + 8) * sizeof *all), MNT_NOWAIT);
  for (int i = 0; i < n; i++) {
    if (strcmp(all[i].f_fstypename, "nfs") != 0 || memcmp(&all[i].f_fsid, &mf.f_fsid, sizeof mf.f_fsid) != 0) continue;
    const char *on = all[i].f_mntonname;
    size_t hl = strlen(homepath);
    if (strncmp(on, homepath, hl) != 0 || on[hl] != '/' || strchr(on + hl + 1, '/')) {
      printf("[fmount] unmount.byFsid=refused (now on a path outside the held home)\n");
      return 1;
    }
    if (unmount(on + hl + 1, MNT_NOFOLLOW) == 0) { printf("[fmount] unmount.byFsid=ok (renamed to %s)\n", on + hl + 1); return 0; }
    printf("[fmount] unmount.byFsid=failed errno=%d\n", errno);
    return 1;
  }
  printf("[fmount] unmount.byFsid=gone already\n");
  return 0;
}
