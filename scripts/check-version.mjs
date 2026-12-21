import pkg from '../package.json' with {type: 'json'};

// npm runs preversion before writing the proposed version to package.json.
const target = process.env.npm_lifecycle_event === 'preversion' ? process.env.npm_new_version : pkg.version;
if (!target?.startsWith('0.')) {
  console.error(`Cannot release ${target}. The driver must stay on 0.x while ApkSim is experimental.`);
  process.exitCode = 1;
}
