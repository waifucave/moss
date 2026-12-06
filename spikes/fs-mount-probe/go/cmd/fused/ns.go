//go:build linux

package main

import (
	"fmt"
	"os"
	"os/exec"
	"syscall"

	"github.com/hanwen/go-fuse/v2/fuse"
)

const (
	capSysAdmin          = 21
	prCapAmbient         = 47
	prCapAmbientClearAll = 4
)

// enterNamespace re-runs this program in a new user + mount namespace (the launcher's first half) and returns the
// child's exit code. The child mounts, runs the command and unmounts; nothing of it is visible outside.
//
//   - self: the user's uid and gid map to themselves. A non-root process loses its capabilities at execve, so the
//     child gets CAP_SYS_ADMIN as an AMBIENT capability (it keeps it across its own execve), uses it for mount(2),
//     and clears the ambient set before it starts the command: the command and everything below it start with no
//     capability at all.
//   - root: the user maps to 0. The child is root in its namespace with every capability, and so is anything it
//     starts unless that drops them (bwrap as root keeps them by default).
func enterNamespace(nsmap string) int {
	uid, gid := os.Getuid(), os.Getgid()
	inUID, inGID := uid, gid
	var ambient []uintptr
	if nsmap == "root" {
		inUID, inGID = 0, 0
	} else {
		ambient = []uintptr{capSysAdmin}
	}
	cmd := exec.Command("/proc/self/exe", os.Args[1:]...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	cmd.Env = append(os.Environ(), "FSP_NS_CHILD=1")
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Cloneflags:                 syscall.CLONE_NEWUSER | syscall.CLONE_NEWNS,
		UidMappings:                []syscall.SysProcIDMap{{ContainerID: inUID, HostID: uid, Size: 1}},
		GidMappings:                []syscall.SysProcIDMap{{ContainerID: inGID, HostID: gid, Size: 1}},
		GidMappingsEnableSetgroups: false,
		AmbientCaps:                ambient,
		Pdeathsig:                  syscall.SIGKILL,
	}
	if err := cmd.Run(); err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			return ee.ExitCode()
		}
		fmt.Printf("{\"error\":%q}\n", "namespace: "+err.Error())
		return 125
	}
	return 0
}

// runInside runs the command in the namespace that holds the mount, then unmounts. Returns its exit code.
func runInside(srv *fuse.Server, args []string) int {
	// The command must start with no capability: clear the ambient set on every thread of this process (a Go
	// process runs on several), so no execve below inherits CAP_SYS_ADMIN. The permitted set stays here, for the
	// unmount at the end.
	if _, _, e := syscall.AllThreadsSyscall(syscall.SYS_PRCTL, prCapAmbient, prCapAmbientClearAll, 0); e != 0 {
		fmt.Fprintf(os.Stderr, "fused: clearing the ambient capabilities failed: %v\n", e)
		_ = srv.Unmount()
		return 125
	}
	code := 0
	if len(args) > 0 {
		cmd := exec.Command(args[0], args[1:]...)
		cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
		if err := cmd.Run(); err != nil {
			if ee, ok := err.(*exec.ExitError); ok {
				code = ee.ExitCode()
			} else {
				fmt.Fprintf(os.Stderr, "fused: %v\n", err)
				code = 126
			}
		}
	}
	if err := srv.Unmount(); err != nil {
		fmt.Fprintf(os.Stderr, "fused: unmount: %v\n", err)
	}
	return code
}
