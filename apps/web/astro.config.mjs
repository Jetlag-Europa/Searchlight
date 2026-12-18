// @ts-check
import { fileURLToPath } from "node:url";

import react from "@astrojs/react";
import AstroPWA from "@vite-pwa/astro";
import { defineConfig } from "astro/config";
import autoprefixer from "autoprefixer";
import tailwindcss from "tailwindcss";

import { precacheUrl } from "./src/lib/pageCache.ts";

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

// The map boards (/map, /local; Layout's `board`) start the way a phone
// needs. An island's script imports its component only once it runs, after
// the page's stylesheets, and each module then asks for its own imports: a
// round trip for every level of the graph (five on /map) before the map can
// start. So the board lists every module that its eagerly hydrated islands
// and its scripts import, directly or not, as a modulepreload in its <head>,
// and the browser fetches them all at once while the HTML still loads.
// Imports that wait for something (import()) stay out, as do islands that
// hydrate later (client:idle, client:visible). Its stylesheets come inlined
// in the HTML: they'd otherwise share the connection with those modules and
// hold up the first paint, and they cost a round trip of their own.
function bootBoards() {
  /** @type {Map<string, string[]>} chunk file → the chunks it imports statically */
  const imports = new Map();
  let base = "/";
  return {
    name: "searchlight:boot-boards",
    hooks: {
      /** @param {{ config: import("astro").AstroConfig, updateConfig: (c: object) => void }} options */
      "astro:config:setup": ({ config, updateConfig }) => {
        base = config.base.endsWith("/") ? config.base : `${config.base}/`;
        updateConfig({
          vite: {
            plugins: [
              {
                name: "searchlight:module-graph",
                applyToEnvironment: (/** @type {{ name: string }} */ env) => env.name === "client",
                /** @param {unknown} _ @param {Record<string, any>} bundle */
                generateBundle(_, bundle) {
                  for (const chunk of Object.values(bundle)) {
                    if (chunk.type === "chunk") imports.set(chunk.fileName, chunk.imports);
                  }
                },
              },
            ],
          },
        });
      },
      // Before the PWA integration's, which lists the pages' revisions in
      // the service worker's precache.
      /** @param {{ dir: URL }} options */
      "astro:build:done": async ({ dir }) => {
        const { readFile, readdir, writeFile } = await import("node:fs/promises");
        const root = fileURLToPath(dir);
        const pages = (await readdir(root, { recursive: true })).filter((f) => f.endsWith(".html"));
        for (const page of pages) {
          const file = `${root}/${page}`;
          let html = await readFile(file, "utf8");
          if (!/<html\b[^>]*\sdata-board[\s>=]/.test(html)) continue;

          /** @type {string[]} */
          const islands = [];
          for (const [island] of html.matchAll(/<astro-island\b[^>]*>/g)) {
            const client = /\sclient="([^"]+)"/.exec(island)?.[1];
            if (client !== "load" && client !== "only") continue;
            for (const [, url] of island.matchAll(/\s(?:component|renderer)-url="([^"]+)"/g)) {
              islands.push(url);
            }
          }
          const scripts = [
            ...html.matchAll(/<script\b[^>]*\stype="module"[^>]*\ssrc="([^"]+)"/g),
          ].map(([, url]) => url);
          /** @type {Set<string>} */
          const modules = new Set();
          const visit = (/** @type {string} */ fileName) => {
            if (modules.has(fileName) || !imports.has(fileName)) return;
            modules.add(fileName);
            for (const dep of imports.get(fileName) ?? []) visit(dep);
          };
          for (const url of [...islands, ...scripts]) {
            if (url.startsWith(base)) visit(url.slice(base.length));
          }
          // The scripts themselves are in the <head> already.
          for (const url of scripts) modules.delete(url.slice(base.length));

          for (const [link, href] of html.matchAll(
            /<link rel="stylesheet" href="([^"]+\.css)">/g,
          )) {
            if (!href.startsWith(base)) continue;
            const css = await readFile(`${root}/${href.slice(base.length)}`, "utf8");
            if (css.includes("</style")) continue;
            // A function, so a `$` in the CSS isn't read as a replacement pattern.
            html = html.replace(link, () => `<style>${css}</style>`);
          }
          const links = [...modules]
            .map((fileName) => `<link rel="modulepreload" href="${base}${fileName}">`)
            .join("");
          await writeFile(file, html.replace("</head>", `${links}</head>`));
        }
      },
    },
  };
}

// Vite 6's default browsers. Vite 8 moved to Baseline (Safari/iOS 16.4,
// Chrome 111), whose range media queries older phones ignore. Vite 6 also
// listed "es2020", but Astro adds "esnext" to the client build's list and
// Rolldown rejects two ES versions.
const BROWSERS = ["edge88", "firefox78", "chrome87", "safari14"];

// https://astro.build/config
export default defineConfig({
  // Astro 7 strips whitespace between inline elements JSX-style by default;
  // keep the HTML collapsing the pages were written for.
  compressHTML: true,
  integrations: [
    react(),
    bootBoards(),
    AstroPWA({
      // src/sw.ts, built with the precache list injected.
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      // src/lib/serviceWorker.tsx registers it and offers new builds.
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
        target: BROWSERS,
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
    plugins: [leafletDrawSideEffectImport],
    // Names this build: results the map keeps on the device were worked out
    // by one build's code, and another's don't read them (maps/resultStore.ts).
    define: { __BUILD_ID__: JSON.stringify(Date.now().toString(36)) },
    // The dev server pre-bundles react-leaflet-draw, outside Vite's plugins.
    optimizeDeps: {
      rolldownOptions: { plugins: [leafletDrawSideEffectImport] },
    },
    build: {
      rolldownOptions: {
        treeshake: {
          // @searchlight/shared does nothing on import, but its package
          // doesn't say so: without this, a page that uses one helper from
          // it also gets the TypeBox schema and its validator.
          moduleSideEffects: (/** @type {string} */ id) =>
            /[\\/]packages[\\/]shared[\\/]dist[\\/]/.test(id) ? false : undefined,
        },
      },
      target: BROWSERS,
      cssTarget: BROWSERS,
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
      // One file: Safari evaluates a module worker's entry a second
      // time when a split chunk imports it, so a lazily loaded chunk
      // would run against a second copy of the worker's state.
      rolldownOptions: { output: { codeSplitting: false } },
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
