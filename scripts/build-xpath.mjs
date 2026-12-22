import {rolldown} from 'rolldown';

// Minimize cold module resolution in each new child. Keep the DOM engine
// in a separate chunk so a regex-only lookup still skips it. Original
// dependency sources and notices ship through bundleDependencies.
const bundle = await rolldown({
  input: 'build/lib/xpath-process.js',
  platform: 'node',
  // Prefer ESM so the regex and DOM chunks share xspattern and whynot.
  resolve: {mainFields: ['module', 'main']},
});
try {
  await bundle.write({
    dir: 'build/lib',
    format: 'cjs',
    entryFileNames: 'xpath-runtime.cjs',
    chunkFileNames: '[name].cjs',
    minify: true,
    comments: {legal: true},
  });
} finally {
  await bundle.close();
}
