export const BASE = "/pirtuk/";
export const DOWNLOADS = "pirtuk-books-v1";
const KEY = "pirtuk";
export const numbers = value => String(value).replace(/[0-9]/g, digit => "٠١٢٣٤٥٦٧٨٩"[Number(digit)]);
export const bookURL = id => BASE + "book/" + id + "/";
export const privateID = /^epub-[a-f0-9]{32}$/;
const bookID = /^(guide|[0-9]{15,24}|epub-[a-f0-9]{32})$/;
const bounded = (value, min, max, fallback) => (
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : fallback
);
const plain = (value, limit) => typeof value === "string" ? value.slice(0, limit) : "";
const object = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};
const position = value => ({
  section: bounded(value?.section, 0, 100000, 0) | 0,
  offset: bounded(value?.offset, 0, 20000000, 0) | 0,
});
function readState(input) {
  const data = object(input);
  const settings = object(data.settings);
  const books = {};
  const days = {};
  for (const [id, item] of Object.entries(object(data.books))) {
    if (!bookID.test(id) || !item || typeof item !== "object") continue;
    const notes = Array.isArray(item.notes) ? item.notes.slice(0, 2000) : [];
    books[id] = {
      title: plain(item.title, 1000),
      tags: Array.isArray(item.tags) ? item.tags.slice(0, 40).map(tag => plain(tag, 100)) : [],
      position: position(item.position),
      progress: bounded(item.progress, 0, 100, 0),
      updated: bounded(item.updated, 0, Number.MAX_SAFE_INTEGER, 0),
      notes: notes.filter(note => /^[a-f0-9-]{36}$/.test(note?.id)).map(note => ({
        id: note.id, ...position(note), end: bounded(note.end, 0, 20000000, 0) | 0,
        kind: ["bookmark", "highlight", "note"].includes(note.kind) ? note.kind : "note",
        quote: plain(note.quote, 2000), text: plain(note.text, 4000),
      })),
    };
  }
  for (const [day, seconds] of Object.entries(object(data.days))) {
    if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day)) days[day] = bounded(seconds, 0, 86400, 0);
  }
  return {
    settings: {
      theme: ["system", "dark", "light"].includes(settings.theme) ? settings.theme : "system",
      size: bounded(settings.size, 16, 36, 21),
      line: bounded(settings.line, 1.4, 2.6, 1.9),
      goal: bounded(settings.goal, 1, 240, 15),
    },
    books, days,
  };
}
export function getState() {
  try { return readState(JSON.parse(localStorage.getItem(KEY))); }
  catch { return readState({}); }
}
export function update(mutator) {
  const state = getState();
  mutator(state);
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}
export function changeBook(book, mutator) {
  return update(state => {
    const entry = state.books[book.id] ??= {
      title: book.title, tags: book.tags, position: { section: 0, offset: 0 }, progress: 0, notes: [],
    };
    mutator(entry);
    entry.updated = Date.now();
  });
}
export function today(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(value => String(value).padStart(2, "0")).join("-");
}
export async function fetchJSON(path) {
  const response = await fetch(BASE + path);
  if (!response.ok) throw new Error("Data unavailable");
  return response.json();
}
export const epubPath = id => BASE + "epub/" + id + ".epub";
export async function readBook(id) {
  const [response, { openEPUB }] = await Promise.all([fetch(epubPath(id)), import("./epub.js")]);
  if (!response.ok) throw new Error("Book unavailable");
  return (await openEPUB(await response.blob(), id)).sections;
}
export async function downloaded(id) {
  if (!("caches" in window)) return false;
  return Boolean(await (await caches.open(DOWNLOADS)).match(epubPath(id)));
}
export async function downloadBook(book, remove) {
  const cache = await caches.open(DOWNLOADS);
  const paths = [bookURL(book.id), epubPath(book.id)];
  if (remove) {
    for (const path of paths) await cache.delete(path);
  } else {
    await cache.addAll(paths.map(path => new Request(path, { cache: "reload" })));
  }
}
export async function offlineBooks() {
  if (!("caches" in window)) return [];
  const cache = await caches.open(DOWNLOADS);
  const routes = (await cache.keys()).filter(request => /\/book\/[^/]+\/$/.test(new URL(request.url).pathname));
  const documents = await Promise.all(routes.map(async request => {
    const data = await (await cache.match(request)).text();
    const raw = data.match(/<script id="book-data" type="application\/json">([^<]*)<\/script>/)?.[1];
    return raw ? JSON.parse(raw) : null;
  }));
  return documents.filter(Boolean);
}
function epubTransaction(mode, action) {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open("pirtuk-local", 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore("epubs", { keyPath: "id" });
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      const transaction = db.transaction("epubs", mode);
      const request = action(transaction.objectStore("epubs"));
      transaction.oncomplete = () => { db.close(); resolve(request?.result); };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
    };
  });
}
export const getEPUB = id => epubTransaction("readonly", store => store.get(id));
export const listEPUBs = () => epubTransaction("readonly", store => store.getAll());
export const saveEPUB = epub => epubTransaction("readwrite", store => store.put(epub));
export const removeEPUB = id => epubTransaction("readwrite", store => store.delete(id));

