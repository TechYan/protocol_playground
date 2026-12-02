// Exercise the same reset timelines and topology that the browser displays.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';

const lesson = new URL('../site/pcie/reset/', import.meta.url);
const read = (name) => readFileSync(new URL(name, lesson), 'utf8');
const context = vm.createContext({ window: {} });
new vm.Script(read('reset-scenarios.js')).runInContext(context);
const { getScenario, order, states } = context.window.PcieResetScenarios;
const functions = ['pf0', 'pf1', 'vf0', 'vf1'];
const topology = ['host', 'uplink', 'sw', 'nic', 'link', 'dll', ...functions, 'app'];

function nodesAre(step, names, expected) {
  for (const name of names) assert.equal(step.nodes[name], expected, `${step.title} / ${name}`);
}

function during(id, scope) {
  return getScenario(id, scope).steps[2];
}

test('Every mode provides a complete, renderable timeline with working traffic at both ends', () => {
  assert.deepEqual([...order].sort(), ['cold', 'disable', 'hot', 'pf', 'pm', 'retrain', 'vf', 'warm']);
  for (const id of order) {
    const scene = getScenario(id);
    assert.equal(scene.steps.length, 5, id);
    for (const step of scene.steps) {
      for (const field of ['title', 'detail', 'label']) assert.ok(step[field]?.trim(), `${id} / ${field}`);
      for (const name of topology) assert.ok(Object.hasOwn(states, step.nodes[name]), `${id} / ${name}`);
      for (const key of ['power', 'perst', 'ltssm', 'dl', 'wire']) assert.ok(String(step.signals[key] ?? '').trim(), `${id} / ${key}`);
    }
    nodesAre(scene.steps[0], topology, 'run');
    nodesAre(scene.steps.at(-1), topology, 'run');
  }
});

test('A root-port SBR reaches the switch and its NIC, a downstream-port SBR only reaches the GPU branch', () => {
  const downstream = during('hot', 'downstream');
  const root = during('hot', 'root');
  for (const step of [downstream, root]) {
    nodesAre(step, ['pf0', 'pf1', 'dll'], 'reset');
    nodesAre(step, ['vf0', 'vf1'], 'absent');
  }
  nodesAre(downstream, ['sw', 'nic', 'uplink'], 'run');
  nodesAre(root, ['sw', 'nic', 'uplink'], 'reset');
  assert.equal(during('hot', 'downstream').nodes.nic, 'run'); // Re-selecting restores the narrow scope.
});

test('PF and VF FLR isolate sibling functions and leave the shared link running throughout', () => {
  for (const step of getScenario('vf').steps) nodesAre(step, ['pf0', 'pf1', 'vf1', 'link', 'dll', 'nic'], 'run');
  nodesAre(during('vf'), ['vf0'], 'reset');
  for (const step of getScenario('pf').steps) nodesAre(step, ['pf1', 'link', 'dll', 'nic'], 'run');
  nodesAre(during('pf'), ['pf0'], 'reset');
  nodesAre(during('pf'), ['vf0', 'vf1'], 'absent');
});

test('Only cold reset removes GPU main power; PERST# is asserted in the two fundamental reset examples', () => {
  assert.equal(getScenario('cold').steps[1].signals.power, 'OFF');
  for (const id of ['cold', 'warm']) assert.ok(getScenario(id).steps.some((step) => step.signals.perst === '0'), id);
  for (const id of order.filter((id) => id !== 'cold')) {
    for (const step of getScenario(id).steps) assert.equal(step.signals.power, 'ON', id);
  }
  for (const id of order.filter((id) => !['cold', 'warm'].includes(id))) {
    for (const step of getScenario(id).steps) assert.equal(step.signals.perst, '1', id);
  }
});

test('Link disable reaches DL_Down; successful retraining preserves the DLL and all functions', () => {
  nodesAre(during('disable'), ['dll', 'pf0', 'pf1'], 'reset');
  nodesAre(during('disable'), ['vf0', 'vf1'], 'absent');
  nodesAre(during('retrain'), ['link'], 'train');
  for (const step of getScenario('retrain').steps) nodesAre(step, ['dll', ...functions], 'run');
});

test('The modeled D3hot to D0 PM reset targets PF1 and preserves the remaining functions', () => {
  nodesAre(during('pm'), ['pf1'], 'reset');
  for (const step of getScenario('pm').steps) nodesAre(step, ['link', 'dll', 'pf0', 'vf0', 'vf1'], 'run');
});

test('The lesson loads its local scenario data before its viewer and both scripts compile', () => {
  const html = read('index.html');
  const sources = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi)].map((match) => match[1].replace(/^\.\//, ''));
  assert.ok(sources.indexOf('reset-scenarios.js') >= 0);
  assert.ok(sources.indexOf('reset-ui.js') > sources.indexOf('reset-scenarios.js'));
  new vm.Script(read('reset-ui.js'), { filename: 'reset-ui.js' });
});
