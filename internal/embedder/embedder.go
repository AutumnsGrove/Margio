// Package embedder is the one outbound door for the meaning index (S6b, D98, D99): it turns a batch of
// note chunks into vectors through the house embed contract (github.com/AutumnsGrove/nova/embed) with
// OpenRouter as the provider. Nothing else in Inky Letters calls a model, and the key only ever reaches
// this package as a value the operator put in ~/ink/.env.
package embedder

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strings"

	"github.com/AutumnsGrove/nova/embed"
	"github.com/AutumnsGrove/nova/embed/openrouter"
)

// DefaultModel is the embedding model she approved (D98): Nova's own cheap hosted default, 1024 dims.
const DefaultModel = "perplexity/pplx-embed-v1-0.6b"

// Result is one embedding call's outcome, with what it cost.
type Result struct {
	Vectors [][]float32
	Model   string
	Dims    int
	Tokens  int
	CostUSD float64
}

// Embedder turns texts into vectors, one per input, in input order.
type Embedder interface {
	Model() string
	Embed(ctx context.Context, texts []string) (Result, error)
}

// Client is the real embedder: Nova's embed contract over OpenRouter's OpenAI-compatible endpoint.
type Client struct {
	model string
	inner embed.Embedder
}

var _ Embedder = (*Client)(nil)

// New builds the OpenRouter embedder with the house preset. An empty model takes DefaultModel.
func New(apiKey, model string) *Client {
	return NewWithEndpoint(apiKey, model, "", nil)
}

// NewWithEndpoint is New with the API root and HTTP client spelled out, for a proxy and for tests that
// point it at a local stand-in server.
func NewWithEndpoint(apiKey, model, baseURL string, hc *http.Client) *Client {
	if strings.TrimSpace(model) == "" {
		model = DefaultModel
	}
	inner := openrouter.New(openrouter.Config{APIKey: apiKey, BaseURL: baseURL, HTTPClient: hc})
	return &Client{model: model, inner: inner}
}

// Model is the model id this client sends.
func (c *Client) Model() string { return c.model }

// Embed sends one batch. An empty batch makes no call; a blank or over-long input is refused by the
// contract before anything leaves the process, and a failed call returns no vectors at all (the adapter
// never hands back half a batch, so a partial index cannot be built from it).
func (c *Client) Embed(ctx context.Context, texts []string) (Result, error) {
	if len(texts) == 0 {
		return Result{Model: c.model}, nil
	}
	req := embed.Request{Model: c.model, Input: texts}
	if err := req.Validate(); err != nil {
		return Result{}, fmt.Errorf("embedder: %w", err)
	}
	resp, err := c.inner.Embed(ctx, req)
	if err != nil {
		return Result{}, fmt.Errorf("embedder: %w", err)
	}
	if err := embed.ValidateResponse(req, resp); err != nil {
		return Result{}, fmt.Errorf("embedder: %w", err)
	}
	return Result{
		Vectors: resp.Vectors,
		Model:   c.model,
		Dims:    resp.Dims,
		Tokens:  resp.Usage.TotalTokens,
		CostUSD: resp.Usage.CostUSD,
	}, nil
}

// Fake is a deterministic in-process Embedder for tests: no network, no clock. With no Vector function it
// builds each vector from the text's sha256, so the same text always embeds the same way; a test that
// wants meaning-like similarity supplies its own Vector function.
type Fake struct {
	Dims int
	// Err, when set, is what every call returns.
	Err error
	// Vector, when set, builds one vector for one text; its length should match Dims.
	Vector func(text string) []float32
	// FailAfter, when positive, makes the call that would be number FailAfter+1 fail: a provider going
	// down part-way through a backfill.
	FailAfter int
	// Calls counts the batches asked of the fake and Batches keeps them, for assertions on batching.
	Calls   int
	Batches [][]string
}

var _ Embedder = (*Fake)(nil)

// Model is the fake's model id.
func (f *Fake) Model() string { return "fake/embed-test" }

// Embed answers a batch without leaving the process.
func (f *Fake) Embed(_ context.Context, texts []string) (Result, error) {
	f.Calls++
	f.Batches = append(f.Batches, append([]string(nil), texts...))
	if f.Err != nil {
		return Result{}, f.Err
	}
	if f.FailAfter > 0 && f.Calls > f.FailAfter {
		return Result{}, errors.New("fake: provider is down")
	}
	dims := f.Dims
	if dims <= 0 {
		dims = 4
	}
	vectors := make([][]float32, len(texts))
	for i, text := range texts {
		if f.Vector != nil {
			vectors[i] = f.Vector(text)
			continue
		}
		vectors[i] = hashVector(text, dims)
	}
	return Result{
		Vectors: vectors,
		Model:   f.Model(),
		Dims:    dims,
		Tokens:  3 * len(texts),
	}, nil
}

// hashVector spreads a text's sha256 over the components, in a small range so cosine stays meaningful.
func hashVector(text string, dims int) []float32 {
	sum := sha256.Sum256([]byte(text))
	out := make([]float32, dims)
	for i := range out {
		word := binary.LittleEndian.Uint32(sum[(i*4)%len(sum):])
		out[i] = float32(float64(word)/float64(math.MaxUint32)*2 - 1)
	}
	return out
}
