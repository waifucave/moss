// moss-mount on macOS (lane FS, the controller's ruling of 12-02: one Go binary): another computer's folder served by
// a loopback NFSv3 server of its own and mounted onto the point's handle. Dependencies: CRATES.md beside the Linux crate.
module mossmount/macos

go 1.25.0

require (
	github.com/go-git/go-billy/v5 v5.6.0
	github.com/willscott/go-nfs v0.0.4
)

// go-nfs v0.0.4 with our patches (third_party/README.md); its helpers/ (the LRU caching handler) is never imported here.
replace github.com/willscott/go-nfs => ./third_party/go-nfs
