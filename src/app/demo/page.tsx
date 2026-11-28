import type { Metadata } from "next";

import { DemoDashboard } from "@/components/demo/demo-dashboard";

export const metadata: Metadata = {
  title: "Interactive Reconciliation Demo — ClearCOD",
  description:
    "Explore the ClearCOD interactive COD settlement reconciliation dashboard using synthetic sample consignments and fictional courier rates.",
};

export default function DemoPage() {
  return <DemoDashboard />;
}
