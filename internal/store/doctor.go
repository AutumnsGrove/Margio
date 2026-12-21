package store

import (
	"context"
	"database/sql"
	"fmt"
)

// Readable reports whether the database file at path opens read-only and answers a trivial query. It is
// the doctor's database check; the caller has already checked the file's mode and existence.
func Readable(ctx context.Context, path string) error {
	db, err := sql.Open("sqlite", "file:"+path+"?mode=ro")
	if err != nil {
		return fmt.Errorf("store: open database: %w", err)
	}
	defer func() { _ = db.Close() }()
	var n int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM sqlite_master`).Scan(&n); err != nil {
		return fmt.Errorf("store: database is not readable: %w", err)
	}
	return nil
}
