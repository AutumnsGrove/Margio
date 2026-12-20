// Command covercheck fails when a critical package's statement coverage is below its floor.
//
//	go run ./cmd/covercheck -profile=/tmp/cover.out
//
// The floors live in internal/covercheck with a unit test that proves the arithmetic; this main is thin so
// the os.Exit rule holds (only cmd/ exits the process).
package main

import (
	"flag"
	"fmt"
	"os"

	"github.com/AutumnsGrove/ink/internal/covercheck"
)

func main() {
	profile := flag.String("profile", "cover.out", "the coverage profile written by go test -coverprofile")
	flag.Parse()
	if err := covercheck.Run(*profile, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "covercheck:", err)
		os.Exit(1)
	}
}
