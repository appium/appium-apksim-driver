import releaseConfig from '@appium/semantic-release-config';

const config = releaseConfig({
  commitAnalyzerReleaseRules: [
    // Keep breaking changes within 0.x while ApkSim is experimental.
    {breaking: true, release: 'minor'},
    {type: 'revert', release: 'patch'},
    {type: 'refactor', release: 'patch'},
    {type: 'chore', release: 'patch'},
  ],
});

config.plugins = config.plugins.map((plugin) => {
  // The shared publish-npm-bundle action publishes the staged package.
  if (plugin === '@semantic-release/npm') {
    return [plugin, {npmPublish: false}];
  }
  // Recognize breaking changes marked with "!" in squash commit titles.
  if (Array.isArray(plugin) && plugin[0] === '@semantic-release/commit-analyzer') {
    return [plugin[0], {...plugin[1], preset: 'conventionalcommits'}];
  }
  return plugin;
});

export default config;
