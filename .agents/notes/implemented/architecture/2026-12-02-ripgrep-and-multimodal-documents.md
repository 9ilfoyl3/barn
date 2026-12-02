# Agent Note: Host-owned ripgrep and multimodal document inspection

Status: implemented

## Problem

The original `find_files` and `search_files` implementation walked directories in JavaScript and read every candidate file in full. That is adequate for a small workspace but slow for a Desktop or a mounted drive with many files. Office files and scanned documents also contain no searchable UTF-8 text, so text search alone returns incomplete results.

A persistent local index and a general OCR pipeline were considered, but they add stale state, background crawling, storage of sensitive text, and another extraction model. Barn's product direction favors local-first, bounded work over a permanently maintained search index.

## Decision

`search_files` and `find_files` use a Host-owned ripgrep backend when a pinned binary is available, with the existing JavaScript walker as fallback. The backend is not exposed as a raw shell command: the Host validates the root, builds fixed argv, disables user ripgrep config, passes no shell, caps output, and terminates the process on timeout, cancellation, or result limits.

The binary is resolved by absolute path. Bundled builds use `resources/rg/<platform>-<arch>/rg` (or `rg.exe`). Development builds may fall back to `rg` on PATH; packaged builds do not depend on user PATH. `pnpm ripgrep:fetch` downloads the pinned macOS binary and `pnpm ripgrep:fetch:win` prepares Windows x64 with checksum verification. Package scripts fetch the binary before building.

Search roots reuse the access-mode and credential deny policy. User-file searches include hidden files and ignore ordinary `.gitignore` files while excluding generated directories, recycle/system metadata, and credential paths. Workspace searches retain ignore-file behavior. Windows runs the bundled `rg.exe` directly through Node `spawn`, so the search path does not depend on PowerShell or Windows Search.

There is no persistent document index and no OCR fallback. Documents with a text layer use `read_document_text`: PDF through `pdfjs-dist`; DOCX/PPTX/XLSX through `fflate`; plain text directly. Image-only or scanned PDFs use `view_document_pages`, which renders bounded page images through `pdfjs-dist` and `@napi-rs/canvas`. Images use `view_images`. The resulting image content blocks go to the selected multimodal model. Page count, pixels, file size, and total image size are bounded.

## Alternatives considered

**Persistent SQLite/FTS index with file watching.** Rejected because it stores document text, needs crawl and invalidation lifecycle, and makes privacy and stale-data behavior harder to explain. It can be added later without changing the search tool contract.

**General OCR pipeline.** Rejected because the product has no local OCR runtime, OCR loses layout and handwriting context, and the configured models can inspect page images directly. OCR remains absent rather than a hidden fallback.

**Windows Search or Everything integration.** Rejected as a primary path because availability and indexing differ by machine, and the result contract would diverge from workspace search. ripgrep is deterministic and already matches the code-search workflow.

**Run rg through the existing shell tool.** Rejected because the shell backend is currently macOS-only and a general shell exposes far more authority than a read-only search process.

**Move the Agent into the Host as some local Agent products do.** Rejected because Barn keeps model-driven execution behind Host-owned typed tools. ripgrep runs as a narrow Host capability instead.

## Consequences

- Large plain-text searches use a native, streaming backend and stop at the result limit instead of collecting all output first.
- Windows can use the same search path once the packaged `rg.exe` is present; no Windows shell backend is required for search.
- A missing or untrusted ripgrep binary falls back to the JavaScript walker rather than executing an arbitrary PATH entry in a packaged app.
- Office text extraction is cheap for documents with a text layer. Image-only files require a vision-capable model and consume image tokens.
- Repeated semantic searches over scanned files have no index to amortize cost; callers should narrow by folder, name, date, or page range.
- There is no OCR result to persist, and no document text index to invalidate.
