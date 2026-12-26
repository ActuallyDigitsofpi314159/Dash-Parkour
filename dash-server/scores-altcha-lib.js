// altcha-lib 2.10.0 (MIT, https://github.com/altcha-org/altcha-lib), bundled with esbuild so the Pi needs no npm install.
/*
MIT License

Copyright (c) 2023-2026 Daniel Regeci

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.*/
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// entry.js
var entry_exports = {};
__export(entry_exports, {
  createChallenge: () => createChallenge,
  deriveKey: () => deriveKey,
  randomInt: () => randomInt,
  verifySolution: () => verifySolution
});
module.exports = __toCommonJS(entry_exports);

// node_modules/altcha-lib/dist/esm/v2/helpers.js
function assertAlgorithm(algorithm, allowed) {
  if (!allowed.includes(algorithm)) {
    throw new Error(`Unsupported algorithm: ${String(algorithm)}. Expected one of: ${allowed.join(", ")}.`);
  }
}
function assertPositiveInteger(name, value) {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer. Got: ${String(value)}`);
  }
}
function assertSecret(name, secret) {
  if (typeof secret !== "string" || secret === "") {
    throw new Error(`${name} must be a non-empty string.`);
  }
}
function bufferStartsWith(buffer, prefix) {
  if (prefix.length > buffer.length) {
    return false;
  }
  for (let i = 0; i < prefix.length; i++) {
    if (buffer[i] !== prefix[i]) {
      return false;
    }
  }
  return true;
}
function bufferToHex(buffer) {
  return Array.from(new Uint8Array(buffer)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function canonicalJSON(obj) {
  return JSON.stringify(sortKeys(obj));
}
function concatBuffers(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
function hexToBuffer(hex) {
  if (hex.length % 2 !== 0) {
    throw new Error(`Hex string must have an even length. Got: ${hex}`);
  }
  if (!/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error("Hex string contains non-hex characters.");
  }
  const buffer = new Uint8Array(hex.length / 2);
  for (let i = 0; i < buffer.length; i++) {
    buffer[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);
  }
  return buffer;
}
function constantTimeEqual(a, b) {
  if (a.length !== b.length) {
    return false;
  }
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}
async function hmac(algorithm, data, keyStr) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(keyStr), {
    name: "HMAC",
    hash: { name: algorithm }
  }, false, ["sign", "verify"]);
  const signature = await crypto.subtle.sign("HMAC", key, typeof data === "string" ? new TextEncoder().encode(data) : data);
  return new Uint8Array(signature);
}
function randomInt(max, min = 1) {
  const ab = new Uint32Array(1);
  crypto.getRandomValues(ab);
  const randomNumber = ab[0] / (4294967295 + 1);
  return Math.floor(randomNumber * (max - min + 1) + min);
}
function sortKeys(obj) {
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
    return obj;
  }
  return Object.fromEntries(Object.keys(obj).sort().flatMap((key) => {
    const value = obj[key];
    return value === void 0 ? [] : [[key, sortKeys(value)]];
  }));
}
function timeDuration(start) {
  return Math.floor((performance.now() - start) * 10) / 10;
}

// node_modules/altcha-lib/dist/esm/v2/types.js
var HmacAlgorithm;
(function(HmacAlgorithm2) {
  HmacAlgorithm2["SHA_256"] = "SHA-256";
  HmacAlgorithm2["SHA_384"] = "SHA-384";
  HmacAlgorithm2["SHA_512"] = "SHA-512";
})(HmacAlgorithm || (HmacAlgorithm = {}));
var State;
(function(State2) {
  State2["CODE"] = "code";
  State2["ERROR"] = "error";
  State2["VERIFIED"] = "verified";
  State2["VERIFYING"] = "verifying";
  State2["UNVERIFIED"] = "unverified";
  State2["EXPIRED"] = "expired";
})(State || (State = {}));

// node_modules/altcha-lib/dist/esm/v2/pow.js
var HMAC_ALGORITHMS = Object.values(HmacAlgorithm);
var MAX_COUNTER = {
  string: Number.MAX_SAFE_INTEGER,
  uint32: 4294967295
};
function isValidCounter(n, mode) {
  return Number.isInteger(n) && n >= 0 && n <= MAX_COUNTER[mode];
}
var PasswordBuffer = class {
  nonce;
  mode;
  COUNTER_BYTES = 4;
  buffer;
  dataView;
  encoder = new TextEncoder();
  constructor(nonce, mode = "uint32") {
    this.nonce = nonce;
    this.mode = mode;
    this.buffer = new Uint8Array(this.nonce.length + this.COUNTER_BYTES);
    this.buffer.set(this.nonce, 0);
    this.dataView = new DataView(this.buffer.buffer);
  }
  /**
   * Appends the counter to the nonce buffer.
   * In 'string' mode, encodes the counter as a UTF-8 string.
   * In 'uint32' mode, writes the counter as a big-endian 32-bit integer.
   * Throws a RangeError unless the counter is an integer the mode encodes exactly.
   */
  setCounter(n) {
    if (!isValidCounter(n, this.mode)) {
      throw new RangeError(`counter must be an integer from 0 to ${MAX_COUNTER[this.mode]}. Got: ${n}`);
    }
    if (this.mode === "string") {
      return concatBuffers(this.nonce, this.encoder.encode(n.toString()));
    }
    this.dataView.setUint32(this.nonce.length, n, false);
    return this.buffer;
  }
};
async function deriveChallenge(options) {
  const { algorithm, counter, counterMode = "uint32", cost, deriveKey: deriveKey2, data, expiresAt, keyLength = 32, keyPrefix = "00", keyPrefixLength = Math.floor(keyLength / 2), memoryCost, parallelism } = options;
  assertPositiveInteger("cost", cost);
  assertPositiveInteger("keyLength", keyLength);
  if (memoryCost !== void 0) {
    assertPositiveInteger("memoryCost", memoryCost);
  }
  if (parallelism !== void 0) {
    assertPositiveInteger("parallelism", parallelism);
  }
  if (counterMode !== "uint32" && counterMode !== "string") {
    throw new Error(`counterMode must be 'uint32' or 'string'. Got: ${String(counterMode)}`);
  }
  const expiresAtSeconds = expiresAt instanceof Date ? Math.floor(expiresAt.getTime() / 1e3) : expiresAt;
  if (expiresAtSeconds !== void 0 && !(Number.isFinite(expiresAtSeconds) && expiresAtSeconds > 0)) {
    throw new Error("expiresAt must be a valid Date or a positive number of seconds.");
  }
  const parameters = {
    algorithm,
    nonce: bufferToHex(crypto.getRandomValues(new Uint8Array(16))),
    salt: bufferToHex(crypto.getRandomValues(new Uint8Array(16))),
    cost,
    keyLength,
    memoryCost,
    parallelism,
    keyPrefix,
    expiresAt: expiresAtSeconds,
    data
  };
  if (counter === void 0) {
    assertKeyPrefix(keyPrefix, keyLength);
    parameters.keyPrefix = keyPrefix.toLowerCase();
    return { parameters, derivedKey: null };
  }
  if (!Number.isInteger(keyPrefixLength) || keyPrefixLength < 1) {
    throw new Error(`keyPrefixLength must be a positive integer. Got: ${keyPrefixLength} (keyLength: ${keyLength}).`);
  }
  const deriveKeyResult = await deriveKey2(parameters, hexToBuffer(parameters.salt), new PasswordBuffer(hexToBuffer(parameters.nonce), counterMode).setCounter(counter));
  if (deriveKeyResult.parameters) {
    Object.assign(parameters, deriveKeyResult.parameters);
  }
  const { derivedKey } = deriveKeyResult;
  if (keyPrefixLength >= derivedKey.length) {
    throw new Error(`keyPrefixLength (${keyPrefixLength}) must be less than the derived key length (${derivedKey.length} bytes).`);
  }
  parameters.keyPrefix = bufferToHex(derivedKey.slice(0, Math.min(keyPrefixLength, Math.floor(derivedKey.length / 2))));
  return { parameters, derivedKey };
}
async function createChallenge(options) {
  const { hmacAlgorithm = HmacAlgorithm.SHA_256, hmacKeySignatureSecret, hmacSignatureSecret } = options;
  assertAlgorithm(hmacAlgorithm, HMAC_ALGORITHMS);
  if (hmacSignatureSecret !== void 0) {
    assertSecret("hmacSignatureSecret", hmacSignatureSecret);
  }
  if (hmacKeySignatureSecret !== void 0) {
    assertSecret("hmacKeySignatureSecret", hmacKeySignatureSecret);
    if (hmacSignatureSecret === void 0) {
      throw new Error("hmacKeySignatureSecret requires hmacSignatureSecret.");
    }
  }
  const { parameters, derivedKey } = await deriveChallenge(options);
  if (hmacSignatureSecret === void 0) {
    return {
      parameters: sortKeys(parameters)
    };
  }
  return signChallenge(hmacAlgorithm, parameters, derivedKey, hmacSignatureSecret, hmacKeySignatureSecret);
}
function assertKeyPrefix(keyPrefix, keyLength) {
  if (typeof keyPrefix !== "string" || !/^[0-9a-fA-F]+$/.test(keyPrefix)) {
    throw new Error("keyPrefix must be a non-empty hex string.");
  }
  if (keyPrefix.length > keyLength * 2) {
    throw new Error(`keyPrefix (${keyPrefix.length} hex characters) must not be longer than the key (keyLength: ${keyLength} bytes).`);
  }
}
async function signChallenge(algorithm, parameters, derivedKey, hmacSignatureSecret, hmacKeySignatureSecret) {
  if (derivedKey && hmacKeySignatureSecret) {
    parameters.keySignature = bufferToHex(await hmac(algorithm, derivedKey, hmacKeySignatureSecret));
  }
  parameters = sortKeys(parameters);
  return {
    parameters,
    signature: bufferToHex(await hmac(algorithm, JSON.stringify(parameters), hmacSignatureSecret))
  };
}
async function verifySolution(options) {
  const { challenge, counterMode, deriveKey: deriveKey2, hmacAlgorithm = HmacAlgorithm.SHA_256, hmacKeySignatureSecret, hmacSignatureSecret, solution } = options;
  assertAlgorithm(hmacAlgorithm, HMAC_ALGORITHMS);
  assertSecret("hmacSignatureSecret", hmacSignatureSecret);
  if (hmacKeySignatureSecret !== void 0) {
    assertSecret("hmacKeySignatureSecret", hmacKeySignatureSecret);
  }
  const start = performance.now();
  if (challenge.parameters.expiresAt && challenge.parameters.expiresAt < Date.now() / 1e3) {
    return {
      expired: true,
      invalidSignature: null,
      invalidSolution: null,
      time: timeDuration(start),
      verified: false
    };
  }
  if (!challenge.signature) {
    return {
      expired: false,
      invalidSignature: true,
      invalidSolution: null,
      time: timeDuration(start),
      verified: false
    };
  }
  const signatureCheck = bufferToHex(await hmac(hmacAlgorithm, canonicalJSON(challenge.parameters), hmacSignatureSecret));
  const signatureVerified = constantTimeEqual(challenge.signature, signatureCheck);
  if (!signatureVerified) {
    return {
      expired: false,
      invalidSignature: true,
      invalidSolution: null,
      time: timeDuration(start),
      verified: false
    };
  }
  if (typeof solution?.derivedKey !== "string" || !/^(?:[0-9a-f]{2})+$/.test(solution.derivedKey) || !isValidCounter(solution.counter, counterMode ?? "uint32")) {
    return {
      expired: false,
      invalidSignature: false,
      invalidSolution: true,
      time: timeDuration(start),
      verified: false
    };
  }
  if (challenge.parameters.keySignature && hmacKeySignatureSecret) {
    const derivedKeySignatureCheck = bufferToHex(await hmac(hmacAlgorithm, hexToBuffer(solution.derivedKey), hmacKeySignatureSecret));
    const derivedKeySignatureValid = constantTimeEqual(challenge.parameters.keySignature, derivedKeySignatureCheck);
    return {
      expired: false,
      invalidSignature: false,
      invalidSolution: !derivedKeySignatureValid,
      time: timeDuration(start),
      verified: derivedKeySignatureValid
    };
  }
  const nonceBuf = hexToBuffer(challenge.parameters.nonce);
  const saltBuf = hexToBuffer(challenge.parameters.salt);
  const { derivedKey } = await deriveKey2(challenge.parameters, saltBuf, new PasswordBuffer(nonceBuf, counterMode).setCounter(solution.counter));
  const derivedKeyHex = bufferToHex(derivedKey);
  const keyMatches = constantTimeEqual(derivedKeyHex, solution.derivedKey);
  const keyPrefix = challenge.parameters.keyPrefix;
  const keyPrefixBuf = keyPrefix.length % 2 === 0 ? hexToBuffer(keyPrefix) : null;
  const prefixMatches = keyPrefixBuf ? bufferStartsWith(derivedKey, keyPrefixBuf) : derivedKeyHex.startsWith(keyPrefix.toLowerCase());
  const invalidSolution = !(keyMatches && prefixMatches);
  return {
    expired: false,
    invalidSignature: false,
    invalidSolution,
    time: timeDuration(start),
    verified: !invalidSolution && signatureVerified
  };
}

// node_modules/altcha-lib/dist/esm/v2/server-signature.js
var SERVER_SIGNATURE_ALGORITHMS = ["SHA-1", ...Object.values(HmacAlgorithm)];

// node_modules/altcha-lib/dist/esm/v2/algorithms/pbkdf2.js
var import_node_crypto = require("node:crypto");
var import_node_util = require("node:util");
var pbkdf2Async = (0, import_node_util.promisify)(import_node_crypto.pbkdf2);
var DIGESTS = {
  "PBKDF2/SHA-256": "sha256",
  "PBKDF2/SHA-384": "sha384",
  "PBKDF2/SHA-512": "sha512"
};
function getDigest(algorithm) {
  assertAlgorithm(algorithm, Object.keys(DIGESTS));
  return DIGESTS[algorithm];
}
async function deriveKey(parameters, salt, password) {
  return {
    parameters: {},
    derivedKey: await pbkdf2Async(password, salt, parameters.cost, parameters.keyLength, getDigest(parameters.algorithm))
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createChallenge,
  deriveKey,
  randomInt,
  verifySolution
});
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// entry.js
var entry_exports = {};
__export(entry_exports, {
  createChallenge: () => createChallenge,
  deriveKey: () => deriveKey,
  randomInt: () => randomInt,
  solveChallenge: () => solveChallenge,
  verifySolution: () => verifySolution
});
module.exports = __toCommonJS(entry_exports);

// node_modules/altcha-lib/dist/esm/v2/helpers.js
function assertAlgorithm(algorithm, allowed) {
  if (!allowed.includes(algorithm)) {
    throw new Error(`Unsupported algorithm: ${String(algorithm)}. Expected one of: ${allowed.join(", ")}.`);
  }
}
function assertPositiveInteger(name, value) {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer. Got: ${String(value)}`);
  }
}
function assertSecret(name, secret) {
  if (typeof secret !== "string" || secret === "") {
    throw new Error(`${name} must be a non-empty string.`);
  }
}
function bufferStartsWith(buffer, prefix) {
  if (prefix.length > buffer.length) {
    return false;
  }
  for (let i = 0; i < prefix.length; i++) {
    if (buffer[i] !== prefix[i]) {
      return false;
    }
  }
  return true;
}
function bufferToHex(buffer) {
  return Array.from(new Uint8Array(buffer)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function canonicalJSON(obj) {
  return JSON.stringify(sortKeys(obj));
}
function concatBuffers(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
function hexToBuffer(hex) {
  if (hex.length % 2 !== 0) {
    throw new Error(`Hex string must have an even length. Got: ${hex}`);
  }
  if (!/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error("Hex string contains non-hex characters.");
  }
  const buffer = new Uint8Array(hex.length / 2);
  for (let i = 0; i < buffer.length; i++) {
    buffer[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);
  }
  return buffer;
}
function constantTimeEqual(a, b) {
  if (a.length !== b.length) {
    return false;
  }
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}
async function delay(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
async function hmac(algorithm, data, keyStr) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(keyStr), {
    name: "HMAC",
    hash: { name: algorithm }
  }, false, ["sign", "verify"]);
  const signature = await crypto.subtle.sign("HMAC", key, typeof data === "string" ? new TextEncoder().encode(data) : data);
  return new Uint8Array(signature);
}
function randomInt(max, min = 1) {
  const ab = new Uint32Array(1);
  crypto.getRandomValues(ab);
  const randomNumber = ab[0] / (4294967295 + 1);
  return Math.floor(randomNumber * (max - min + 1) + min);
}
function sortKeys(obj) {
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
    return obj;
  }
  return Object.fromEntries(Object.keys(obj).sort().flatMap((key) => {
    const value = obj[key];
    return value === void 0 ? [] : [[key, sortKeys(value)]];
  }));
}
function timeDuration(start) {
  return Math.floor((performance.now() - start) * 10) / 10;
}

// node_modules/altcha-lib/dist/esm/v2/types.js
var HmacAlgorithm;
(function(HmacAlgorithm2) {
  HmacAlgorithm2["SHA_256"] = "SHA-256";
  HmacAlgorithm2["SHA_384"] = "SHA-384";
  HmacAlgorithm2["SHA_512"] = "SHA-512";
})(HmacAlgorithm || (HmacAlgorithm = {}));
var State;
(function(State2) {
  State2["CODE"] = "code";
  State2["ERROR"] = "error";
  State2["VERIFIED"] = "verified";
  State2["VERIFYING"] = "verifying";
  State2["UNVERIFIED"] = "unverified";
  State2["EXPIRED"] = "expired";
})(State || (State = {}));

// node_modules/altcha-lib/dist/esm/v2/pow.js
var HMAC_ALGORITHMS = Object.values(HmacAlgorithm);
var MAX_COUNTER = {
  string: Number.MAX_SAFE_INTEGER,
  uint32: 4294967295
};
function isValidCounter(n, mode) {
  return Number.isInteger(n) && n >= 0 && n <= MAX_COUNTER[mode];
}
var PasswordBuffer = class {
  nonce;
  mode;
  COUNTER_BYTES = 4;
  buffer;
  dataView;
  encoder = new TextEncoder();
  constructor(nonce, mode = "uint32") {
    this.nonce = nonce;
    this.mode = mode;
    this.buffer = new Uint8Array(this.nonce.length + this.COUNTER_BYTES);
    this.buffer.set(this.nonce, 0);
    this.dataView = new DataView(this.buffer.buffer);
  }
  /**
   * Appends the counter to the nonce buffer.
   * In 'string' mode, encodes the counter as a UTF-8 string.
   * In 'uint32' mode, writes the counter as a big-endian 32-bit integer.
   * Throws a RangeError unless the counter is an integer the mode encodes exactly.
   */
  setCounter(n) {
    if (!isValidCounter(n, this.mode)) {
      throw new RangeError(`counter must be an integer from 0 to ${MAX_COUNTER[this.mode]}. Got: ${n}`);
    }
    if (this.mode === "string") {
      return concatBuffers(this.nonce, this.encoder.encode(n.toString()));
    }
    this.dataView.setUint32(this.nonce.length, n, false);
    return this.buffer;
  }
};
async function deriveChallenge(options) {
  const { algorithm, counter, counterMode = "uint32", cost, deriveKey: deriveKey2, data, expiresAt, keyLength = 32, keyPrefix = "00", keyPrefixLength = Math.floor(keyLength / 2), memoryCost, parallelism } = options;
  assertPositiveInteger("cost", cost);
  assertPositiveInteger("keyLength", keyLength);
  if (memoryCost !== void 0) {
    assertPositiveInteger("memoryCost", memoryCost);
  }
  if (parallelism !== void 0) {
    assertPositiveInteger("parallelism", parallelism);
  }
  if (counterMode !== "uint32" && counterMode !== "string") {
    throw new Error(`counterMode must be 'uint32' or 'string'. Got: ${String(counterMode)}`);
  }
  const expiresAtSeconds = expiresAt instanceof Date ? Math.floor(expiresAt.getTime() / 1e3) : expiresAt;
  if (expiresAtSeconds !== void 0 && !(Number.isFinite(expiresAtSeconds) && expiresAtSeconds > 0)) {
    throw new Error("expiresAt must be a valid Date or a positive number of seconds.");
  }
  const parameters = {
    algorithm,
    nonce: bufferToHex(crypto.getRandomValues(new Uint8Array(16))),
    salt: bufferToHex(crypto.getRandomValues(new Uint8Array(16))),
    cost,
    keyLength,
    memoryCost,
    parallelism,
    keyPrefix,
    expiresAt: expiresAtSeconds,
    data
  };
  if (counter === void 0) {
    assertKeyPrefix(keyPrefix, keyLength);
    parameters.keyPrefix = keyPrefix.toLowerCase();
    return { parameters, derivedKey: null };
  }
  if (!Number.isInteger(keyPrefixLength) || keyPrefixLength < 1) {
    throw new Error(`keyPrefixLength must be a positive integer. Got: ${keyPrefixLength} (keyLength: ${keyLength}).`);
  }
  const deriveKeyResult = await deriveKey2(parameters, hexToBuffer(parameters.salt), new PasswordBuffer(hexToBuffer(parameters.nonce), counterMode).setCounter(counter));
  if (deriveKeyResult.parameters) {
    Object.assign(parameters, deriveKeyResult.parameters);
  }
  const { derivedKey } = deriveKeyResult;
  if (keyPrefixLength >= derivedKey.length) {
    throw new Error(`keyPrefixLength (${keyPrefixLength}) must be less than the derived key length (${derivedKey.length} bytes).`);
  }
  parameters.keyPrefix = bufferToHex(derivedKey.slice(0, Math.min(keyPrefixLength, Math.floor(derivedKey.length / 2))));
  return { parameters, derivedKey };
}
async function createChallenge(options) {
  const { hmacAlgorithm = HmacAlgorithm.SHA_256, hmacKeySignatureSecret, hmacSignatureSecret } = options;
  assertAlgorithm(hmacAlgorithm, HMAC_ALGORITHMS);
  if (hmacSignatureSecret !== void 0) {
    assertSecret("hmacSignatureSecret", hmacSignatureSecret);
  }
  if (hmacKeySignatureSecret !== void 0) {
    assertSecret("hmacKeySignatureSecret", hmacKeySignatureSecret);
    if (hmacSignatureSecret === void 0) {
      throw new Error("hmacKeySignatureSecret requires hmacSignatureSecret.");
    }
  }
  const { parameters, derivedKey } = await deriveChallenge(options);
  if (hmacSignatureSecret === void 0) {
    return {
      parameters: sortKeys(parameters)
    };
  }
  return signChallenge(hmacAlgorithm, parameters, derivedKey, hmacSignatureSecret, hmacKeySignatureSecret);
}
function assertKeyPrefix(keyPrefix, keyLength) {
  if (typeof keyPrefix !== "string" || !/^[0-9a-fA-F]+$/.test(keyPrefix)) {
    throw new Error("keyPrefix must be a non-empty hex string.");
  }
  if (keyPrefix.length > keyLength * 2) {
    throw new Error(`keyPrefix (${keyPrefix.length} hex characters) must not be longer than the key (keyLength: ${keyLength} bytes).`);
  }
}
async function solveChallenge(options) {
  const { challenge, controller, counterMode = "uint32", counterStart = 0, counterStep = 1, deriveKey: deriveKey2, timeout = 9e4 } = options;
  const { nonce, keyLength = 32, keyPrefix, salt } = challenge.parameters;
  assertKeyPrefix(keyPrefix, keyLength);
  const nonceBuf = hexToBuffer(nonce);
  const saltBuf = hexToBuffer(salt);
  const keyPrefixHex = keyPrefix.toLowerCase();
  const keyPrefixBuf = keyPrefix.length % 2 === 0 ? hexToBuffer(keyPrefix) : null;
  const password = new PasswordBuffer(nonceBuf, counterMode);
  const start = performance.now();
  let counter = counterStart;
  let iterations = 0;
  let derivedKeyHex = "";
  let lastYield = start;
  while (true) {
    if (controller?.signal.aborted || timeout && iterations % 10 === 0 && performance.now() - start > timeout) {
      return null;
    }
    const { derivedKey } = await deriveKey2(challenge.parameters, saltBuf, password.setCounter(counter));
    if (iterations % 10 === 0 && performance.now() - lastYield > 200) {
      await delay(0);
      lastYield = performance.now();
    }
    if (keyPrefixBuf ? bufferStartsWith(derivedKey, keyPrefixBuf) : bufferToHex(derivedKey).startsWith(keyPrefixHex)) {
      derivedKeyHex = bufferToHex(derivedKey);
      break;
    }
    counter = counter + counterStep;
    iterations = iterations + 1;
  }
  return {
    counter,
    derivedKey: derivedKeyHex,
    time: timeDuration(start)
  };
}
async function signChallenge(algorithm, parameters, derivedKey, hmacSignatureSecret, hmacKeySignatureSecret) {
  if (derivedKey && hmacKeySignatureSecret) {
    parameters.keySignature = bufferToHex(await hmac(algorithm, derivedKey, hmacKeySignatureSecret));
  }
  parameters = sortKeys(parameters);
  return {
    parameters,
    signature: bufferToHex(await hmac(algorithm, JSON.stringify(parameters), hmacSignatureSecret))
  };
}
async function verifySolution(options) {
  const { challenge, counterMode, deriveKey: deriveKey2, hmacAlgorithm = HmacAlgorithm.SHA_256, hmacKeySignatureSecret, hmacSignatureSecret, solution } = options;
  assertAlgorithm(hmacAlgorithm, HMAC_ALGORITHMS);
  assertSecret("hmacSignatureSecret", hmacSignatureSecret);
  if (hmacKeySignatureSecret !== void 0) {
    assertSecret("hmacKeySignatureSecret", hmacKeySignatureSecret);
  }
  const start = performance.now();
  if (challenge.parameters.expiresAt && challenge.parameters.expiresAt < Date.now() / 1e3) {
    return {
      expired: true,
      invalidSignature: null,
      invalidSolution: null,
      time: timeDuration(start),
      verified: false
    };
  }
  if (!challenge.signature) {
    return {
      expired: false,
      invalidSignature: true,
      invalidSolution: null,
      time: timeDuration(start),
      verified: false
    };
  }
  const signatureCheck = bufferToHex(await hmac(hmacAlgorithm, canonicalJSON(challenge.parameters), hmacSignatureSecret));
  const signatureVerified = constantTimeEqual(challenge.signature, signatureCheck);
  if (!signatureVerified) {
    return {
      expired: false,
      invalidSignature: true,
      invalidSolution: null,
      time: timeDuration(start),
      verified: false
    };
  }
  if (typeof solution?.derivedKey !== "string" || !/^(?:[0-9a-f]{2})+$/.test(solution.derivedKey) || !isValidCounter(solution.counter, counterMode ?? "uint32")) {
    return {
      expired: false,
      invalidSignature: false,
      invalidSolution: true,
      time: timeDuration(start),
      verified: false
    };
  }
  if (challenge.parameters.keySignature && hmacKeySignatureSecret) {
    const derivedKeySignatureCheck = bufferToHex(await hmac(hmacAlgorithm, hexToBuffer(solution.derivedKey), hmacKeySignatureSecret));
    const derivedKeySignatureValid = constantTimeEqual(challenge.parameters.keySignature, derivedKeySignatureCheck);
    return {
      expired: false,
      invalidSignature: false,
      invalidSolution: !derivedKeySignatureValid,
      time: timeDuration(start),
      verified: derivedKeySignatureValid
    };
  }
  const nonceBuf = hexToBuffer(challenge.parameters.nonce);
  const saltBuf = hexToBuffer(challenge.parameters.salt);
  const { derivedKey } = await deriveKey2(challenge.parameters, saltBuf, new PasswordBuffer(nonceBuf, counterMode).setCounter(solution.counter));
  const derivedKeyHex = bufferToHex(derivedKey);
  const keyMatches = constantTimeEqual(derivedKeyHex, solution.derivedKey);
  const keyPrefix = challenge.parameters.keyPrefix;
  const keyPrefixBuf = keyPrefix.length % 2 === 0 ? hexToBuffer(keyPrefix) : null;
  const prefixMatches = keyPrefixBuf ? bufferStartsWith(derivedKey, keyPrefixBuf) : derivedKeyHex.startsWith(keyPrefix.toLowerCase());
  const invalidSolution = !(keyMatches && prefixMatches);
  return {
    expired: false,
    invalidSignature: false,
    invalidSolution,
    time: timeDuration(start),
    verified: !invalidSolution && signatureVerified
  };
}

// node_modules/altcha-lib/dist/esm/v2/server-signature.js
var SERVER_SIGNATURE_ALGORITHMS = ["SHA-1", ...Object.values(HmacAlgorithm)];

// node_modules/altcha-lib/dist/esm/v2/algorithms/pbkdf2.js
var import_node_crypto = require("node:crypto");
var import_node_util = require("node:util");
var pbkdf2Async = (0, import_node_util.promisify)(import_node_crypto.pbkdf2);
var DIGESTS = {
  "PBKDF2/SHA-256": "sha256",
  "PBKDF2/SHA-384": "sha384",
  "PBKDF2/SHA-512": "sha512"
};
function getDigest(algorithm) {
  assertAlgorithm(algorithm, Object.keys(DIGESTS));
  return DIGESTS[algorithm];
}
async function deriveKey(parameters, salt, password) {
  return {
    parameters: {},
    derivedKey: await pbkdf2Async(password, salt, parameters.cost, parameters.keyLength, getDigest(parameters.algorithm))
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createChallenge,
  deriveKey,
  randomInt,
  solveChallenge,
  verifySolution
});
