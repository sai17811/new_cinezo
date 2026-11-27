/**
 * Two slips for every order a counter accepts, in one print job:
 *  1. Kitchen ticket: what to make, for which seat, no prices.
 *  2. Customer copy: the bill with seller, GST and what was paid, sent with the order.
 *
 * Stores print on thermal bill printers, so the default is an 80 mm roll (58 mm for the
 * smaller 2-inch printers): each slip is its own page, so a printer set to cut after
 * each page cuts between them. The page height is left to the printer driver; set the
 * driver to its roll paper size with blank trailing paper trimmed. "a4" puts both slips
 * side by side on one sheet with a cut line, for testing on an office printer.
 * Printed from a hidden iframe so only the slips print.
 * The browser shows its print dialog unless it was started with --kiosk-printing
 * (see scripts/counter-screen.ps1), which sends the job straight to the default printer.
 */
import { api } from "../shared/api";

export type Paper = "roll80" | "roll58" | "a4";
const PAPERS: Paper[] = ["roll80", "roll58", "a4"];
export type PrintSettings = { onAccept: boolean; paper: Paper };
type Line = { name: string; qty: number; price: number; tax_paise: number; options: { name: string }[] };
export type PrintOrder = {
  code: string; method: "seat" | "pickup" | "counter"; deliver_at: "now" | "interval"; created: string; paid_at: string | null;
  subtotal: number | null; discount: number; total: number; seller: { name?: string; gstin?: string; fssai?: string };
  store: string; seat: string | null; offer: string | null; paid_by: string | null; items: Line[]; other_counters: string[];
};

const KEY = "cz-print";
export function readPrintSettings(): PrintSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<PrintSettings> | null;
    const paper = PAPERS.includes(saved?.paper as Paper) ? (saved?.paper as Paper) : "roll80";
    return { onAccept: saved?.onAccept ?? true, paper };
  } catch {
    return { onAccept: true, paper: "roll80" };
  }
}
export function savePrintSettings(settings: PrintSettings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Without storage the defaults apply on the next visit.
  }
}

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (at: string) => new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const options = (l: Line) => (l.options?.length ? `<div class="opt">${l.options.map((o) => esc(o.name)).join(" · ")}</div>` : "");
const where = (o: PrintOrder) => (o.method === "pickup" ? "PICKUP AT COUNTER" : o.method === "counter" ? "COUNTER SALE" : `SEAT ${esc(o.seat ?? "")}`);
const paidBy: Record<string, string> = { razorpay: "Paid online", upi_qr: "Paid by UPI", cash: "Paid in cash" };

function kitchenSlip(o: PrintOrder) {
  return `<section class="slip">
    <div class="kind">KITCHEN TICKET</div>
    <div class="big">${where(o)}</div>
    ${o.deliver_at === "interval" ? '<div class="flag">FOR THE INTERVAL</div>' : ""}
    <div class="row"><span>Order ${esc(o.code)}</span><span>${when(new Date().toISOString())}</span></div>
    <hr />
    ${o.items.map((l) => `<div class="item"><b>${l.qty} ×</b><div>${esc(l.name)}${options(l)}</div></div>`).join("")}
    <hr />
    ${o.other_counters.length ? `<div class="note">Same customer also ordered from ${o.other_counters.map(esc).join(", ")}.</div>` : ""}
    <div class="note">${esc(o.store)}</div>
  </section>`;
}

function customerSlip(o: PrintOrder) {
  const tax = o.items.reduce((n, l) => n + l.tax_paise, 0);
  const seller = o.seller.name ?? o.store;
  return `<section class="slip">
    <div class="kind">CUSTOMER COPY</div>
    <div class="seller">${esc(seller)}</div>
    ${o.seller.gstin ? `<div class="small">GSTIN ${esc(o.seller.gstin)}</div>` : ""}
    ${o.seller.fssai ? `<div class="small">FSSAI ${esc(o.seller.fssai)}</div>` : ""}
    <div class="row"><span>Order ${esc(o.code)}</span><span>${when(o.paid_at ?? o.created)}</span></div>
    <div class="row"><span>${where(o)}</span>${o.deliver_at === "interval" ? "<span>At the interval</span>" : ""}</div>
    <hr />
    ${o.items.map((l) => `<div class="line"><div>${l.qty} × ${esc(l.name)}${options(l)}</div><span>${rupees(l.qty * l.price)}</span></div>`).join("")}
    <hr />
    ${o.discount > 0 && o.subtotal !== null ? `<div class="row"><span>Items</span><span>${rupees(o.subtotal)}</span></div><div class="row"><span>${esc(o.offer ?? "Offer")}</span><span>−${rupees(o.discount)}</span></div>` : ""}
    ${tax > 0 ? `<div class="row small"><span>GST included</span><span>${rupees(tax)}</span></div>` : ""}
    <div class="row total"><span>${esc(paidBy[o.paid_by ?? ""] ?? "Paid")}</span><span>${rupees(o.total)}</span></div>
    <div class="note">Prices include GST. Thank you.</div>
  </section>`;
}

