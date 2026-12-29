import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAgentSessionClient } from '../web/src/agent-client.ts';

function createFakeEventSourceFactory() {
  const streams = new Map();
  const openStream = (url) => {
    const handlers = new Map();
    const stream = {
      url,
      closed: false,
      addEventListener: (type, cb) => {
        if (!handlers.has(type)) handlers.set(type, []);
        handlers.get(type).push(cb);
      },
      emit: (type, data) => {
        const list = handlers.get(type) ?? [];
        const raw = typeof data === 'string' ? data : JSON.stringify(data);
        for (const cb of list) cb({ data: raw });
      },
      close: () => {
        stream.closed = true;
      },
    };
    streams.set(url, stream);
    return stream;
  };
  return { streams, openStream };
}

function createFakeTransport() {
  const calls = [];
  let inputGate = null;
  const transport = {
    fetchSessions: async () => {
      calls.push({ op: 'fetchSessions' });
      return [];
    },
    startSession: async (taskId, options) => {
      calls.push({ op: 'startSession', taskId, options });
      return {
        taskId: String(taskId),
        stage: options?.stage ?? 'implementation',
        state: 'running',
        active: true,
      };
    },
    stopSession: async (taskId) => {
      calls.push({ op: 'stopSession', taskId });
      return { taskId: String(taskId), state: 'stopped', active: false };
    },
    sendInput: async (taskId, data) => {
      calls.push({ op: 'sendInput', taskId, data });
      if (inputGate) await inputGate;
    },
    resizeSession: async (taskId, cols, rows) => {
      calls.push({ op: 'resizeSession', taskId, cols, rows });
    },
  };
  return {
    transport,
    calls,
    setInputGate: (promise) => {
      inputGate = promise;
    },
  };
}

describe('Agent Session Client', () => {
  it('syncs board SSE events (init, session_updated, session_removed) into one sessionsByTaskId map', () => {
    const fakeStream = createFakeEventSourceFactory();
    const fakeTransport = createFakeTransport();
    const client = createAgentSessionClient({
      transport: fakeTransport.transport,
      openStream: fakeStream.openStream,
    });

    const stop = client.start();
    const board = fakeStream.streams.get('/api/agent/events');
    assert.ok(board);

    board.emit('init', {
      sessions: [{ taskId: '1', state: 'running', active: true }],
    });
    assert.equal(client.getSnapshot().sessionsByTaskId['1'].state, 'running');

    board.emit('session_updated', {
      session: { taskId: '1', state: 'needs_input', active: true },
    });
    assert.equal(client.getSnapshot().sessionsByTaskId['1'].state, 'needs_input');

    board.emit('session_removed', { taskId: '1' });
    assert.equal(client.getSnapshot().sessionsByTaskId['1'], undefined);

    stop();
    assert.equal(board.closed, true);
  });

  it('batches and drains FIFO terminal input chunks in strict order', async () => {
    const fakeStream = createFakeEventSourceFactory();
    const fakeTransport = createFakeTransport();
    const client = createAgentSessionClient({
      transport: fakeTransport.transport,
      openStream: fakeStream.openStream,
    });

    let releaseFirst;
    fakeTransport.setInputGate(new Promise((resolve) => (releaseFirst = resolve)));

    client.enqueueInput('42', 'a');
    client.enqueueInput('42', 'b');
    client.enqueueInput('42', 'c');

    // First send fired immediately with 'a'; 'b' and 'c' batched while in-flight
    const inputCalls = () => fakeTransport.calls.filter((c) => c.op === 'sendInput');
    assert.equal(inputCalls().length, 1);
    assert.equal(inputCalls()[0].data, 'a');

    fakeTransport.setInputGate(null);
    releaseFirst();
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(inputCalls().length, 2);
    assert.equal(inputCalls()[1].data, 'bc');
  });

  it('keeps task stream alive across terminal re-attachments (tab switches) and replays buffer', () => {
    const fakeStream = createFakeEventSourceFactory();
    const fakeTransport = createFakeTransport();
    const client = createAgentSessionClient({
      transport: fakeTransport.transport,
      openStream: fakeStream.openStream,
    });

    // Modal opens -> retains stream for task 7
    const release = client.retainTaskStream('7', 'todo');
    const stream = fakeStream.streams.get('/api/agent/sessions/7/stream');
    assert.ok(stream);

    const seen1 = [];
    const detach1 = client.attachTerminal('7', {
      onSnapshot: (s) => seen1.push({ kind: 'snap', buffer: s.buffer }),
      onOutput: (d) => seen1.push({ kind: 'out', data: d }),
    });

    stream.emit('snapshot', { session: null, buffer: 'hello ' });
    stream.emit('output', { data: 'world' });
    assert.deepEqual(seen1, [
      { kind: 'snap', buffer: 'hello ' },
      { kind: 'out', data: 'world' },
    ]);

    // User switches to Ticket Details tab -> detaches xterm only, stream stays open!
    detach1();
    assert.equal(stream.closed, false);

    // Background output arrives while on Details tab
    stream.emit('output', { data: '!' });

    // User switches back to Terminal tab -> replays full buffered output without reconnecting
    const seen2 = [];
    const detach2 = client.attachTerminal('7', {
      onSnapshot: (s) => seen2.push({ kind: 'snap', buffer: s.buffer }),
      onOutput: (d) => seen2.push({ kind: 'out', data: d }),
    });
    assert.deepEqual(seen2, [{ kind: 'snap', buffer: 'hello world!' }]);
    assert.equal(stream.closed, false);

    // Closing modal finally closes stream
    detach2();
    release();
    assert.equal(stream.closed, true);
  });

  it('auto-starts once on empty snapshot when task is in an agent stage', async () => {
    const fakeStream = createFakeEventSourceFactory();
    const fakeTransport = createFakeTransport();
    const client = createAgentSessionClient({
      transport: fakeTransport.transport,
      openStream: fakeStream.openStream,
    });

    const release = client.retainTaskStream('9', 'in_planning');
    const stream = fakeStream.streams.get('/api/agent/sessions/9/stream');
    stream.emit('snapshot', { session: null, buffer: '' });
    stream.emit('snapshot', { session: null, buffer: '' });

    await new Promise((resolve) => setTimeout(resolve, 10));
    const starts = fakeTransport.calls.filter((c) => c.op === 'startSession');
    assert.equal(starts.length, 1);
    assert.equal(starts[0].options.stage, 'in_planning');

    release();
  });
});
