// fsread reads one file and prints how many bytes it got or the error: a fresh, ad-hoc signed binary
// for the probe's macOS privacy-consent check (does reading a network volume need the user's yes?).
package main

import (
	"fmt"
	"os"
)

func main() {
	b, err := os.ReadFile(os.Args[1])
	if err != nil {
		fmt.Println("error:", err)
		os.Exit(1)
	}
	fmt.Println("read", len(b), "bytes")
}
