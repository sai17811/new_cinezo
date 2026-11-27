import { useState } from "react";
import QRCode from "qrcode";
import { api } from "../shared/api";
export default function SeatSheet({ store }: { store: string }) {
  const [tag, setTag] = useState<{
      image: string;
      url: string;
      label: string;
    } | null>(null),
    [msg, setMsg] = useState("");
  return (
    <section>
      <h2>Seat QR</h2>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget),
            label = String(data.get("label"));
          try {
            const seat = await api<{ tag: string }>(
              "/stores/" + store + "/seats",
              "POST",
              {
                label,
                closes: new Date(String(data.get("closes"))).toISOString(),
              },
            );
            const url = location.origin + "/?tag=" + seat.tag;
            setTag({
              image: await QRCode.toDataURL(url, {
                errorCorrectionLevel: "M",
                width: 320,
              }),
              url,
              label,
            });
            setMsg("");
          } catch (e) {
            setMsg((e as Error).message);
          }
        }}
      >
        <label>
          Seat label{" "}
          <input name="label" placeholder="Screen 1 · F12" required />
        </label>
        <label>
          Accept orders until{" "}
          <input name="closes" type="datetime-local" required />
        </label>
        <button type="submit">Generate seat QR</button>
      </form>
      {tag && (
        <figure>
          <img
            src={tag.image}
            alt={"Ordering QR for " + tag.label}
            width="200"
            height="200"
          />
          <figcaption>{tag.label}</figcaption>
          <a href={tag.image} download="cinezo-seat.png">
            Download QR
          </a>{" "}
          · <a href={tag.url}>Open menu</a>
        </figure>
      )}
      <p role="alert">{msg}</p>
    </section>
  );
}
