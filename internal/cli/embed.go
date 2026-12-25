package cli

import (
	"context"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/AutumnsGrove/ink/internal/embedder"
	"github.com/AutumnsGrove/ink/internal/embedjob"
	"github.com/AutumnsGrove/ink/internal/store"
)

// openRouterKeyName is the variable `ink embed -apply` reads. Its name may appear in docs and errors;
// its value never does.
const openRouterKeyName = "OPENROUTER_KEY"

// embedderFactory builds the real embedder. Tests pass their own through runEmbedWith, so no test can
// reach a provider.
type embedderFactory func(key, model string) embedjob.Embedder

func realEmbedder(key, model string) embedjob.Embedder { return embedder.New(key, model) }

// runEmbed is `ink embed` (S6b, D98, D99): the meaning index backfill. A dry run is the default; -apply
// is the one command in Inky Letters that makes an outbound call, and only to OpenRouter's embeddings
// endpoint, with note chunk text and nothing else.
func runEmbed(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	return runEmbedWith(ctx, args, stdout, stderr, realEmbedder)
}

func runEmbedWith(ctx context.Context, args []string, stdout, stderr io.Writer, makeEmbedder embedderFactory) int {
	fs := flag.NewFlagSet("embed", flag.ContinueOnError)
	fs.SetOutput(stderr)
	dataDir := fs.String("data", dataDirFromEnv(), "data directory (default from INK_DATA_DIR or ./data)")
	apply := fs.Bool("apply", false, "embed the chunks and write the index; without it this is a dry run")
	model := fs.String("model", "", "embedding model id (default "+embedder.DefaultModel+")")
	envPath := fs.String("env", defaultEnvPath(), "host .env file holding OPENROUTER_KEY (default INK_ENV_FILE, /run/ink/env or ./.env)")
	if err := fs.Parse(args); err != nil {
		return 2
	}

	modelID := strings.TrimSpace(*model)
	if modelID == "" {
		modelID = embedder.DefaultModel
	}

	// A dry run needs no key and builds no client: it reports what a real run would send and spend.
	var emb embedjob.Embedder
	if *apply {
		key, ok, keyErr := embeddingKey(*envPath)
		if keyErr != nil {
			fmt.Fprintf(stderr, "ink: embed: %v\n", keyErr)
			return 1
		}
		if !ok {
			fmt.Fprintf(stderr, "ink: embed: %s is empty or missing in %s or the environment; set it there and run again\n",
				openRouterKeyName, *envPath)
			return 1
		}
		emb = makeEmbedder(key, modelID)
	} else {
		emb = makeEmbedder("", modelID)
	}

	st, err := store.Open(ctx, *dataDir)
	if err != nil {
		fmt.Fprintf(stderr, "ink: embed: %v\n", err)
		return 1
	}
	defer func() { _ = st.Close() }()

	rep, jobErr := embedjob.Run(ctx, st, emb, embedjob.Options{Apply: *apply})
	printEmbedReport(stdout, rep)
	if jobErr != nil {
		fmt.Fprintf(stderr, "ink: embed: %v\n", jobErr)
		return 1
	}
	if !*apply {
		fmt.Fprintln(stdout, "embed: dry run; nothing was sent or written (add -apply to embed)")
	}
	return 0
}

// embeddingKey reads OPENROUTER_KEY from the host .env file, falling back to the process environment.
// It reports presence only: the value is handed to the embedder and never printed, logged or returned.
func embeddingKey(envPath string) (string, bool, error) {
	var key string
	if body, err := os.ReadFile(envPath); err == nil {
		key = strings.TrimSpace(parseEnvFile(string(body))[openRouterKeyName])
	} else if !os.IsNotExist(err) {
		return "", false, fmt.Errorf("cannot read %s", envPath)
	}
	if key == "" {
		key = strings.TrimSpace(os.Getenv(openRouterKeyName))
	}
	return key, key != "", nil
}

// printEmbedReport writes counts only: no note text, no paths.
func printEmbedReport(w io.Writer, rep embedjob.Report) {
	kind := "dry run"
	if rep.Applied {
		kind = "apply"
	}
	fmt.Fprintf(w, "embed (%s) with %s\n", kind, rep.Model)
	fmt.Fprintf(w, "  notes: %d\n", rep.Notes)
	fmt.Fprintf(w, "  chunks: %d (kept: %d, to embed: %d)\n", rep.Chunks, rep.Kept, rep.Planned)
	fmt.Fprintf(w, "  estimated tokens: ~%d\n", rep.EstimatedTokens)
	if !rep.Applied {
		return
	}
	fmt.Fprintf(w, "  embedded: %d chunk(s) in %d call(s)\n", rep.Embedded, rep.Batches)
	fmt.Fprintf(w, "  tokens: %d, cost: $%.4f\n", rep.Tokens, rep.CostUSD)
	fmt.Fprintf(w, "  notes written: %d, stale paths removed: %d\n", rep.NotesWritten, rep.Removed)
}
