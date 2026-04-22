import path from "node:path";
import { pathToFileURL } from "node:url";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkRehype from "remark-rehype";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeStringify from "rehype-stringify";
import { toMarkdown } from "mdast-util-to-markdown";
import { gfmToMarkdown } from "mdast-util-gfm";
import { mathToMarkdown } from "mdast-util-math";
import type { Root as MdastRoot, Image } from "mdast";

export type BuildTarget = "pdf" | "docx";

export interface BuildIntermediateResult {
  html?: string;
  markdownForPandoc?: string;
}

function isRemoteOrData(src: string): boolean {
  return /^(https?:)?\/\//i.test(src) || /^data:/i.test(src);
}

function isFileUrl(src: string): boolean {
  return /^file:/i.test(src);
}

function rewriteMdastImageUrls(tree: MdastRoot, workspaceDir: string): void {
  const workspaceRoot = path.resolve(workspaceDir);

  visit(tree, "image", (node: Image) => {
    const src = (node.url || "").trim();
    if (!src) {
      return;
    }

    if (isRemoteOrData(src) || isFileUrl(src)) {
      return;
    }

    if (path.isAbsolute(src)) {
      node.url = pathToFileURL(src).toString();
      return;
    }

    const absolutePath = path.resolve(workspaceRoot, src);
    const rel = path.relative(workspaceRoot, absolutePath);

    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`Image path escapes workspace: ${src}`);
    }

    node.url = pathToFileURL(absolutePath).toString();
  });
}

export async function buildIntermediate(
  markdown: string,
  target: BuildTarget,
  workspaceDir: string
): Promise<BuildIntermediateResult> {
  const parser = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMath);

  const mdast = parser.parse(markdown) as MdastRoot;

  rewriteMdastImageUrls(mdast, workspaceDir);

  if (target === "pdf") {
    const hast = await unified()
      .use(remarkRehype, { allowDangerousHtml: true })
      .run(mdast);

    const html = String(
      unified()
        .use(rehypeRaw)
        .use(rehypeKatex)
        .use(rehypeStringify, { allowDangerousHtml: true })
        .stringify(hast)
    );

    return { html };
  }

  const markdownForPandoc = toMarkdown(mdast, {
    extensions: [gfmToMarkdown(), mathToMarkdown()]
  });

  return { markdownForPandoc };
}
