/**
 * Customer ordering. A seat QR opens the theatre's whole menu; the customer pays once
 * and tracks the order on the same page. Without a seat link we explain how to start.
 */
import { useCallback, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../shared/api";
import { trackBasket, trackedBasketId } from "./order/cart";
import Menu from "./order/Menu";
import type { SeatMenu } from "./order/model";
import Track from "./order/Track";

const collectKey = (id: string) => `cz-collect-${id}`;
function readCollection(id: string | null) {
  try {
    return id ? localStorage.getItem(collectKey(id)) : null;
  } catch {
    return null;
  }
}

function readSession(key: string) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeSession(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // Without storage a reload just opens the menu.
  }
}

export default function Customer() {
  const config = useQuery({ queryKey: ["config"], queryFn: () => api<{ payments: string; siteKey: string | null }>("/health") });
  const local = config.data?.payments === "local-fixture";
  const tag = new URLSearchParams(location.search).get("tag") ?? (/^#seat-/.test(location.hash) ? location.hash.slice(1) : null);
  const menu = useQuery({
    queryKey: ["seat-menu", tag],
    queryFn: () => api<SeatMenu>(`/seat-menu?tag=${encodeURIComponent(tag ?? "")}`),
    enabled: !!tag,
    refetchInterval: 60000, // sold-out changes and "most ordered" stay current while the customer browses
  });
  const [basket, setBasket] = useState(trackedBasketId);
  // A reload keeps the customer on the screen they were on (tracking stays tracking).
  const [view, setViewState] = useState<"menu" | "track">(() =>
    trackedBasketId() && (!tag || readSession("cz-view") === "track") ? "track" : "menu",
  );
  const setView = (next: "menu" | "track") => {
    writeSession("cz-view", next);
    setViewState(next);
  };
  const [payNow, setPayNow] = useState(false);
  const { refetch: refetchMenu } = menu;
  const refetch = useCallback(() => void refetchMenu(), [refetchMenu]);

  if (view === "track" && basket)
    return (
      <div className="customer-page">
        <Track
          id={basket}
          collection={readCollection(basket)}
          local={local}
          payNow={payNow}
          onMenu={tag ? () => { setPayNow(false); setView("menu"); } : undefined}
        />
      </div>
    );

  if (tag)
    return (
      <div className="customer-page">
        {menu.data ? (
          <Menu
            tag={tag}
            menu={menu.data}
            local={local}
            siteKey={config.data?.siteKey ?? null}
            trackedId={basket}
            refetch={refetch}
            onTrack={() => setView("track")}
            onPlaced={({ id, collection }) => {
              try {
                if (collection) localStorage.setItem(collectKey(id), collection);
              } catch {
                // The code is also shown on screen now; storage only keeps it across reloads.
              }
              trackBasket(id);
              setBasket(id);
              setPayNow(true);
              setView("track");
              scrollTo(0, 0);
            }}
          />
        ) : (
          <div className="oa">
            {menu.error ? (
              <div className="oa-empty"><h1>This seat link has expired</h1><p>Scan the QR code on your seat again to open the menu for tonight's show.</p></div>
            ) : (
              <p className="oa-muted" role="status">Loading the menu…</p>
            )}
          </div>
        )}
      </div>
    );

  return (
    <div className="customer-page">
      <div className="oa oa-welcome">
        <h1>Order from your seat</h1>
        <p>Scan the QR code on your seat. You'll see everything the theatre's counters sell, pay once, and we'll bring it to you or tell you when to collect.</p>
        <ol>
          <li><b>Scan</b> the code on your seat</li>
          <li><b>Pick</b> from every counter in one menu</li>
          <li><b>Pay once</b>, now or for the interval</li>
        </ol>
      </div>
    </div>
  );
}
