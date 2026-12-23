import { Suspense } from "react";
import { Dashboard, DashboardSkeleton } from "@/components/dashboard/Dashboard";
import { NavBar } from "@/components/ui";
import { COMPANY } from "@/lib/catalog";

export default function Home() {
  return (
    <>
      <NavBar active="dashboard" />
      <main className="mx-auto w-full max-w-[1440px] px-5 py-6">
        <div className="mb-5 flex flex-wrap items-end gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">{COMPANY.name} revenue</h1>
            <p className="mt-1 text-sm text-muted">
              {COMPANY.name} is {COMPANY.blurb}. Its Stripe events arrive through a signed webhook endpoint, land in Postgres, and
              every number below is SQL over that data.
            </p>
          </div>
        </div>
        <Suspense fallback={<DashboardSkeleton />}>
          <Dashboard />
        </Suspense>
      </main>
    </>
  );
}
