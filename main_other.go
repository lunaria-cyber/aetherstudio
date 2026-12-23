//go:build !windows

package main

// Development host for non-Windows systems: runs the same local service
// without a window so the app can be exercised in a browser for testing.

import (
	"fmt"
	"os"
)

func main() {
	srv, err := startServer()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println(srv.URL(), srv.token)
	select {}
}
