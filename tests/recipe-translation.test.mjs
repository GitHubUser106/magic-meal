import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
const require = createRequire(import.meta.url);
const dirname = path.dirname(fileURLToPath(import.meta.url));

// Exercise the actual button's JSX with the app's React version, without Next's router.
const page = fs.readFileSync(path.join(dirname, '../src/app/recipe/[id]/page.tsx'), 'utf8');
const from = page.indexOf('          {inList ? (');
assert.ok(from >= 0, 'Shopping-list state expression must exist');
const expression = page.slice(from, page.indexOf('</button>', from));

async function transition(jsx, translated) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://test.invalid' });
  const globals = ['window', 'document', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT'];
  const previous = globals.map(key => Object.getOwnPropertyDescriptor(global, key));
  Object.assign(global, { window: dom.window, document: dom.window.document,
    HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true });
  const code = ts.transpileModule(`function Control({inList}) { return <button disabled={inList}>${jsx}</button> }`, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
  // Distinct icon component identities preserve the recipe page's replacement behaviour.
  const Check = () => React.createElement('svg', { 'data-icon': 'check' });
  const ShoppingCart = () => React.createElement('svg', { 'data-icon': 'cart' });
  const Control = new Function('require', 'exports', 'Check', 'ShoppingCart', `${code}; return Control`)(require, {}, Check, ShoppingCart);
  const errors = [], invalidOperations = [];
  const nativeInsert = dom.window.Node.prototype.insertBefore;
  dom.window.Node.prototype.insertBefore = function(node, before) {
    if (before && before.parentNode !== this) invalidOperations.push('insertBefore');
    return nativeInsert.call(this, node, before);
  };
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host, { onUncaughtError: error => errors.push(error) });
  try {
    await React.act(async () => root.render(React.createElement(Control, { inList: false })));
    assert.equal(host.textContent.trim(), 'Add to Shopping List');
    assert.equal(host.querySelector('button').disabled, false);
    if (translated) {
      // Simulate a translator replacing React-owned text nodes with wrapper elements.
      const walker = document.createTreeWalker(host, dom.window.NodeFilter.SHOW_TEXT), nodes = [];
      while (walker.nextNode()) if (walker.currentNode.textContent.trim()) nodes.push(walker.currentNode);
      for (const node of nodes) {
        const font = document.createElement('font'); font.textContent = 'Translated shopping label';
        node.parentNode.replaceChild(font, node);
      }
    }
    try { await React.act(async () => root.render(React.createElement(Control, { inList: true }))); }
    catch (error) { errors.push(error); }
    return { errors, invalidOperations, text: host.textContent.trim(),
      icon: host.querySelector('svg')?.getAttribute('data-icon'), disabled: host.querySelector('button')?.disabled };
  } finally {
    try { await React.act(async () => root.unmount()); } catch { /* Broken negative control can fail cleanup. */ }
    dom.window.close();
    globals.forEach((key, i) => previous[i] ? Object.defineProperty(global, key, previous[i]) : delete global[key]);
  }
}

test('negative control: bare translated label causes an invalid insertBefore', async () => {
  const bare = expression.replace('<span>In Shopping List</span>', 'In Shopping List')
    .replace('<span>Add to Shopping List</span>', 'Add to Shopping List');
  const result = await transition(bare, true);
  assert.ok(result.errors.some(error => error.name === 'NotFoundError'));
  assert.deepEqual(result.invalidOperations, ['insertBefore']);
});

for (const translated of [false, true]) {
  test(`shopping-list button remains usable with translated text: ${translated}`, async () => {
    const result = await transition(expression, translated);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.invalidOperations, []);
    assert.equal(result.text, 'In Shopping List');
    assert.equal(result.icon, 'check');
    assert.equal(result.disabled, true);
  });
}