export function validateEPUB(item, published = false) {
  const validID = published ? /^(guide|[0-9]{15,24})$/ : privateID;
  if (typeof item?.id !== "string" || !validID.test(item.id) || !Array.isArray(item.sections)
      || !item.sections.length || item.sections.length > 6000) throw new Error("Invalid EPUB data");
  const title = plain(item.title, 1000);
  if (!title) throw new Error("EPUB has no title");
  const anchors = new Set();
  let hasText = false;
  const sections = item.sections.map((section, index) => {
    if (!Array.isArray(section?.paragraphs) || section.paragraphs.length > 100000) throw new Error("Invalid chapter");
    const paragraphs = section.paragraphs.map(block => {
      if (typeof block === "string") {
        hasText ||= Boolean(block.trim());
        return block;
      }
      if (!Array.isArray(block?.rows) || block.rows.length > 10000 || !block.rows.length
          || block.rows.some(row => !Array.isArray(row) || !row.length || row.length > 200
            || row.some(cell => typeof cell !== "string"))) throw new Error("Invalid EPUB table");
      hasText ||= block.rows.some(row => row.some(cell => cell.trim()));
      return { header: block.header === true, rows: block.rows };
    });
    let anchor = plain(section.anchor, 110);
    if (!/^[a-z0-9][a-z0-9._:-]*$/i.test(anchor) || anchors.has(anchor)) {
      anchor = "chapter-" + (index + 1);
      while (anchors.has(anchor)) anchor += "-";
    }
    anchors.add(anchor);
    const page = Number.isSafeInteger(section.page) && section.page > 0 ? section.page : undefined;
    return { anchor, title: plain(section.title, 400), page, paragraphs };
  });
  if (!hasText) throw new Error("EPUB has no text");
  return { id: item.id, title, author: plain(item.author, 250), tags: ["epub"], sections };
}
export async function backup() {
  return { version: 1, ...getState(), epubs: await listEPUBs() };
}
export async function restore(file) {
  if (file.size > 128 * 1024 * 1024) throw new Error("Backup too large");
  const input = JSON.parse(await file.text());
  if (input?.version !== 1 || !Array.isArray(input.epubs) ||
      !input.books || !input.days || !input.settings) throw new Error("Invalid backup");
  const epubs = input.epubs.map(validateEPUB);
  const data = readState(input);
  await epubTransaction("readwrite", store => {
    for (const epub of epubs) store.put(epub);
  });
  if (!update(state => {
    state.settings = data.settings;
    for (const [day, seconds] of Object.entries(data.days)) state.days[day] = Math.max(state.days[day] || 0, seconds);
    for (const [id, item] of Object.entries(data.books)) {
      const existing = state.books[id];
      state.books[id] = existing?.updated > item.updated ? existing : item;
      state.books[id].notes = [...new Map([...(existing?.notes || []), ...item.notes].map(note => [note.id, note])).values()];
    }
  })) throw new Error("Could not save backup");
}
