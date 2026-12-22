import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { settlementEnabled } from "../../../lib/settlement";

/** A settlement-extension page: hidden unless settlement is enabled. */
export default function SettlementOnlyLayout({ children }: { children: ReactNode }) {
  if (!settlementEnabled()) notFound();
  return <>{children}</>;
}
