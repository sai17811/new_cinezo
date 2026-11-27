import React from "react";
import { ThemeButton, useTheme } from "./theme";

/** Public page frame: logo + theme toggle header and policy footer (customer, sign-in, policies). */
export default function Chrome({ children }: { children: React.ReactNode }) {
  const { theme } = useTheme();
  return (
    <>
      <header className="hd">
        <div className="hdin">
          <img className="wordmark-img" width="120" src={`/images/cinezo-wordmark-${theme}.svg`} alt="Cinezo" />
          <span className="hacts">
            <ThemeButton />
          </span>
        </div>
      </header>
      {children}
      <footer>
        <a href="/info/terms">Terms</a> · <a href="/info/privacy">Privacy</a> · <a href="/info/refunds">Refunds</a> ·{" "}
        <a href="/info/contact">Contact</a>
      </footer>
    </>
  );
}
