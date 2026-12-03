import { readFileSync } from 'node:fs';

import tailwindcss from 'tailwindcss';
import { defineConfig } from 'vitest/config';

// The site has no version of its own; it shows the release of the LDE.
const { version } = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
) as { version: string };

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
  // 3000 is the LDE frontend and 5500 the ROPA site.
  server: { port: 5501, strictPort: true },
  css: { postcss: { plugins: [tailwindcss] } },
  test: {
    environment: 'jsdom',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // main.ts and map.ts only wire up OpenLayers, which needs a real canvas.
      // What they show is decided in modules that are covered.
      exclude: ['src/**/*.test.ts', 'src/main.ts', 'src/map.ts', 'src/testData.ts'],
      // The same per-file floor as the LDE frontend.
      thresholds: { branches: 80, perFile: true },
    },
  },
});
