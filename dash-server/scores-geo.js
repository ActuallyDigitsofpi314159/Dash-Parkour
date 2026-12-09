// [2026-12-09] Where an IP address is, roughly (its city), for the admin page's Players tab
// (Digitsofpi and Kineto only): read from a free GeoIP database kept on the Pi, so no
// address is ever sent anywhere to be looked up. The database is DB-IP's "IP to City
// Lite" (https://db-ip.com, CC BY 4.0), a MaxMind-format (.mmdb) file that dk-geoip
// downloads once a month. This reads the file where it is (no packages, and it isn't
// loaded into memory: each lookup reads the few bytes it needs).
//
//   const G = require("./scores-geo"); G.open(file); G.lookup("8.8.8.8")
//     -> { city, region, country, cc, lat, lon } or null (not found, private, no database)
"use strict";
const fs = require("fs");

let db = null; // { fd, nodes, rec, tree, data, v6, v4root, file, mtime }
const cache = new Map();

function readAt(off, len) {
  const b = Buffer.alloc(len);
  const n = fs.readSync(db.fd, b, 0, len, off);
  return n === len ? b : b.subarray(0, n);
}

// the data section: MaxMind's format (a type and size, then the value)
function decode(off, base) {
  const head = readAt(off, 5);
  let p = 0;
  const ctrl = head[p++];
  let type = ctrl >> 5;
  if (type === 1) {
    // a pointer: to another value in the data section
    const ss = (ctrl >> 3) & 3, vvv = ctrl & 7;
    const b = readAt(off + 1, ss + 1);
    let ptr;
    if (ss === 0) ptr = (vvv << 8) | b[0];
    else if (ss === 1) ptr = ((vvv << 16) | (b[0] << 8) | b[1]) + 2048;
    else if (ss === 2) ptr = ((vvv << 24) | (b[0] << 16) | (b[1] << 8) | b[2]) + 526336;
    else ptr = b.readUInt32BE(0);
    return [decode(base + ptr, base)[0], off + 2 + ss];
  }
  if (type === 0) type = 7 + head[p++];
  let size = ctrl & 31;
  if (size === 29) size = 29 + head[p++];
  else if (size === 30) { size = 285 + ((head[p] << 8) | head[p + 1]); p += 2; }
  else if (size === 31) { size = 65821 + ((head[p] << 16) | (head[p + 1] << 8) | head[p + 2]); p += 3; }
  let at = off + p;
  switch (type) {
    case 2: return [readAt(at, size).toString("utf8"), at + size]; // text
    case 3: return [readAt(at, 8).readDoubleBE(0), at + 8];
    case 4: return [readAt(at, size), at + size];
    case 15: return [readAt(at, 4).readFloatBE(0), at + 4];
    case 5: case 6: case 9: case 10: case 8: {
      // whole numbers of up to 16 bytes (only small ones are used here)
      const b = readAt(at, size);
      let v = 0;
      for (const x of b) v = v * 256 + x;
      return [v, at + size];
    }
    case 14: return [size !== 0, at]; // true / false
    case 7: { // a map
      const o = {};
      for (let i = 0; i < size; i++) {
        const [k, a1] = decode(at, base);
        const [v, a2] = decode(a1, base);
        o[k] = v;
        at = a2;
      }
      return [o, at];
    }
    case 11: { // a list
      const a = [];
      for (let i = 0; i < size; i++) { const [v, a2] = decode(at, base); a.push(v); at = a2; }
      return [a, at];
    }
    default: return [null, at];
  }
}

// one node of the search tree: its left (0) or right (1) record
function record(node, bit) {
  const rs = db.rec, sz = (rs * 2) / 8, b = readAt(node * sz, sz);
  if (rs === 24) return bit ? b.readUIntBE(3, 3) : b.readUIntBE(0, 3);
  if (rs === 32) return bit ? b.readUInt32BE(4) : b.readUInt32BE(0);
  // 28: the middle byte's halves belong to the two records
  return bit ? ((b[3] & 0x0f) << 24) | b.readUIntBE(4, 3) : ((b[3] & 0xf0) << 20) | b.readUIntBE(0, 3);
}

