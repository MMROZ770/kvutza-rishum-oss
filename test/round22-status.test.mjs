// Round 22, the tablet test of APK 1.6.0: the live channel (public/live.mjs) never stays "connecting" and never stays dead.
// A server that does not answer while the Wi-Fi is up became "offline" only if the browser closed the channel; a channel the browser
// closed (an error answer while the server restarted) or left hanging was never opened again. Runs in Node with a fake EventSource
// and mocked timers; the page side is in round22-status.e2e.test.mjs.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

class FakeEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static all = [];
  constructor(url) { this.url = url; this.readyState = FakeEventSource.CONNECTING; this.listeners = {}; this.closed = false; FakeEventSource.all.push(this); }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  emit(type, data = '{}') { this.readyState = FakeEventSource.OPEN; for (const fn of this.listeners[type] ?? []) fn({ data }); }
  close() { this.readyState = FakeEventSource.CLOSED; this.closed = true; }
}
const latest = () => FakeEventSource.all.at(-1);

const pageListeners = {};
globalThis.EventSource = FakeEventSource;
globalThis.BroadcastChannel = undefined;                       // one tab: no sharing between tabs
globalThis.addEventListener = (type, fn) => { (pageListeners[type] ??= []).push(fn); };
const fakeNavigator = { onLine: true };                       // no Web Locks: the tab takes the channel at once
Object.defineProperty(globalThis, 'navigator', { value: fakeNavigator, configurable: true, writable: true });
const fire = type => { for (const fn of pageListeners[type] ?? []) fn(new Event(type)); };

test('live channel: offline after 8 seconds without a first beat, opened again until the server answers, no flash after the network returns', async () => {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 });
  try {
    const live = await import('../public/live.mjs');
    const seen = [];
    live.onLiveState(s => seen.push(s));

    // 1. a server that never answers (the request just hangs): "connecting", then "offline" (before: "connecting" for ever)
    live.setWanted(true);
    assert.equal(live.liveState(), 'connecting');
    assert.equal(FakeEventSource.all.length, 1);
    mock.timers.tick(7000);
    assert.equal(live.liveState(), 'connecting');
    mock.timers.tick(2000);
    assert.equal(live.liveState(), 'offline');
    // ...and a new connection is tried (the old one closed), every few seconds while the server is silent
    assert.equal(FakeEventSource.all.length, 2);
    assert.ok(FakeEventSource.all[0].closed);
    mock.timers.tick(5000);
    assert.equal(FakeEventSource.all.length, 3);
    latest().emit('hello');
    assert.equal(live.liveState(), 'online');
    const opened = FakeEventSource.all.length;
    for (let i = 0; i < 3; i++) { latest().emit('beat'); mock.timers.tick(3000); }   // beats keep it online, no new connection
    assert.equal(live.liveState(), 'online');
    assert.equal(FakeEventSource.all.length, opened);

    // 2. the beats stop (the server stopped answering): "connecting" after 5 seconds, "offline" after 8, and a new connection
    mock.timers.tick(3000);
    assert.equal(live.liveState(), 'connecting');
    mock.timers.tick(3000);
    assert.equal(live.liveState(), 'offline');
    assert.equal(FakeEventSource.all.length, opened + 1);
    latest().emit('beat');
    assert.equal(live.liveState(), 'online');

    // 3. the browser gave up on the channel (an error answer while the server restarted): opened again, not left dead
    const dead = latest();
    dead.readyState = FakeEventSource.CLOSED;
    mock.timers.tick(5000);
    assert.notEqual(latest(), dead);
    latest().emit('hello');
    assert.equal(live.liveState(), 'online');

    // 4. the network drops and returns: "offline", then "connecting" with a fresh wait (before: back to "offline" within a second,
    //    since the last beat was long ago), on a new connection, and "online" with the first beat
    fakeNavigator.onLine = false;
    fire('offline');
    assert.equal(live.liveState(), 'offline');
    const before = FakeEventSource.all.length;
    mock.timers.tick(20_000);
    assert.equal(live.liveState(), 'offline');
    assert.equal(FakeEventSource.all.length, before, 'no new connections while the device itself says offline');
    fakeNavigator.onLine = true;
    seen.length = 0;
    fire('online');
    assert.equal(live.liveState(), 'connecting');
    assert.equal(FakeEventSource.all.length, before + 1);
    mock.timers.tick(7000);
    assert.equal(live.liveState(), 'connecting');
    latest().emit('hello');
    assert.deepEqual(seen, ['connecting', 'online']);

    live.setWanted(false);
    assert.equal(live.liveState(), 'unknown');
  } finally {
    mock.timers.reset();
  }
});
