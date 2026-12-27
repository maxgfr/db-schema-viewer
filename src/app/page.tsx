"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { toast } from "sonner";
import { getStateFromUrl, generateShareUrl } from "@/lib/sharing/encode-state";
import { createProject, type Project } from "@/lib/project/project";
import { resolveSharedProject, withoutIdConflict } from "@/lib/storage/project-storage";
import { sync } from "@/lib/sync/switch";
import { useProjectSession } from "@/hooks/use-project-session";
import { useTheme } from "@/hooks/use-theme";
import { useTranslation } from "@/lib/i18n/context";
import { Landing } from "./_components/landing/Landing";
import { EditorLayout } from "./_components/canvas/EditorLayout";

export default function Home() {
  const { t } = useTranslation();
  const { project, sessionKey, saveStatus, openProject, updateProject, closeProject, keepDeleted, flush } = useProjectSession({
    confirmDiscard: () => window.confirm(t("project.confirmDiscardUnsaved")),
    onSourceDropped: () => toast.warning(t("project.sourceDropped")),
    onSavedAsCopy: (name) => toast.warning(t("project.savedAsCopy", { name })),
    onNewerVersion: () => toast.info(t("project.newerVersion")),
    onKeptApart: (name) => toast.warning(t("project.keptApart", { name })),
  });
  const [mounted, setMounted] = useState(false);
  const initialized = useRef(false);
  const { theme, mode, toggleTheme } = useTheme();

  // What fails here is said by the panel, and tried again at the next change.
  useEffect(() => { if (sync.isSetUp()) sync.load().catch(() => {}); }, []);

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    const shared = window.location.hash.startsWith("#d=") ? getStateFromUrl() : null;
    if (!shared) {
      setMounted(true);
      if (window.location.hash.startsWith("#d=")) {
        toast.error(t("page.failedToLoadSharedSchema"), { description: t("page.failedToLoadSharedSchemaDesc") });
      }
      return;
    }
    const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    // The local copy is read from IndexedDB first; the landing page is not shown in between.
    const reload = navigation?.type === "reload";
    void resolveSharedProject({ ...createProject(shared.diagram), ...shared }, reload)
      .then((resolved) => {
        if (reload && resolved.diagram.id !== shared.diagram.id) toast.warning(t("project.savedAsCopy", { name: resolved.diagram.name }));
        return openProject(resolved);
      })
      .finally(() => setMounted(true));
  }, [openProject, t]);

  const isDeleted = saveStatus === "deleted";
  useEffect(() => {
    if (!project) return;
    if (isDeleted) {
      // The address holds the project too: a reload would bring it back
      window.history.replaceState({}, "", window.location.pathname + window.location.search);
      return;
    }
    const timer = setTimeout(() => {
      try {
        const url = new URL(generateShareUrl(project.diagram, project.annotations, project.viewSettings));
        window.history.replaceState({}, "", window.location.pathname + window.location.search + url.hash);
      } catch {
        // Local persistence remains available if the browser refuses a very large URL.
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [project, isDeleted]);

  const handleOpen = useCallback(async (next: Project): Promise<boolean> => {
    // Save the current project first so an import is compared with what is really stored.
    await flush();
    const opened = await openProject(await withoutIdConflict(next));
    if (!opened) toast.error(t("project.saveError"));
    return opened;
  }, [flush, openProject, t]);

  const handleBack = useCallback(async () => {
    if (!(await closeProject())) { toast.error(t("project.saveError")); return; }
    window.history.replaceState({}, "", window.location.pathname + window.location.search);
  }, [closeProject, t]);

  if (!mounted) return null;
  if (!project) return <Landing onProjectOpened={handleOpen} theme={theme} themeMode={mode} onToggleTheme={toggleTheme} />;
  return (
    <EditorLayout
      key={`${project.diagram.id}-${sessionKey}`}
      project={project}
      onProjectChange={updateProject}
      onProjectOpened={handleOpen}
      saveStatus={saveStatus}
      onSave={flush}
      onKeepDeleted={keepDeleted}
      onBack={handleBack}
      theme={theme}
      themeMode={mode}
      onToggleTheme={toggleTheme}
    />
  );
}
