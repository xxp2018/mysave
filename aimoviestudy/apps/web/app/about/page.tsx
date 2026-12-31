import { ABOUT } from "@/content/legal";
import { LegalPage } from "@/components/legal-page";

export const metadata = { title: "关于取景 · 取景" };

export default function Page() {
  return <LegalPage doc={ABOUT} />;
}
