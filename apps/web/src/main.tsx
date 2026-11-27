import React, { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Customer from "./features/Customer";
import "./base.css";
import "./features/workspace.css";
import "./layout.css";
import "./features/order/order.css";
import { initTheme } from "./shared/theme";
import Chrome from "./shared/chrome";
initTheme();
if (import.meta.env.VITE_SENTRY_DSN)
  void import("@sentry/react").then((Sentry) =>
    Sentry.init({
      dsn: import.meta.env.VITE_SENTRY_DSN,
      beforeSend(event) {
        delete event.request;
        delete event.breadcrumbs;
        delete event.user;
        delete event.extra;
        return event;
      },
    }),
  );
const Staff = lazy(() => import("./features/Staff"));
const Policies = lazy(() => import("./features/Policies"));
const AdminConsole = lazy(() => import("./dashboard/AdminConsole"));
const JoinInvite = lazy(() => import("./features/JoinInvite"));
if (location.hash === "#owner") history.replaceState(null, "", "/owner");

/** Public pages keep the cinezo.in header/footer; dashboards draw their own shell. */
function Page({ children, workspace = false }: { children: React.ReactNode; workspace?: boolean }) {
  return <Chrome>{workspace ? <div className="workspace-page">{children}</div> : children}</Chrome>;
}

const queryClient = new QueryClient();
function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Suspense fallback={<div className="route-loading" role="status">Loading Cinezo…</div>}>
          <Routes>
            <Route path="/info/:page" element={<Page><Policies /></Page>} />
            {["/owner", "/kitchen", "/runner", "/staff", "/theatre"].map((path) => (
              <Route key={path} path={path} element={<Staff />} />
            ))}
            <Route path="/staff/join" element={<Page workspace><JoinInvite /></Page>} />
            <Route path="/admin" element={<AdminConsole />} />
            <Route path="/admin/finance" element={<AdminConsole initial="finance" />} />
            <Route path="/staff/*" element={<Staff />} />
            <Route path="*" element={<Page><Customer /></Page>} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
