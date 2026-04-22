import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import type { Multipart, MultipartFile } from "@fastify/multipart";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import AdmZip from "adm-zip";
import { buildIntermediate, type BuildTarget } from "../pipeline/buildIntermediate";
import { renderDocxFromMarkdown, renderPdfFromHtml } from "../pipeline/renderers";

type ConvertFormat = "pdf" | "docx";

interface UploadUnit {
  originalName: string;
  extension: string;
  savedPath: string;
}

interface ParsedMultipart {
  formats: ConvertFormat[];
  markdownPathFromField?: string;
  uploads: UploadUnit[];
}

function isMultipartFile(part: Multipart): part is MultipartFile {
  return "file" in part;
}

function normalizeFormat(raw: string): ConvertFormat {
  const value = raw.toLowerCase().trim();
  if (value !== "pdf" && value !== "docx") {
    throw new Error("Invalid format. Expected 'pdf' or 'docx'.");
  }
  return value;
}

function sanitizeBaseName(name: string): string {
  return (
    name
      .replace(/\.[^/.]+$/, "")
      .replace(/[^a-zA-Z0-9._-]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "") || "converted"
  );
}

async function saveUploadToDisk(filePart: MultipartFile, destinationPath: string): Promise<void> {
  await fs.mkdir(path.dirname(destinationPath), { recursive: true });
  const chunks: Buffer[] = [];
  for await (const chunk of filePart.file) {
    chunks.push(Buffer.from(chunk));
  }
  await fs.writeFile(destinationPath, Buffer.concat(chunks));
}

async function parseMultipartToWorkspace(
  req: FastifyRequest,
  workspaceDir: string
): Promise<ParsedMultipart> {
  const formats: ConvertFormat[] = [];
  let markdownPathFromField: string | undefined;
  const uploads: UploadUnit[] = [];

  const uploadsDir = path.join(workspaceDir, "uploads");
  await fs.mkdir(uploadsDir, { recursive: true });

  const parts = req.parts();
  for await (const part of parts) {
    if (!isMultipartFile(part)) {
      if (part.fieldname === "format") {
        formats.push(normalizeFormat(String(part.value ?? "pdf")));
      } else if (part.fieldname === "formats") {
        formats.push(normalizeFormat(String(part.value ?? "")));
      } else if (part.fieldname === "markdownPath") {
        markdownPathFromField = String(part.value ?? "").trim() || undefined;
      }
      continue;
    }

    if (part.fieldname !== "file" && part.fieldname !== "files") {
      continue;
    }

    const originalName = part.filename || "upload.bin";
    const extension = path.extname(originalName).toLowerCase();
    if (![".md", ".markdown", ".zip"].includes(extension)) {
      throw new Error("Unsupported file type. Upload only .md, .markdown, or .zip files.");
    }

    const safeName = `${Date.now()}-${Math.random().toString(36).slice(2)}${extension || ".bin"}`;
    const savedPath = path.join(uploadsDir, safeName);
    await saveUploadToDisk(part, savedPath);

    uploads.push({ originalName, extension, savedPath });
  }

  if (uploads.length === 0) {
    throw new Error("No upload received. Provide one or more files.");
  }

  if (formats.length === 0) {
    formats.push("pdf");
  }

  return {
    formats: Array.from(new Set(formats)),
    markdownPathFromField,
    uploads
  };
}

async function extractZipSafely(zipPath: string, extractTo: string): Promise<void> {
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();

  for (const entry of entries) {
    const entryName = entry.entryName.replace(/\\/g, "/");
    const resolvedDest = path.resolve(extractTo, entryName);
    const relative = path.relative(extractTo, resolvedDest);

    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error(`Unsafe ZIP entry path: ${entry.entryName}`);
    }

    if (entry.isDirectory) {
      await fs.mkdir(resolvedDest, { recursive: true });
      continue;
    }

    await fs.mkdir(path.dirname(resolvedDest), { recursive: true });
    await fs.writeFile(resolvedDest, entry.getData());
  }
}

