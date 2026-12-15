import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { Providers } from './providers';

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

// #808 PWA: explicit manifest link with the base path. Next 14 does NOT
// prefix the auto-generated <link rel="manifest"> from app/manifest.ts with
// basePath (bug vercel/next.js#56687, fixed only in 15.2.1) — in prod the
// link would point at /manifest.webmanifest → 404 → install impossible,
// while dev looks fine. Upgrading Next is out of scope.
const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

export const metadata: Metadata = {
  title: "Memo — ColourMountains Studio Manager",
  description: "Studio management system for Colour Mountains art studio",
  manifest: `${basePath}/manifest.webmanifest`,
  // Installability on iOS: home-screen label matches the manifest short_name,
  // 'black-translucent' pairs with viewportFit: 'cover' (safe-area insets).
  appleWebApp: {
    capable: true,
    title: "Memo",
    statusBarStyle: "black-translucent",
  },
};

// #808 (mobile admin PWA): device-width + scale 1 keeps the page honest on
// phones; viewportFit: 'cover' is what makes env(safe-area-inset-*) non-zero
// on iOS notch devices in PWA fullscreen (mobile header / drawer safe-area
// padding depends on it). Zoom is deliberately NOT disabled (user-scalable=no
// is an anti-pattern). themeColor paints the browser UI in the brand colour.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#004D56',
};

// #262 §5.4: apply the persisted theme BEFORE React hydrates so a dark-theme
// reload never flashes light. Keep in sync with THEME_STORAGE_KEY in
// contexts/UIContext.tsx.
const themeBootstrapScript = `try{var t=localStorage.getItem("memo-theme");if(t==="dark"||t==="light"){document.documentElement.dataset.theme=t;}}catch(e){}`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ru">
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootstrapScript }} />
      </head>
      <body className={`${inter.variable} antialiased`}>
        <Providers>
          {children}
        </Providers>
      </body>
    </html>
  );
}
