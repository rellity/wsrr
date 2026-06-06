// Integration tests: boot the built production server (node server.js) and
// assert real WebSocket behavior over the wire. Run with `npm test`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { WebSocket } from 'ws';
import { wsRRClient } from '@rellity/ws-rr/client';

const PORT = 5189;
const HTTP = `http://127.0.0.1:${PORT}`;
const BASE = `ws://127.0.0.1:${PORT}`;
const dir = dirname(fileURLToPath(import.meta.url));

let server;

before(async () => {
  server = spawn(process.execPath, [join(dir, 'server.js')], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: 'production', PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start in time')), 20000);
    server.stdout.on('data', (chunk) => {
      if (chunk.toString().includes('Listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
    let stderr = '';
    server.stderr.on('data', (c) => (stderr += c.toString()));
    server.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early (code ${code})\n${stderr}`));
    });
  });
});

after(() => server?.kill());

// A socket wrapper that buffers incoming frames from creation (so nothing is
// missed) and times out instead of hanging.
function client(path, options) {
  const ws = new WebSocket(`${BASE}${path}`, options);
  const queue = [];
  const waiters = [];

  ws.on('error', () => {});
  ws.on('message', (data) => {
    const text = data.toString();
    const waiter = waiters.shift();
    if (waiter) waiter.resolve(text);
    else queue.push(text);
  });
  ws.on('close', (code) => {
    while (waiters.length) waiters.shift().reject(new Error(`closed ${code}`));
  });

  ws.next = () =>
    new Promise((resolve, reject) => {
      if (queue.length) return resolve(queue.shift());
      const timer = setTimeout(() => reject(new Error('timeout waiting for message')), 5000);
      waiters.push({
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
    });
  ws.nextJson = async () => JSON.parse(await ws.next());
  ws.opened = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout opening')), 5000);
    ws.once('open', () => (clearTimeout(timer), resolve()));
    ws.once('error', (e) => (clearTimeout(timer), reject(e)));
  });
  return ws;
}

test('echo: connects, greets, echoes', async () => {
  const ws = client('/ws/echo');
  await ws.opened;
  assert.equal((await ws.nextJson()).type, 'welcome');
  ws.send('ping');
  const echo = await ws.nextJson();
  assert.equal(echo.type, 'echo');
  assert.equal(echo.data, 'ping');
  ws.close();
});

test('secure: rejects the handshake without a cookie', async () => {
  const ws = client('/ws/secure');
  await assert.rejects(ws.opened);
  ws.terminate();
});

test('secure: accepts with cookie and carries locals through', async () => {
  const ws = client('/ws/secure', { headers: { Cookie: 'token=secret' } });
  await ws.opened;
  const hello = await ws.nextJson();
  assert.equal(hello.type, 'hello');
  assert.equal(hello.user, 'alice');
  ws.close();
});

test('chat: param routing, roster, join notification, and broadcast', async () => {
  const a = client('/ws/chat/lobby');
  await a.opened;
  const aWelcome = await a.nextJson();
  assert.equal(aWelcome.type, 'welcome');
  const aName = aWelcome.you;

  const b = client('/ws/chat/lobby');
  await b.opened;
  const bWelcome = await b.nextJson();
  assert.equal(bWelcome.type, 'welcome');
  assert.ok(bWelcome.members.includes(aName), 'B should see A already in the room');

  // A is notified that B joined
  const joined = await a.nextJson();
  assert.equal(joined.type, 'joined');
  assert.equal(joined.name, bWelcome.you);

  // A speaks; B receives it (sender is excluded from publish)
  a.send(JSON.stringify({ type: 'say', text: 'hello' }));
  const chat = await b.nextJson();
  assert.equal(chat.type, 'chat');
  assert.equal(chat.from, aName);
  assert.equal(chat.text, 'hello');

  a.close();
  b.close();
});

// The /ws/slow handler is async and attaches its message listener only after an
// await. A frame sent during that window must be queued, not dropped.
test('async handler: a frame sent before the listener attaches is queued, not dropped', async () => {
  const ws = client('/ws/slow');
  await ws.opened;
  ws.send('early'); // sent well within the handler's 50ms await
  const echo = await ws.nextJson();
  assert.equal(echo.type, 'echo');
  assert.equal(echo.data, 'early');
  ws.close();
});

// THE key test: a normal React Router resource-route `action` calls publish(),
// and a live WebSocket client receives it. This proves the ws-rr registry is the
// SAME instance the request handler and the upgrade handler both see.
test('publish from a React Router action reaches a live socket', async () => {
  const ws = client('/ws/chat/lobby');
  await ws.opened;
  assert.equal((await ws.nextJson()).type, 'welcome'); // drain the join handshake

  const res = await fetch(`${HTTP}/announce`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ room: 'lobby', text: 'from the action' }),
  });
  const json = await res.json();
  assert.ok(json.delivered >= 1, 'action should have delivered to at least one client');

  const pushed = await ws.nextJson();
  assert.equal(pushed.type, 'chat');
  assert.equal(pushed.from, 'server');
  assert.equal(pushed.text, 'from the action');
  ws.close();
});

// rejectUnmatched: true (the generated production server) — an upgrade to a path
// with no registered route gets a clean rejection, not a hang.
test('rejectUnmatched: an upgrade to an unknown path is rejected', async () => {
  const ws = client('/ws/definitely-not-a-route');
  await assert.rejects(ws.opened);
  ws.terminate();
});

// A close that arrives while an async handler is still awaiting must still reach a
// close listener the handler attaches AFTER the await (buffered + replayed).
test('async handler: a close during the await still reaches a late-attached close listener', async () => {
  const before = (await (await fetch(`${HTTP}/closed-count`)).json()).count;

  const ws = client('/ws/slow-close');
  await ws.opened;
  ws.close(); // lands well inside the handler's 50ms await window

  // Wait for the handler to settle (await + flush replays the buffered close).
  await new Promise((resolve) => setTimeout(resolve, 250));

  const after = (await (await fetch(`${HTTP}/closed-count`)).json()).count;
  assert.equal(after, before + 1, 'the close listener attached after the await should have run');
});

// Exercise ws-rr/client's own runtime (Node has a global WebSocket): pre-open
// send queue + dispatch-by-`type`.
test('ws-rr/client: queues a pre-open send and dispatches by type', async () => {
  const socket = wsRRClient(`${BASE}/ws/echo`, { reconnect: false });

  const waitFor = (type) =>
    new Promise((resolve) => {
      const off = socket.on(type, (data) => {
        off();
        resolve(data);
      });
    });

  const welcome = waitFor('welcome');
  const echo = waitFor('echo');
  socket.send({ type: 'hi' }); // sent while CONNECTING -> must be queued, then flushed on open

  assert.equal((await welcome).type, 'welcome');
  assert.equal((await echo).data, JSON.stringify({ type: 'hi' }));

  socket.close();
});
