/** The one-time invite link, shown once after inviting someone, with a copy button. */
import React, { useState } from "react";

export const inviteUrl = (token: string) => `${location.origin}/staff/join#${token}`;

export function InviteLink({ token, email, expires }: { token: string; email: string; expires?: string }) {
  const [copied, setCopied] = useState(false);
  const url = inviteUrl(token);
  return (
    <div className="invite-link" role="status">
      <strong>Invite link for {email}</strong>
      <small>Send it privately (WhatsApp, SMS or email). It works once{expires ? ` and expires ${new Date(expires).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}` : ""}. It won't be shown again.</small>
      <div className="copy-field">
        <code>{url}</code>
        <button type="button" className="btn ghost sm" onClick={() => { void navigator.clipboard?.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }); }}>{copied ? "Copied" : "Copy"}</button>
      </div>
    </div>
  );
}
