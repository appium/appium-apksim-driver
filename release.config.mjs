import releaseConfig from '@appium/semantic-release-config';

// Override the app preset rules to keep breaking changes within 0.x.
export default releaseConfig({
  flavor: 'app',
  branches: ['main'],
  removeGitAssets: ['package-lock.json'],
  commitAnalyzerReleaseRules: [
    {breaking: true, release: 'minor'},
    {type: 'revert', release: 'patch'},
    {type: 'refactor', release: 'patch'},
    {type: 'chore', release: 'patch'},
  ],
});
