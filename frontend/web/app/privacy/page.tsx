import { PageHeader } from "@/app/ui/PageHeader";

export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-surface">
      <PageHeader />
      <div className="px-4 py-8">
        <h1 className="text-2xl font-bold text-ink">Политика конфиденциальности</h1>
        <p className="mt-4 text-ink-mid">Политика в разработке. Здесь будет опубликован текст политики обработки персональных данных.</p>
      </div>
    </main>
  );
}
