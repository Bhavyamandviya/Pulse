import Link from "next/link";
import type { ReactNode } from "react";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="1" y="1" width="22" height="22" rx="6" fill="rgb(87 235 215 / .1)" stroke="rgb(87 235 215 / .35)" />
      <path d="M4 13h3.5l2-5 3 9 2.5-6 1.5 2H20" stroke="var(--color-accent)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const NAV = [
  { href: "/", label: "Dashboard", key: "dashboard" },
  { href: "/ask", label: "Ask", key: "ask" },
  { href: "/events", label: "Webhooks", key: "events" },
] as const;

export function NavBar({ active, right }: { active: (typeof NAV)[number]["key"]; right?: ReactNode }) {
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-bg/80 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-6 px-5">
        <Link href="/" className="flex items-center gap-2.5 font-semibold tracking-tight">
          <Logo />
          <span>Pulse</span>
        </Link>
        <nav className="flex items-center gap-1 text-sm">
          {NAV.map((n) => (
            <Link
              key={n.key}
              href={n.href}
              className={cx(
                "rounded-md px-3 py-1.5 transition-colors",
                n.key === active ? "bg-white/[0.06] text-ink" : "text-muted hover:text-ink",
              )}
            >
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3">
          {right}
          <Pill color="var(--color-warn)">Fictional data</Pill>
        </div>
      </div>
    </header>
  );
}

export function Pill({ children, color, className }: { children: ReactNode; color?: string; className?: string }) {
  return (
    <span
      className={cx("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap", className)}
      style={{
        borderColor: color ? `color-mix(in srgb, ${color} 35%, transparent)` : "var(--color-line-strong)",
        color: color ?? "var(--color-muted)",
        background: color ? `color-mix(in srgb, ${color} 9%, transparent)` : "transparent",
      }}
    >
      {children}
    </span>
  );
}

export function Swatch({ color, line }: { color: string; line?: boolean }) {
  return line ? (
    <span className="inline-block h-0.5 w-3 rounded-full" style={{ background: color }} />
  ) : (
    <span className="inline-block h-2.5 w-2.5 rounded-[3px]" style={{ background: color }} />
  );
}

export function Card({
  children,
  className,
  title,
  subtitle,
  right,
}: {
  children: ReactNode;
  className?: string;
  title?: ReactNode;
  subtitle?: ReactNode;
  right?: ReactNode;
}) {
  return (
    <section className={cx("rounded-xl border border-line bg-panel/90", className)}>
      {title && (
        <div className="flex flex-wrap items-start gap-3 px-4 pt-3.5 pb-1">
          <div>
            <h2 className="text-[13px] font-medium tracking-wide text-muted uppercase">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-faint">{subtitle}</p>}
          </div>
          <div className="ml-auto">{right}</div>
        </div>
      )}
      {children}
    </section>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx("shimmer rounded-xl border border-line", className)} />;
}

// ---------- formatting ----------

export function fmtMoney(n: number, opts: { compact?: boolean; sign?: boolean } = {}) {
  const sign = opts.sign && n > 0 ? "+" : n < 0 ? "−" : "";
  const a = Math.abs(n);
  let body: string;
  if (opts.compact && a >= 1_000_000) body = `${(a / 1_000_000).toFixed(a >= 10_000_000 ? 1 : 2)}M`;
  else if (opts.compact && a >= 10_000) body = `${(a / 1000).toFixed(a >= 100_000 ? 0 : 1)}K`;
  else body = a.toLocaleString("en-US", { maximumFractionDigits: a < 100 && a % 1 ? 2 : 0 });
  return `${sign}$${body}`;
}

export function fmtPct(x: number | null | undefined, digits = 1) {
  if (x == null || !Number.isFinite(x)) return "–";
  return `${(x * 100).toFixed(digits)}%`;
}

export function fmtInt(n: number) {
  return n.toLocaleString("en-US");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-03" -> "Mar 2026" (or "Mar '26" short). */
export function fmtMonth(ym: string, short = false) {
  const [y, m] = ym.split("-");
  return short ? `${MONTHS[Number(m) - 1]} '${y.slice(2)}` : `${MONTHS[Number(m) - 1]} ${y}`;
}

export function fmtDate(iso: string) {
  const d = new Date(iso);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

export const KIND_COLOR: Record<string, string> = {
  new: "var(--color-new)",
  expansion: "var(--color-expansion)",
  reactivation: "var(--color-reactivation)",
  contraction: "var(--color-contraction)",
  churn: "var(--color-churn)",
};

export const PLAN_COLOR: Record<string, string> = {
  starter: "var(--color-starter)",
  growth: "var(--color-growth)",
  scale: "var(--color-scale)",
  enterprise: "var(--color-violet)",
};
