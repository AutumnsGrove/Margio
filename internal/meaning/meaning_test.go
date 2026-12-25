package meaning

import (
	"math"
	"strings"
	"testing"
	"unicode"
)

func TestChunk_EmptyAndWhitespaceTextHasNoChunks(t *testing.T) {
	for _, in := range []string{"", "   ", "\n\n\t \n"} {
		if got := Chunk(in); len(got) != 0 {
			t.Errorf("Chunk(%q) = %q, want no chunks", in, got)
		}
	}
}

func TestChunk_ShortTextIsOneChunk(t *testing.T) {
	got := Chunk("  a short note about lamplit rooms  \n")
	if len(got) != 1 || got[0] != "a short note about lamplit rooms" {
		t.Fatalf("Chunk = %q, want the trimmed text as one chunk", got)
	}
}

func TestChunk_SplitsLongTextIntoBoundedChunksWithOverlap(t *testing.T) {
	// 120 lines of ~40 runes each: far past one chunk.
	var b strings.Builder
	for i := 0; i < 120; i++ {
		b.WriteString("line ")
		b.WriteString(strings.Repeat("x", 34))
		b.WriteString("\n")
	}
	text := b.String()
	chunks := Chunk(text)
	if len(chunks) < 2 {
		t.Fatalf("Chunk returned %d chunk(s), want several", len(chunks))
	}
	for i, c := range chunks {
		if c == "" {
			t.Errorf("chunk %d is empty", i)
		}
		if n := len([]rune(c)); n > ChunkChars {
			t.Errorf("chunk %d has %d runes, over the %d cap", i, n, ChunkChars)
		}
		if !strings.Contains(text, c) {
			t.Errorf("chunk %d is not a substring of the text", i)
		}
	}
	// Consecutive chunks share text: the next starts before the last ends.
	for i := 1; i < len(chunks); i++ {
		prev, cur := chunks[i-1], chunks[i]
		overlap := 0
		for k := len([]rune(prev)) - 1; k > 0; k-- {
			tail := string([]rune(prev)[k:])
			if strings.HasPrefix(cur, tail) {
				overlap = len([]rune(tail))
				break
			}
		}
		if overlap == 0 {
			t.Errorf("chunks %d and %d do not overlap", i-1, i)
		}
	}
	// Deterministic: the same text always chunks the same way.
	again := Chunk(text)
	for i := range chunks {
		if again[i] != chunks[i] {
			t.Fatalf("Chunk is not deterministic at chunk %d", i)
		}
	}
}

func TestChunk_NoWhitespaceStillSplits(t *testing.T) {
	text := strings.Repeat("a", ChunkChars*2+50)
	chunks := Chunk(text)
	if len(chunks) < 2 {
		t.Fatalf("Chunk of unbroken text returned %d chunks", len(chunks))
	}
	for i, c := range chunks {
		if n := len([]rune(c)); n > ChunkChars {
			t.Errorf("chunk %d has %d runes", i, n)
		}
	}
}

func TestChunk_EveryRuneIsCovered(t *testing.T) {
	var b strings.Builder
	for i := 0; i < 60; i++ {
		b.WriteString("paragraph ")
		b.WriteString(strings.Repeat("word ", 20))
		b.WriteString("\n\n")
	}
	text := b.String()
	var covered strings.Builder
	for _, c := range Chunk(text) {
		covered.WriteString(c)
	}
	// Every word of the text appears in at least one chunk.
	for _, word := range strings.Fields(text) {
		if !strings.Contains(covered.String(), word) {
			t.Fatalf("word %q appears in no chunk", word)
		}
	}
}

func TestChunk_LongWhitespaceRunNeverMakesABlankChunk(t *testing.T) {
	// Thousands of spaces between two paragraphs: wider than a chunk and wider than the overlap.
	text := "alpha " + strings.Repeat(" ", ChunkChars*2) + "beta"
	chunks := Chunk(text)
	if len(chunks) == 0 {
		t.Fatal("Chunk returned nothing")
	}
	for i, c := range chunks {
		if strings.TrimSpace(c) == "" {
			t.Errorf("chunk %d is whitespace only", i)
		}
	}
	joined := strings.Join(chunks, " ")
	for _, word := range []string{"alpha", "beta"} {
		if !strings.Contains(joined, word) {
			t.Errorf("word %q was lost around the whitespace run", word)
		}
	}
	// A blank line run of newlines too.
	text = "one\n" + strings.Repeat("\n", ChunkChars*2) + "two"
	for i, c := range Chunk(text) {
		if strings.TrimSpace(c) == "" {
			t.Errorf("newline run: chunk %d is whitespace only", i)
		}
	}
}

