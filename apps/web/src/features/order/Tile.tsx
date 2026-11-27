/**
 * Item artwork. Items with a photo show it on a flat tile in their section's colour.
 * Items without one get the same tile with a line drawing of that item (a samosa, a can,
 * a kulfi…), matched from its name, so a section never repeats one picture down the list.
 * Zero-length segments ("h0") draw dots, thanks to round line caps.
 */
const TUB = "M6 9.5h12l-1.6 11H7.6zM6.5 9.5a3 3 0 0 1 3-3 3.4 3.4 0 0 1 5-.9 3 3 0 0 1 3 3.9";
const BOTTLE = "M10 3h4v2l1.5 2v13a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1V7L10 5z";
const PACKET = "M6 3h12l-1 3 1 12-1 3H6l1-3-1-12z";
const CUP = "M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5zM16 10.5h1.5a2.5 2.5 0 0 1 0 5H16";

/** [words in the item name, drawing]. First match wins, so specific words come first. */
const BY_NAME: [string[], string][] = [
  [["half and half"], `${TUB}M12 9.5v11`],
  [["peri", "chilli", "spicy"], `${TUB}M10 9.5l.6 11M15.5 2.5c2.3.2 3.6 2.2 3.1 4.7-.3 1.5-1.4 2.6-2.7 2.8M15.5 2.5c-.2-.6.1-1.2.7-1.3`],
  [["kettle"], "M5 11h14v5a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4zM3.5 11h17M6 11a2 2 0 0 1 4 0 2 2 0 0 1 4 0 2 2 0 0 1 4 0M19 13.5h2"],
  [["family"], "M3.5 9h17l-2 11.5H5.5zM3.5 9a8.5 2.2 0 0 0 17 0M8 9V6.5M12 9V5.5M16 9V6.5"],
  [["couple"], "M4 9h6l-.9 11H4.9zM14 9h6l-.9 11h-4.2zM7 9l1.2-5M17 9l1.2-5M4.4 13h5.2M14.4 13h5.2"],
  [["samosa"], "M12 4l8.5 15h-17zM7.5 15.5h9M12 4v4"],
  [["loaded"], "M6 10h12l-1.5 10h-9zM8 10V4.5M10.5 10V3.5M13.5 10V4M16 10V5M6.6 13c1.7-1.2 3.3 1 5 0s3.3 1.2 5 0"],
  [["fries"], "M6 10h12l-1.5 10h-9zM8 10V4.5M10.5 10V3.5M13.5 10V4M16 10V5"],
  [["nachos packet"], `${PACKET}M10 14l2-3.5 2 3.5z`],
  [["nachos"], "M3.5 18l5-11 4.5 11zM10.5 18l5.5-10 4.5 10zM2.5 20.5h19"],
  [["chips"], `${PACKET}M9.5 11.5a2.5 2.5 0 0 0 5 0`],
  [["burger"], "M4.5 11a7.5 5.5 0 0 1 15 0zM4 14h16M5 17h14v.5a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 17.5zM9 8h0M12 7h0M15 8h0"],
  [["wrap", "roll"], "M5 19L15.5 8.5a3.2 3.2 0 0 1 4.5 4.5L9.5 23.5M5 19l-1.5 1.5M12.5 11.5l3.5 3.5M15.5 8.5l2-2"],
  [["nugget"], "M5 10c1.8-2.2 5.2-1.6 5.6 1.3.4 2.7-2.6 4.6-5 3.6-1.9-.8-2.1-3.2-.6-4.9zM13.5 13c1.8-2.2 5.2-1.6 5.6 1.3.4 2.7-2.6 4.6-5 3.6-1.9-.8-2.1-3.2-.6-4.9zM10 5.5c1-1.2 2.9-.9 3.1.7"],
  [["corn"], "M7 11h10l-1.5 9h-7zM7.5 11c0-2.2 2-3.5 4.5-3.5s4.5 1.3 4.5 3.5M10 9.5h0M12 8.7h0M14 9.5h0M11 4l1 2.5"],
  [["garlic bread", "bread"], "M4 15c0-3.3 3.6-6.5 8-6.5s8 3.2 8 6.5zM4 15h16v3H4zM8 12.5h0M12 11.5h0M16 12.5h0"],
  [["water bottle"], `${BOTTLE}M8.5 11h7`],
  [["sparkling"], `${BOTTLE}M12 12.5h0M11 15.5h0M13 17.5h0M12.5 10h0`],
  [["coconut"], "M12 20.5a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM5.4 11.5c3.2 1.6 10 1.6 13.2 0M14 6.5l2-3.5"],
  [["can", "red bull"], "M7 5h10v15H7zM7 7.5h10M7 17.5h10M9.5 3.5h5"],
  [["lime", "lemon soda"], "M7 6h10l-1.4 15H8.4zM16.5 2.5a3 3 0 0 1 0 6M7.5 11h9"],
  [["iced tea"], "M7 5h10l-1.4 16H8.4zM9.5 10h2.2v2.2H9.5zM12.5 13.5h2.2v2.2h-2.2zM13 5l2-3"],
  [["shake"], "M7 10h10l-1.5 11h-7zM6.5 10a5.5 3.5 0 0 1 11 0M14.5 3l-2 7"],
  [["juice"], "M7 8l2-4h6l2 4v12H7zM7 8h10M12 4v4M9.5 13h5"],
  [["chai"], "M7 6h10l-1.5 14h-7zM7.4 10h9.2M10 2.5c0 1 1 1 1 2M13 2.5c0 1 1 1 1 2"],
  [["hot chocolate"], `${CUP}M7.5 6h2v2h-2zM11.5 5.5h2v2h-2z`],
  [["cappuccino", "coffee", "latte"], `${CUP}M8 3.5c0 1.5 1.5 1.5 1.5 3M12 3.5c0 1.5 1.5 1.5 1.5 3`],
  [["brownie"], "M4 10l8-4 8 4v6l-8 4-8-4zM4 10l8 4 8-4M12 14v6M8 9.5h0M14 8.5h0"],
  [["lava", "cake"], "M5 17a7 7 0 0 1 14 0zM3.5 17h17M12 10v2.5M10.5 12.5a1.5 1.5 0 0 0 3 0M12 7.5V6"],
  [["jamun"], "M3.5 13h17a8.5 6.5 0 0 1-17 0zM6.5 10.5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M12.5 10.5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0"],
  [["cookie"], "M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM9 9h0M14 8.5h0M15.5 13h0M10 14.5h0M12.5 11.8h0"],
  [["kulfi", "popsicle"], "M8 4h8v11a4 4 0 0 1-8 0zM12 19v3M8 9h8"],
  [["chocolate bar"], "M6 4h12v16H6zM6 9.3h12M6 14.6h12M12 4v16"],
  [["candy", "gum"], "M8.5 12a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0M8.5 12L4 8.5v7zM15.5 12l4.5-3.5v7z"],
  [["chikki"], "M4 6h7v7H4zM13 11h7v7h-7zM6.5 8.5h0M8.5 10.5h0M15.5 13.5h0M17.5 15.5h0"],
  [["energy bar", "bar"], "M3 9h18v6H3zM6.5 9v6M17.5 9v6M10 12h4"],
  [["trail", "mix", "nuts"], "M3 12h18a9 7 0 0 1-18 0zM8 9.5h0M11 8.5h0M14 9.5h0M16.5 8h0M6 7.5h0"],
  [["combo"], "M4 10h8l-1 10H5zM14 6h6l-1 14h-4zM14 9.5h6M6 10c0-2 1-3.5 2-3.5S10 8 10 10"],
  [["popcorn"], `${TUB}M10 9.5l.6 11M14 9.5l-.6 11`],
];

