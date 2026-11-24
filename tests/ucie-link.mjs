// Exercise the same offline models and timing windows that the browser renders.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../site/ucie/link/index.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/<script id="([^"]+)">([\s\S]*?)<\/script>/g)];
const context = vm.createContext({});
for (const [, id, source] of scripts) {
  const compiled = new vm.Script(source, { filename: id });
  if (id !== 'viewer') compiled.runInContext(context, { timeout: 2000 });
}
const m = vm.runInContext('Ucie', context);
const dies = [0, 1];
const ifaces = ['rdi', 'fdi'];
let checks = 0;
function check(name, fn) {
  fn();
  console.log('PASS', name);
  checks++;
}
const at = (id, tag, offset = 0) => {
  const step = m.scenarios[id].steps.find((s) => s.tag === tag);
  assert.ok(step, id + '/' + tag);
  return m.sample(id, step.start + offset);
};
const sig = (id, tag, die, iface = 'rdi') => m.signals(at(id, tag).step, die, iface);
const snap = (id, tag) => at(id, tag).step.snap;
// Consecutive duplicates removed: the states a die actually moved through.
const path = (id, pick) =>
  m.scenarios[id]
    .steps.map(pick)
    .filter((v, i, all) => v !== all[i - 1])
    .join(' ');
const phy = (id, die) => path(id, (s) => m.stateOf(s, die, 'phy'));
const adapter = (id, die) => path(id, (s) => m.stateOf(s, die, 'adapter'));
const linkInit = (id, die) =>
  m.scenarios[id].steps
    .map((s) => (s.gap ? null : s.snap[die].adapter === 'reset' ? s.snap[die].li : s.snap[die].adapter === 'active' ? 'done' : null))
    .filter((v, i, all) => v !== null && v !== all[i - 1])
    .join(' ');
// Signal paths skip the unobserved gaps.
const values = (id, die, iface, key) =>
  m.scenarios[id].steps
    .filter((s) => !s.gap)
    .map((s) => m.signals(s, die, iface)[key])
    .filter((v, i, all) => v !== all[i - 1])
    .join(' ');
// Model values live in the page realm, so arrays and objects are compared by value.
const same = (actual, expected, note) => assert.equal(JSON.stringify(actual), JSON.stringify(expected), note);

