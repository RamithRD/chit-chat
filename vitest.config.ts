import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { globalSetup: './server/src/test/global-setup.ts' },
});
