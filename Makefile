SHELL := /bin/bash

# Inky Letters: the real binary, the embedded PWA and every check CI runs.
#
# Pure Go, no cgo in any build. `go test -race` is the only place cgo is allowed to appear, because the race
# runtime needs it; the `nocgo` target proves nothing of ours does.

GO         ?= go
PNPM       ?= pnpm
BIN        ?= bin/ink
WEB_DIR    := web
EMBED_DIR  := internal/webui/dist
FUZZTIME   ?= 10s

GO_FILES   := $(shell find . -name '*.go' -not -path './$(WEB_DIR)/node_modules/*')
GOVERSION  := $(shell $(GO) env GOVERSION)

.DEFAULT_GOAL := check
.PHONY: help check check-fast fmt fmt-check vet lint test test-watcher test-backup nocgo web web-check web-e2e guard gitleaks build clean tidy version verify-embed fuzz-smoke

help: ## Show this help
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

## --- checks --------------------------------------------------------------------------------------------

check: fmt-check vet lint test test-watcher test-backup guard web-check ## Everything CI requires, locally
	@echo "check: all green"

check-fast: fmt-check vet test test-watcher test-backup guard ## The quick subset for a pre-commit hook (skips lint and the web build)

fmt: ## Format Go and the docs
	$(GO) run mvdan.cc/gofumpt@v0.12.0 -l -w . || gofumpt -w .

fmt-check: ## Fail if any Go file is not gofumpt-clean
	@out="$$(gofumpt -l $(GO_FILES) 2>/dev/null || $(GO) run mvdan.cc/gofumpt@v0.12.0 -l $(GO_FILES))"; \
	if [ -n "$$out" ]; then echo "not gofumpt-clean:"; echo "$$out"; exit 1; fi
	@echo "fmt-check: clean"

vet: ## go vet
	$(GO) vet ./...

lint: ## staticcheck and golangci-lint
	staticcheck ./...
	golangci-lint run

test: ## go test -race -shuffle=on ./... (the only cgo use)
	CGO_ENABLED=1 $(GO) test -race -shuffle=on -count=1 ./...

test-watcher: ## The update watcher against fake docker/curl/timeout/sleep
	bash deploy/watcher/test.sh

test-backup: ## The nightly backup script against fake docker/rclone/timeout
	bash deploy/backup/test.sh

fuzz-smoke: ## A short run of every fuzz target; guards the parsers that take untrusted input
	@set -e; \
	grep -rhoE '^func (Fuzz[A-Za-z0-9_]+)' --include='*_test.go' . | awk '{print $$2}' | sort -u | while read -r t; do \
	  grep -rlE "^func $${t}\(" --include='*_test.go' . | sort | while read -r file; do \
	    pkg="$$(dirname "$${file}")"; \
	    echo "fuzz-smoke: $${t} in $${pkg}"; \
	    ( cd "$${pkg}" && $(GO) test -run '^$$' -fuzz "^$${t}$$" -fuzztime=$(FUZZTIME) . ); \
	  done; \
	done

nocgo: ## Prove the whole module builds with cgo off, and compiles for the potato
	CGO_ENABLED=0 $(GO) build ./...
	CGO_ENABLED=0 GOOS=linux GOARCH=arm64 $(GO) build -o /dev/null ./cmd/ink

guard: verify-embed ## The project's own invariants (scripts/guard.sh all)
	@bash scripts/guard.sh all

verify-embed: ## Only the placeholder may be committed under the embed directory
	@bash scripts/guard.sh embed

gitleaks: ## Scan the working tree for secrets
	gitleaks detect --no-banner --redact --source .

## --- frontend ------------------------------------------------------------------------------------------

web: ## Build SvelteKit into the embed directory
	@test -f $(WEB_DIR)/package.json || { echo "web: no $(WEB_DIR)/package.json yet"; exit 1; }
	cd $(WEB_DIR) && $(PNPM) install --frozen-lockfile
	cd $(WEB_DIR) && $(PNPM) run build
	@rm -rf $(EMBED_DIR)
	@mkdir -p $(EMBED_DIR)
	@cp -R $(WEB_DIR)/build/. $(EMBED_DIR)/
	@# The placeholder is the only file under the embed directory that is ever committed.
	@touch $(EMBED_DIR)/.gitkeep
	@echo "web: built into $(EMBED_DIR)"

web-check: ## svelte-check, lint, format and Vitest for the frontend (skipped until web/ exists)
	@if [ ! -f $(WEB_DIR)/package.json ]; then \
	  echo "web-check: no $(WEB_DIR)/package.json yet, skipped"; \
	else \
	  cd $(WEB_DIR) && $(PNPM) install --frozen-lockfile && $(PNPM) run check && $(PNPM) run lint && $(PNPM) run format:check && $(PNPM) run test:unit; \
	fi

web-e2e: ## Playwright, axe and the walker against the real binary (needs `make web` and the binary)
	@test -x $(BIN) || { echo "web-e2e: $(BIN) is missing; run make build"; exit 1; }
	cd $(WEB_DIR) && $(PNPM) exec playwright test

## --- build ---------------------------------------------------------------------------------------------

build: ## Build the binary
	$(GO) build -o $(BIN) ./cmd/ink

tidy:
	$(GO) mod tidy

clean:
	rm -rf bin $(WEB_DIR)/build $(WEB_DIR)/.svelte-kit
	@rm -rf $(EMBED_DIR) && mkdir -p $(EMBED_DIR) && touch $(EMBED_DIR)/.gitkeep

version:
	@echo "$(GOVERSION)"
