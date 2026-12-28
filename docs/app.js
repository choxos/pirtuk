import {
  BASE, bookURL, epubPath, numbers, getState, update, today, fetchJSON, readBook, downloaded, downloadBook,
  offlineBooks, getEPUB, listEPUBs, saveEPUB, removeEPUB, backup, restore, privateID,
} from "./storage.js";

const main = document.querySelector("#main");
const query = new URLSearchParams(location.search);
const embedded = JSON.parse(document.querySelector("#book-data").textContent);
const dialog = document.querySelector("#dialog");
const localURL = id => BASE + "?view=library&local=" + id;
const errorText = "زانیارییەکان بەردەست نین. دووبارە هەوڵ بدەرەوە.";
const size = 36;
const readyTitle = "کتێبە ئامادەکانی خوێندنەوە";
const readyFilter = "تەنها کتێبە ئامادەکان";
let homeData;
let noticeTimer;
let nextField = 0;

const icons = {
  home: "M2 11 12 3l10 8M5 10v11h5v-6h4v6h5V10",
  all: "M4 4v16M9 4v16M14 4l5 16M2 21h20",
  library: "M5 4h14v17l-7-5-7 5z",
  search: "M16 16l5 5M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0z",
  settings: "M3 6h5m4 0h9M3 12h11m4 0h3M3 18h2m4 0h12M8 3v6m6 0v6m-9 0v6",
  close: "M5 5l14 14M19 5 5 19",
  left: "m15 5-7 7 7 7",
  right: "m9 5 7 7-7 7",
  book: "M12 6C9 3 5 3 2 4v15c4-1 7 0 10 2 3-2 6-3 10-2V4c-3-1-7-1-10 2zm0 0v15",
  share: "M12 15V3m-4 4 4-4 4 4M6 10H4v11h16V10h-2",
  toc: "M8 5h12M8 12h12M8 19h12M3 5h1M3 12h1M3 19h1",
  notes: "M4 4h16v12H9l-5 5zM8 8h8m-8 4h6",
  download: "M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4",
};
export function node(tag, className, content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content !== undefined) element.textContent = content;
  return element;
}
export function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", icons[name]);
  svg.append(path);
  return svg;
}
export function button(label, action, className = "", symbol) {
  const control = node("button", className, symbol && className === "icon-button" ? undefined : label);
  control.type = "button";
  if (symbol) control.prepend(icon(symbol));
  if (symbol && className === "icon-button") {
    control.setAttribute("aria-label", label);
    control.title = label;
  }
  control.addEventListener("click", action);
  return control;
}
export function link(label, href, className, symbol) {
  const anchor = node("a", className, label);
  anchor.href = href;
  if (symbol) anchor.prepend(icon(symbol));
  return anchor;
}
export function notice(message) {
  const status = document.querySelector("#notice");
  status.textContent = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { status.textContent = ""; }, 4200);
}
export function showDialog(title, body) {
  const heading = node("h2", "", title);
  heading.id = "dialog-title";
  const header = node("div", "dialog-head");
  header.append(heading, button("داخستن", () => dialog.close(), "icon-button", "close"));
  dialog.replaceChildren(header, body);
  if (!dialog.open) dialog.showModal();
}
export const closeDialog = () => dialog.close();

