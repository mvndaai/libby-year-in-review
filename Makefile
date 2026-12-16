.PHONY: build build-go serve serve-go test clean

# build compiles with TinyGo (about 1 MB, 0.4 MB gzipped). -panic=trap drops
# panic messages to save space; a panic shows as a wasm "unreachable" error,
# so use build-go to debug one. main.wasm and wasm_exec.js must come from the
# same compiler, so both are always rebuilt together.
build:
	tinygo build -o web/main.wasm -target wasm -no-debug -opt=z -panic=trap ./cmd/wasm
	cp "$$(tinygo env TINYGOROOT)/targets/wasm_exec.js" web/wasm_exec.js

# build-go compiles with the standard Go toolchain (about 5.3 MB, 1.4 MB
# gzipped), with readable panics. Don't commit this build.
build-go:
	GOOS=js GOARCH=wasm go build -trimpath -ldflags="-s -w" -o web/main.wasm ./cmd/wasm
	cp "$$(go env GOROOT)/lib/wasm/wasm_exec.js" web/wasm_exec.js

serve: build
	go run ./cmd/server

serve-go: build-go
	go run ./cmd/server

test:
	go test ./...
	tinygo test ./review
	GOOS=js GOARCH=wasm go vet ./cmd/wasm

clean:
	rm -f web/main.wasm web/wasm_exec.js
