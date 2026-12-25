package embedder

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// fakeServer is a local stand-in for OpenRouter's embeddings endpoint: it records what it was sent and
// answers in the wire shape Nova's embed contract parses. No live provider is ever dialled.
type fakeServer struct {
	*httptest.Server
	calls    int
	lastBody map[string]any
	auth     string
	status   int
	body     string
}

func newFake(t *testing.T, dims int) *fakeServer {
	t.Helper()
	f := &fakeServer{status: http.StatusOK}
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.calls++
		f.auth = r.Header.Get("Authorization")
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		f.lastBody = body
		if f.status != http.StatusOK {
			w.WriteHeader(f.status)
			_, _ = w.Write([]byte(f.body))
			return
		}
		inputs, _ := body["input"].([]any)
		data := make([]map[string]any, 0, len(inputs))
		for i := range inputs {
			vec := make([]float32, dims)
			vec[0] = float32(i + 1)
			data = append(data, map[string]any{"index": i, "embedding": vec})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data":  data,
			"usage": map[string]any{"prompt_tokens": 12 * len(inputs), "cost": 0.0004},
		})
	}))
	t.Cleanup(f.Close)
	return f
}

func TestClient_EmbedSendsTheModelAndKeyAndReturnsVectorsWithUsage(t *testing.T) {
	fake := newFake(t, 3)
	c := NewWithEndpoint("sk-test-key", DefaultModel, fake.URL, nil)
	out, err := c.Embed(context.Background(), []string{"first chunk", "second chunk"})
	if err != nil {
		t.Fatalf("Embed: %v", err)
	}
	if fake.lastBody["model"] != DefaultModel {
		t.Errorf("model sent = %v, want %s", fake.lastBody["model"], DefaultModel)
	}
	if fake.auth != "Bearer sk-test-key" {
		t.Errorf("authorization header missing or wrong")
	}
	if len(out.Vectors) != 2 || out.Dims != 3 {
		t.Fatalf("got %d vector(s) of %d dims, want 2 of 3", len(out.Vectors), out.Dims)
	}
	if out.Vectors[1][0] != 2 {
		t.Errorf("vectors are not in input order: %v", out.Vectors)
	}
	if out.Model != DefaultModel {
		t.Errorf("model = %q, want the configured id", out.Model)
	}
	if out.Tokens != 24 || out.CostUSD == 0 {
		t.Errorf("usage = %d tokens, $%v; want the provider's report passed through", out.Tokens, out.CostUSD)
	}
}

func TestClient_EmbedEmptyBatchMakesNoCall(t *testing.T) {
	fake := newFake(t, 3)
	c := NewWithEndpoint("sk-test-key", DefaultModel, fake.URL, nil)
	out, err := c.Embed(context.Background(), nil)
	if err != nil {
		t.Fatalf("Embed: %v", err)
	}
	if len(out.Vectors) != 0 || fake.calls != 0 {
		t.Errorf("empty batch: %d vectors, %d calls; want none of either", len(out.Vectors), fake.calls)
	}
}

func TestClient_EmbedRefusesAnEmptyInputWithoutCallingOut(t *testing.T) {
	fake := newFake(t, 3)
	c := NewWithEndpoint("sk-test-key", DefaultModel, fake.URL, nil)
	if _, err := c.Embed(context.Background(), []string{"ok", "   "}); err == nil {
		t.Fatal("Embed of a blank chunk succeeded, want an error")
	}
	if fake.calls != 0 {
		t.Errorf("a refused batch still made %d call(s)", fake.calls)
	}
}

func TestClient_EmbedPassesAProvidersFailureBackWithoutTheKey(t *testing.T) {
	fake := newFake(t, 3)
	fake.status = http.StatusUnauthorized
	fake.body = `{"error":{"message":"bad key sk-test-key"}}`
	c := NewWithEndpoint("sk-test-key", DefaultModel, fake.URL, nil)
	_, err := c.Embed(context.Background(), []string{"a chunk"})
	if err == nil {
		t.Fatal("Embed succeeded on a 401, want an error")
	}
	if strings.Contains(err.Error(), "sk-test-key") {
		t.Errorf("the error echoes the API key: %v", err)
	}
}

func TestClient_EmbedRefusesAMalformedResponse(t *testing.T) {
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"data":[{"index":0,"embedding":[]}]}`))
	}))
	t.Cleanup(bad.Close)
	c := NewWithEndpoint("sk-test-key", DefaultModel, bad.URL, nil)
	if _, err := c.Embed(context.Background(), []string{"a chunk"}); err == nil {
		t.Fatal("Embed accepted an empty vector, want an error")
	}
}

func TestClient_EmbedHonoursContextCancellation(t *testing.T) {
	fake := newFake(t, 3)
	c := NewWithEndpoint("sk-test-key", DefaultModel, fake.URL, nil)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := c.Embed(ctx, []string{"a chunk"}); err == nil {
		t.Fatal("Embed succeeded on a cancelled context")
	} else if !errors.Is(err, context.Canceled) {
		t.Errorf("error = %v, want it to wrap context.Canceled", err)
	}
}

func TestNew_UsesTheHouseDefaultModelAndOpenRouter(t *testing.T) {
	c := New("sk-test-key", "")
	if c.Model() != DefaultModel {
		t.Errorf("Model() = %q, want %q", c.Model(), DefaultModel)
	}
	if DefaultModel != "perplexity/pplx-embed-v1-0.6b" {
		t.Errorf("DefaultModel = %q; the model was approved by name (D98)", DefaultModel)
	}
}

func TestFakeEmbedder_SatisfiesTheInterface(t *testing.T) {
	var e Embedder = &Fake{Dims: 2}
	out, err := e.Embed(context.Background(), []string{"a", "b"})
	if err != nil {
		t.Fatalf("Fake.Embed: %v", err)
	}
	if len(out.Vectors) != 2 || out.Dims != 2 {
		t.Fatalf("Fake.Embed = %d vectors of %d dims", len(out.Vectors), out.Dims)
	}
}
