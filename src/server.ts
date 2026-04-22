import Fastify, { FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";
import convertRoutes from "./routes/convert";

export function buildServer(): FastifyInstance {
  const app = Fastify({
    logger: true,
    bodyLimit: 30 * 1024 * 1024
  });

  app.register(multipart, {
    limits: {
      files: 25,
      fileSize: 25 * 1024 * 1024
    }
  });

  app.get("/health", async () => {
    return {
      ok: true,
      service: "md-lossless-converter",
      timestamp: new Date().toISOString()
    };
  });

  app.get("/", async (_req, reply) => {
    reply.type("text/html").send(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Markdown Converter</title>
  <style>
    :root {
      color-scheme: light;
      font-family: Inter, "Segoe UI", Roboto, Arial, sans-serif;
      line-height: 1.4;
    }
    body {
      margin: 0;
      background: #f5f7fb;
      color: #1f2937;
    }
    .wrap {
      max-width: 860px;
      margin: 2rem auto;
      padding: 0 1rem;
    }
    .card {
      background: #fff;
      border: 1px solid #e5e7eb;
      border-radius: 12px;
      padding: 1.25rem;
      box-shadow: 0 2px 12px rgba(0, 0, 0, 0.04);
    }
    h1 {
      margin: 0 0 0.25rem;
      font-size: 1.5rem;
    }
    p.sub {
      margin: 0 0 1rem;
      color: #4b5563;
    }
    .grid {
      display: grid;
      gap: 0.9rem;
    }
    label {
      display: block;
      font-weight: 600;
      margin-bottom: 0.35rem;
    }
    input[type="file"],
    input[type="text"],
    select,
    button {
      width: 100%;
      box-sizing: border-box;
      border-radius: 8px;
      border: 1px solid #d1d5db;
      padding: 0.6rem 0.7rem;
      font: inherit;
      background: #fff;
    }
    button {
      background: #2563eb;
      border-color: #1d4ed8;
      color: #fff;
      font-weight: 600;
      cursor: pointer;
    }
    button:disabled {
      opacity: 0.65;
      cursor: not-allowed;
    }
    .hint {
      color: #6b7280;
      font-size: 0.9rem;
    }
    .status {
      margin-top: 1rem;
      padding: 0.75rem 0.85rem;
      border-radius: 8px;
      font-size: 0.95rem;
      display: none;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .status.info {
      display: block;
      background: #eff6ff;
      border: 1px solid #bfdbfe;
      color: #1e3a8a;
    }
    .status.ok {
      display: block;
      background: #ecfdf5;
      border: 1px solid #bbf7d0;
      color: #065f46;
    }
    .status.error {
      display: block;
      background: #fef2f2;
      border: 1px solid #fecaca;
      color: #991b1b;
    }
    .footer {
      margin-top: 1rem;
      color: #6b7280;
      font-size: 0.9rem;
    }
    code {
      background: #f3f4f6;
      padding: 0.1rem 0.35rem;
      border-radius: 4px;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <h1>Markdown Converter</h1>
      <p class="sub">Convert Markdown to polished PDF or DOCX on <code>localhost:4444</code>.</p>

      <form id="convertForm" class="grid">
        <div>
          <label for="file">Input files (.md or .zip)</label>
          <input id="file" name="files" type="file" accept=".md,.markdown,.zip" multiple required />
          <div class="hint">Use ZIP when markdown references local assets (for example <code>images/</code>).</div>
        </div>

        <div>
          <label>Output formats</label>
          <div class="hint">Select one or both formats.</div>
          <div>
            <label><input id="formatPdf" type="checkbox" value="pdf" checked /> PDF</label>
            <label><input id="formatDocx" type="checkbox" value="docx" /> DOCX</label>
          </div>
        </div>

        <div>
          <label for="markdownPath">Optional markdown path inside ZIP</label>
          <input
            id="markdownPath"
            name="markdownPath"
            type="text"
            placeholder="docs/main.md"
          />
          <div class="hint">Leave empty to auto-detect first markdown file in ZIP.</div>
        </div>

        <button id="submitBtn" type="submit">Convert and download</button>
      </form>

      <div id="status" class="status" aria-live="polite"></div>

      <div class="footer">API endpoints: <code>GET /health</code> and <code>POST /api/convert</code></div>
    </div>
  </div>

  <script>
    const form = document.getElementById("convertForm");
    const fileInput = document.getElementById("file");
    const formatPdfInput = document.getElementById("formatPdf");
    const formatDocxInput = document.getElementById("formatDocx");
    const markdownPathInput = document.getElementById("markdownPath");
    const submitBtn = document.getElementById("submitBtn");
    const statusBox = document.getElementById("status");

    function setStatus(kind, message) {
      statusBox.className = "status " + kind;
      statusBox.textContent = message;
    }

    function resetStatus() {
      statusBox.className = "status";
      statusBox.textContent = "";
    }

    function inferFilename(baseName, format) {
      const clean = (baseName || "converted").replace(/\\.[^/.]+$/, "");
      return clean + "." + format;
    }

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      resetStatus();

      const files = Array.from(fileInput.files || []);
      if (files.length === 0) {
        setStatus("error", "Please choose at least one .md or .zip file.");
        return;
      }
      const formats = [];
      if (formatPdfInput.checked) {
        formats.push("pdf");
      }
      if (formatDocxInput.checked) {
        formats.push("docx");
      }
      if (formats.length === 0) {
        setStatus("error", "Please select at least one output format.");
        return;
      }
      const markdownPath = markdownPathInput.value.trim();

      const data = new FormData();
      for (const file of files) {
        data.append("files", file, file.name);
      }
      for (const format of formats) {
        data.append("formats", format);
      }
      if (markdownPath.length > 0) {
        data.append("markdownPath", markdownPath);
      }

      submitBtn.disabled = true;
      submitBtn.textContent = "Converting...";
      setStatus("info", "Uploading and converting. This may take a few seconds.");

      try {
        const response = await fetch("/api/convert", {
          method: "POST",
          body: data
        });

        if (!response.ok) {
          let detail = response.status + " " + response.statusText;
          try {
            const json = await response.json();
            if (json && json.message) {
              detail += "\\n" + json.message;
            }
          } catch (_) {
            // ignore json parse errors
          }
          throw new Error(detail);
        }

        const blob = await response.blob();
        const fallback = formats.length > 1 || files.length > 1
          ? "converted-bundle.zip"
          : inferFilename(files[0].name, formats[0]);
        const disposition = response.headers.get("content-disposition") || "";
        const match = disposition.match(/filename="([^"]+)"/i);
        const filename = match && match[1] ? match[1] : fallback;

        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);

        setStatus("ok", "Conversion succeeded. Download started: " + filename);
      } catch (error) {
        setStatus("error", "Conversion failed:\\n" + (error && error.message ? error.message : String(error)));
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = "Convert and download";
      }
    });
  </script>
</body>
</html>`);
  });

  app.register(convertRoutes);

  return app;
}

async function start(): Promise<void> {
  const app = buildServer();
  const port = Number(process.env.PORT ?? 4444);
  const host = process.env.HOST ?? "0.0.0.0";

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "Shutting down gracefully");
    try {
      await app.close();
      process.exit(0);
    } catch (error) {
      app.log.error({ err: error }, "Error during shutdown");
      process.exit(1);
    }
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });

  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  try {
    await app.listen({
      host,
      port
    });
    app.log.info(`Server listening on http://localhost:${port}`);
  } catch (error) {
    app.log.error({ err: error }, "Failed to start server");
    process.exit(1);
  }
}

void start();
