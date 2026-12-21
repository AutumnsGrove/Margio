//go:build unix

package cli

import (
	"os"
	"syscall"
)

// fileOwnerUID returns the uid that owns a file, for doctor's .env owner check.
func fileOwnerUID(info os.FileInfo) (int, bool) {
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return 0, false
	}
	return int(st.Uid), true
}
