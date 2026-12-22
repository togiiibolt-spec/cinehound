/* Firebase Functions entry: serves Cinehound's API through one HTTPS function.
 * Hosting serves ui/ statically and rewrites /api/** here. */
process.env.CINEHOUND_INLINE = "1";

const { onRequest } = require("firebase-functions/v2/https");
const handle = require("./server.js");

exports.api = onRequest(
  {
    region: "us-central1",
    timeoutSeconds: 120,
    memory: "1GiB",
    concurrency: 40,
    invoker: "public",
  },
  (req, res) => handle(req, res)
);
