module fsprobe

go 1.25.0

require (
	github.com/go-git/go-billy/v5 v5.9.0
	github.com/hanwen/go-fuse/v2 v2.12.1
	github.com/willscott/go-nfs v0.0.4
)

// The S6 spike's go-nfs with its patches (concurrent calls, a flat handle cache, a refused MOUNT
// that answers cleanly): native/mount/macos/third_party/README.md. go.sum is made on the
// runner (`go mod tidy`); nothing is built or fetched on a developer's machine.
replace github.com/willscott/go-nfs => ../../../native/mount/macos/third_party/go-nfs