export function field(label, control) {
  const wrapper = node("div", "field");
  const caption = node("label", "", label);
  control.id ||= "field-" + ++nextField;
  caption.htmlFor = control.id;
  wrapper.append(caption, control);
  return wrapper;
}
export function applyTheme(value) {
  if (value === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = value;
}
export function themePicker(value, change) {
  const selector = node("select");
  for (const [key, label] of Object.entries({ system: "وەک ئامێرەکە", light: "ڕووناک", dark: "تاریک" })) {
    const option = node("option", "", label);
    option.value = key;
    selector.append(option);
  }
  selector.value = value;
  selector.onchange = () => change(selector.value);
  return field("ڕووکار", selector);
}
function setTheme(theme) {
  applyTheme(theme);
  if (!update(state => { state.settings.theme = theme; })) notice("ڕێکخستنەکە پاشەکەوت نەکرا.");
}
function preferences() {
  const content = node("div");
  content.append(themePicker(getState().settings.theme, setTheme),
    node("p", "muted", "دەتوانیت پەرتووک لە لیستی وێبگەڕەکەتەوە زیاد بکەیت بۆ شاشەی سەرەکی."));
  showDialog("ڕێکخستنەکان", content);
}

const colors = [
  ["#234d45", "#f1f9e7"], ["#354965", "#f0f4ff"], ["#754433", "#fff4e2"],
  ["#64537d", "#fff4ff"], ["#d5e7b5", "#233c2c"], ["#f0d495", "#452d18"],
  ["#587463", "#fffdf2"], ["#a5c7c7", "#16383f"], ["#483c52", "#f7eef5"],
];
const creditLabels = {
  authors: "نووسەر", translators: "وەرگێڕ", editors: "دەستکاریکەر", publisher: "بڵاوکەرەوە", year: "ساڵ",
};
const personURL = name => BASE + "?view=author&name=" + encodeURIComponent(name);
function valuesFor(book, field) {
  return Array.isArray(book[field]) ? book[field] : book[field] ? [book[field]] : [];
}
function appendCredits(target, book, compact = false) {
  const list = node("dl", compact ? "card-credits" : "book-credits");
  for (const [key, label] of Object.entries(creditLabels)) {
    const values = valuesFor(book, key);
    if (!values.length) continue;
    const detail = node("dd");
    for (const value of values) {
      const item = key === "authors" ? link(value, personURL(value), "author-link") : node("span", "", numbers(value));
      item.dir = "auto";
      detail.append(item);
    }
    list.append(node("dt", "", label), detail);
  }
  if (list.childElementCount) target.append(list);
}
function cover(book, labels) {
  const el = node("span", "cover");
  el.setAttribute("aria-hidden", "true");
  const hash = [...book.id].reduce((all, char) => (all * 31 + char.charCodeAt(0)) >>> 0, 7);
  const [background, foreground] = colors[hash % colors.length];
  el.style.setProperty("--cover", background);
  el.style.setProperty("--cover-ink", foreground);
  el.dataset.pattern = (hash >>> 8) % 3;
  const title = node("span", "cover-title", numbers(book.title));
  title.dir = "auto";
  const credits = node("span", "cover-credits");
  for (const key of ["authors", "translators", "editors", "publisher", "year"]) {
    const values = valuesFor(book, key);
    if (!values.length) continue;
    const credit = node("span", "", numbers(values.join("، ")));
    credit.dir = "auto";
    credits.append(credit);
  }
  el.append(title, credits.childElementCount ? credits : node("span", "cover-meta", labels[book.tags?.[0]] || "پەرتووک"));
  return el;
}
function card(book, labels) {
  const article = node("article", "card");
  const a = link("", privateID.test(book.id) ? localURL(book.id) : bookURL(book.id), "card-link");
  const title = node("span", "card-title", numbers(book.title));
  title.dir = "auto";
  a.append(cover(book, labels), title);
  if (book.read || privateID.test(book.id)) {
    const badge = node("span", "readable-mark", "ئامادەی خوێندنەوە");
    badge.prepend(icon("book"));
    a.append(badge);
  } else if (book.pending) {
    a.append(node("span", "pending-mark", "دەق لە ئامادەکردندایە"));
  }
  a.title = numbers(book.title);
  article.append(a);
  appendCredits(article, book, true);
  return article;
}
function grid(books, labels) {
  const content = node("div", "grid");
  content.append(...books.map(book => card(book, labels)));
  return content;
}
function labels(home) {
  return Object.fromEntries([...(home?.shelves || []).map(shelf => [shelf.id, shelf.label]), ["epub", "EPUB"]]);
}
function readCount(count) { return numbers(count) + " کتێب"; }
function listURL(id, page = 1, filtered = false) {
  return BASE + "?view=all" + (id === "all" ? "" : "&category=" + encodeURIComponent(id))
    + (filtered && id !== "readable" ? "&readable=1" : "")
    + (page > 1 ? "&page=" + page : "");
}
function shelf(title, items, id, count, names) {
  const section = node("section", "shelf");
  const top = node("div", "shelf-top");
  const heading = node("h2", "", title);
  heading.id = "shelf-" + id;
  section.setAttribute("aria-labelledby", heading.id);
  const all = link("هەموو، " + readCount(count), listURL(id), "all-link", "left");
  all.setAttribute("aria-label", title + "، " + all.textContent);
  top.append(heading, all);
  const track = node("div", "shelf-track");
  track.append(...items.map(book => card(book, names)));
  section.append(top, track);
  return section;
}
function home(data) {
  const names = labels(data);
  const hero = node("section", "hero");
  const art = node("div", "hero-art");
  art.setAttribute("aria-hidden", "true");
  const copy = node("div", "hero-copy");
  copy.append(node("h1", "", "کتێبخانەی پەرتووک"), node("p", "", "کتێب بە سۆرانی بدۆزەوە و بیخوێنەوە."),
    link("ڕێنمای پەرتووک", bookURL("guide"), "button", "book"));
  hero.append(art, copy, cover(data.guide, names));
  main.append(hero, shelf(readyTitle, data.ready, "readable", data.readyCounts.readable, names),
    shelf("تازەترین زیادکراوەکان", data.newest, "newest", data.count - 1, names));
  for (const group of data.shelves) main.append(shelf(group.label, group.books, group.id, group.count, names));
}
function paginator(page, count, activate, url) {
  const pages = Math.ceil(count / size);
  const el = node("div", "paginator");
  if (pages <= 1) return el;
  function control(label, number, symbol) {
    if (number < 1 || number > pages) {
      const disabled = button(label, () => {}, "button", symbol);
      disabled.disabled = true;
      return disabled;
    }
    return url ? link(label, url(number), "button", symbol) : button(label, () => activate(number), "button", symbol);
  }
  el.append(control("پێشوو", page - 1, "right"),
    node("span", "muted", numbers(page) + " / " + numbers(pages)),
    control("دواتر", page + 1, "left"));
  return el;
}
async function all(data) {
  const group = data.shelves.find(shelf => shelf.id === query.get("category"));
  const newest = query.get("category") === "newest";
  const ready = query.get("category") === "readable";
  const filtered = query.get("readable") === "1";
  const id = ready ? "readable" : newest ? "newest" : group?.id || "all";
  const count = ready || filtered ? data.readyCounts[id] : newest ? data.count - 1 : group?.count || data.count;
  const rawPage = parseInt(query.get("page"), 10) || 1;
  const page = Math.max(1, Math.min(Math.ceil(count / size), rawPage));
  const picker = node("select");
  for (const [value, title] of [["all", "هەموو کتێبەکان"], ["readable", readyTitle], ["newest", "تازەترین زیادکراوەکان"],
    ...data.shelves.map(shelf => [shelf.id, shelf.label])]) {
    const option = node("option", "", title);
    option.value = value;
    picker.append(option);
  }
  picker.value = id;
  picker.onchange = () => { location.href = listURL(picker.value, 1, filtered); };
  const header = node("div", "heading-row");
  const filters = node("div", "actions");
  filters.append(field("بابەت", picker));
  if (!ready) {
    const toggle = readableCheckbox(filtered, checked => { location.href = listURL(id, 1, checked); });
    filters.append(toggle.wrapper);
  }
  header.append(node("h1", "", ready ? readyTitle : group?.label || (newest ? "تازەترین زیادکراوەکان" : "هەموو کتێبەکان")),
    filters);
  main.append(header, node("p", "count", readCount(count)));
  if (!count) return;
  const prefix = filtered && !ready ? id + "/readable" : id;
  const folder = "data/list/" + prefix + "/";
  const shards = await fetchJSON(folder + "pages.json");
  const first = (page - 1) * size;
  const last = first + size;
  let start = 0;
  const pieces = [];
  for (const [shard, length] of shards) {
    const end = start + length;
    if (end > first && start < last) {
      const from = Math.max(0, first - start);
      const to = Math.min(length, last - start);
      pieces.push(fetchJSON(folder + shard + ".json").then(items => items.slice(from, to)));
    }
    if (end >= last) break;
    start = end;
  }
  const items = (await Promise.all(pieces)).flat();
  main.append(grid(items, labels(data)), paginator(page, count, null, number => listURL(id, number, filtered)));
}

function readableCheckbox(checked, change) {
  const input = node("input");
  input.type = "checkbox";
  input.checked = checked;
  input.onchange = () => change(input.checked);
  const wrapper = field(readyFilter, input);
  wrapper.classList.add("filter-check");
  return { input, wrapper };
}

function search(data, author = "") {
  const heading = node("h1", "", author || "گەڕان");
  heading.dir = "auto";
  main.append(heading);
  const input = node("input");
  input.type = "search";
  input.placeholder = "بۆ نموونە، مێژوو";
  input.maxLength = 200;
  const label = "ناونیشان، نووسەر، وەرگێڕ یان بڵاوکەرەوە";
  const wrapper = field(label, input);
  wrapper.classList.add("search-box");
  const status = node("p", "count", "ناونیشان یان ناوێک بنووسە.");
  status.setAttribute("role", "status");
  const results = node("div");
  const toggle = readableCheckbox(false, () => {
    clearTimeout(timer);
    send(1);
  });
  if (!author) main.append(wrapper, toggle.wrapper);
  main.append(status, results);
  let worker, timer;
  let request = 0;
  let page = 1;
  let focusPage = false;
  function send(number, restoreFocus = false) {
    page = number;
    focusPage = restoreFocus;
    if (!author && !input.value.trim() && !toggle.input.checked) {
      request++;
      status.textContent = "ناونیشان یان ناوێک بنووسە.";
      results.replaceChildren();
      return;
    }
    worker ??= new Worker(BASE + "search.js");
    worker.onerror = () => { status.textContent = errorText; };
    worker.onmessage = ({ data: reply }) => {
      if (reply.request !== request) return;
      if (reply.error) {
        status.textContent = "بۆ یەکەم گەڕان پێویستت بە ئینتەرنێت هەیە.";
        return;
      }
      status.textContent = reply.count ? readCount(reply.count) : "هیچ کتێبێک نەدۆزرایەوە.";
      results.replaceChildren(grid(reply.books, labels(data)), paginator(page, reply.count, next => send(next, true)));
      if (focusPage) results.querySelector(".card-link")?.focus();
    };
    status.textContent = "لە گەڕاندایە…";
    worker.postMessage({ request: ++request, query: input.value.trim(), author, readable: toggle.input.checked, page, limit: size });
  }
  input.addEventListener("input", () => {
    request++;
    clearTimeout(timer);
    timer = setTimeout(() => send(1), 160);
  });
  if (author) send(1);
}

function filePicker(accept) {
  const input = node("input");
  input.type = "file";
  input.accept = accept;
  input.hidden = true;
  main.append(input);
  return input;
}
async function library(data) {
  const state = getState();
  main.append(node("h1", "", "کتێبخانەکەم"));
  const panel = node("section", "panel");
  const heading = node("h2", "", "کاتی خوێندنەوەی ئەمڕۆ");
  const time = Math.floor((state.days[today()] || 0) / 60);
  const progress = node("progress");
  progress.setAttribute("aria-label", "پێشکەوتنی ئامانجی ڕۆژانە");
  const summary = node("p");
  const goal = node("input");
  goal.type = "number";
  goal.min = 1;
  goal.max = 240;
  goal.value = state.settings.goal;
  function showTime(target) {
    progress.max = target;
    progress.value = Math.min(time, target);
    summary.textContent = numbers(time) + " لە " + numbers(target) + " خولەک";
  }
  showTime(state.settings.goal);
  goal.addEventListener("change", () => {
    const target = Math.min(240, Math.max(1, Math.round(goal.valueAsNumber || 15)));
    goal.value = target;
    showTime(target);
    if (!update(saved => { saved.settings.goal = target; })) notice("ئامانجەکە پاشەکەوت نەکرا.");
  });
  const goalField = field("ئامانجی ڕۆژانە (خولەک)", goal);
  panel.append(heading, summary, progress, goalField);
  const tools = node("section", "panel");
  tools.append(node("h2", "", "فایلەکانم"));
  const actions = node("div", "actions");
  const epub = filePicker(".epub,application/epub+zip");
  const importFile = filePicker(".json,application/json");
  epub.onchange = async () => {
    const file = epub.files[0];
    if (!file) return;
    notice("کتێبەکە دەکرێتەوە…");
    try {
      const { openEPUB } = await import("./epub.js");
      const book = await openEPUB(file);
      await saveEPUB(book);
      location.href = localURL(book.id);
    } catch {
      notice("فایلی EPUB نەکرایەوە. فایلێکی تر تاقی بکەرەوە.");
    }
    epub.value = "";
  };
  importFile.onchange = async () => {
    if (!importFile.files[0]) return;
    try {
      await restore(importFile.files[0]);
      main.replaceChildren();
      applyTheme(getState().settings.theme);
      await library(data);
      notice("پاشەکەوتەکە گەڕێندرایەوە.");
    } catch {
      notice("پاشەکەوتەکە نەگەڕێندرایەوە. فایلەکە بپشکنە.");
    }
    importFile.value = "";
  };
  actions.append(
    button("کردنەوەی EPUB", () => epub.click(), "button primary", "book"),
    button("دەرکردنی پاشەکەوت", async () => {
      try {
        const url = URL.createObjectURL(new Blob([JSON.stringify(await backup())], { type: "application/json" }));
        const anchor = link("", url, "");
        anchor.download = "pirtuk-" + today() + ".json";
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch { notice(errorText); }
    }, "button"),
    button("گەڕاندنەوەی پاشەکەوت", () => importFile.click(), "button"),
  );
  tools.append(actions);
  main.append(panel, tools);
  const [downloadedItems, epubs] = await Promise.all([offlineBooks().catch(() => []), listEPUBs().catch(() => [])]);
  const local = new Set(epubs.map(book => book.id));
  const recent = Object.entries(state.books).filter(([id]) => !privateID.test(id) || local.has(id))
    .sort(([, a], [, b]) => b.updated - a.updated)
    .map(([id, book]) => ({ ...book, id }));
  for (const [title, books] of [
    ["بەردەوام بە لە خوێندنەوە", recent], ["کتێبە داگیراوەکان", downloadedItems], ["EPUBەکانم", epubs],
  ]) {
    const section = node("section", "shelf");
    section.append(node("h2", "", title));
    if (books.length) {
      const track = node("div", "shelf-track");
      for (const book of books) {
        const item = card(book, labels(data));
        if (book.progress !== undefined) {
          const progress = node("progress");
          progress.max = 100;
          progress.value = book.progress;
          progress.setAttribute("aria-label", "پێشکەوتنی خوێندنەوە");
          item.append(progress);
        }
        track.append(item);
      }
      section.append(track);
    } else section.append(node("p", "muted", "هێشتا کتێبێک لێرە نییە."));
    main.append(section);
  }
}
async function share(book) {
  const url = new URL(bookURL(book.id), location.origin).href;
  try {
    if (navigator.share) await navigator.share({ title: book.title, url });
    else {
      await navigator.clipboard.writeText(url);
      notice("بەستەرەکە لەبەر گیرایەوە.");
    }
  } catch (error) {
    if (error.name === "AbortError") return;
    const input = node("input");
    input.value = url;
    input.readOnly = true;
    showDialog("بەستەری کتێب", field("بەستەر", input));
    input.select();
  }
}
async function sheet(book, data) {
  const isPrivate = privateID.test(book.id);
  const names = labels(data);
  main.append(link(isPrivate ? "کتێبخانەکەم" : "کتێبخانە", isPrivate ? BASE + "?view=library" : BASE,
    "back", "right"));
  const panel = node("article", "sheet");
  const body = node("div", "sheet-body");
  const copy = node("div", "sheet-details");
  const heading = node("h1", "", numbers(book.title));
  heading.dir = "auto";
  copy.append(heading);
  const tags = node("div", "tags");
  for (const tag of book.tags) if (names[tag]) tags.append(node("span", "tag", names[tag]));
  copy.append(tags);
  if (isPrivate && book.author) copy.append(node("p", "muted", numbers(book.author)));
  appendCredits(copy, book);
  if (book.description) copy.append(node("p", "", book.description));
  if (book.read && book.id !== "guide") copy.append(node("p", "muted",
    "دەقەکە بە مۆڵەت بڵاو کراوەتەوە. بە ئامێر لەسەر وێنەی پەڕەکان نووسراوەتەوە و لەوانەیە هەڵەی تێدا بێت."));
  if (!book.read && !isPrivate) copy.append(node("p", "muted", "دەق لە ئامادەکردندایە"));
  body.append(cover(book, names), copy);
  const actions = node("div", "actions sheet-actions");
  if (book.read || isPrivate) {
    const href = isPrivate ? localURL(book.id) + "&read=1" : bookURL(book.id) + "?read=1";
    const progress = getState().books[book.id]?.progress;
    actions.append(link(progress ? "بەردەوام بە لە خوێندنەوە" : "خوێندنەوە", href, "button primary", "book"));
  }
  if (book.read) {
    const download = link("داگرتنی EPUB", epubPath(book.id), "button", "download");
    const safe = book.title.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, " ").trim();
    const filename = [...safe].slice(0, 115).join("").replace(/[. ]+$/g, "");
    download.download = (filename || "پەرتووک") + ".epub";
    actions.append(download);
    actions.append(button("هاوبەشکردن", () => share(book), "button", "share"));
  }
  if (book.read && "caches" in window) {
    let saved = await downloaded(book.id).catch(() => false);
    const download = button("", async () => {
      download.disabled = true;
      try {
        await downloadBook(book, saved);
        saved = !saved;
        refresh();
        notice(saved ? "کتێبەکە بۆ خوێندنەوەی بێ ئینتەرنێت داگیرا." : "کتێبە داگیراوەکە سڕایەوە.");
      } catch { notice("کتێبەکە پاشەکەوت نەکرا. دووبارە هەوڵ بدەرەوە."); }
      download.disabled = false;
    }, "button");
    function refresh() {
      download.replaceChildren(icon("download"), saved ? "سڕینەوەی کتێبە داگیراوەکە" : "داگرتن بۆ خوێندنەوەی بێ ئینتەرنێت");
    }
    refresh();
    actions.append(download);
  }
  if (isPrivate) actions.append(button("سڕینەوەی فایلی EPUB", () => {
    const content = node("div");
    content.append(node("p", "", "فایلی EPUB لەم ئامێرە بسڕدرێتەوە؟"),
      button("سڕینەوە", async () => {
        try {
          await removeEPUB(book.id);
          location.href = BASE + "?view=library";
        } catch { notice(errorText); }
      }, "button primary"));
    showDialog("سڕینەوەی EPUB", content);
  }, "button"));
  panel.append(body);
  if (actions.childElementCount) panel.append(actions);
  main.append(panel);
}
document.querySelector("#preferences").append(icon("settings"));
document.querySelector("#preferences").onclick = preferences;
for (const item of document.querySelectorAll("#navigation a")) item.prepend(icon(item.dataset.view));

let installPrompt;
const install = document.querySelector("#install");
window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  installPrompt = event;
  install.hidden = false;
});
install.onclick = async () => {
  if (installPrompt) await installPrompt.prompt();
  install.hidden = true;
  installPrompt = null;
};
window.addEventListener("appinstalled", () => { install.hidden = true; });
if ("serviceWorker" in navigator) {
  const register = () => navigator.serviceWorker.register(BASE + "sw.js").catch(() => {});
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}

