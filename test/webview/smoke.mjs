import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

import {request, socketPath} from '../../build/lib/socket.js';
import {createRequest, key} from '../request.mjs';
import {prepare} from '../simulator.mjs';

const call = createRequest(process.env.APPIUM_URL ?? 'http://127.0.0.1:4723', 60000);
const appPackage = 'dev.example.webcheck';
const runner = process.env.APKSIM_WEB_RUNNER;
assert(runner || process.argv[2], 'Pass the test APK path');

if (runner && process.argv.length > 2) {
  await prepare(runner, process.argv.slice(2));
}

const instance = runner || 'web-' + Date.now().toString(36);
const {sessionId} = await call('/session', {
  capabilities: {
    alwaysMatch: {
      platformName: 'Android',
      'appium:automationName': 'ApkSim',
      'appium:apksimInstance': instance,
      ...(runner
        ? {
            'appium:appPackage': appPackage,
            'appium:apksimWebViewRunner': true,
          }
        : {
            'appium:app': resolve(process.argv[2]),
            'appium:apksimWebView': true,
          }),
    },
    firstMatch: [{}],
  },
});
const cmd = (path, body) => call('/session/' + sessionId + path, body);
const find = (using, value) => cmd('/element', {using, value});
const web = 'WEBVIEW_' + appPackage;
try {
  let contexts;
  for (let i = 0; i < 150; i++) {
    contexts = await cmd('/contexts');
    if (contexts.includes(web)) {
      break;
    }
    await wait(100);
  }
  assert.deepEqual(contexts, runner ? [web] : ['NATIVE_APP', web]);
  await cmd('/context', {name: web});
  await cmd('/timeouts', {implicit: 5000});
  const keys = [
    {type: 'keyDown', value: 'a'},
    {type: 'keyUp', value: 'a'},
  ];
  await assert.rejects(cmd('/actions', {actions: [{id: 'keys', type: 'key', actions: keys}]}), {
    code: 'unsupported operation',
  });
  const field = await find('css selector', '#field');
  const execute = (script) => cmd('/execute/sync', {script, args: []});
  assert.deepEqual(await execute('return Promise.resolve(document.querySelector("#field"))'), field);
  await assert.rejects(execute('return Promise.reject(new Error("rejected"))'), {code: 'javascript error'});
  const option = await execute(`
    const select = document.body.appendChild(document.createElement('select'));
    select.required = true;
    select.id = 'country';
    select.add(new Option('Choose', ''));
    select.add(new Option('Japan', 'JP'));
    select.addEventListener('change', () => window.country = select.value);
    return select.options[1];
  `);
  const country = '/element/' + (await find('id', 'country'))[key];
  assert.equal(await cmd(country + '/attribute/required'), 'true');
  assert.equal(await cmd(country + '/attribute/multiple'), null);
  await cmd('/element/' + option[key] + '/click', {});
  assert.equal(await execute('return window.country'), 'JP');
  await execute('document.querySelector("#country").remove()');
  for (const script of [
    'return document.querySelectorAll("#field")',
    'return document.getElementsByTagName("input")',
  ]) {
    assert.deepEqual(await execute(script), [field]);
  }
  for (const script of ['return (', 'throw {stale: true}']) {
    await assert.rejects(execute(script), {code: 'javascript error'});
  }
  await assert.rejects(execute('return document.createElement("div")'), {code: 'stale element reference'});
  for (const [using, value] of [
    ['xpath', 'count(//input)'],
    ['xpath', '//['],
    ['css selector', '['],
  ]) {
    await assert.rejects(find(using, value), {code: 'invalid selector'});
  }
  assert.equal(await cmd('/title'), 'Demo');
  assert.equal(await cmd('/url'), 'https://example.test/');
  assert.match(await cmd('/source'), /<button/);
  await cmd('/timeouts', {script: 50});
  await assert.rejects(execute('return new Promise(() => {})'), {code: 'script timeout'});
  await assert.rejects(execute('const stop = Date.now()+250; while(Date.now()<stop) {}'), {code: 'script timeout'});
  // The session timeout only applies to Execute Script. DOM reads must
  // still work while a previous script finishes in the renderer.
  await cmd('/timeouts', {script: 0});
  assert.equal(await cmd('/title'), 'Demo');
  assert.match(await cmd('/source'), /<button/);
  assert.deepEqual(await find('id', 'field'), field);
  assert.equal(await cmd('/element/' + field[key] + '/name'), 'input');
  await cmd('/timeouts', {script: null});
  assert.equal((await cmd('/timeouts')).script, null);
  assert.equal(await execute('return 42'), 42);
  await cmd('/timeouts', {script: 30000});
  // Model a controlled input that tracks assignments through an own setter.
  await execute(`
    const field = document.querySelector('#field');
    const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    let tracked = field.value;
    Object.defineProperty(field, 'value', {
      get: native.get,
      set(value) { tracked = value; native.set.call(this, value); }
    });
    field.addEventListener('input', () => {
      if (field.value !== tracked) window.committed = tracked = field.value;
    });
  `);
  const editor = '/element/' + field[key];
  await cmd(editor + '/value', {text: 'Appium 日本語'});
  assert.equal(await execute('return window.committed'), 'Appium 日本語');
  const button = await find('xpath', '//button');
  assert.deepEqual(await find('id', 'go'), button);
  const submit = '/element/' + button[key];
  assert.equal(await cmd(submit + '/displayed'), true);
  assert.equal(await cmd(submit + '/enabled'), true);
  assert.ok((await cmd(submit + '/rect')).width > 0);
  await cmd(submit + '/click', {});
  assert.equal(await cmd(submit + '/text'), 'Appium 日本語');
  await cmd(editor + '/clear', {});
  assert.equal(await execute('return window.committed'), '');
  assert.equal(await cmd('/execute/sync', {script: 'return arguments[0].value', args: [field]}), '');
  assert.deepEqual(
    await cmd('/execute/sync', {
      script:
        'return {tag: arguments[0].fields[0].localName, nodes: [arguments[0].fields[0], document.querySelector("#go")]}',
      args: [{fields: [field]}],
    }),
    {tag: 'input', nodes: [field, button]},
  );
  const disabled = await execute(`
    const group = document.body.appendChild(document.createElement('fieldset'));
    group.disabled = true;
    return group.appendChild(document.createElement('input'));
  `);
  const blocked = '/element/' + disabled[key];
  assert.equal(await cmd(blocked + '/enabled'), false);
  await assert.rejects(cmd(blocked + '/value', {text: 'blocked'}), {code: 'element not interactable'});
  await assert.rejects(cmd(blocked + '/clear', {}), {code: 'element not interactable'});
  const batch = await cmd('/execute/sync', {
    script: 'return Array.from({length: 1001}, () => document.body.appendChild(document.createElement("span")))',
    args: [],
  });
  assert.equal(batch.length, 1001);
  assert.equal(await cmd('/execute/sync', {script: 'return arguments[0].localName', args: [batch[0]]}), 'span');
  if (!runner) {
    // A second Activity covers the original WebView. Back must restore its
    // document and element references without another call to attach().
    await request(socketPath(instance), 'am start -n ' + appPackage + '/.MainActivity$Second');
    await find('id', 'second');
    assert.equal(await cmd('/title'), 'Second');
    await cmd('/context', {name: 'NATIVE_APP'});
    await cmd('/back', {});
    await cmd('/context', {name: web});
    assert.deepEqual(await find('id', 'field'), field);
    assert.equal(await cmd('/title'), 'Demo');
    await cmd('/context', {name: 'NATIVE_APP'});
    assert.match(await cmd('/source'), /android.webkit.WebView/);
  }
} finally {
  await call('/session/' + sessionId, undefined, 'DELETE');
}
console.log('PASS', runner ? 'instrumentation' : 'hybrid', web);