const BY_SECTION: [string, string, string][] = [
  // [word in the section name, colour family, fallback drawing]
  ["popcorn", "butter", `${TUB}M10 9.5l.6 11M14 9.5l-.6 11`],
  ["coffee", "roast", `${CUP}M8 3.5c0 1.5 1.5 1.5 1.5 3M12 3.5c0 1.5 1.5 1.5 1.5 3`],
  ["tea", "roast", "M7 6h10l-1.5 14h-7zM7.4 10h9.2"],
  ["beverage", "ice", "M7 7h10l-1.3 13.5H8.3zM12 7l2.2-4M6.4 7h11.2M8.2 11.5h7.6"],
  ["drink", "ice", "M7 7h10l-1.3 13.5H8.3zM12 7l2.2-4M6.4 7h11.2M8.2 11.5h7.6"],
  ["combo", "leaf", "M4 10h8l-1 10H5zM14 6h6l-1 14h-4zM14 9.5h6M6 10c0-2 1-3.5 2-3.5S10 8 10 10"],
  ["dessert", "berry", "M7 11h10l-1.6 9.5H8.6zM8 11a4 4 0 1 1 8 0M12 3.5v3"],
  ["sweet", "berry", "M7 11h10l-1.6 9.5H8.6zM8 11a4 4 0 1 1 8 0M12 3.5v3"],
  ["meal", "chili", "M4 12h16M5 12a7 7 0 0 0 14 0M12 5v2M8.5 6l.8 1.7M15.5 6l-.8 1.7M7 19.5h10"],
  ["snack", "chili", "M4 15.5c0-4.4 3.6-8 8-8s8 3.6 8 8zM3 15.5h18M7 19.5h10M9.5 11h0M13 10h0M15 12.5h0"],
];

/** Colour family from the item's section, drawing from its name (or the section's own drawing). */
export function artwork(name: string, category: string): { tone: string; glyph: string } {
  const n = name.toLowerCase(), c = category.toLowerCase();
  const section = BY_SECTION.find(([word]) => c.includes(word));
  const named = BY_NAME.find(([words]) => words.some((w) => n.includes(w)));
  return { tone: section?.[1] ?? "plain", glyph: named?.[1] ?? section?.[2] ?? BY_SECTION[9][2] };
}

export function Tile({ name, category, image, size = "md" }: { name: string; category: string; image: string | null; size?: "sm" | "md" | "lg" }) {
  const art = artwork(name, category);
  return (
    // Photos (images/menu/…) fill the tile; cut-out product images sit on the section colour.
    <span className={`oa-tile oa-tile-${size} tone-${art.tone}${image?.startsWith("menu/") ? " is-photo" : ""}`} aria-hidden="true">
      {image ? (
        <img src={`/images/${image}`} alt="" width="240" height="240" loading="lazy" decoding="async" />
      ) : (
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d={art.glyph} />
        </svg>
      )}
    </span>
  );
}

export function VegMark({ veg }: { veg: boolean }) {
  return <span className={`oa-diet ${veg ? "veg" : "nonveg"}`} role="img" aria-label={veg ? "Vegetarian" : "Non-vegetarian"} />;
}
