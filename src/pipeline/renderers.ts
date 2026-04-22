import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

export interface BaseRenderOptions {
  timeoutMs: number;
  signal: AbortSignal;
}

export interface PdfRenderOptions extends BaseRenderOptions {
  pageFormat?: "A4" | "Letter";
  marginTop?: string;
  marginRight?: string;
  marginBottom?: string;
  marginLeft?: string;
}

export interface DocxRenderOptions extends BaseRenderOptions {
  workspaceDir: string;
}

interface ExecResult {
  stdout: string;
  stderr: string;
}

function wrapHtmlDocument(content: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    font-family: "Inter", "Segoe UI", Arial, sans-serif;
    line-height: 1.45;
    font-size: 12pt;
  }
  body {
    padding: 24px;
  }
  img {
    max-width: 100%;
    height: auto;
  }
  pre, code {
    font-family: "JetBrains Mono", "Fira Code", monospace;
  }
  table {
    border-collapse: collapse;
    width: 100%;
  }
  th, td {
    border: 1px solid #d0d0d0;
    padding: 6px 8px;
    vertical-align: top;
  }
  blockquote {
    margin-left: 0;
    padding-left: 12px;
    border-left: 3px solid #c9c9c9;
    color: #444;
  }
</style>
</head>
<body>
${content}
</body>
</html>`;
}

function createAbortPromise(signal: AbortSignal): Promise<never> {
  if (signal.aborted) {
    return Promise.reject(new Error("Operation aborted"));
  }

  return new Promise<never>((_, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(new Error("Operation aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function withTimeoutAndAbort<T>(
  task: Promise<T>,
  timeoutMs: number,
  signal: AbortSignal
): Promise<T> {
  let timeoutId: NodeJS.Timeout;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`Operation timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([task, timeoutPromise, createAbortPromise(signal)]);
  } finally {
    clearTimeout(timeoutId!);
  }
}

export async function execWithTimeout(
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs: number; signal: AbortSignal }
): Promise<ExecResult> {
  const child = spawn(command, args, {
    cwd: options.cwd,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true
  });

  let stdout = "";
  let stderr = "";

  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });

  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  const killProcessGroup = () => {
    if (!child.pid) {
      return;
    }
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Process might already be gone.
    }
  };

  const onAbort = () => {
    killProcessGroup();
  };

  options.signal.addEventListener("abort", onAbort, { once: true });

  const timer = setTimeout(() => {
    killProcessGroup();
  }, options.timeoutMs);

  try {
    const [exitCode] = (await once(child, "close")) as [number | null];
    if (exitCode !== 0) {
      throw new Error(
        `Command failed (${command}) exitCode=${exitCode}\n${stderr || "(no stderr output)"}`
      );
    }
    return { stdout, stderr };
  } finally {
    clearTimeout(timer);
    options.signal.removeEventListener("abort", onAbort);
    killProcessGroup();
  }
}

export async function renderPdfFromHtml(
  html: string,
  options: PdfRenderOptions
): Promise<Buffer> {
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let page: Page | null = null;

  try {
    browser = await chromium.launch({ headless: true });
    context = await browser.newContext();
    page = await context.newPage();

    await withTimeoutAndAbort(
      page.setContent(wrapHtmlDocument(html), { waitUntil: "networkidle" }),
      options.timeoutMs,
      options.signal
    );

    const pdfTask = page.pdf({
      printBackground: true,
      preferCSSPageSize: true,
      format: options.pageFormat ?? "A4",
      margin: {
        top: options.marginTop ?? "18mm",
        right: options.marginRight ?? "15mm",
        bottom: options.marginBottom ?? "18mm",
        left: options.marginLeft ?? "15mm"
      }
    });

    const pdfBuffer = await withTimeoutAndAbort(
      pdfTask,
      options.timeoutMs,
      options.signal
    );

    return Buffer.from(pdfBuffer);
  } finally {
    await page?.close().catch(() => undefined);
    await context?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
  }
}

export async function renderDocxFromMarkdown(
  markdown: string,
  options: DocxRenderOptions
): Promise<Buffer> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "pandoc-"));
  const inputMdPath = path.join(tempDir, "input.md");
  const outputDocxPath = path.join(tempDir, "output.docx");

  try {
    await fs.writeFile(inputMdPath, markdown, "utf8");

    const resourcePath = options.workspaceDir;
    const referenceDocPath = path.resolve("templates/reference.docx");
    await fs.access(referenceDocPath).catch(() => {
      throw new Error(
        "templates/reference.docx was not found. Run `node scripts/ensure-reference-docx.cjs` and ensure pandoc is installed."
      );
    });

    const args = [
      inputMdPath,
      "--from=markdown+tex_math_dollars+footnotes+pipe_tables+task_lists+raw_html",
      "--to=docx",
      "--resource-path",
      resourcePath,
      "--reference-doc",
      referenceDocPath,
      "--output",
      outputDocxPath
    ];

    await execWithTimeout("pandoc", args, {
      cwd: tempDir,
      timeoutMs: options.timeoutMs,
      signal: options.signal
    });

    return await fs.readFile(outputDocxPath);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
