import server from '../server.js';

export default {
  async fetch(request) {
    return new Response('imported ok: ' + Object.keys(server).join(','));
  }
};
