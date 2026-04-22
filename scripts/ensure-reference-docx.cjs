#!/usr/bin/env node

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const projectRoot = process.cwd();
const templatesDir = path.join(projectRoot, "templates");
const referenceDocxPath = path.join(templatesDir, "reference.docx");
const placeholderMdPath = path.join(templatesDir, "reference.placeholder.md");

function log(message) {
  process.stdout.write(`[ensure-reference-docx] ${message}\n`);
}

function runPandoc(inputPath, outputPath) {
  const result = spawnSync(
    "pandoc",
    [inputPath, "--from=markdown", "--to=docx", "--output", outputPath],
    { encoding: "utf8" }
  );

  if (result.error) {
    return { ok: false, reason: result.error.message };
  }
  if (result.status !== 0) {
    const stderr = (result.stderr || "").trim();
    return { ok: false, reason: stderr || `pandoc exited with code ${result.status}` };
  }
  return { ok: true, reason: "" };
}

async function ensurePlaceholderMd() {
  const placeholderMd = [
    "# Reference DOCX Placeholder",
    "",
    "This file is used to bootstrap `templates/reference.docx` for local development.",
    "",
    "- Body text style",
    "- List style",
    "- Heading style"
  ].join("\n");
  await fsp.writeFile(placeholderMdPath, placeholderMd, "utf8");
}

async function main() {
  await fsp.mkdir(templatesDir, { recursive: true });

  if (fs.existsSync(referenceDocxPath)) {
    log("templates/reference.docx already exists.");
    return;
  }

  await ensurePlaceholderMd();
  const attempt = runPandoc(placeholderMdPath, referenceDocxPath);

  if (!attempt.ok) {
    log("Could not create templates/reference.docx because pandoc is unavailable.");
    log(`Reason: ${attempt.reason}`);
    log("Install pandoc to enable DOCX conversion and reference template generation.");
    return;
  }

  log("Created templates/reference.docx successfully.");
}

main().catch((error) => {
  process.stderr.write(`[ensure-reference-docx] Fatal error: ${error.message}\n`);
  process.exitCode = 1;
});
