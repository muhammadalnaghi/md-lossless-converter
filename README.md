# Markdown Lossless Converter

Local web app and API for converting Markdown files into polished PDF and DOCX outputs.

## Features

- Upload `.md` or `.zip` (with local assets)
- Convert one or many files in one request
- Select one or both formats (`pdf`, `docx`)
- Output is either a single file or a bundled zip
- Runs locally on `http://localhost:4444`

## Quick Start (Local)

```bash
npm install
npm run dev
```

Open:

- `http://localhost:4444/`
- `http://localhost:4444/health`

## API

`POST /api/convert` (multipart/form-data)

- `files` (required, repeatable): `.md`, `.markdown`, `.zip`
- `formats` (optional, repeatable): `pdf`, `docx` (default `pdf`)
- `markdownPath` (optional): path to markdown inside uploaded zip

## Docker

Build:

```bash
docker build -t md-lossless-converter:latest .
```

Run:

```bash
docker run --rm -d -p 4444:4444 --name md-converter md-lossless-converter:latest
```

Or with compose:

```bash
docker compose up -d --build
```

## Notes

- PDF rendering uses Playwright/Chromium.
- DOCX rendering uses Pandoc with `templates/reference.docx`.
