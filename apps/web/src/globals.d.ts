/// <reference types="vite-plugin-pwa/vanillajs" />

/** Set per build in astro.config.mjs; undefined under Vitest. */
declare const __BUILD_ID__: string | undefined;

// A Leaflet plugin without types, imported only for what it adds to L
// (GoogleBasemap).
declare module "leaflet.gridlayer.googlemutant";
