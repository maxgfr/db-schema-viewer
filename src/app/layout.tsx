import type { Metadata, Viewport } from "next";
import { Toaster } from "sonner";
import { I18nWrapper } from "./_components/I18nWrapper";
import { buildContentSecurityPolicy } from "@/lib/security/csp.mjs";
import { SITE, STRUCTURED_DATA } from "@/lib/site";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(SITE.url),
  title: {
    default: SITE.title,
    template: `%s | ${SITE.name}`,
  },
  description: SITE.description,
  keywords: [
    "database schema viewer",
    "ER diagram",
    "entity relationship diagram",
    "SQL visualizer",
    "database design tool",
    "schema visualization",
    "PostgreSQL",
    "MySQL",
    "SQLite",
    "MariaDB",
    "Prisma",
    "Drizzle ORM",
    "TypeORM",
    "DBML",
    "database diagram",
    "free ER diagram tool",
    "open source",
    "SQL to diagram",
    "database modeling",
  ],
  authors: [{ name: "maxgfr", url: "https://github.com/maxgfr" }],
  creator: "maxgfr",
  openGraph: {
    type: "website",
    locale: "en_US",
    siteName: SITE.name,
    title: SITE.title,
    description: SITE.description,
    url: SITE.url,
    images: [{ url: SITE.url + SITE.image, width: 1200, height: 630 }],
  },
  twitter: {
    card: "summary_large_image",
  },
  robots: {
    index: true,
    follow: true,
  },
  alternates: {
    canonical: SITE.url,
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0a0a" },
  ],
  width: "device-width",
  initialScale: 1,
};

// Inline script to prevent flash of wrong theme + register service worker
const themeScript = `
(function() {
  try {
    var m = localStorage.getItem('db-schema-viewer-theme');
    var t = (m === 'light' || m === 'dark') ? m : (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    document.documentElement.classList.add(t);
  } catch(e) {
    document.documentElement.classList.add('dark');
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(function() {});
  }
})()
`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta
          httpEquiv="Content-Security-Policy"
          content={buildContentSecurityPolicy({ dev: process.env.NODE_ENV !== "production", meta: true })}
        />
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: STRUCTURED_DATA }} />
      </head>
      <body className="min-h-screen bg-background font-sans antialiased">
        <noscript>
          <h1>{SITE.name}</h1>
          <p>
            Paste a SQL script or a Prisma, Drizzle, TypeORM or DBML schema and see its tables and relations as an
            interactive diagram. The app runs in your browser and needs JavaScript.
          </p>
          <p>
            <a href="./about/">What it reads, checks and exports</a>
          </p>
        </noscript>
        <I18nWrapper>
          {children}
        </I18nWrapper>
        <Toaster position="bottom-right" />
      </body>
    </html>
  );
}
