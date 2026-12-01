// Sale strip for the web app's Login and Register pages, matching the marketing site's
// SaleBanner (loggerhead-next components/SaleBanner.jsx): keep the two SALE objects in sync.
// Shows only between SALE.startsAt and SALE.endsAt (Eastern; EST is UTC-5 from early November
// to March). Never shown in the iPhone/Android apps: the codes are Stripe-only, and Apple and
// Google don't allow steering in-app users to cheaper outside payments.
import React, { useEffect, useState } from "react";

const SALE = {
  tag: "Cyber Monday",
  code: "CYBERMONDAY2026",
  headline: "40% off 6 Months of Premium",
  price: "($24.99 → $14.99, a whole club season)",
  endsLabel: "Ends Monday, Nov 30 at 11:59 PM Eastern.",
  howTo: "Log in or sign up, then go to Profile, choose 6 Months and tap Add promotion code at checkout.",
  fine: "Web only (Stripe), not in the App Store or Google Play. Premium works in the iPhone and Android apps too.",
  startsAt: Date.parse("2026-11-29T15:00:00-05:00"), // Sunday 3 PM EST
  endsAt: Date.parse("2026-11-30T23:59:00-05:00"),   // Monday 11:59 PM EST
};

const isNativeApp = !!(window.Capacitor?.isNativePlatform?.());

export default function SaleBanner() {
  const [show, setShow] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (isNativeApp) return undefined;
    const now = Date.now();
    if (now >= SALE.endsAt) return undefined;
    const timers = [];
    if (now >= SALE.startsAt) setShow(true);
    else timers.push(setTimeout(() => setShow(true), SALE.startsAt - now));
    timers.push(setTimeout(() => setShow(false), SALE.endsAt - now));
    return () => timers.forEach(clearTimeout);
  }, []);

  if (!show) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(SALE.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: the code is on screen to type */
    }
  };

  return (
    <div role="note" style={s.bar}>
      <div style={s.inner}>
        <span style={s.tag}>{SALE.tag}</span>
        <span>
          <strong>{SALE.headline}</strong> {SALE.price} with code{" "}
          <button type="button" onClick={copy} style={s.code} title="Copy code">
            {copied ? "Copied!" : SALE.code}
          </button>
          . {SALE.endsLabel}
        </span>
      </div>
      <div style={s.howTo}>{SALE.howTo}</div>
      <div style={s.fine}>{SALE.fine}</div>
    </div>
  );
}

const s = {
  bar: {
    background: "#0B1220",
    color: "#F8FAFC",
    padding: "10px 16px",
    fontSize: 15,
    lineHeight: 1.45,
    textAlign: "center",
  },
  inner: {
    maxWidth: 1100,
    margin: "0 auto",
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: "6px 12px",
  },
  tag: {
    background: "#FACC15",
    color: "#0B1220",
    fontWeight: 900,
    fontSize: 12,
    letterSpacing: 0.5,
    textTransform: "uppercase",
    padding: "3px 8px",
    borderRadius: 6,
  },
  code: {
    font: "inherit",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    fontWeight: 800,
    background: "rgba(250,204,21,0.15)",
    color: "#FACC15",
    border: "1px dashed #FACC15",
    borderRadius: 6,
    padding: "1px 8px",
    cursor: "pointer",
  },
  howTo: { maxWidth: 1100, margin: "4px auto 0", fontSize: 14, color: "#FDE68A", fontWeight: 600 },
  fine: { maxWidth: 1100, margin: "2px auto 0", fontSize: 12, color: "#CBD5E1" },
};
