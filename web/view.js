export const el = (s) => document.querySelector(s);
export const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export const money = (units) =>
  new Intl.NumberFormat("en", { maximumFractionDigits: 6 }).format(units / 1e6);
// Dates follow the page language where the browser formats it well, and the
// browser default otherwise (Hausa and Yoruba date formats are thin).
const dateLocale = () =>
  ({ fr: "fr", sw: "sw", ha: "en-GB", yo: "en-GB" })[document.documentElement.lang] || undefined;
export const date = (t) =>
  new Date(t * 1000).toLocaleString(dateLocale(), {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
export const title = (h, p) =>
  '<div class="intro"><h1>' + h + "</h1><p>" + p + "</p></div>";
// Middle-truncated address for summaries; the full value stays in the title.
export const short = (address = "") =>
  address.length > 16 ? address.slice(0, 8) + "…" + address.slice(-6) : address;
export const statusClass = (label) =>
  ({
    Collected: "status-collected",
    Expired: "status-expired",
    Refunded: "status-refunded",
    "Awaiting deposit": "status-draft",
  })[label] || "";
export const checkIcon =
  '<svg class="check" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="9"/><path d="M5 9.2l2.6 2.6L13 6.4"/></svg>';
const stamps = {
  Collected: ["Collected", "stamp-collected"],
  Refunded: ["Refunded", "stamp-refunded"],
  Expired: ["Expired", "stamp-expired"],
};
export function state(r) {
  return r.state === "funded" && r.expiry <= Date.now() / 1000
    ? "Expired"
    : {
        draft: "Awaiting deposit",
        funded: "Ready to collect",
        collected: "Collected",
        refunded: "Refunded",
      }[r.state] || "Preview";
}
const SYMBOLS = { "0x4604e7e45b2ecdbfbdc157103f5b2b62cb16451a": "fBTC", "0x02292293c13880a26242690eb70a0e42b8e91c28": "fETH", "0x0000000000000000000000000000000000000000": "QOR" };
// The asset a payment is in: fUSD unless a V5 payment names another.
export const symbol = (r = {}) => SYMBOLS[String(r.asset || "").toLowerCase()] || "fUSD";
export function receipt(r = {}) {
  const label = state(r);
  const mark = stamps[label];
  return `<aside class="press" aria-label="Payment slip">
    <div class="receipt">
      <div class="receipttop"><strong>Payment slip</strong><span class="slip-status ${statusClass(label)}${mark ? " visually-hidden" : ""}">${esc(label)}</span></div>
      ${mark ? `<div class="stamp ${mark[1]}" aria-hidden="true">${mark[0]}<small>Clainova</small></div>` : ""}
      <div class="total"><span id="slipAmount">${r.amount == null ? "—" : esc(money(r.amount))}</span> <small>test ${symbol(r)}</small></div>
      ${r.note ? `<p class="slip-note">${esc(r.note)}</p>` : ""}
      <dl>
        <div><dt>Recipient</dt><dd id="slipPhone">${esc(r.mask || "Awaiting recipient")}</dd></div>
        ${r.vestSeconds ? `<div><dt>Paid out</dt><dd>Over ${r.vestSeconds / 86400} days</dd></div>` : ""}
        <div><dt>Collect by</dt><dd id="slipExpiry">${esc(r.expiry ? date(r.expiry) : "Within 7 days")}</dd></div>
        ${r.id ? `<div><dt>Reference</dt><dd class="code">${esc(r.id.slice(2, 10).toUpperCase())}</dd></div>` : ""}
      </dl>
    </div>
    <div class="pocket-front" aria-hidden="true"></div>
    <div class="pocket-flap" aria-hidden="true"></div>
  </aside>`;
}
// Render a page. The entrance choreography runs only when the scene changes,
// so re-rendering a step within the same page does not replay it.
let scene = null;
export const main = (html, next = "") => {
  const node = el("#main");
  node.innerHTML = html;
  node.classList.remove("enter");
  if (next !== scene) {
    void node.offsetWidth;
    node.classList.add("enter");
  }
  scene = next;
};
let timer;
export function status(text, timeout = 0) {
  clearTimeout(timer);
  el("#feedback").textContent = text;
  if (el("#review").open && el("#dialogMsg"))
    el("#dialogMsg").textContent = text;
  if (timeout)
    timer = setTimeout(() => (el("#feedback").textContent = ""), timeout);
}
export function modal(heading, html) {
  el("#dialogBody").innerHTML =
    '<h2 id="dialogTitle">' +
    heading +
    "</h2>" +
    html +
    '<p role="status" id="dialogMsg"></p>';
  if (!el("#review").open) el("#review").showModal();
}
export function close() {
  el("#review").close();
  status("");
}
export function on(selector, event, fn) {
  const target = el(selector);
  if (!target) return;
  target.addEventListener(event, async (e) => {
    e.preventDefault();
    if (target.dataset.busy) return;
    const control = target.tagName === "FORM" ? e.submitter : target;
    target.dataset.busy = "yes";
    if (control) control.disabled = true;
    status("");
    try {
      await fn(e);
    } catch (err) {
      status(err.shortMessage || err.message || "The request failed.", 12000);
    } finally {
      delete target.dataset.busy;
      if (control) control.disabled = false;
    }
  });
}
export const click = (s, fn) => on(s, "click", fn);
export async function api(url, body) {
  const r = await fetch(
    url,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  const data = await r.json();
  if (!r.ok) throw Error(data.error || "The service is unavailable.");
  return data;
}
