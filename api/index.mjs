// Vercel Functions (Web Signature) entry point for this project.
// It adapts the web-standard Request/Response to the Node-style req/res
// used by server.js, then delegates to handleRequest so all existing
// routing (static files + /api/*) keeps working.
import { EventEmitter } from 'node:events';
import server from '../server.js';

const { handleRequest } = server;

function createFakeReq(request) {
  const req = new EventEmitter();
  req.method = request.method || 'GET';
  req.url = request.url || '/';
  req.headers = Object.fromEntries([...request.headers.entries()]);
  req.destroy = () => {};
  return req;
}

function createRecordingRes(onEnd) {
  const state = { status: 200, headers: {}, body: undefined };
  return {
    state,
    writeHead(status, headers) {
      state.status = status;
      if (headers) for (const [k, v] of Object.entries(headers)) state.headers[k] = v;
    },
    setHeader(k, v) { state.headers[k] = v; },
    end(data) {
      if (data !== undefined) state.body = data;
      onEnd();
    },
  };
}

export default {
  async fetch(request) {
    const method = request.method || 'GET';
    const req = createFakeReq(request);
    let respond;
    const responseFinished = new Promise((resolve) => { respond = resolve; });
    const res = createRecordingRes(() => respond());

    const handling = handleRequest(req, res);

    // Queue request bodies (POST/PUT/...) as data/end events, like Node's IncomingMessage.
    if (method !== 'GET' && method !== 'HEAD') {
      const text = await request.text();
      setImmediate(() => {
        req.emit('data', Buffer.from(text));
        req.emit('end');
      });
    }

    try {
      await handling;
    } catch (err) {
      return new Response(
        JSON.stringify({ error: String((err && err.message) || err) }),
        { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
      );
    }
    await responseFinished;

    const state = res.state;
    const body = state.body === undefined ? null : state.body;
    return new Response(body, { status: state.status, headers: state.headers });
  }
};
