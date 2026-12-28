import { validateEPUB } from "./storage.js";

const LIMIT = 64 * 1024 * 1024;
const decoder = new TextDecoder();

function zipDirectory(buffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const files = new Map();
  let eocd = bytes.length - 22;
  for (; eocd >= Math.max(0, bytes.length - 65557); eocd--) {
    if (view.getUint32(eocd, true) === 0x06054b50 &&
        eocd + 22 + view.getUint16(eocd + 20, true) === bytes.length) break;
  }
  if (eocd < Math.max(0, bytes.length - 65557) || view.getUint32(eocd + 4, true)) throw new Error("Invalid ZIP");
  const entries = view.getUint16(eocd + 10, true);
  let cursor = view.getUint32(eocd + 16, true);
  if (entries > 10000 || cursor + view.getUint32(eocd + 12, true) !== eocd) throw new Error("Unsupported ZIP");
  for (let index = 0; index < entries; index++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error("Invalid ZIP directory");
    const length = view.getUint16(cursor + 28, true);
    const next = cursor + 46 + length + view.getUint16(cursor + 30, true) + view.getUint16(cursor + 32, true);
    if (next > eocd) throw new Error("Truncated ZIP");
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + length));
    if (!name.endsWith("/")) {
      if (files.has(name)) throw new Error("Duplicate ZIP entry");
      files.set(name, {
        flags: view.getUint16(cursor + 8, true), method: view.getUint16(cursor + 10, true),
        packed: view.getUint32(cursor + 20, true), size: view.getUint32(cursor + 24, true),
        offset: view.getUint32(cursor + 42, true),
      });
    }
    cursor = next;
  }
  let total = 0;
  return async function read(name) {
    const entry = files.get(name);
    if (!entry || entry.flags & 1 || entry.size > 12 * 1024 * 1024 ||
        view.getUint32(entry.offset, true) !== 0x04034b50) throw new Error("Missing or unsupported ZIP entry");
    total += entry.size;
    if (total > LIMIT) throw new Error("Unpacked EPUB exceeds limit");
    const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true)
      + view.getUint16(entry.offset + 28, true);
    if (start + entry.packed > bytes.length) throw new Error("Truncated ZIP entry");
    const packed = bytes.subarray(start, start + entry.packed);
    if (entry.method === 0 && packed.length === entry.size) return decoder.decode(packed);
    if (entry.method !== 8) throw new Error("Unsupported compression");
    const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    let length = 0;
    let result = "";
    const streamDecoder = new TextDecoder();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > entry.size) throw new Error("ZIP entry exceeds declared size");
        result += streamDecoder.decode(value, { stream: true });
      }
    } finally {
      await reader.cancel();
    }
    if (length !== entry.size) throw new Error("Invalid ZIP size");
    return result + streamDecoder.decode();
  };
}
const elements = (doc, tag) => [...doc.getElementsByTagNameNS("*", tag)];
const entities = {
  nbsp: "&#160;", ensp: "&#8194;", emsp: "&#8195;", thinsp: "&#8201;",
  ndash: "&#8211;", mdash: "&#8212;", lsquo: "&#8216;", rsquo: "&#8217;",
  ldquo: "&#8220;", rdquo: "&#8221;", hellip: "&#8230;", laquo: "&#171;", raquo: "&#187;",
  zwnj: "&#8204;", zwj: "&#8205;", lrm: "&#8206;", rlm: "&#8207;", shy: "&#173;",
};
function xml(text) {
  const safe = text.replace(/<!DOCTYPE\s+[^>\[]+>/gi, "");
  if (/<!DOCTYPE|<!ENTITY/i.test(safe)) throw new Error("Unsupported document type");
  const normalized = safe.replace(/<\!\[CDATA\[[\s\S]*?\]\]>|&([a-z]+);/gi, (token, name) => (
    !name || ["amp", "lt", "gt", "apos", "quot"].includes(name) ? token : (Object.hasOwn(entities, name) ? entities[name] : "&amp;" + name + ";")
  ));
  const doc = new DOMParser().parseFromString(normalized, "application/xml");
  if (elements(doc, "parsererror").length) throw new Error("Invalid EPUB XML");
  return doc;
}
function entryPath(base, href) {
  if (!href || /^[a-z][a-z0-9+.-]*:|^\/|\\/i.test(href)) throw new Error("Unsupported EPUB path");
  const url = new URL(href, "https://epub.invalid/" + base);
  if (url.origin !== "https://epub.invalid") throw new Error("External EPUB path");
  return decodeURIComponent(url.pathname.slice(1));
}
const block = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "div", "section", "blockquote", "pre"]);
const omit = new Set(["script", "style", "link", "img", "image", "svg", "math", "iframe", "object",
  "embed", "audio", "video", "template", "form", "noscript"]);
const marker = node => node.getAttributeNS("http://www.idpf.org/2007/ops", "type")?.split(/\s+/).includes("pagebreak")
  || node.getAttribute("role") === "doc-pagebreak";
