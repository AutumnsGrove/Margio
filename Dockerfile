# Inky Letters' image. Two build stages and one small run stage: the potato pulls the image and compiles
# nothing. Base images are pinned by digest and kept fresh by Dependabot (house §2.7).

FROM --platform=$BUILDPLATFORM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS web
WORKDIR /src/web
# Node 25 and later no longer ship corepack, so pnpm is installed directly at a pinned version.
RUN npm install -g pnpm@10.32.1
# The lockfile first, so a source-only change does not reinstall the world.
COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
RUN pnpm run build

FROM --platform=$BUILDPLATFORM golang:1.27.5-trixie@sha256:9e90ede802d84ae4c908cea5ebd9751386bd5c925d94e51c45b38844341e4e50 AS build
WORKDIR /src
# The module file first, so a source-only change reuses the downloaded modules.
COPY go.mod ./
RUN go mod download
COPY . .
# The frontend the web stage built replaces the placeholder the repository carries.
COPY --from=web /src/web/build ./internal/webui/dist
ARG TARGETOS=linux
ARG TARGETARCH=arm64
ARG VERSION=dev
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build \
      -trimpath -buildvcs=false \
      -ldflags "-s -w -X github.com/AutumnsGrove/ink/internal/version.Version=${VERSION}" \
      -o /out/ink ./cmd/ink

FROM gcr.io/distroless/static-debian12:nonroot@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab
ARG VERSION=dev
LABEL org.opencontainers.image.title="Inky Letters" \
      org.opencontainers.image.description="A personal markdown notebook" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.source="https://github.com/AutumnsGrove/ink" \
      org.opencontainers.image.licenses="MIT"
COPY --from=build /out/ink /ink
# The service is loopback on the host; compose publishes 127.0.0.1:${INK_PORT}:8080, and tailscale serve
# is the only way in (docs/STANDARDS.md).
EXPOSE 8080
USER nonroot:nonroot
# Distroless has no shell or curl; the binary asks itself.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 CMD ["/ink", "healthcheck"]
ENTRYPOINT ["/ink", "serve"]