func TestChunk_EveryChunkStartsAtAWord(t *testing.T) {
	var b strings.Builder
	for i := 0; i < 300; i++ {
		b.WriteString("the quick brown fox jumps over a lazy dog ")
	}
	text := b.String()
	chunks := Chunk(text)
	if len(chunks) < 2 {
		t.Fatalf("Chunk returned %d chunk(s)", len(chunks))
	}
	at := 0
	for i, c := range chunks {
		first := []rune(c)[0]
		if unicode.IsSpace(first) {
			t.Errorf("chunk %d starts with whitespace", i)
		}
		idx := strings.Index(text[at:], c)
		if idx < 0 {
			t.Fatalf("chunk %d is not in the text at or after its predecessor", i)
		}
		start := at + idx
		if start > 0 {
			// The rune before the chunk's first rune in the text is whitespace: it starts at a word.
			prev := []rune(text[:start])
			if !unicode.IsSpace(prev[len(prev)-1]) {
				t.Errorf("chunk %d starts mid-word (after %q)", i, string(prev[len(prev)-5:]))
			}
		}
		at = start
	}
	// No chunk ends on whitespace.
	for i, c := range chunks {
		if strings.HasSuffix(c, " ") || strings.HasSuffix(c, "\n") {
			t.Errorf("chunk %d ends with whitespace", i)
		}
	}
}

func TestChunk_MultibyteRunesAreNotSplit(t *testing.T) {
	text := strings.Repeat("é", ChunkChars+100) + " ✓"
	chunks := Chunk(text)
	for i, c := range chunks {
		if !strings.Contains(c, "é") && !strings.Contains(c, "✓") {
			t.Errorf("chunk %d lost its runes", i)
		}
		if len([]rune(c)) > ChunkChars {
			t.Errorf("chunk %d has %d runes", i, len([]rune(c)))
		}
	}
}

func TestHash_IsStableAndContentAddressed(t *testing.T) {
	a := Hash("lamplit")
	b := Hash("lamplit")
	c := Hash("lamplit ")
	if a != b {
		t.Error("Hash is not stable")
	}
	if a == c {
		t.Error("Hash ignored a difference in the chunk")
	}
	if len(a) != 64 {
		t.Errorf("Hash length = %d, want 64 hex characters", len(a))
	}
}

func TestEncodeDecode_RoundTripsFloat32(t *testing.T) {
	v := []float32{0.5, -1.25, 3.5e-7, 0}
	b := Encode(v)
	if len(b) != len(v)*4 {
		t.Fatalf("Encode returned %d bytes for %d components", len(b), len(v))
	}
	got := Decode(b)
	if len(got) != len(v) {
		t.Fatalf("Decode returned %d components, want %d", len(got), len(v))
	}
	for i := range v {
		if got[i] != v[i] {
			t.Errorf("component %d = %v, want %v", i, got[i], v[i])
		}
	}
	if Decode([]byte{1, 2, 3}) != nil {
		t.Error("Decode of a length that is not a multiple of 4 should be nil")
	}
	if len(Decode(nil)) != 0 {
		t.Error("Decode(nil) should be empty")
	}
}

func TestCosine(t *testing.T) {
	if got := Cosine([]float32{1, 0}, []float32{1, 0}); math.Abs(got-1) > 1e-9 {
		t.Errorf("identical vectors cosine = %v, want 1", got)
	}
	if got := Cosine([]float32{1, 0}, []float32{0, 1}); math.Abs(got) > 1e-9 {
		t.Errorf("orthogonal vectors cosine = %v, want 0", got)
	}
	if got := Cosine([]float32{1, 0}, []float32{-1, 0}); math.Abs(got+1) > 1e-9 {
		t.Errorf("opposite vectors cosine = %v, want -1", got)
	}
	// Degenerate inputs compare as no similarity, never NaN.
	if got := Cosine([]float32{0, 0}, []float32{1, 1}); got != 0 {
		t.Errorf("zero vector cosine = %v, want 0", got)
	}
	if got := Cosine([]float32{1, 2}, []float32{1, 2, 3}); got != 0 {
		t.Errorf("dimension mismatch cosine = %v, want 0", got)
	}
	if got := Cosine(nil, nil); got != 0 {
		t.Errorf("nil cosine = %v, want 0", got)
	}
	nan := float32(math.NaN())
	if got := Cosine([]float32{nan, 1}, []float32{1, 1}); math.IsNaN(got) {
		t.Error("cosine returned NaN for a NaN component")
	}
}

func FuzzChunk(f *testing.F) {
	f.Add("")
	f.Add("a short note")
	f.Add(strings.Repeat("word ", 900))
	f.Add(strings.Repeat("x", ChunkChars*2))
	f.Fuzz(func(t *testing.T, text string) {
		chunks := Chunk(text)
		for i, c := range chunks {
			if strings.TrimSpace(c) == "" {
				t.Fatalf("chunk %d is blank (%q)", i, c)
			}
			if n := len([]rune(c)); n > ChunkChars {
				t.Fatalf("chunk %d has %d runes, over %d", i, n, ChunkChars)
			}
		}
		again := Chunk(text)
		if len(again) != len(chunks) {
			t.Fatalf("Chunk is not deterministic: %d chunks then %d", len(chunks), len(again))
		}
		for i := range chunks {
			if again[i] != chunks[i] {
				t.Fatalf("Chunk is not deterministic at %d", i)
			}
		}
	})
}
