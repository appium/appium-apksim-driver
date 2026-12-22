import releaseConfig from '@appium/semantic-release-config';

// The shared app preset uses Conventional Commits (including "!") and leaves
// npm publishing to the bundled-package step in publish.js.yml.
export default releaseConfig({
  flavor: 'app',
  branches: ['main'],
  removeGitAssets: ['package-lock.json'],
  commitAnalyzerReleaseRules: [
    {breaking: true, release: 'minor'},
    {type: 'chore', release: 'patch'},
  ],
});
