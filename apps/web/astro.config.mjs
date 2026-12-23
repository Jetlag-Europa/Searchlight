// @ts-check
import { glob, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import react from "@astrojs/react";
import AstroPWA from "@vite-pwa/astro";
import { defineConfig } from "astro/config";
import autoprefixer from "autoprefixer";
import tailwindcss from "tailwindcss";

import { precacheUrl } from "./src/lib/pageCache.ts";

// Names this build: map results kept on the device were worked out by one
// build's code, and another build doesn't read them (src/maps/resultStore.ts).
process.env.PUBLIC_BUILD_ID ??= Date.now().toString(36);

// react-leaflet-draw imports a default export from leaflet-draw, a plain
// script that only adds L.Draw to the global Leaflet. Rollup let the missing
// export through with a warning; Rolldown fails the build. The import is only
// there for its side effect, so keep just that.
const leafletDrawSideEffectImport = {
  name: "searchlight:leaflet-draw-side-effect-import",
  transform: {
    filter: {
      id: /react-leaflet-draw[\\/]dist[\\/]esm[\\/]EditControl\.js$/,
    },
    /** @param {string} code */
    handler(code) {
      return code.replace(/import Draw from 'leaflet-draw';/, "import 'leaflet-draw';");
    },
  },
};

// A page names only its islands' own scripts, and the browser finds what those
// import by reading them: up to four round trips on /map. preloadImports names
// the rest in the page too, so that all of them load in one.
/** @type {Map<string, string[]>} */
const importsOf = new Map();
/** @type {NonNullable<NonNullable<import("astro").ViteUserConfig["plugins"]>[number]>} */
const collectImports = {
  name: "searchlight:collect-imports",
  generateBundle(_, bundle) {
    if (this.environment.name !== "client") return;
    for (const chunk of Object.values(bundle)) {
      if (chunk.type === "chunk") importsOf.set(chunk.fileName, chunk.imports);
    }
  },
};
/** @type {import("astro").AstroIntegration} */
const preloadImports = {
  name: "searchlight:preload-imports",
  hooks: {
    "astro:build:done": async ({ dir }) => {
      for await (const page of glob("**/*.html", { cwd: fileURLToPath(dir) })) {
        const file = new URL(page, dir);
        const html = await readFile(file, "utf8");
        const scripts = new Set(
          [...html.matchAll(/"\/(_astro\/[^"]+\.js)"/g)].map(([, script]) => script),
        );
        for (const script of scripts) {
          for (const imported of importsOf.get(script) ?? []) scripts.add(imported);
        }
        const names = [...scripts].map((script) => script.slice("_astro/".length, -".js".length));
        // At the first frame, once the page's stylesheet is in: sooner, the
        // scripts would share the connection with it, and the page would show
        // nothing until most of them had loaded. Before that stylesheet's link,
        // which scripts after it wait for. The service worker has them at hand.
        const preload = `<script>if (!navigator.serviceWorker?.controller) requestAnimationFrame(() => { for (const name of "${names.join(" ")}".split(" ")) document.head.append(Object.assign(document.createElement("link"), { rel: "modulepreload", href: "/_astro/" + name + ".js" })); });</script>`;
        await writeFile(
          file,
          html.replace('<link rel="stylesheet" href="/_astro/', (link) => preload + link),
        );
      }
    },
  },
};

// https://astro.build/config
export default defineConfig({
  // Astro 7 strips whitespace between inline elements JSX-style by default;
  // keep the HTML collapsing the pages were written for.
  compressHTML: true,
  integrations: [
    react(),
    // Before the service worker lists the pages as they are.
    preloadImports,
    AstroPWA({
      // src/sw.ts, built with the precache list injected.
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      // src/lib/serviceWorker.ts registers it and offers new builds.
      registerType: "prompt",
      injectRegister: false,
      injectManifest: {
        // A classic script: registerSW (virtual:pwa-register)
        // registers it without `type: "module"`.
        rollupFormat: "iife",
        // The plugin takes these from the Vite config it sees, which
        // under Astro 7 is the server build's: unminified, and not
        // the browsers the pages are built for.
        minify: true,
        target: "baseline-widely-available",
        // The plugin adds the manifest itself.
        globPatterns: [
          "**/*.{js,css,html,png,svg,ico}",
          // The in-game alarm
          "Mountain Audio - Alarm.mp3",
        ],
        globIgnores: [
          // Files for AI agents and tools, not for the app
          "skills/**",
          "schemas/**",
          // Map creator needs live Overpass/Nominatim access, so keep
          // it (and its client bundle) out of the offline PWA precache.
          "create/**",
          "_astro/GameCreator*.js",
          // Only for installing the app, by the browser itself
          "*-512x512.png",
        ],
        manifestTransforms: [
          // Pages by the URL the server shows them at (src/sw.ts
          // finds them by it).
          async (entries) => ({
            manifest: entries.map((entry) => ({
              ...entry,
              url: precacheUrl(entry.url),
            })),
            warnings: [],
          }),
        ],
      },
      manifest: {
        id: "/",
        name: "Searchlight",
        short_name: "Searchlight",
        description: "A map planner for Jet Lag: The Game's Hide and Seek",
        // The map, not the login page, which sends players on to
        // the map only once the server answers. The map sends
        // visitors who aren't logged in to log in; without a
        // connection it opens empty and loads once /me answers.
        start_url: "/map",
        scope: "/",
        display: "standalone",
        // The pages' dark background (globals.css, .dark)
        background_color: "#020817",
        theme_color: "#020817",
        categories: ["games", "navigation", "travel"],
        icons: [
          {
            src: "/android-chrome-192x192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/android-chrome-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/maskable-192x192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "maskable",
          },
          {
            src: "/maskable-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
        shortcuts: [
          {
            name: "Games",
            description: "Manage your servers' games",
            url: "/games",
            icons: [
              {
                src: "/android-chrome-192x192.png",
                sizes: "192x192",
                type: "image/png",
              },
            ],
          },
        ],
      },
    }),
  ],
  vite: {
    plugins: [leafletDrawSideEffectImport, collectImports],
    // The dev server pre-bundles react-leaflet-draw, outside Vite's plugins.
    optimizeDeps: {
      rolldownOptions: { plugins: [leafletDrawSideEffectImport] },
    },
    // Read PUBLIC_* settings from the repo-root .env shared with the API.
    envDir: fileURLToPath(new URL("../..", import.meta.url)),
    // Tailwind 3 through PostCSS, as @astrojs/tailwind (which doesn't
    // support Astro 6+) set it up. src/styles/globals.css has the
    // @tailwind directives.
    css: {
      postcss: {
        plugins: [
          tailwindcss(fileURLToPath(new URL("./tailwind.config.mjs", import.meta.url))),
          autoprefixer(),
        ],
      },
    },
    worker: {
      format: "es",
      // Single file avoids Safari double-evaluating module worker entries on split chunks.
      rolldownOptions: {
        output: { codeSplitting: false },
      },
    },
  },
  devToolbar: {
    enabled: false,
  },
  // The import page took over from /designer; older guides link to it.
  redirects: {
    "/designer": "/games/import",
  },
  site: "https://searchlight.jetlageuropa.org",
  base: "/",
});
