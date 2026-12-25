// Package meaning is the pure half of the meaning index (S6b, D98, D99): turn a note into chunks a model
// can embed, hash a chunk so an unchanged one is never paid for twice, and compare two vectors. No I/O, no
// provider, no SQL.
package meaning

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"math"
	"strings"
	"unicode"
)

const (
	// ChunkChars bounds one chunk, in runes: about 500 tokens at four characters a token (docs/BUILD.md
	// §8 S11's shape, built here first so "ask your notes" reuses it).
	ChunkChars = 2000
	// OverlapChars is how much of the previous chunk the next one repeats, so a sentence cut by a
	// boundary is still whole in one of them.
	OverlapChars = 300
)

// Chunk splits text into chunks of at most ChunkChars runes: the end of a chunk prefers a paragraph or
// line break near the window's end, then a space, then the hard cap, and the next chunk starts
// OverlapChars before that point at a word start so no word is cut. Text with nothing but whitespace has
// no chunks. The result is deterministic and every rune of the text is in at least one chunk.
func Chunk(text string) []string {
	runes := []rune(text)
	// Trim leading and trailing whitespace so a chunk never starts or ends with a newline run.
	start := 0
	for start < len(runes) && unicode.IsSpace(runes[start]) {
		start++
	}
	end := len(runes)
	for end > start && unicode.IsSpace(runes[end-1]) {
		end--
	}
	if start == end {
		return nil
	}
	runes = runes[start:end]

	out := make([]string, 0, 1+len(runes)/ChunkChars)
	for pos := 0; pos < len(runes); {
		stop := pos + ChunkChars
		if stop >= len(runes) {
			out = append(out, strings.TrimRightFunc(string(runes[pos:]), unicode.IsSpace))
			break
		}
		breakAt := boundary(runes, pos, stop)
		out = append(out, strings.TrimRightFunc(string(runes[pos:breakAt]), unicode.IsSpace))
		pos = nextStart(runes, pos, breakAt)
	}
	return out
}

// nextStart picks where the chunk after the one that ended at breakAt begins: OverlapChars before that
// end, moved forward to the start of a word so no word is ever cut, then past any whitespace. A
// whitespace run wider than the overlap is skipped whole, so a chunk is never blank; and when the
// overlap window holds no word boundary at all (one long unbroken token), there is no boundary to
// honour and the next chunk starts at the cut. Always returns a position past pos.
func nextStart(runes []rune, pos, breakAt int) int {
	next := breakAt - OverlapChars
	if next <= pos {
		// The chunk was shorter than the overlap: start the next one at its end so the loop advances.
		next = breakAt
	}
	// Forward to a word boundary inside the overlap window: the rune after it is a word start.
	word := next
	for word < breakAt && !unicode.IsSpace(runes[word]) {
		word++
	}
	if word >= breakAt {
		next = breakAt
	} else {
		next = word
	}
	for next < len(runes) && unicode.IsSpace(runes[next]) {
		next++
	}
	if next <= pos {
		return len(runes)
	}
	return next
}

// boundary picks where the chunk that starts at pos ends, given the hard cap at stop: a line break in the
// last 40% of the window, else a space in the last 25%, else the cap itself. Never before the window's
// midpoint, so a text full of early breaks still makes progress.
func boundary(runes []rune, pos, stop int) int {
	floor := pos + (stop-pos)/2
	for i := stop - 1; i >= floor; i-- {
		if runes[i] == '\n' {
			return i + 1
		}
	}
	soft := stop - (stop-pos)/4
	for i := stop - 1; i >= soft; i-- {
		if unicode.IsSpace(runes[i]) {
			return i
		}
	}
	return stop
}

// Hash is the sha256 of one chunk's exact bytes, hex-encoded: the key that says a chunk need not be
// embedded again.
func Hash(chunk string) string {
	sum := sha256.Sum256([]byte(chunk))
	return hex.EncodeToString(sum[:])
}

// Encode writes a vector as little-endian float32 bytes for storage.
func Encode(v []float32) []byte {
	out := make([]byte, len(v)*4)
	for i, f := range v {
		binary.LittleEndian.PutUint32(out[i*4:], math.Float32bits(f))
	}
	return out
}

// Decode reads a vector written by Encode. Bytes that are not a whole number of float32s are not a
// vector and decode to nothing.
func Decode(b []byte) []float32 {
	if len(b) == 0 {
		return nil
	}
	if len(b)%4 != 0 {
		return nil
	}
	out := make([]float32, len(b)/4)
	for i := range out {
		out[i] = math.Float32frombits(binary.LittleEndian.Uint32(b[i*4:]))
	}
	return out
}

// Cosine is the cosine similarity of two vectors: 1 for the same direction, 0 for orthogonal. Vectors of
// different lengths, an empty or zero vector, and any non-finite component compare as 0 (no similarity)
// rather than returning NaN or panicking.
func Cosine(a, b []float32) float64 {
	if len(a) == 0 || len(a) != len(b) {
		return 0
	}
	var dot, na, nb float64
	for i := range a {
		x, y := float64(a[i]), float64(b[i])
		if math.IsNaN(x) || math.IsNaN(y) || math.IsInf(x, 0) || math.IsInf(y, 0) {
			return 0
		}
		dot += x * y
		na += x * x
		nb += y * y
	}
	if na == 0 || nb == 0 {
		return 0
	}
	s := dot / (math.Sqrt(na) * math.Sqrt(nb))
	if math.IsNaN(s) {
		return 0
	}
	return s
}
