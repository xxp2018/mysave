import { PRIVACY } from "@/content/legal";
import { LegalPage } from "@/components/legal-page";

export const metadata = { title: "隐私政策 · 取景" };

export default function Page() {
  return <LegalPage doc={PRIVACY} />;
}
