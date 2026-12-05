"use client";

import { ArrowLeft } from "lucide-react";
import { useT } from "@/lib/i18n";
import { PLATFORM_URL } from "@/lib/platform";

// ← ABL AI Core: back to the employee platform this site is opened from.
// A new tab, like the other links on the recording page: leaving the page
// would stop the microphone and lose the live transcript. Shown to staff who
// signed in through the platform (Lark) and to admins; not to email-code
// visitors or meeting-code guests, who have no AI Core account.
export default function AiCoreLink({ className = "" }: { className?: string }) {
  const t = useT();
  return (
    <a
      href={PLATFORM_URL}
      target="_blank"
      rel="noopener"
      title={t("aicore_open")}
      aria-label={t("aicore_open")}
      data-aicore-link
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap ${className}`}
    >
      <ArrowLeft className="size-3.5 shrink-0" aria-hidden />
      ABL AI Core
    </a>
  );
}