function page(slips: string[], paper: Paper) {
  // Printable width: 72 mm on an 80 mm roll, 48 mm on a 58 mm roll.
  const css =
    paper === "a4"
      ? "@page{size:A4;margin:12mm}.sheet{display:flex;align-items:flex-start}.slip{width:80mm;padding:0 6mm}.slip+.slip{border-left:1px dashed #000}"
      : `@page{margin:0}body{padding:2mm 0}.slip{width:${paper === "roll58" ? 48 : 72}mm;margin:0 auto;break-after:page}.slip:last-child{break-after:auto}${paper === "roll58" ? "body{font-size:11px}.big{font-size:17px}.item{font-size:13px;grid-template-columns:24px 1fr}" : ""}`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Order slips</title><style>
    *{box-sizing:border-box}body{margin:0;font:600 12px/1.35 Arial,Helvetica,sans-serif;color:#000}
    .kind{font-size:10px;letter-spacing:.12em;font-weight:700;margin-bottom:4px}
    .big{font-size:20px;font-weight:800;margin:2px 0}.flag{display:inline-block;border:2px solid #000;padding:1px 6px;font-weight:800;margin:2px 0 4px}
    .seller{font-size:14px;font-weight:700}.small{font-size:10.5px}
    .row,.line{display:flex;justify-content:space-between;gap:8px}.total{font-weight:800;font-size:14px;margin-top:4px}
    .item{display:grid;grid-template-columns:28px 1fr;font-size:15px;margin:3px 0}.opt{font-size:11.5px;margin-top:1px}
    .line{margin:3px 0}.note{font-size:10.5px;margin-top:6px}hr{border:0;border-top:1px dashed #000;margin:6px 0}
    ${css}</style></head><body><div class="sheet">${slips.join("")}</div></body></html>`;
}

/** Print the two slips. Resolves once the print job has been handed to the browser. */
export function printSlips(order: PrintOrder, paper: Paper) {
  return new Promise<void>((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.title = "Order slips";
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    document.body.append(frame);
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    if (!doc || !win) {
      frame.remove();
      reject(Error("Printing isn't available in this browser"));
      return;
    }
    doc.open();
    doc.write(page([kitchenSlip(order), customerSlip(order)], paper));
    doc.close();
    // print() returns once the job is handed to the printer (or the dialog is closed);
    // with silent printing no afterprint event reaches this frame, so don't wait for one.
    setTimeout(() => {
      try {
        win.focus();
        win.print();
        resolve();
      } catch (error) {
        reject(error);
      } finally {
        setTimeout(() => frame.remove(), 1000);
      }
    }, 50);
  });
}

/** Fetch an accepted order's slips from the API and print them. */
export async function printOrder(base: string, id: string, paper: Paper) {
  await printSlips(await api<PrintOrder>(`${base}/orders/${id}/print`), paper);
}

/** A made-up order, so a counter can check its printer before service. */
export const sampleOrder: PrintOrder = {
  code: "test0000", method: "seat", deliver_at: "now", created: new Date().toISOString(), paid_at: null,
  subtotal: 46000, discount: 4600, total: 41400, seller: { name: "Printer test" }, store: "Printer test", seat: "Screen 1 · F12",
  offer: "Sample offer", paid_by: "razorpay", other_counters: [],
  items: [
    { name: "Salted popcorn", qty: 2, price: 18000, tax_paise: 1700, options: [{ name: "Large" }, { name: "Extra butter" }] },
    { name: "Coke", qty: 1, price: 10000, tax_paise: 470, options: [{ name: "No ice" }] },
  ],
};