async function start() {
  const pathBook = location.pathname.match(/^\/pirtuk\/book\/([^/]+)\/?$/)?.[1];
  const local = query.get("local") || "";
  let book = embedded;
  if (privateID.test(local)) book = await getEPUB(local);
  if (book) {
    if (query.get("read") === "1" && (book.read || book.sections)) {
      const [{ startReader }, sections] = await Promise.all([
        import("./reader.js"), book.sections || readBook(book.id),
      ]);
      await startReader(main, book, sections);
    } else await sheet(book, await fetchJSON("data/home.json").catch(() => null));
    return;
  }
  if (pathBook || local) {
    main.append(node("h1", "", "کتێبەکە بەردەست نییە"), link("بگەڕێوە بۆ سەرەتا", BASE, "back", "right"));
    return;
  }
  const selected = query.get("view");
  const author = selected === "author" ? (query.get("name") || "").trim().slice(0, 300) : "";
  const view = author ? "search" : ["all", "library", "search"].includes(selected) ? selected : "home";
  document.querySelector('[data-view="' + view + '"]').setAttribute("aria-current", "page");
  homeData = await fetchJSON("data/home.json").catch(() => null);
  if (view === "library") await library(homeData);
  else if (author || view === "search") search(homeData, author);
  else if (!homeData) main.append(node("p", "", errorText));
  else if (view === "all") await all(homeData);
  else home(homeData);
}
start().catch(() => {
  main.append(node("p", "", errorText), link("بگەڕێوە بۆ سەرەتا", BASE, "back", "right"));
});
