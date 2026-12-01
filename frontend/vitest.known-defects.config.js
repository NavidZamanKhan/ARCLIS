import { mergeConfig, defineConfig } from 'vitest/config';

import baseConfig from './vite.config.js';

// Separated Vitest configuration for known-defect unit reproductions.
// Run explicitly via: npx vitest run --config vitest.known-defects.config.js
export default mergeConfig(baseConfig, defineConfig({
  test: {
    include: ['tests/**/*.known.{js,jsx}'],
  },
}));
