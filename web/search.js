const normalize = value => value.normalize("NFKC").toLowerCase()
  .replace(/[\u064b-\u065f\u0670\u0640]/g, "").replace(/[\u200c\u200d]/g, " ")
  .replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/ھ/g, "ه")
  .replace(/[۰-۹٠-٩]/g, digit => String(digit.charCodeAt(0) & 15))
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();

let index;
let previous;
let active;
async function load() {
  const response = await fetch("./data/search.json");
  if (!response.ok) throw new Error("Catalog unavailable");
  return (await response.json()).map(book => [book, normalize(book.title)]);
}
self.onmessage = async ({ data }) => {
  active = data.request;
  try {
    index ??= load().catch(error => { index = null; throw error; });
    const books = await index;
    if (active !== data.request) return;
    if (previous?.key !== data.query || previous?.readable !== data.readable) {
      const words = normalize(data.query).split(" ").filter(Boolean);
      const results = books.filter(([book, title]) => (!data.readable || book.read)
        && words.every(word => title.includes(word))).map(([book]) => book);
      previous = { key: data.query, readable: data.readable, results };
    }
    const count = previous.results.length;
    const start = (data.page - 1) * data.limit;
    self.postMessage({ request: data.request, count, books: previous.results.slice(start, start + data.limit) });
  } catch {
    if (active === data.request) self.postMessage({ request: data.request, error: true });
  }
};
