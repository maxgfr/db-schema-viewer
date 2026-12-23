// What search engines and link previews read about the home page. The text pages of public/about/
// carry their own tags.

const url = process.env.NEXT_PUBLIC_SITE_URL || "https://db-schema-viewer.maxgfr.fr";

export const SITE = {
  name: "DB Schema Viewer",
  /** With its final slash. */
  url: `${url.replace(/\/+$/, "")}/`,
  title: "DB Schema Viewer: SQL and Prisma schemas to ER diagrams",
  description:
    "Paste SQL, Prisma, Drizzle, TypeORM or DBML and get an interactive ER diagram in your browser. Check the schema, compare two versions, export it. No account.",
  /** 1200x630, in public/ */
  image: "og.png",
};

const structuredData = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: SITE.name,
  url: SITE.url,
  description: SITE.description,
  image: SITE.url + SITE.image,
  applicationCategory: "DeveloperApplication",
  operatingSystem: "Any",
  inLanguage: ["en", "fr", "de", "it", "es", "zh", "ja", "ru"],
  isAccessibleForFree: true,
  offers: { "@type": "Offer", price: "0", priceCurrency: "EUR" },
  sameAs: "https://github.com/maxgfr/db-schema-viewer",
  author: { "@type": "Person", name: "Maxime Golfier", url: "https://maxgfr.fr/" },
};

/** Ready for a <script type="application/ld+json">. */
export const STRUCTURED_DATA = JSON.stringify(structuredData).replace(/</g, "\\u003c");
