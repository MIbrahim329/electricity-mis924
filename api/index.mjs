export default {
  async fetch(request) {
    try {
      const server = (await import('../server.js')).default;
      return new Response('imported ok: ' + Object.keys(server).join(','));
    } catch (e) {
      return new Response('IMPORT ERROR: ' + ((e && e.stack) || String(e)), { status: 500 });
    }
  }
};
