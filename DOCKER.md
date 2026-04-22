# Docker Deployment

## Build image

```bash
docker build -t md-lossless-converter:latest .
```

## Run container

```bash
docker run --rm -p 4444:4444 --name md-converter md-lossless-converter:latest
```

## Run with Docker Compose

```bash
docker compose up -d --build
docker compose ps
```

## Verify

```bash
curl http://localhost:4444/health
```

## Notes

- Image uses non-root user `pwuser`.
- Chromium + runtime dependencies are included via Playwright base image.
- `pandoc` is installed for DOCX conversion.
- `tini` is used as PID 1 for clean signal handling and process reaping.
