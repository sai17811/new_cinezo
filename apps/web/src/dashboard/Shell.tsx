import React, { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ThemeButton } from "../shared/theme";
import { Icon, type IconName } from "./icons";
import { Sparkline } from "./charts";
import { money } from "../shared/api";
import "./dashboard.css";

export type NavItem = { id: string; label: string; icon: IconName; badge?: number };
export type NavGroup = { title: string; items: NavItem[] };

/** `?view=` drives the section so every page is linkable and Back works. */
export function useView(fallback: string, allowed: string[]) {
  const [params, setParams] = useSearchParams();
  const raw = params.get("view") ?? fallback;
  const view = allowed.includes(raw) ? raw : fallback;
  const go = (next: string) => {
    setParams(next === fallback ? {} : { view: next });
    window.scrollTo({ top: 0 });
  };
  return [view, go] as const;
}

export function DashShell({
  area, groups, view, go, user, onSignOut, title, subtitle, actions, toolbar, children,
}: {
  area: string;
  groups: NavGroup[];
  view: string;
  go: (id: string) => void;
  user: { name: string; role: string };
  onSignOut: () => void;
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  toolbar?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [open]);
  const initials = user.name.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((s) => s[0]?.toUpperCase()).join("") || "C";
  return (
    <div className={"dash" + (open ? " nav-open" : "")}>
      <aside className="dash-side" aria-label={`${area} navigation`}>
        <div className="dash-brand">
          <img src="/images/cinezo-wordmark-dark.svg" alt="Cinezo" width="104" />
          <span>{area}</span>
          <button type="button" className="icon-btn dash-close" aria-label="Close menu" onClick={() => setOpen(false)}><Icon name="close" /></button>
        </div>
        <nav className="dash-nav">
          {groups.map((g) => (
            <div key={g.title} className="dash-nav-group">
              <p>{g.title}</p>
              <ul>
                {g.items.map((item) => (
                  <li key={item.id}>
                    <button type="button" className={view === item.id ? "active" : ""} aria-current={view === item.id ? "page" : undefined} onClick={() => { go(item.id); setOpen(false); }}>
                      <Icon name={item.icon} />
                      <span>{item.label}</span>
                      {item.badge ? <b className="dash-badge">{item.badge}</b> : null}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <div className="dash-user">
          <span className="avatar" aria-hidden="true">{initials}</span>
          <span className="dash-user-text"><strong title={user.name}>{user.name}</strong><small>{user.role}</small></span>
          <button type="button" className="icon-btn" aria-label="Sign out" title="Sign out" onClick={onSignOut}><Icon name="logout" /></button>
        </div>
      </aside>
      <button type="button" className="dash-scrim" aria-label="Close menu" tabIndex={-1} onClick={() => setOpen(false)} />
      <div className="dash-main">
        <header className="dash-top">
          <button type="button" className="icon-btn dash-burger" aria-label="Open menu" onClick={() => setOpen(true)}><Icon name="burger" /></button>
          <div className="dash-top-slot">{toolbar}</div>
          <span className="dash-live"><i aria-hidden="true" /> Live</span>
          <ThemeButton className="icon-btn" />
        </header>
        <div className="dash-content">
          <div className="dash-head">
            <div>
              <h1>{title}</h1>
              {subtitle && <p>{subtitle}</p>}
            </div>
            {actions && <div className="dash-head-actions">{actions}</div>}
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}

export function Card({ title, subtitle, action, children, className = "" }: { title?: string; subtitle?: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={"card " + className}>
      {(title || action) && (
        <div className="card-head">
          <div>{title && <h2>{title}</h2>}{subtitle && <p>{subtitle}</p>}</div>
          {action}
        </div>
      )}
      {children}
    </div>
  );
}

export function StatTile({ label, value, icon, delta, note, spark }: { label: string; value: string; icon: IconName; delta?: number | null; note?: string; spark?: number[] }) {
  return (
    <div className="card stat">
      <div className="stat-top">
        <span className="stat-label">{label}</span>
        <span className="stat-icon"><Icon name={icon} /></span>
      </div>
      <strong className="stat-value">{value}</strong>
      <span className="stat-note">
        {delta !== undefined && delta !== null && (
          <b className={delta >= 0 ? "up" : "down"}><Icon name={delta >= 0 ? "up" : "down"} size={14} />{Math.abs(delta)}%</b>
        )}
        {note}
      </span>
      {spark && <Sparkline values={spark} />}
    </div>
  );
}

const stateNames: Record<string, string> = {
  PENDING_PAYMENT: "Awaiting payment", HELD: "For the interval", RECEIVED: "New", PREPARING: "Preparing", READY: "Ready",
  OUT_FOR_DELIVERY: "Out for delivery", DELIVERED: "Delivered", COLLECTED: "Collected", CANCELLED: "Cancelled", EXPIRED: "Expired",
};
const stateTone: Record<string, string> = {
  HELD: "muted", RECEIVED: "info", PREPARING: "warn", READY: "accent", OUT_FOR_DELIVERY: "accent", DELIVERED: "good", COLLECTED: "good", CANCELLED: "bad", EXPIRED: "muted", PENDING_PAYMENT: "muted",
};
export const stateLabel = (s: string) => stateNames[s] ?? s.replaceAll("_", " ").toLowerCase();
export function StatusPill({ state }: { state: string }) {
  return <span className={"pill " + (stateTone[state] ?? "muted")}><i aria-hidden="true" />{stateLabel(state)}</span>;
}

export function timeAgo(iso?: string) {
  if (!iso) return "";
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return `${days} d ago`;
}

/** ₹ compact for axes and tiles: ₹950, ₹12.4k, ₹1.2L */
export function rupeesShort(paise: number) {
  const r = paise / 100;
  if (r >= 100000) return `₹${(r / 100000).toFixed(r >= 1000000 ? 0 : 1)}L`;
  if (r >= 1000) return `₹${(r / 1000).toFixed(r >= 10000 ? 0 : 1)}k`;
  return `₹${Math.round(r)}`;
}
export const rupees = money;

/** % change of the last `n` values vs the `n` before them. */
export function periodDelta(values: number[], n = 7) {
  const recent = values.slice(-n).reduce((a, b) => a + b, 0);
  const before = values.slice(-2 * n, -n).reduce((a, b) => a + b, 0);
  if (!before) return null;
  return Math.round(((recent - before) / before) * 100);
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="tablist" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" role="tab" aria-selected={value === v} className={value === v ? "on" : ""} onClick={() => onChange(v)}>{text}</button>
      ))}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return <div className="empty"><strong>{title}</strong>{children && <p>{children}</p>}</div>;
}
