import { RULES } from "@/content/legal";
import { LegalPage } from "@/components/legal-page";

export const metadata = { title: "社区公约与 AI 标识说明 · 取景" };

export default function Page() {
  return <LegalPage doc={RULES} />;
}
