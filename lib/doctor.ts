import {ApkSim} from '@appium/apksim';
import {doctor} from 'appium/support.js';

/** Check the managed-session prerequisites without launching an app. */
export const apkSimCheck = {
  async diagnose() {
    try {
      const sim = await ApkSim.create({instance: 'doctor', androidCli: process.env.ANDROID_CLI});
      const version = await sim.getVersion();
      return version ? doctor.ok(`ApkSim version: ${version}`) : doctor.nok('Android CLI returned no ApkSim version');
    } catch (err) {
      return doctor.nok(`Cannot run ApkSim: ${err instanceof Error ? err.message : String(err)}`);
    }
  },
  async fix() {
    return ApkSim.isSupportedPlatform()
      ? 'Install an Android CLI build with ApkSim instrumentation support. Set ANDROID_CLI to its executable or put android on PATH.'
      : 'Run Appium and the Android CLI on Linux x64 (including WSL 2) or macOS arm64.';
  },
  hasAutofix: () => false,
  isOptional: () => false,
};
