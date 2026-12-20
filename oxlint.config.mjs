import appiumConfig, {defineConfig, ignorePatterns} from '@appium/oxc-config/oxlint';

export default defineConfig({
  overrides: [
    {files: ['test/**/*.mjs'], rules: {'no-console': 'off'}},
    {files: ['lib/webview.ts'], env: {browser: true}},
  ],
  extends: [appiumConfig],
  ignorePatterns: [...ignorePatterns, 'docs/**', '.lab/**', 'test/fixtures/**'],
});
