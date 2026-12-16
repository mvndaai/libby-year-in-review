.PHONY: build serve test clean

build: web/main.wasm web/wasm_exec.js

web/main.wasm: $(shell find review cmd/wasm -name '*.go') go.mod
	GOOS=js GOARCH=wasm go build -trimpath -ldflags="-s -w" -o $@ ./cmd/wasm

web/wasm_exec.js:
	cp "$$(go env GOROOT)/lib/wasm/wasm_exec.js" $@

serve: build
	go run ./cmd/server

test:
	go test ./...
	GOOS=js GOARCH=wasm go vet ./cmd/wasm

clean:
	rm -f web/main.wasm web/wasm_exec.js
