.PHONY: build build-go serve serve-go test clean

# wasm_exec.js (the glue between the browser and the compiled wasm) isn't
# committed: the page loads it from jsDelivr. Each build writes
# web/wasm_exec_src.js with the URL for the exact compiler version and an
# integrity hash of the compiler's local copy (see scripts/wasm-exec-src.sh).
CDN = https://cdn.jsdelivr.net/gh

# build compiles with TinyGo (about 1 MB, 0.4 MB gzipped). -panic=trap drops
# panic messages to save space; a panic shows as a wasm "unreachable" error,
# so use build-go to debug one.
build:
	tinygo build -o web/main.wasm -target wasm -no-debug -opt=z -panic=trap ./cmd/wasm
	v=$$(tinygo version | awk '{print $$3}'); \
	sh scripts/wasm-exec-src.sh "$(CDN)/tinygo-org/tinygo@v$$v/targets/wasm_exec.js" \
		"$$(tinygo env TINYGOROOT)/targets/wasm_exec.js" "tinygo $$v"

# build-go compiles with the standard Go toolchain (about 5.3 MB, 1.4 MB
# gzipped), with readable panics. Don't commit this build.
build-go:
	GOOS=js GOARCH=wasm go build -trimpath -ldflags="-s -w" -o web/main.wasm ./cmd/wasm
	v=$$(go env GOVERSION); \
	sh scripts/wasm-exec-src.sh "$(CDN)/golang/go@$$v/lib/wasm/wasm_exec.js" \
		"$$(go env GOROOT)/lib/wasm/wasm_exec.js" "$$v"

serve: build
	go run ./cmd/server

serve-go: build-go
	go run ./cmd/server

test:
	go test ./...
	tinygo test ./review
	GOOS=js GOARCH=wasm go vet ./cmd/wasm

clean:
	rm -f web/main.wasm web/wasm_exec_src.js
