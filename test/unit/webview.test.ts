import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createContext, runInContext} from 'node:vm';

import {runWebScript, webCommands} from '../../lib/webview.js';

function page() {
  const context = createContext({setTimeout});
  runInContext(
    `
    const window = globalThis;
    const document = {};
    class NodeList {}
    class HTMLCollection {}
    class Element {isConnected = true;}
    class HTMLElement extends Element {}
    class HTMLOptionElement extends HTMLElement {}
    class Event {constructor(type) {this.type=type;}}
    class MouseEvent extends Event {}
  `,
    context,
  );
  const execute = (script: string, timeout: number | null = 1000) =>
    runWebScript(script, [], timeout, async (js) => JSON.stringify(runInContext(js.replaceAll('\n', ' '), context)));
  return {execute, context};
}

test('WebView resolves thenables once and maps rejected promises and stale results', async () => {
  const {execute} = page();
  assert.equal(await execute('window.calls=(window.calls||0)+1; return Promise.resolve(42)'), 42);
  assert.equal(await execute('return window.calls'), 1);
  assert.equal(await execute('return {then(resolve){setTimeout(()=>resolve(7),15)}}', null), 7);
  await assert.rejects(execute('return Promise.reject(new Error("failed"))'), {
    name: 'JavaScriptError',
    message: /failed/,
  });
  await assert.rejects(execute('return Promise.resolve(Object.assign(new Element(),{isConnected:false}))'), {
    name: 'StaleElementReferenceError',
  });
});

test('a pending WebView promise uses one deadline and cannot overwrite a later result', async () => {
  const {execute} = page();
  await assert.rejects(execute('return new Promise(resolve=>window.late=resolve)', 25), {name: 'ScriptTimeoutError'});
  assert.equal(await execute('window.late(0); return new Promise(resolve=>setTimeout(()=>resolve(1),15))'), 1);
});

test('serialized WebView attributes distinguish presence, absence and ordinary strings', () => {
  const {context} = page();
  const result = runInContext(
    `
    const read = (${webCommands.getAttribute.toString()});
    const input = Object.assign(new HTMLElement(),{localName:'input',getAttribute:key=>key==='multiple'?null:''});
    [read(input,'REQUIRED'),read(input,'multiple'),read(input,'title'),read(input,'selected')].join('|')
  `,
    context,
  );
  assert.equal(result, 'true|||');
});

test('serialized option clicks select, toggle, and respect disabled options', () => {
  const {context} = page();
  const result = runInContext(
    `
    const click = (${webCommands.click.toString()});
    const events=[];
    const select = {focus(){},scrollIntoView(){},matches(){return false;},dispatchEvent(event){events.push(event.type);}};
    const option = Object.assign(new HTMLOptionElement(),{closest:()=>select,matches:()=>false,selected:false});
    click(option);
    const single = option.selected;
    select.multiple=true;
    click(option);
    const multiple = option.selected;
    option.matches=()=>true;
    click(option);
    JSON.stringify([single,multiple,option.selected,events.filter(type=>['input','change'].includes(type))])
  `,
    context,
  );
  assert.deepEqual(JSON.parse(result), [true, false, false, ['input', 'change', 'input']]);
});
