//go:build darwin && testhooks

package main

// CI's rows only (built with `-tags testhooks`, never in a release build): SIGUSR1 closes every connection from the
// helper's side, as a reset of the kernel's connection would, to show its client reconnects and is served.

import (
	"os"
	"os/signal"
	"syscall"
)

func init() {
	testHook = func(g *gate) {
		c := make(chan os.Signal, 1)
		signal.Notify(c, syscall.SIGUSR1)
		go func() {
			for range c {
				g.closeAll()
			}
		}()
	}
}