async function findMarkdownFile(rootDir: string): Promise<string | null> {
  const queue: string[] = [rootDir];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) {
      continue;
    }
    const items = await fs.readdir(current, { withFileTypes: true });
    for (const item of items) {
      const fullPath = path.join(current, item.name);
      if (item.isDirectory()) {
        queue.push(fullPath);
      } else if (item.isFile() && [".md", ".markdown"].includes(path.extname(item.name).toLowerCase())) {
        return fullPath;
      }
    }
  }
  return null;
}

async function resolveUpload(
  upload: UploadUnit,
  workspaceDir: string,
  markdownPathFromField?: string
): Promise<{ markdownPath: string; resourceRoot: string; inputBaseName: string }> {
  if (upload.extension === ".md" || upload.extension === ".markdown") {
    return {
      markdownPath: upload.savedPath,
      resourceRoot: workspaceDir,
      inputBaseName: sanitizeBaseName(upload.originalName)
    };
  }

  const extractedRoot = path.join(
    workspaceDir,
    "workspace",
    `${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  await fs.mkdir(extractedRoot, { recursive: true });
  await extractZipSafely(upload.savedPath, extractedRoot);

  if (markdownPathFromField) {
    const candidate = path.resolve(extractedRoot, markdownPathFromField);
    const rel = path.relative(extractedRoot, candidate);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error("markdownPath points outside extracted workspace.");
    }
    await fs.access(candidate);
    return {
      markdownPath: candidate,
      resourceRoot: extractedRoot,
      inputBaseName: sanitizeBaseName(path.basename(candidate))
    };
  }

  const found = await findMarkdownFile(extractedRoot);
  if (!found) {
    throw new Error(`No markdown file found in ZIP: ${upload.originalName}`);
  }
  return {
    markdownPath: found,
    resourceRoot: extractedRoot,
    inputBaseName: sanitizeBaseName(path.basename(found))
  };
}

const convertRoutes: FastifyPluginAsync = async (app) => {
  app.post("/api/convert", async (req, reply) => {
    const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "mdconv-"));
    const controller = new AbortController();
    const timeoutMs = 45_000;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const parsed = await parseMultipartToWorkspace(req, workspaceDir);
      const generatedFiles: Array<{ filename: string; data: Buffer }> = [];

      for (const upload of parsed.uploads) {
        const resolved = await resolveUpload(upload, workspaceDir, parsed.markdownPathFromField);
        const markdown = await fs.readFile(resolved.markdownPath, "utf8");

        for (const format of parsed.formats) {
          const target: BuildTarget = format;
          const intermediate = await buildIntermediate(markdown, target, resolved.resourceRoot);

          if (format === "pdf") {
            if (!intermediate.html) {
              throw new Error("Failed to build HTML intermediate for PDF.");
            }
            const pdfBuffer = await renderPdfFromHtml(intermediate.html, {
              signal: controller.signal,
              timeoutMs
            });
            generatedFiles.push({
              filename: `${resolved.inputBaseName}.pdf`,
              data: pdfBuffer
            });
            continue;
          }

          if (!intermediate.markdownForPandoc) {
            throw new Error("Failed to build markdown intermediate for DOCX.");
          }
          const docxBuffer = await renderDocxFromMarkdown(intermediate.markdownForPandoc, {
            signal: controller.signal,
            timeoutMs,
            workspaceDir: resolved.resourceRoot
          });
          generatedFiles.push({
            filename: `${resolved.inputBaseName}.docx`,
            data: docxBuffer
          });
        }
      }

      if (generatedFiles.length === 1) {
        const [single] = generatedFiles;
        const isPdf = single.filename.toLowerCase().endsWith(".pdf");
        reply
          .header(
            "Content-Type",
            isPdf
              ? "application/pdf"
              : "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          )
          .header("Content-Disposition", `attachment; filename="${single.filename}"`)
          .send(single.data);
        return;
      }

      const zip = new AdmZip();
      for (const file of generatedFiles) {
        zip.addFile(file.filename, file.data);
      }
      reply
        .header("Content-Type", "application/zip")
        .header("Content-Disposition", 'attachment; filename="converted-bundle.zip"')
        .send(zip.toBuffer());
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown conversion error";
      req.log.error({ err: error }, "Conversion request failed");
      reply.code(500).send({
        error: "conversion_failed",
        message
      });
    } finally {
      clearTimeout(timeout);
      controller.abort();
      await fs.rm(workspaceDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });
};

export default convertRoutes;
