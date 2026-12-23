import type { MetadataRoute } from "next";
import { SITE } from "@/lib/site";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  const languages = { en: `${SITE.url}about/`, fr: `${SITE.url}about/fr/` };
  return [
    { url: SITE.url },
    { url: languages.en, alternates: { languages } },
    { url: languages.fr, alternates: { languages } },
  ];
}
