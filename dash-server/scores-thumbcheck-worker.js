"use strict";
// The picture half of scores-thumbcheck.js, in its own process: nsfwjs's small model
// (MobileNetV2, MIT) on plain TensorFlow.js. Gets { id, w, h, rgb (base64) }, answers
// { id, p: { Porn, Hentai, Sexy, Drawing, Neutral } }.
const path = require("path");
const { createRequire } = require("module");
const need = createRequire(path.join(process.env.THUMBCHECK_DIR || path.join(__dirname, "thumbcheck"), "package.json"));
console.log = console.warn = console.info = () => {}; // (the libraries' chatter stays out of the server's log)

let model = null, tf = null;
async function load() {
  tf = need("@tensorflow/tfjs");
  tf.enableProdMode();
  const { MobileNetV2Model } = need("nsfwjs/models/mobilenet_v2");
  await tf.setBackend("cpu");
  model = await need("nsfwjs/core").load("MobileNetV2", { modelDefinitions: [MobileNetV2Model] });
}
const ready = load();
ready.then(() => process.send({ ready: true }), (e) => { process.send({ broken: String(e && e.message) }, () => process.exit(1)); });
process.on("message", async (m) => {
  try {
    await ready;
    const x = tf.tensor3d(new Uint8Array(Buffer.from(m.rgb, "base64")), [m.h, m.w, 3], "int32");
    const r = await model.classify(x);
    x.dispose();
    process.send({ id: m.id, p: Object.fromEntries(r.map((c) => [c.className, c.probability])) });
  } catch (e) { process.send({ id: m.id, error: String(e && e.message) }); }
});
process.on("disconnect", () => process.exit(0));
