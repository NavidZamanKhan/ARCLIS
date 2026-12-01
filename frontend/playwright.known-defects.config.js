import baseConfig from './playwright.config.js';

// Separated Playwright configuration for known-defect reproduction tests.
// Run explicitly via: npx playwright test -c playwright.known-defects.config.js
// Never merge failing tests into the mandatory green suite (*.e2e.js) until fixed.
export default {
  ...baseConfig,
  testMatch: '**/*.known.js',
};