check('Standalone entry compiles; it uses no runtime CDN, module or stylesheet fetch', () => {
  same(
    scripts.map((s) => s[1]),
    ['ucie-model', 'viewer']
  );
  assert.doesNotMatch(
    html,
    /<script[^>]+\bsrc=|<link[^>]+rel="stylesheet"|<img[^>]+src="https?:|\bfetch\(|\bimport\s*\(/i
  );
});
check('Every scene resolves all states, messages and tokens once on a contiguous timeline', () => {
  assert.equal(Object.keys(m.scenarios).length, 5);
  for (const [id, scene] of Object.entries(m.scenarios)) {
    let next = 0;
    const seen = new Set();
    for (const [i, step] of scene.steps.entries()) {
      assert.ok(!seen.has(step.tag));
      seen.add(step.tag);
      assert.equal(step.start, next);
      assert.ok(step.ticks > 0);
      next += step.ticks;
      for (const die of dies) {
        const q = step.snap[die];
        assert.ok(m.ltsm[q.ltsm]);
        assert.equal(q.ltsm === 'gap', Boolean(step.gap));
        assert.ok(m.adapter[q.adapter]);
        assert.ok(m.linkInit[q.li]);
        assert.ok(m.mb[q.mb]);
        if (q.sb) assert.ok(m.msg[q.sb], q.sb);
        assert.equal(m.sample(id, step.start).index, i);
        for (const iface of ifaces)
          for (const [key, v] of Object.entries(m.signals(step, die, iface))) {
            const where = id + '/' + step.tag + ' ' + iface + '.' + key;
            // A signal is an integer code, null, or a string payload on the data and cfg buses.
            assert.ok(
              v === null || (typeof v === 'number' && Number.isInteger(v)) || (/(Data|Cfg)$/.test(key) && typeof v === 'string'),
              where + ' = ' + JSON.stringify(v)
            );
            if (v !== null && typeof v === 'number' && /StateReq$/.test(key)) assert.ok(m.reqNames[v], where);
            if (v !== null && typeof v === 'number' && /StateSts$/.test(key)) assert.ok(m.stsNames[v], where);
          }
      }
    }
    assert.equal(next, scene.total);
  }
});
check('Cold boot walks the documented LTSM path on both dies and the LinkInit sub-machine in the adapter', () => {
  const expected =
    'reset sbinit mbinit.param mbinit.cal mbinit.repairclk mbinit.repairval mbinit.reversalmb mbinit.repairmb ' +
    'mbtrain.valvref mbtrain.datavref mbtrain.speedidle mbtrain.txselfcal mbtrain.rxclkcal mbtrain.valtraincenter ' +
    'mbtrain.valtrainvref mbtrain.datatraincenter1 mbtrain.datatrainvref mbtrain.rxdeskew mbtrain.datatraincenter2 ' +
    'mbtrain.linkspeed mbtrain.repair linkinit active';
  for (const die of dies) {
    assert.equal(phy('cold', die), expected);
    assert.equal(adapter('cold', die), 'reset active');
    assert.equal(linkInit('cold', die), 'start rdi param fdi done');
  }
  same([...new Set(m.scenarios.cold.steps.map((s) => s.snap[0].speed))], [4, 16]);
  assert.equal(m.scenarios.cold.steps.filter((s) => s.gap).length, 0);
});
check('Every training request is answered by the other die in the very next step', () => {
  let exchanges = 0;
  for (const [id, scene] of Object.entries(m.scenarios))
    scene.steps.forEach((s, i) => {
      for (const die of dies) {
        const key = s.snap[die].sb;
        // The SBINIT clock pattern and Out of Reset are streams, not request / response pairs.
        if (!key || !/\.(req|resp)$/.test(key) || !['sbinit', 'mbinit', 'mbtrain'].includes(m.msg[key][2])) continue;
        if (!key.endsWith('.req')) continue;
        exchanges++;
        const next = scene.steps[i + 1];
        assert.ok(next, id + '/' + s.tag);
        assert.equal(next.snap[1 - die].sb, key.replace(/\.req$/, '.resp'));
        assert.equal(next.snap[die].sb, null);
      }
    });
  assert.equal(exchanges, 61);
});
check('Link management requests are answered by the peer within three steps', () => {
  let requests = 0;
  for (const [id, scene] of Object.entries(m.scenarios))
    scene.steps.forEach((s, i) => {
      for (const die of dies) {
        const key = s.snap[die].sb;
        if (!key || !key.endsWith('.req') || !['mgmt', 'retrain', 'error'].includes(m.msg[key][2])) continue;
        requests++;
        // The PHY answers an L1 request it cannot serve with PMNAK.
        const answer = key === 'rdi.l1.req' ? 'rdi.pm' : key.replace(/\.req$/, '.resp');
        const replies = scene.steps.slice(i + 1, i + 4).map((t) => t.snap[1 - die].sb);
        assert.ok(replies.includes(answer), id + '/' + s.tag + ' ' + key);
      }
    });
  assert.equal(requests, 29);
});
check('Die 1 wakes on the sideband clock pattern of Die 0 before both report Out of Reset', () => {
  const trigger = snap('cold', 'sw-trigger');
  same(
    trigger.map((q) => q.ltsm),
    ['sbinit', 'reset']
  );
  same(
    trigger.map((q) => q.sb),
    ['sb.pattern', null]
  );
  for (const tag of ['sw-trigger', 'd1-wake'])
    for (const die of dies) assert.equal(JSON.stringify(m.lanes[snap('cold', tag)[die].mb]), JSON.stringify(m.lanes.off), tag);
  same(
    snap('cold', 'oor-d0').map((q) => q.sb),
    ['sb.oor', 'sb.pattern']
  );
  same(
    snap('cold', 'oor-both').map((q) => q.sb),
    ['sb.oor', 'sb.oor']
  );
  same(
    snap('cold', 'sb-done-req').map((q) => q.sb),
    ['sb.done.req', null]
  );
  assert.equal(at('cold', 'sb-done-req').step.ticks, 4);
  assert.equal(at('cold', 'mbinit-enter').step.snap[1].sb, 'sb.done.resp');
  assert.equal(at('cold', 'mbinit-enter').step.snap[0].ltsm, 'mbinit.param');
});
check('Main band lanes follow the token of each training step', () => {
  // Lane maps are objects from the page realm, so compare them by value.
  const same = (a, b, tag) => assert.equal(JSON.stringify(a), JSON.stringify(b), tag);
  const lanesOf = (tag, die = 0) => m.lanes[snap('cold', tag)[die].mb];
  for (const tag of ['param-req', 'param-resp', 'cal-local', 'cal-req', 'cal-resp', 'tsc-local', 'tsc.done-req', 'tsc.done-resp'])
    same(lanesOf(tag), m.lanes.off, tag);
  assert.equal(lanesOf('rclk-pattern').clk, 'repair');
  assert.equal(lanesOf('rclk-pattern').data, null);
  assert.equal(lanesOf('rclk-pattern').track, 'repair');
  same(
    [lanesOf('rval-pattern').data, lanesOf('rval-pattern').valid, lanesOf('rval-pattern').track],
    ['low', 'valtrain', null]
  );
  for (const tag of ['rev-pattern', 'rmb-test']) assert.equal(lanesOf(tag).data, 'laneid', tag);
  for (const tag of ['vv-test', 'vtc-test', 'vtv-test']) assert.equal(lanesOf(tag).valid, 'valtrain', tag);
  for (const tag of ['dv-test', 'dtc1-test', 'dtv-test', 'rd-test', 'dtc2-test', 'ls-test']) assert.equal(lanesOf(tag).data, 'lfsr', tag);
  assert.equal(lanesOf('rcc-cal').track, 'trk');
  assert.equal(lanesOf('rcc-cal').data, null);
  for (const scene of Object.values(m.scenarios))
    for (const s of scene.steps)
      for (const die of dies) {
        const l = m.lanes[s.snap[die].mb];
        if (l.clk === null) same(l, m.lanes.off);
        if (s.snap[die].ltsm === 'linkinit' || s.snap[die].ltsm === 'phyretrain' || s.snap[die].ltsm === 'trainerror')
          same(l, m.lanes.off, s.tag);
      }
});
check('The RDI clock and wake handshakes complete before the RDI Active exchange', () => {
  same(
    [sig('cold', 'li-enter', 0).plInbandPres, sig('cold', 'li-enter', 0).plClkReq, at('cold', 'li-enter').step.snap[0].li],
    [1, 0, 'start']
  );
  const req = sig('cold', 'li-rdi', 0);
  same([req.lpStateReq, req.plClkReq, req.lpClkAck, req.lpWakeReq, req.plWakeAck], [1, 1, 0, 0, 0]);
  assert.equal(at('cold', 'li-rdi').step.snap[0].li, 'rdi');
  const ack = sig('cold', 'li-clk', 0);
  same([ack.lpClkAck, ack.lpWakeReq, ack.plWakeAck], [1, 1, 0]);
  assert.equal(sig('cold', 'li-wake', 0).plWakeAck, 1);
  same(
    dies.map((die) => sig('cold', 'li-wake', die).plStateSts),
    [0, 0]
  );
  const answered = at('cold', 'rdi-resp').step.snap;
  same(
    answered.map((q) => [q.ltsm, q.li, q.rdi.plStateSts]),
    [
      ['active', 'param', 1],
      ['linkinit', 'rdi', 0]
    ]
  );
  for (const die of dies) assert.equal(sig('cold', 'rdi-resp-d0', die).plStateSts, 1);
  same(
    dies.map((die) => m.signals(at('cold', 'rdi-resp').step, die, 'rdi').plSpeedmode),
    [3, 3]
  );
  same(
    ['plSpeedmode', 'plMaxSpeedmode', 'speed'].map((k) => (k === 'speed' ? at('cold', 'speed-switch').step.snap[0].speed : sig('cold', 'speed-switch', 0, k === 'plMaxSpeedmode' ? 'fdi' : 'rdi')[k])),
    [3, 1, 16]
  );
  assert.equal(at('cold', 'dv.end-resp').step.snap[0].speed, 4);
});
check('Request and acknowledge handshakes keep their four-phase order on both interfaces', () => {
  const pairs = [
    ['plClkReq', 'lpClkAck'],
    ['lpWakeReq', 'plWakeAck'],
    ['plStallReq', 'lpStallAck'],
    ['plRxActiveReq', 'lpRxActiveSts']
  ];
  for (const [id, scene] of Object.entries(m.scenarios))
    scene.steps.forEach((s, i) => {
      if (s.gap) return;
      const prev = scene.steps[i - 1],
        before = prev && !prev.gap;
      for (const die of dies)
        for (const iface of ifaces) {
          const v = m.signals(s, die, iface),
            p = before ? m.signals(prev, die, iface) : null;
          for (const [request, ack] of pairs) {
            const where = id + '/' + s.tag + ' ' + iface + '.' + ack;
            // The acknowledge rises no earlier than the step after its request,
            // and stays high for at most one step after the request drops.
            if (before && v[request] && !p[request]) assert.equal(v[ack], 0, where + ' rose with its request');
            if (v[ack]) assert.ok(!before || p[request] === 1, where + ' without a request');
            if (before && p[ack] && !v[ack]) assert.equal(p[request], 0, where + ' dropped before its request');
          }
          // Nothing is sent until the stall handshake on that interface has fully cleared.
          if (v.lpValid) assert.ok(v.plStallReq === 0 && v.lpStallAck === 0, id + '/' + s.tag + ' sent under stall');
        }
    });
  same(
    ['plRxActiveReq', 'lpRxActiveSts', 'plRxActiveReq', 'lpRxActiveSts'].map((k, i) => sig('cold', ['proto-active-d1', 'proto-active-d1', 'rx-active-d1', 'rx-active-d1'][i], 1, 'fdi')[k]),
    [1, 0, 1, 1]
  );
  assert.equal(sig('cold', 'rx-req-d0', 0, 'fdi').lpRxActiveSts, 0);
  assert.equal(sig('cold', 'rx-active-d0', 0, 'fdi').lpRxActiveSts, 1);
  assert.equal(sig('retrain', 'stall-release', 0, 'fdi').lpStallAck, 0);
  assert.equal(sig('retrain', 'stall-release', 0, 'fdi').lpValid, 0);
  for (const iface of ifaces) assert.equal(sig('pm', 'pm-release', 1, iface).lpStallAck, 0);
  same(
    ['linkreset-rdi-resp-d1', 'linkreset-settle', 'ds-settle'].map((tag) => [sig('reset', tag, 0).plClkReq, sig('reset', tag, 0).lpClkAck, sig('reset', tag, 1).plWakeAck]),
    [
      [0, 1, 1],
      [0, 0, 0],
      [0, 0, 0]
    ]
  );
  assert.equal(sig('reset', 'ds-settle', 1, 'fdi').lpStallAck, 0);
});
check('Flits cross FDI and RDI only while both sides of each handshake are ready', () => {
  for (const [id, scene] of Object.entries(m.scenarios))
    scene.steps.forEach((s) => {
      for (const die of dies) {
        if (s.gap) continue;
        const r = m.signals(s, die, 'rdi'),
          f = m.signals(s, die, 'fdi');
        for (const v of [r, f]) {
          assert.equal(v.lpValid, v.lpIrdy, id + '/' + s.tag);
          if (v.lpValid) assert.equal(v.lpData, 'flit');
          if (v.plValid) assert.equal(v.plData, 'flit');
          if (v.lpValid || v.plValid) assert.equal(v.plStateSts, m.STS.active, id + '/' + s.tag);
          if (v.lpValid) assert.equal(v.plTrdy, 1);
        }
        assert.equal(r.lpValid, s.snap[die].mb === 'flit' ? 1 : 0, id + '/' + s.tag);
        assert.equal(r.plValid, s.snap[1 - die].mb === 'flit' ? 1 : 0, id + '/' + s.tag);
        same([f.lpValid, f.plValid, f.lpData, f.plData], [r.lpValid, r.plValid, r.lpData, r.plData]);
      }
    });
  const send = snap('cold', 'flit-d0');
  same(
    [send[0].rdi.lpIrdy, send[0].rdi.lpValid, send[0].rdi.plValid, send[1].rdi.plValid, send[1].rdi.lpValid],
    [1, 1, 0, 1, 0]
  );
  const idle = snap('cold', 'active-idle');
  for (const die of dies)
    same(
      [idle[die].rdi.lpValid, idle[die].rdi.plValid, idle[die].fdi.lpValid, idle[die].fdi.plValid, idle[die].mb],
      [0, 0, 0, 0, 'hold']
    );
  assert.equal(m.lanes.hold.clk, 'gated');
});
check('Adapter LinkInit reports the negotiated protocol before the protocol layer asks for Active', () => {
  const offer = sig('cold', 'fdi-bringup', 1, 'fdi');
  same([offer.plInbandPres, offer.plProtocolVld, offer.plProtocol, offer.plProtocolFlitFmt], [1, 1, 7, 1]);
  assert.equal(m.formats[offer.plProtocolFlitFmt], 'RAW');
  assert.equal(m.protocols[offer.plProtocol], 'Streaming');
  assert.equal(at('cold', 'fdi-bringup').step.snap[0].li, 'fdi');
  same(
    snap('cold', 'proto-active-d0').map((q) => q.fdi.lpStateReq),
    [1, 0]
  );
  assert.equal(at('cold', 'proto-active-d0').step.snap[0].sb, 'ad.active.req');
  assert.equal(at('cold', 'fincap-d0').step.snap[0].li, 'param');
  same(
    ['advcap-d0', 'advcap-d1', 'fincap-d0'].map((tag) => at('cold', tag).step.snap.map((q) => q.sb)),
    [
      ['advcap', null],
      [null, 'advcap'],
      ['fincap', null]
    ]
  );
  const done = at('cold', 'adapter-active').step.snap;
  for (const die of dies) same([done[die].adapter, done[die].li, done[die].fdi.plStateSts, done[die].rdi.plTrdy], ['active', 'done', 1, 1]);
  // In steady Active the protocol layer withdraws its request; the adapter keeps Active on the RDI.
  same(
    dies.map((die) => sig('cold', 'active-idle', die, 'fdi').lpStateReq),
    [0, 0]
  );
  same(
    dies.map((die) => sig('cold', 'active-idle', die).lpStateReq),
    [1, 1]
  );
});
check('Retrain, LinkReset / Disabled, a refused L1 request and a training failure each take their own path', () => {
  const again = 'mbtrain.txselfcal mbtrain.rxclkcal mbtrain.valtraincenter mbtrain.valtrainvref mbtrain.datatraincenter1 mbtrain.datatrainvref mbtrain.rxdeskew mbtrain.datatraincenter2 mbtrain.linkspeed mbtrain.repair';
  for (const die of dies) {
    assert.equal(phy('retrain', die), 'active phyretrain ' + again + ' linkinit active');
    assert.equal(adapter('retrain', die), 'active retrain active');
    assert.equal(phy('reset', die), 'active reset gap linkinit active');
    assert.equal(adapter('reset', die), 'active linkreset disabled reset active');
    assert.equal(adapter('pm', die), 'active pmnak active');
    assert.equal(phy('pm', die), 'active');
    assert.equal(phy('error', die), 'mbtrain.linkspeed trainerror reset gap linkinit active');
    assert.equal(adapter('error', die), 'reset linkerror reset active');
  }
  assert.equal(values('retrain', 0, 'fdi', 'plStateSts'), '1 11 1');
  assert.equal(values('reset', 1, 'rdi', 'plStateSts'), '1 9 12 1');
  assert.equal(values('pm', 1, 'rdi', 'plStateSts'), '1 3 1');
  assert.equal(values('pm', 0, 'fdi', 'plStateSts'), '1 3 1');
  assert.equal(values('error', 0, 'rdi', 'plStateSts'), '0 10 1');
  same(
    ['retrain-resp', 'phy-retrain', 'pr-resp-d1'].map((tag) => at('retrain', tag).step.snap.map((q) => q.sb)),
    [
      [null, 'rdi.retrain.resp'],
      [null, null],
      [null, 'pr.start.resp']
    ]
  );
  assert.equal(at('retrain', 'pr-resp-d1').step.snap[0].ltsm, 'mbtrain.txselfcal');
  assert.equal(at('retrain', 'pr-resp-d1').step.ticks, 5);
  for (const die of dies) {
    assert.equal(sig('error', 'adapter-error', die, 'fdi').plError, 1);
    assert.equal(sig('error', 'adapter-error', die, 'fdi').plStateSts, m.STS.linkerror);
    assert.equal(sig('error', 'error-clear', die, 'fdi').plError, 0);
  }
  for (const id of ['reset', 'error']) assert.equal(m.scenarios[id].steps.filter((s) => s.gap).length, 1);
});
check('Leaving Active always stalls the protocol layer first, and Flits stop before the main band closes', () => {
  let exits = 0;
  for (const [id, scene] of Object.entries(m.scenarios))
    scene.steps.forEach((s, i) => {
      if (!i || s.gap) return;
      const prev = scene.steps[i - 1];
      for (const die of dies) {
        if (prev.gap || prev.snap[die].adapter !== 'active' || s.snap[die].adapter === 'active') return;
        exits++;
        const f = m.signals(s, die, 'fdi');
        assert.equal(f.lpStallAck, 1, id + '/' + s.tag);
        // A power-state request leaves the receiver armed; a retrain or a reset does not.
        if (s.snap[die].adapter !== 'pmnak') assert.equal(f.plRxActiveReq, 0, id + '/' + s.tag);
        assert.notEqual(s.snap[die].mb, 'flit', id + '/' + s.tag);
        assert.equal(f.lpValid, 0);
      }
    });
  // Retrain and the refused L1 request on both dies, plus LinkReset on both dies.
  assert.equal(exits, 6);
  // Die 0 stops as soon as it asks; Die 1 carries on until the request arrives.
  same(
    at('reset', 'linkreset-request').step.snap.map((q) => q.mb),
    ['hold', 'flit']
  );
  same(
    at('reset', 'linkreset-remote').step.snap.map((q) => q.mb),
    ['hold', 'hold']
  );
  same(
    at('pm', 'l1-request').step.snap.map((q) => [q.mb, q.fdi.lpStateReq]),
    [
      ['hold', 4],
      ['flit', 0]
    ]
  );
  assert.equal(at('retrain', 'retrain-req').step.snap[0].rdi.lpStateReq, m.REQ.retrain);
  assert.equal(at('retrain', 'retrain-req').step.snap[0].rdi.plStallReq, 1);
  assert.equal(at('retrain', 'stall-ack').step.snap[0].rdi.lpStallAck, 1);
});
check('Interface signals are unobserved across an observation gap', () => {
  for (const id of ['reset', 'error']) {
    const gap = m.scenarios[id].steps.find((s) => s.gap);
    assert.equal(m.stateOf(gap, 0, 'phy'), 'gap');
    for (const die of dies)
      for (const iface of ifaces) assert.ok(Object.values(m.signals(gap, die, iface)).every((v) => v === null));
  }
  assert.equal(at('reset', 'ds-return').step.snap[0].ltsm, 'linkinit');
  assert.equal(sig('reset', 'ds-return', 0).plInbandPres, 1);
});
check('Tracker covers every sideband message and main band transmission with the state of both dies', () => {
  let total = 0;
  for (const [id, scene] of Object.entries(m.scenarios)) {
    const rows = m.logRows(id);
    total += rows.length;
    const expected = [];
    scene.steps.forEach((s, index) => {
      if (s.gap) return;
      for (const die of dies) {
        if (s.snap[die].sb) expected.push([index, die, 'sb', s.snap[die].sb]);
        if (!['off', 'idle', 'hold'].includes(s.snap[die].mb)) expected.push([index, die, 'mb', s.snap[die].mb]);
      }
    });
    same(
      rows.map((r) => [r.index, r.dir, r.channel, r.token]),
      expected
    );
    for (const r of rows) {
      const s = scene.steps[r.index];
      assert.equal(r.tick, s.start);
      if (r.channel === 'sb') assert.equal(r.name, m.msg[r.token][0]);
      else assert.equal(r.name, m.mb[r.token][0]);
    }
  }
  assert.equal(total, 264);
});
check('Cursor boundaries, replay endpoint and previous/next navigation are stable', () => {
  for (const [id, sc] of Object.entries(m.scenarios)) {
    for (const invalid of [-1, Infinity, NaN]) assert.equal(m.sample(id, invalid).index, 0);
    for (const [i, s] of sc.steps.entries()) {
      assert.equal(m.move(id, s.start, 1), m.boundary(id, i + 1));
      assert.equal(m.move(id, s.start, -1), m.boundary(id, i - 1));
      assert.equal(m.move(id, s.start + 0.25, -1), s.start);
    }
    assert.equal(m.sample(id, sc.total + 10).index, sc.steps.length - 1);
    assert.equal(m.move(id, sc.total, 1), sc.total);
  }
});
console.log(checks + '/' + checks + ' teaching-model checks passed.');
