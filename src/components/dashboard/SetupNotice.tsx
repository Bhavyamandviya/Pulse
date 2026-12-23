import { Card } from "@/components/ui";

export function SetupNotice({ error, empty }: { error?: string; empty?: boolean }) {
  return (
    <Card title={empty ? "No billing data yet" : "Database not reachable"} className="mx-auto max-w-2xl">
      <div className="space-y-3 px-4 pb-4 text-sm text-muted">
        {error && <pre className="overflow-x-auto rounded-lg border border-line bg-panel-2 p-3 text-xs whitespace-pre-wrap text-bad">{error}</pre>}
        <p>{empty ? "The database is set up but holds no events. Seed it with the synthetic history:" : "Set up Postgres, then seed it:"}</p>
        <pre className="rounded-lg border border-line bg-panel-2 p-3 font-mono text-xs text-ink">
          {(empty ? [] : ["cp .env.example .env.local   # set DATABASE_URL", "npm run db:setup"]).concat("npm run db:seed").join("\n")}
        </pre>
        <p>Then reload this page.</p>
      </div>
    </Card>
  );
}
