import { useEffect, useRef } from "react";
type Widget = {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  remove: (id: string) => void;
};
declare global {
  interface Window {
    turnstile?: Widget;
  }
}
let loading: Promise<void> | undefined;
function load() {
  if (!loading)
    loading = new Promise<void>((ok, fail) => {
      const script = document.createElement("script");
      script.src =
        "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.onload = () => ok();
      script.onerror = () => {
        loading = undefined;
        fail(Error("Verification unavailable"));
      };
      document.head.append(script);
    });
  return loading;
}
export default function Challenge({
  siteKey,
  done,
}: {
  siteKey: string;
  done: (token: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let stopped = false,
      id: string | undefined;
    void load()
      .then(() => {
        if (!stopped && ref.current)
          id = window.turnstile?.render(ref.current, {
            sitekey: siteKey,
            action: "checkout",
            callback: done,
            "expired-callback": () => done(""),
            "error-callback": () => done(""),
          });
      })
      .catch(() => done(""));
    return () => {
      stopped = true;
      if (id) window.turnstile?.remove(id);
    };
  }, [siteKey, done]);
  return <div ref={ref} />;
}
