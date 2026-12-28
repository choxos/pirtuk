const normalize = value => value.normalize("NFKC").toLowerCase()
  .replace(/[\u064b-\u065f\u0670\u0640]/g, "").replace(/[\u200c\u200d]/g, " ")
  .replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/ھ/g, "ه")
  .replace(/[۰-۹٠-٩]/g, digit => String(digit.charCodeAt(0) & 15))
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();

let index;
let previous;
let active;
const authorKey = value => normalize(value).replace(/ /g, "");
async function load() {
  const response = await fetch("./data/search.json");
  if (!response.ok) throw new Error("Catalog unavailable");
  return (await response.json()).map(book => ({
    book,
    text: normalize([book.title, ...(book.authors || []), ...(book.translators || []), book.publisher].join(" ")),
    authors: (book.authors || []).map(authorKey),
  }));
}
self.onmessage = async ({ data }) => {
  active = data.request;
  try {
    index ??= load().catch(error => { index = null; throw error; });
    const books = await index;
    if (active !== data.request) return;
    if (previous?.key !== data.query || previous?.readable !== data.readable || previous?.author !== data.author) {
      const words = normalize(data.query).split(" ").filter(Boolean);
      const author = data.author ? authorKey(data.author) : "";
      const results = books.filter(item => (!data.readable || item.book.read)
        && (!author || item.authors.includes(author))
        && words.every(word => item.text.includes(word))).map(item => item.book);
      previous = { key: data.query, readable: data.readable, author: data.author, results };
    }
    const count = previous.results.length;
    const start = (data.page - 1) * data.limit;
    self.postMessage({ request: data.request, count, books: previous.results.slice(start, start + data.limit) });
  } catch {
    if (active === data.request) self.postMessage({ request: data.request, error: true });
  }
};
