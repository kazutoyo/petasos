import { defineConfig } from "blume";

const isProd = process.env.GITHUB_ACTIONS === "true";

export default defineConfig({
  title: "petasos",
  description:
    "Run React Native apps in seconds without a simulator or an emulator, for end-to-end tests, CI, and coding agents.",
  logo: {
    image: {
      light: "/logo.png",
      dark: "/logo.png",
      alt: "petasos logo",
    },
    text: "petasos",
  },
  deployment: {
    site: "https://kazutoyo.github.io",
    base: isProd ? "/petasos/" : "/",
  },
  github: {
    owner: "kazutoyo",
    repo: "petasos",
    branch: "main",
    dir: "website/docs",
  },
  i18n: {
    defaultLocale: "en",
    locales: [
      { code: "en", label: "English" },
      { code: "ja", label: "日本語" },
    ],
  },
  footer: {
    copyright: "MIT License — petasos",
    links: [
      { label: "GitHub", href: "https://github.com/kazutoyo/petasos" },
      { label: "npm", href: "https://www.npmjs.com/package/petasos" },
      { label: "Issues", href: "https://github.com/kazutoyo/petasos/issues" },
    ],
    socials: {
      github: "https://github.com/kazutoyo/petasos",
    },
  },
});
