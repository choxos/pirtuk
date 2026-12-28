import { BASE, bookURL, numbers, privateID, today, getState, update, changeBook } from "./storage.js";
import { node, icon, button, link, notice, showDialog, closeDialog, field, themePicker, applyTheme } from "./app.js";

const saveWarning = "گۆڕانکارییەکە پاشەکەوت نەکرا.";
const names = { bookmark: "نیشانەی پەڕە", highlight: "دەقی دیاریکراو", note: "تێبینی" };

export async function startReader(main, book, rawSections) {
  const sections = rawSections.map((entry, index) => {
    let size = 0;
    const paragraphs = entry.paragraphs.map(block => {
      const start = size;
      if (typeof block === "string") {
        size += block.length + 1;
        return { text: block, start };
      }
      const rows = block.rows.map(row => row.map(text => {
        const cell = { text, start: size };
        size += text.length + 1;
        return cell;
      }));
      return { rows, header: block.header, start, text: rows.flat().map(cell => cell.text).join(" ") };
    });
    return { ...entry, paragraphs, length: size, index };
  });
  if (!sections.length) throw new Error("Empty book");
  const chapterName = section => section.title || (section.page ?
    "پەڕەی " + numbers(section.page) : "بەشی " + numbers(section.index + 1));
  const settings = getState().settings;
  const prior = getState().books[book.id]?.position;
  const explicit = sections.findIndex(section => "#" + section.anchor === location.hash);
  let chapter = explicit >= 0 ? explicit : Math.min(prior?.section || 0, sections.length - 1);
  let offset = prior?.section === chapter ? prior.offset : 0;
  let pageIndex = 0;
  let pages = [];
  let layoutKey = "";
  let lastTap;
  let selected;
  let point;
  let frame;
  const measured = new Map();
  const prefix = [0];
  for (const section of sections) prefix.push(prefix.at(-1) + Math.max(section.length, 1));
  const sectionNotes = () => getState().books[book.id]?.notes || [];

  const reader = node("section", "reader");
  const header = node("header", "reader-head");
  const sheetURL = privateID.test(book.id) ? BASE + "?view=library&local=" + book.id : bookURL(book.id);
  const close = link("", sheetURL, "icon-button");
  close.setAttribute("aria-label", "گەڕانەوە بۆ پەڕەی کتێب");
  close.append(icon("right"));
  const title = node("h1", "reader-title", numbers(book.title));
  title.dir = "auto";
  const toc = button("پێڕست", tocDialog, "icon-button", "toc");
  const typography = button("ڕێکخستنی خوێندن", settingsDialog, "icon-button", "settings");
  const bookmark = button("نیشانەی پەڕە", toggleBookmark, "icon-button", "library");
  const notes = button("نیشانە و تێبینییەکان", notesDialog, "icon-button", "notes");
  header.append(close, title, toc, typography, bookmark, notes);

  const paper = node("article", "page-paper");
  const text = node("div", "page-text");
  text.setAttribute("aria-label", "دەقی پەڕە");
  text.id = "reader-text";
  const measure = node("div", "page-text measure");
  measure.setAttribute("aria-hidden", "true");
  paper.append(text, measure);
  const footer = node("footer", "reader-bottom");
  const previous = button("پەڕەی پێشوو", () => step(-1), "icon-button", "right");
  const next = button("پەڕەی دواتر", () => step(1), "icon-button", "left");
  const status = node("div", "reader-status");
  const locationText = node("div");
  locationText.setAttribute("aria-live", "polite");
  const progress = node("progress");
  progress.max = 100;
  progress.setAttribute("aria-label", "پێشکەوتنی خوێندنەوە");
  status.append(locationText, progress);
  footer.append(previous, status, next);
  const selectionAction = button("دەقەکە دیاری بکە", highlight, "button primary selection-action");
  selectionAction.hidden = true;
  selectionAction.addEventListener("pointerdown", event => event.preventDefault());
  reader.append(header, paper, footer, selectionAction);
  document.body.classList.add("reader-mode");
  main.replaceChildren(reader);
  await document.fonts.load("400 21px Vazirmatn", "سڵاو").catch(() => []);
  await document.fonts.ready;

  function setMetrics() {
    text.style.setProperty("--reader-size", settings.size + "px");
    text.style.setProperty("--reader-line", settings.line);
    measure.style.setProperty("--reader-size", settings.size + "px");
    measure.style.setProperty("--reader-line", settings.line);
    const width = text.getBoundingClientRect().width;
    measure.style.width = width + "px";
    const padding = getComputedStyle(paper);
    const minimum = Math.ceil(settings.size * settings.line * 2);
    const height = Math.max(minimum, Math.floor(paper.clientHeight
      - parseFloat(padding.paddingTop) - parseFloat(padding.paddingBottom)));
    const key = [width, height, settings.size, settings.line].join(":");
    if (key !== layoutKey) {
      layoutKey = key;
      measured.clear();
    }
    return height;
  }

  function paginate(section, height) {
    if (measured.has(section.index)) return measured.get(section.index);
    const result = [{ start: 0, elements: [], heading: true }];
    let current = result[0];
    function nextPage(start) {
      current = { start, elements: [], heading: false };
      result.push(current);
      measure.replaceChildren();
    }
    measure.replaceChildren(node("h2", "", chapterName(section)));
    for (const paragraph of section.paragraphs) {
      if (current.elements[0]?.rows || (paragraph.rows && current.elements.length)) nextPage(paragraph.start);
      if (paragraph.rows) {
        current.elements.push(paragraph);
        continue;
      }
      let begin = 0;
      while (begin < paragraph.text.length) {
        const line = node("p", "", paragraph.text.slice(begin));
        line.dir = privateID.test(book.id) ? "auto" : "rtl";
        measure.append(line);
        let end = paragraph.text.length;
        if (measure.scrollHeight > height) {
          let low = begin;
          let high = end;
          while (low + 1 < high) {
            const mid = Math.floor((low + high) / 2);
            line.textContent = paragraph.text.slice(begin, mid);
            if (measure.scrollHeight <= height) low = mid;
            else high = mid;
          }
          end = low;
          if (end > begin && end < paragraph.text.length) {
            const candidate = paragraph.text.lastIndexOf(" ", end - 1);
            if (candidate > begin) end = candidate + 1;
            if (/[\uDC00-\uDFFF]/.test(paragraph.text[end])) end--;
          }
          if (end === begin && !current.elements.length && !current.heading) {
            const codepoint = paragraph.text.codePointAt(begin);
            end = begin + (codepoint > 0xffff ? 2 : 1);
          }
        }
        if (end > begin) {
          current.elements.push({ start: paragraph.start + begin, text: paragraph.text.slice(begin, end) });
          begin = end;
        }
        if (begin < paragraph.text.length) nextPage(paragraph.start + begin);
      }
    }
    measure.replaceChildren();
    measured.set(section.index, result);
    return result;
  }

  function locate() {
    const limit = setMetrics();
    pages = paginate(sections[chapter], limit);
    pageIndex = pages.findLastIndex(page => page.start <= offset);
    pageIndex = Math.max(0, pageIndex);
  }

  function markedText(element, chunk, marks) {
    element.dataset.start = chunk.start;
    const end = chunk.start + chunk.text.length;
    const overlaps = marks.filter(note => note.end > chunk.start && note.offset < end);
    const cuts = [...new Set([chunk.start, end, ...overlaps.flatMap(note => [
      Math.max(chunk.start, note.offset), Math.min(end, note.end),
    ])])].sort((a, b) => a - b);
    for (let index = 1; index < cuts.length; index++) {
      const before = cuts[index - 1];
      const part = chunk.text.slice(before - chunk.start, cuts[index] - chunk.start);
      element.append(overlaps.some(note => note.offset <= before && note.end > before) ? node("mark", "", part) : part);
    }
  }
  function showTable(chunk, marks) {
    const wrapper = node("div", "table-scroll");
    wrapper.tabIndex = 0;
    wrapper.setAttribute("role", "region");
    wrapper.setAttribute("aria-label", "خشتەی پەڕە");
    const table = node("table");
    const body = node("tbody");
    const width = Math.max(...chunk.rows.map(row => row.length));
    for (const [index, cells] of chunk.rows.entries()) {
      const row = node("tr");
      const heading = index === 0 && chunk.header;
      for (let column = 0; column < width; column++) {
        const cell = node(heading ? "th" : "td");
        cell.dir = "auto";
        if (heading) cell.scope = "col";
        if (cells[column]) markedText(cell, cells[column], marks);
        row.append(cell);
      }
      if (heading) {
        const head = node("thead");
        head.append(row);
        table.append(head);
      }
      else body.append(row);
    }
    table.append(body);
    wrapper.append(table);
    text.append(wrapper);
  }
  function render() {
    const section = sections[chapter];
    const page = pages[pageIndex];
    const marks = sectionNotes().filter(note => note.kind === "highlight" && note.section === chapter);
    text.replaceChildren();
    paper.scrollTop = 0;
    text.classList.toggle("has-table", Boolean(page.elements[0]?.rows));
    text.id = section.anchor;
    if (page.heading) text.append(node("h2", "", chapterName(section)));
    for (const chunk of page.elements) {
      if (chunk.rows) {
        showTable(chunk, marks);
        continue;
      }
      const paragraph = node("p");
      paragraph.dir = privateID.test(book.id) ? "auto" : "rtl";
      markedText(paragraph, chunk, marks);
      text.append(paragraph);
    }
    const atEnd = chapter === sections.length - 1 && pageIndex === pages.length - 1;
    const last = page.elements.at(-1);
    const consumed = last ? last.start + last.text.length : page.start;
    const percent = atEnd ? 100 : Math.min(99, Math.floor((prefix[chapter] + consumed) / prefix.at(-1) * 100));
    previous.disabled = chapter === 0 && pageIndex === 0;
    next.disabled = atEnd;
    progress.value = percent;
    locationText.textContent = chapterName(section) + "، " + numbers(pageIndex + 1) + " / " + numbers(pages.length)
      + "، ٪" + numbers(percent);
    bookmark.setAttribute("aria-pressed", String(Boolean(currentBookmark())));
    bookmark.style.background = currentBookmark() ? "var(--wash)" : "";
    bookmark.style.color = currentBookmark() ? "var(--accent)" : "";
    selectionAction.hidden = true;
    selected = null;
    const url = new URL(location.href);
    url.hash = section.anchor;
    if (url.href !== location.href) history.replaceState(history.state, "", url);
    if (!changeBook(book, entry => {
      entry.position = { section: chapter, offset };
      entry.progress = percent;
    })) notice(saveWarning);
  }
  function step(direction) {
    if ((direction < 0 && previous.disabled) || (direction > 0 && next.disabled)) return;
    window.getSelection()?.removeAllRanges();
    const wanted = pageIndex + direction;
    if (pages[wanted]) {
      pageIndex = wanted;
    } else {
      chapter += direction;
      pages = paginate(sections[chapter], setMetrics());
      pageIndex = direction < 0 ? pages.length - 1 : 0;
    }
    offset = pages[pageIndex].start;
    render();
    window.scrollTo(0, 0);
  }
  function jump(section, at = 0) {
    chapter = Math.max(0, Math.min(sections.length - 1, section));
    offset = Math.max(0, Math.min(sections[chapter].length, at));
    closeDialog();
    locate();
    render();
    window.scrollTo(0, 0);
  }
  function tocDialog() {
    const list = node("div", "toc-list");
    for (const section of sections) {
      const control = button(chapterName(section), () => jump(section.index));
      if (section.index === chapter) control.setAttribute("aria-current", "location");
      list.append(control);
    }
    showDialog("پێڕست", list);
    list.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  }
  function settingsDialog() {
    const content = node("div");
    function slider(key, name, min, max, stepSize) {
      const input = node("input");
      input.type = "range";
      input.min = min;
      input.max = max;
      input.step = stepSize;
      input.value = settings[key];
      const output = node("span");
      const wrapper = field(name + " ", input);
      wrapper.firstElementChild.append(output);
      const change = () => {
        settings[key] = input.valueAsNumber;
        output.textContent = numbers(settings[key]).replace(".", "٫");
      };
      change();
      input.oninput = change;
      input.onchange = () => {
        if (!update(state => { state.settings[key] = settings[key]; })) notice(saveWarning);
        locate();
        render();
      };
      return wrapper;
    }
    content.append(slider("size", "قەبارەی نووسین", 16, 36, 1),
      slider("line", "بۆشایی نێوان دێڕەکان", 1.4, 2.6, 0.1),
      themePicker(settings.theme, value => {
        settings.theme = value;
        applyTheme(value);
        if (!update(state => { state.settings.theme = value; })) notice(saveWarning);
      }));
    showDialog("ڕێکخستنی خوێندن", content);
  }
  function currentBookmark() {
    const start = pages[pageIndex]?.start ?? 0;
    const end = pages[pageIndex + 1]?.start ?? Infinity;
    return sectionNotes().find(note => note.kind === "bookmark" && note.section === chapter
      && note.offset >= start && note.offset < end);
  }
  function removeNote(id) {
    if (!changeBook(book, entry => { entry.notes = entry.notes.filter(note => note.id !== id); })) notice(saveWarning);
  }
  function addNote(data) {
    const note = { ...data, id: crypto.randomUUID(), section: chapter, text: data.text || "" };
    if (!changeBook(book, entry => {
      if (entry.notes.length >= 2000) entry.notes.shift();
      entry.notes.push(note);
    })) notice(saveWarning);
  }
  function toggleBookmark() {
    const saved = currentBookmark();
    if (saved) removeNote(saved.id);
    else addNote({ kind: "bookmark", offset: pages[pageIndex].start });
    render();
  }
  function notesDialog() {
    const list = node("div", "note-list");
    list.append(button("تێبینییەکی نوێ", () => editNote(), "button"));
    const chunks = pages[pageIndex].elements;
    if (chunks.length) list.append(button("دەقی ئەم پەڕەیە دیاری بکە", () => {
      const last = chunks.at(-1);
      addNote({
        kind: "highlight", offset: chunks[0].start, end: last.start + last.text.length,
        quote: chunks.map(chunk => chunk.text).join(" ").slice(0, 2000),
      });
      render();
      notesDialog();
    }, "button"));
    const all = sectionNotes();
    if (!all.length) list.append(node("p", "muted", "هێشتا نیشانە یان تێبینییەکت نییە."));
    for (const note of all) {
      const row = node("article", "note-item");
      row.append(node("h3", "", names[note.kind]), node("p", "muted", chapterName(sections[note.section] || sections[0])));
      if (note.quote) row.append(node("p", "", note.quote));
      if (note.text) row.append(node("p", "", note.text));
      const actions = node("div", "actions");
      actions.append(button("بڕۆ بۆ پەڕە", () => jump(note.section, note.offset)),
        button("دەستکاریی تێبینی", () => editNote(note)),
        button("سڕینەوە", () => { removeNote(note.id); render(); notesDialog(); }));
      row.append(actions);
      list.append(row);
    }
    showDialog("نیشانە و تێبینییەکان", list);
  }
  function editNote(note) {
    const content = node("div");
    const input = node("textarea");
    input.maxLength = 4000;
    input.rows = 4;
    input.value = note?.text || "";
    if (note?.quote) content.append(node("p", "", note.quote));
    content.append(field("تێبینی", input),
      button("پاشەکەوتکردن", () => {
        const value = input.value.trim();
        if (note) {
          if (!changeBook(book, entry => {
            const saved = entry.notes.find(item => item.id === note.id);
            if (saved) saved.text = value;
          })) notice(saveWarning);
        } else if (value) addNote({ kind: "note", offset: pages[pageIndex].start, text: value });
        notesDialog();
      }, "button primary"),
      button("گەڕانەوە", notesDialog, "button"));
    showDialog("تێبینی", content);
    input.focus();
  }
  function absolute(container, index) {
    const paragraph = (container.nodeType === 1 ? container : container.parentElement)?.closest("[data-start]");
    if (!paragraph || !text.contains(paragraph)) return null;
    const before = document.createRange();
    before.selectNodeContents(paragraph);
    before.setEnd(container, index);
    return Number(paragraph.dataset.start) + before.toString().length;
  }
  document.addEventListener("selectionchange", () => {
    const selection = window.getSelection();
    if (selection?.rangeCount && !selection.isCollapsed) {
      const range = selection.getRangeAt(0);
      const start = absolute(range.startContainer, range.startOffset);
      const end = absolute(range.endContainer, range.endOffset);
      selected = start !== null && end > start ? { offset: start, end, quote: range.toString().slice(0, 2000) } : null;
    } else selected = null;
    selectionAction.hidden = !selected && document.activeElement !== selectionAction;
  });
  function highlight() {
    if (!selected) return;
    addNote({ ...selected, kind: "highlight" });
    window.getSelection()?.removeAllRanges();
    render();
    notice("دەقەکە دیاری کرا.");
  }
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        document.querySelector("dialog[open]") || event.target.closest?.(".table-scroll,input,textarea,select") ||
        window.getSelection()?.toString()) return;
    const direction = { ArrowLeft: 1, ArrowRight: -1, PageDown: 1, PageUp: -1 }[event.key];
    if (direction) {
      event.preventDefault();
      step(direction);
    }
  });
  paper.addEventListener("touchstart", event => {
    const finger = event.changedTouches[0];
    point = event.touches.length === 1 && !event.target.closest(".table-scroll")
      ? { x: finger.clientX, y: finger.clientY } : null;
  }, { passive: true });
  paper.addEventListener("touchend", event => {
    if (!point || window.getSelection()?.toString()) return;
    const finger = event.changedTouches[0];
    const dx = finger.clientX - point.x;
    const dy = finger.clientY - point.y;
    point = null;
    if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      lastTap = Date.now();
      step(dx > 0 ? 1 : -1);
    }
  }, { passive: true });
  paper.addEventListener("click", event => {
    if (event.target.closest(".table-scroll") || window.getSelection()?.toString()
        || Date.now() - lastTap < 350 || event.detail > 1) return;
    const rect = paper.getBoundingClientRect();
    const fraction = (event.clientX - rect.left) / rect.width;
    if (fraction < .23 || fraction > .77) step(fraction < .23 ? 1 : -1);
  });
  window.addEventListener("hashchange", () => {
    const index = sections.findIndex(section => "#" + section.anchor === location.hash);
    if (index >= 0 && index !== chapter) jump(index);
  });
  window.addEventListener("resize", () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => { locate(); render(); });
  });
  let tick = Date.now();
  function trackTime() {
    const now = Date.now();
    const elapsed = Math.min(20, Math.floor((now - tick) / 1000));
    if (elapsed > 0) update(state => {
      const day = today();
      state.days[day] = Math.min(86400, (state.days[day] || 0) + elapsed);
    });
    tick = now;
  }
  setInterval(() => { if (!document.hidden) trackTime(); }, 10000);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) trackTime();
    else tick = Date.now();
  });
  window.addEventListener("pagehide", () => { if (!document.hidden) trackTime(); });
  locate();
  render();
}
