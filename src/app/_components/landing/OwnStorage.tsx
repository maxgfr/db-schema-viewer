"use client";

import { useEffect, useRef, useState } from "react";
import { Cloud } from "lucide-react";
import type { Theme } from "@/hooks/use-theme";
import { useTranslation } from "@/lib/i18n/context";
import { sync } from "@/lib/sync/switch";

/**
 * A copy of the projects on a storage of the user's own: localkeep's panel, in the app's colours
 * (`globals.css`). Nothing of it is loaded before it is asked for.
 */
export function OwnStorage({ theme }: { theme: Theme }) {
  const { t, locale } = useTranslation();
  const [open, setOpen] = useState(sync.isSetUp);
  const [failed, setFailed] = useState(false);
  const [damaged, setDamaged] = useState(0);
  const parent = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    let unmount = () => {};
    sync.load().then(
      ({ keep, mountPanel, countDamaged }) => {
        if (!active || !parent.current) return;
        const remove = mountPanel(parent.current, keep, { heading: 3 });
        const stop = keep.subscribe(() => setDamaged(countDamaged()));
        unmount = () => { stop(); remove(); };
      },
      () => {
        if (!active) return;
        setFailed(true);
        setOpen(false);
      },
    );
    return () => { active = false; unmount(); };
  }, [open]);

  // Changed on the panel in place: mounted again, it would lose what is typed in it.
  useEffect(() => {
    const paint = () => {
      const panel = parent.current?.querySelector("localkeep-panel");
      panel?.setAttribute("theme", theme);
      // localkeep speaks English and French
      panel?.setAttribute("lang", locale === "fr" ? "fr" : "en");
    };
    paint();
    if (!parent.current) return;
    const mounted = new MutationObserver(paint);
    mounted.observe(parent.current, { childList: true });
    return () => mounted.disconnect();
  }, [theme, locale]);

  return (
    <section aria-label={t("storage.title")} className="mx-auto mb-4 max-w-5xl px-6 pt-6">
      <h2 className="mb-3 flex items-center gap-2 text-xl font-semibold">
        <Cloud className="h-5 w-5 text-muted-foreground" aria-hidden />
        {t("storage.title")}
      </h2>
      {!open && (
        <div className="flex flex-col items-start gap-3">
          <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">{t("storage.text")}</p>
          <button
            type="button"
            className="rounded-lg border border-border bg-card px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
            onClick={() => { setFailed(false); setOpen(true); }}
          >
            {t("storage.setUp")}
          </button>
        </div>
      )}
      {failed && <p role="alert" className="mt-3 text-sm text-destructive">{t("storage.failed")}</p>}
      <div ref={parent} className="own-storage" />
      {open && <p className="mt-3 max-w-3xl text-sm leading-relaxed text-muted-foreground">{t("storage.kept")}</p>}
      {open && damaged > 0 && <p role="status" className="mt-2 text-sm text-foreground">{t("storage.damaged", { count: damaged })}</p>}
    </section>
  );
}
