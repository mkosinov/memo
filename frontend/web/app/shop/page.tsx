import { Suspense } from "react";
import { PageHeader } from "@/app/ui/PageHeader";
import { CertificateShop } from "./CertificateShop";

export default function ShopPage() {
  return (
    <main className="min-h-screen bg-surface">
      <PageHeader />
      <div className="space-y-5 px-4 py-8">
        <h1 className="text-2xl font-bold text-ink">Магазин</h1>
        <Suspense>
          <CertificateShop />
        </Suspense>
      </div>
    </main>
  );
}