function open(file) {
  close();
  let fd;
  try { fd = fs.openSync(file, "r"); } catch (e) { return false; }
  const st = fs.fstatSync(fd);
  // the metadata: after the last "\xAB\xCD\xEFMaxMind.com" (in the file's last 128 KB)
  const tail = Math.min(st.size, 131072), buf = Buffer.alloc(tail);
  fs.readSync(fd, buf, 0, tail, st.size - tail);
  const at = buf.lastIndexOf(Buffer.from([0xab, 0xcd, 0xef, ...Buffer.from("MaxMind.com")]));
  if (at < 0) { fs.closeSync(fd); return false; }
  db = { fd, file, mtime: st.mtimeMs };
  const mstart = st.size - tail + at + 14;
  let meta;
  try { meta = decode(mstart, mstart)[0]; } catch (e) { close(); return false; }
  db.nodes = meta.node_count;
  db.rec = meta.record_size;
  db.v6 = meta.ip_version === 6;
  db.tree = ((db.rec * 2) / 8) * db.nodes;
  db.data = db.tree + 16;
  db.type = meta.database_type;
  db.built = meta.build_epoch;
  // an IPv4 address in an IPv6 database: under 96 zero bits
  let n = 0;
  if (db.v6) for (let i = 0; i < 96 && n < db.nodes; i++) n = record(n, 0);
  db.v4root = n;
  cache.clear();
  return true;
}
function close() {
  if (db) try { fs.closeSync(db.fd); } catch (e) {}
  db = null;
}

function bits(ip) {
  const s = String(ip || "").replace(/^::ffff:/i, "");
  const m4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (m4) return { v4: true, bytes: m4.slice(1).map(Number) };
  if (!/^[0-9a-f:]+$/i.test(s) || s.indexOf(":") < 0) return null;
  const [a, b = ""] = s.split("::");
  const A = a ? a.split(":") : [], B = b ? b.split(":") : [];
  const groups = s.includes("::") ? [...A, ...Array(8 - A.length - B.length).fill("0"), ...B] : A;
  if (groups.length !== 8) return null;
  const bytes = [];
  for (const g of groups) { const v = parseInt(g || "0", 16); bytes.push(v >> 8, v & 255); }
  return { v4: false, bytes };
}
// private, local and other addresses nobody can be found at
function special(b) {
  const x = b.bytes;
  if (b.v4) return x[0] === 10 || x[0] === 127 || x[0] === 0 || (x[0] === 172 && x[1] >= 16 && x[1] < 32) || (x[0] === 192 && x[1] === 168) || (x[0] === 169 && x[1] === 254) || (x[0] === 100 && x[1] >= 64 && x[1] < 128) || x[0] >= 224;
  return (x[0] & 0xfe) === 0xfc || (x[0] === 0xfe && (x[1] & 0xc0) === 0x80) || x.every((v, i) => (i < 15 ? v === 0 : v <= 1));
}

function lookup(ip) {
  if (!db) return null;
  if (cache.has(ip)) return cache.get(ip);
  const b = bits(ip);
  let out = null;
  if (b && !special(b) && !(b.v4 === false && !db.v6)) {
    let n = b.v4 && db.v6 ? db.v4root : 0;
    const total = b.v4 && !db.v6 ? 32 : b.v4 ? 32 : 128;
    for (let i = 0; i < total && n < db.nodes; i++) {
      const byte = b.bytes[i >> 3], bit = (byte >> (7 - (i & 7))) & 1;
      n = record(n, bit);
    }
    if (n > db.nodes) {
      try {
        const r = decode(db.tree + (n - db.nodes), db.data)[0] || {};
        const en = (x) => (x && x.names && (x.names.en || Object.values(x.names)[0])) || "";
        out = {
          city: en(r.city),
          region: en((r.subdivisions || [])[0]),
          country: en(r.country),
          cc: (r.country && r.country.iso_code) || "",
          lat: r.location ? Math.round(r.location.latitude * 100) / 100 : null,
          lon: r.location ? Math.round(r.location.longitude * 100) / 100 : null
        };
      } catch (e) { out = null; }
    }
  }
  if (cache.size > 5000) cache.clear();
  cache.set(ip, out);
  return out;
}

function info() { return db ? { file: db.file, type: db.type, built: db.built ? new Date(db.built * 1000).toISOString().slice(0, 10) : "" } : null; }

module.exports = { open, close, lookup, info, _bits: bits };
