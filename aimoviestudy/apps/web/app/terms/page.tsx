import { TERMS } from "@/content/legal";
import { LegalPage } from "@/components/legal-page";

export const metadata = { title: "用户协议 · 取景" };

export default function Page() {
  return <LegalPage doc={TERMS} />;
}
