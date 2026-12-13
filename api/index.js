// Vercel serverless function entry point.
// Delegates every request to the app request handler (server.js).
// Route /api/* paths to this function via the rewrite in vercel.json.
const { handleRequest } = require('../server.js');

module.exports = function (req, res) {
  return handleRequest(req, res);
};
