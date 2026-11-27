/** The top of every customer screen: where the customer is and where the order goes. */

export function Header({ eyebrow, title, seat, note, live }: { eyebrow: string; title: string; seat: string; note?: string; live?: boolean }) {
  return (
    <header className="oa-head">
      <div className="oa-head-text">
        <span className="oa-muted">{eyebrow}</span>
        <h1 aria-live={live ? "polite" : undefined}>{title}</h1>
      </div>
      <div className="oa-seat">
        <b><span className="oa-sr">Your seat </span>{seat}</b>
        {note && <span>{note}</span>}
      </div>
    </header>
  );
}
