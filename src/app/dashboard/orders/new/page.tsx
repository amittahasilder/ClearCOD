import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { OrderForm } from "@/components/orders/order-form";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";

export const instant = false;

export const metadata: Metadata = {
  title: "New Order — ClearCOD",
  description: "Record a new merchant Cash-on-Delivery order.",
};

export default async function NewOrderPage() {
  const requestHeaders = await headers();
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "orders:write",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination="/dashboard/orders/new"
      />
    );
  }

  if (resolved.kind === "FORBIDDEN_PERMISSION") {
    return (
      <DashboardShell {...resolved.shell} activeNav="orders">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6">
          <h2 className="text-base font-semibold text-amber-950">
            Access Restricted
          </h2>
          <p className="mt-1.5 text-xs leading-5 text-amber-900">
            Your workspace role ({resolved.shell.role}) has read-only access to
            orders. Only Owner, Admin, and Operations members can create or edit
            orders.
          </p>
          <Link
            href="/dashboard/orders"
            className="mt-4 inline-flex items-center text-xs font-medium text-[#1D4ED8] hover:underline"
          >
            ← Return to Orders
          </Link>
        </div>
      </DashboardShell>
    );
  }

  return (
    <DashboardShell {...resolved.shell} activeNav="orders">
      <div className="mx-auto max-w-3xl space-y-4">
        <Link
          href="/dashboard/orders"
          className="inline-flex items-center text-xs font-medium text-[#1D4ED8] hover:underline"
        >
          ← Back to Orders
        </Link>
        <OrderForm mode="create" />
      </div>
    </DashboardShell>
  );
}