const ignored = node => omit.has(node.localName.toLowerCase()) || node.hasAttribute("hidden");
const normalize = (text, preserve) => (preserve ? text : text.replace(/[\t\r\n ]+/g, " ")).trim();
function plainText(root) {
  let text = "";
  const nodes = [root];
  while (nodes.length) {
    const node = nodes.pop();
    if (node.nodeType === 3 || node.nodeType === 4) text += node.nodeValue;
    else if (node.nodeType === 1 && !ignored(node)) {
      if (node.localName === "br") text += " ";
      for (let child = node.lastChild; child; child = child.previousSibling) nodes.push(child);
    }
  }
  return text;
}
function tableBlock(table, preserve) {
  const rows = elements(table, "tr").filter(row => !ignored(row) && row.closest("table") === table)
    .map(row => [...row.children].filter(cell => ["th", "td"].includes(cell.localName) && !ignored(cell)))
    .filter(row => row.length);
  return rows.length ? {
    header: rows[0].every(cell => cell.localName === "th"),
    rows: rows.map(row => row.map(cell => normalize(plainText(cell), preserve))),
  } : null;
}
function chapter(scope, defaultTitle, preserve) {
  const sections = [];
  const heading = [...scope.querySelectorAll("h1,h2,h3")]
    .find(node => !node.closest("svg,template,script,form,table,[hidden]"));
  let current = { anchor: scope.id || "", title: normalize(heading ? plainText(heading) : defaultTitle, preserve), paragraphs: [] };
  let pending = "";
  function flush() {
    const text = normalize(pending, preserve);
    if (text) current.paragraphs.push(text);
    pending = "";
  }
  function push() {
    flush();
    if (current.paragraphs.length || current.page) sections.push(current);
  }
  const nodes = [[scope, false]];
  while (nodes.length) {
    const [node, after] = nodes.pop();
    if (node.nodeType === 3 || node.nodeType === 4) {
      pending += node.nodeValue;
      continue;
    }
    if (node.nodeType !== 1 || ignored(node) || node === heading) continue;
    if (marker(node)) {
      const label = node.getAttribute("aria-label") || node.getAttribute("title") || plainText(node);
      const digit = char => String(char.charCodeAt(0) & 15);
      const page = Number(label.trim().replace(/[٠-٩۰-۹]/g, digit));
      if (pending.trim() || current.paragraphs.length || current.page) {
        push();
        current = { anchor: node.id || "", title: "", paragraphs: [] };
      } else {
        current.anchor ||= node.id || "";
      }
      if (Number.isSafeInteger(page) && page > 0) current.page = page;
      else if (!current.title) current.title = label.trim();
      continue;
    }
    if (node.localName === "table") {
      flush();
      const table = tableBlock(node, preserve);
      if (table) current.paragraphs.push(table);
      continue;
    }
    if (block.has(node.localName) || node.localName === "br") flush();
    if (after) continue;
    nodes.push([node, true]);
    for (let child = node.lastChild; child; child = child.previousSibling) nodes.push([child, false]);
  }
  push();
  return sections;
}
function spineSections(doc, preserve) {
  const body = elements(doc, "body")[0];
  if (!body) return [];
  const ownSections = [...body.children].filter(node => node.localName === "section" && node.id);
  const others = [...body.children].filter(node => !ownSections.includes(node));
  if (ownSections.length && others.every(node => node.localName === "aside")) {
    return ownSections.flatMap(section => chapter(section, "", preserve));
  }
  return chapter(body, elements(doc, "title")[0]?.textContent || "", preserve);
}
export async function openEPUB(file, publishedID = "") {
  if (!file.size || file.size > LIMIT) throw new Error("Unsupported EPUB size");
  const buffer = await file.arrayBuffer();
  const read = zipDirectory(buffer);
  if ((await read("mimetype")).trim() !== "application/epub+zip") throw new Error("Invalid EPUB type");
  const container = xml(await read("META-INF/container.xml"));
  const root = entryPath("", elements(container, "rootfile")[0]?.getAttribute("full-path"));
  const pkg = xml(await read(root));
  const title = elements(pkg, "title")[0]?.textContent.trim() || (file.name || "").replace(/\.epub$/i, "");
  const author = elements(pkg, "creator")[0]?.textContent.trim() || "";
  const items = new Map(elements(pkg, "item").map(item => [item.getAttribute("id"), item]));
  const sections = [];
  for (const ref of elements(pkg, "itemref")) {
    const item = items.get(ref.getAttribute("idref"));
    if (ref.getAttribute("linear") === "no" || item?.getAttribute("media-type") !== "application/xhtml+xml") continue;
    sections.push(...spineSections(xml(await read(entryPath(root, item.getAttribute("href")))), Boolean(publishedID)));
  }
  if (publishedID) return validateEPUB({ id: publishedID, title, author, sections }, true);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer), 0, 16);
  const id = "epub-" + [...hash].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return validateEPUB({ id, title, author, sections });
}
