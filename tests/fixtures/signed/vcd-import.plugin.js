// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Alp Gokalp
// @ts-check
// Opens Value Change Dump (.vcd) files from logic analyzers and HDL simulators as time traces.
(() => {
  'use strict';
  const UNITS = { s: 1, ms: 1e-3, us: 1e-6, ns: 1e-9, ps: 1e-12, fs: 1e-15 };
  const MAX_SIGNALS = 64;
  const MAX_POINTS = 1_000_000;

  function parse({ fileName, bytes }, ctx) {
    const words = new TextDecoder().decode(bytes).split(/\s+/).filter(Boolean);
    let at = 0;
    const untilEnd = () => {
      const found = [];
      while (at < words.length && words[at] !== '$end') found.push(words[at++]);
      at += 1;
      return found;
    };

    let scale;
    const scope = [];
    const signals = new Map(); // VCD identifier -> signal
    let skipped = 0;
    while (at < words.length) {
      const word = words[at++];
      if (word === '$enddefinitions') { untilEnd(); break; }
      if (word === '$timescale') {
        const match = /^(1|10|100)(s|ms|us|ns|ps|fs)$/.exec(untilEnd().join(''));
        if (!match) throw new Error('The $timescale is not valid.');
        scale = Number(match[1]) * UNITS[match[2]];
      } else if (word === '$scope') scope.push(untilEnd()[1] ?? '');
      else if (word === '$upscope') { untilEnd(); scope.pop(); }
      else if (word === '$var') {
        const [, , code, ...name] = untilEnd();
        if (!code || !name.length || signals.has(code)) continue;
        if (signals.size === MAX_SIGNALS) { skipped += 1; continue; }
        signals.set(code, { name: [...scope, name.join('')].join('.').slice(0, 120), x: [], y: [], last: undefined });
      } else if (word.startsWith('$')) untilEnd();
    }
    if (scale === undefined) throw new Error('The file has no $timescale.');
    if (!signals.size) throw new Error('The file declares no signals.');

    let time = 0;
    let points = 0;
    let unknown = 0;
    let cut = false;
    const change = (code, value) => {
      const signal = signals.get(code);
      if (!signal || cut) return;
      // Room for the step (two points) and the closing point of every signal.
      if (points + 2 + signals.size > MAX_POINTS) { cut = true; return; }
      const t = time * scale;
      const lastX = signal.x[signal.x.length - 1];
      if (lastX !== undefined && t <= lastX) { signal.y[signal.y.length - 1] = value; signal.last = value; return; }
      // A second point just before the change keeps the edge vertical.
      const before = (time - 0.001) * scale;
      if (signal.last !== undefined && before > lastX && before < t) { signal.x.push(before); signal.y.push(signal.last); points += 1; }
      signal.x.push(t);
      signal.y.push(value);
      signal.last = value;
      points += 1;
    };
    const level = (bits) => {
      if (/^[01]+$/.test(bits)) return parseInt(bits, 2);
      unknown += 1;
      return 0;
    };

    while (at < words.length && !cut) {
      const word = words[at++];
      const first = word[0].toLowerCase();
      if (first === '#') {
        const next = Number(word.slice(1));
        if (!Number.isFinite(next) || next < time) throw new Error(`Time "${word.slice(0, 40)}" is not valid.`);
        time = next;
        if (at % 4096 === 0) ctx.signal.throwIfAborted();
      } else if ('01xz'.includes(first)) change(word.slice(1), level(first));
      else if (first === 'b') change(words[at++], level(word.slice(1)));
      else if (first === 'r') {
        const value = Number(word.slice(1));
        const code = words[at++];
        if (Number.isFinite(value)) change(code, value);
      } else if (first === 's') at += 1; // a text value: skip its identifier too
      else if (word === '$comment') untilEnd();
    }

    const traces = [];
    let index = 0;
    for (const signal of signals.values()) {
      index += 1;
      const end = time * scale;
      // A value holds until the end of the dump.
      if (signal.last !== undefined && end > signal.x[signal.x.length - 1]) { signal.x.push(end); signal.y.push(signal.last); }
      if (signal.x.length >= 2) traces.push({ id: `sig${index}`, name: signal.name, domain: 'time', x: signal.x, y: signal.y, yUnit: 'level' });
    }
    if (!traces.length) throw new Error('No signal has enough changes to draw.');

    const meta = {};
    if (unknown) meta['Unknown (x/z) values'] = `${unknown}, drawn as 0`;
    if (skipped) meta['Signals left out'] = `${skipped} (only the first ${MAX_SIGNALS} are read)`;
    if (cut) meta.Truncated = 'The file is longer than 1,000,000 points; only the start is shown.';
    return { kind: 'traces', name: fileName.slice(0, 120), traces, meta };
  }

  definePlugin({
    id: 'vcd-import', name: 'VCD import', version: '1.0.0', apiVersion: 1, minAppVersion: '0.8.0',
    author: 'Alp Gokalp', description: 'Opens .vcd files from logic analyzers and HDL simulators.',
    contributes: { parsers: [{ id: 'vcd', name: 'Value Change Dump (.vcd)', extensions: ['.vcd'], parse }] },
  });
})();
// mergen-certificate: 1 iiL+QyP6ue/a4YqSjqbCoWF1EwO4oJ66O9O8JNXE0Sw= LXuUIxPZuoa3MgYgRnflv/RP5lDAos9qp3SdYaGEhECFc5ql8A7GV8M6Z5DS11quQo4PN/hza/+BVEeXhKFkDA==
// mergen-signature: PXa1OgdscERW9g8N+5P40vcB7LU/1QZW7QluPUxK1bGHd7XfuWVmKLXwXiT0FG+O8Yw+bQhu7WCZBwBCl6ajDA==
