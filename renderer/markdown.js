"use strict";

// Small Markdown renderer for AGY transcript output. The input is untrusted CLI text, so every
// path escapes HTML first and only then emits the tags this file chose: no raw HTML, no remote
// resources, no clickable links. Supports fenced code, headings, lists, blockquotes, rules,
// GFM tables, and inline code / strong / em / strikethrough.

const escapeHtml = text =>
  String(text).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

function inline(text) {
  const slots = [];
  const hold = html => `\u0000${slots.push(html) - 1}\u0000`;
  let out = escapeHtml(text);
  out = out.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, __, code) => hold(`<code>${code.trim()}</code>`));
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
  out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  out = out.replace(/\[([^\]]+)\]\([^)\s]*\)/g, '<span class="md-link">$1</span>');
  return out.replace(/\u0000(\d+)\u0000/g, (_, index) => slots[Number(index)]);
}

const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/;
const FENCE = /^\s{0,3}(```+|~~~+)\s*([\w+-]*)\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const BULLET = /^\s{0,3}[-*+]\s+(.*)$/;
const ORDERED = /^\s{0,3}(\d+)[.)]\s+(.*)$/;
const TABLE_ROW = /^\s{0,3}\|(.+)\|\s*$/;
const TABLE_RULE = /^\s{0,3}\|?[\s:|-]+\|[\s:|-]*$/;

const cells = row => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim());

function render(text) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1];
      const lang = fence[2];
      const body = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith(marker)) body.push(lines[index++]);
      index += 1;
      const cls = lang ? ` class="lang-${escapeHtml(lang)}"` : "";
      out.push(`<pre><code${cls}>${escapeHtml(body.join("\n"))}</code></pre>`);
      continue;
    }

    if (!line.trim()) {
      index += 1;
      continue;
    }

    if (RULE.test(line)) {
      out.push("<hr>");
      index += 1;
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2].trim())}</h${level}>`);
      index += 1;
      continue;
    }

    if (TABLE_ROW.test(line) && index + 1 < lines.length && TABLE_RULE.test(lines[index + 1]) && lines[index + 1].includes("-")) {
      const head = cells(line);
      index += 2;
      const rows = [];
      while (index < lines.length && TABLE_ROW.test(lines[index])) rows.push(cells(lines[index++]));
      const body = rows
        .map(row => `<tr>${head.map((_, column) => `<td>${inline(row[column] ?? "")}</td>`).join("")}</tr>`)
        .join("");
      out.push(`<table><tr>${head.map(cell => `<th>${inline(cell)}</th>`).join("")}</tr>${body}</table>`);
      continue;
    }

    if (QUOTE.test(line)) {
      const body = [];
      while (index < lines.length && QUOTE.test(lines[index])) body.push(QUOTE.exec(lines[index++])[1]);
      out.push(`<blockquote>${render(body.join("\n"))}</blockquote>`);
      continue;
    }

    if (BULLET.test(line) || ORDERED.test(line)) {
      const ordered = ORDERED.test(line);
      const items = [];
      while (index < lines.length) {
        const item = ordered ? ORDERED.exec(lines[index]) : BULLET.exec(lines[index]);
        if (!item) break;
        items.push(inline((ordered ? item[2] : item[1]).trim()));
        index += 1;
      }
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.map(item => `<li>${item}</li>`).join("")}</${tag}>`);
      continue;
    }

    const paragraph = [];
    while (index < lines.length && lines[index].trim()) {
      const next = lines[index];
      if (FENCE.test(next) || HEADING.test(next) || RULE.test(next) || QUOTE.test(next) || BULLET.test(next) || ORDERED.test(next)) break;
      paragraph.push(next.trim());
      index += 1;
    }
    if (paragraph.length) out.push(`<p>${inline(paragraph.join("\n")).replace(/\n/g, "<br>")}</p>`);
  }

  return out.join("\n");
}

window.agyMarkdown = { render, escapeHtml };
