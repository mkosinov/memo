import type { Metadata } from "next";
import { Inter, Playfair_Display, Caveat, Great_Vibes } from "next/font/google";
import "./globals.css";
import { Providers } from "./providers";

const inter = Inter({
  subsets: ["latin", "cyrillic"],
  variable: "--font-inter",
  display: "swap",
});

const playfair = Playfair_Display({
  subsets: ["latin", "cyrillic"],
  variable: "--font-playfair",
  display: "swap",
});

const caveat = Caveat({
  subsets: ["latin", "cyrillic"],
  variable: "--font-caveat",
  display: "swap",
});

const greatVibes = Great_Vibes({
  subsets: ["latin"],
  variable: "--font-great-vibes",
  display: "swap",
  weight: "400",
});

export const metadata: Metadata = {
  title: "Арт-студия Цветные Горы",
  description:
    "Арт-студия Цветные Горы — мастер-классы по живописи и керамике для взрослых и детей в Красной Поляне, Сириусе и Сочи",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ru">
      <head>
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"
        />
      </head>
      <body
        className={`${inter.variable} ${playfair.variable} ${caveat.variable} ${greatVibes.variable} antialiased mx-auto w-full max-w-[480px]`}
      >
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
