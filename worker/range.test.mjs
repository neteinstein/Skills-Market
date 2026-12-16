import { test } from "node:test";
import assert from "node:assert/strict";
import { rangeResponse } from "./index.js";

const buf = new Uint8Array([...Array(100).keys()]).buffer;
const h = { "content-type": "video/mp4" };
const bytes = async (r) => [...new Uint8Array(await r.arrayBuffer())];

test("bytes=a-b returns that slice", async () => {
  const r = rangeResponse(buf, "bytes=10-19", h);
  assert.equal(r.status, 206);
  assert.equal(r.headers.get("content-range"), "bytes 10-19/100");
  assert.equal(r.headers.get("content-length"), "10");
  assert.deepEqual(await bytes(r), [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
});
test("bytes=0-1 is the probe Safari sends first", async () => {
  const r = rangeResponse(buf, "bytes=0-1", h);
  assert.equal(r.headers.get("content-range"), "bytes 0-1/100");
  assert.deepEqual(await bytes(r), [0, 1]);
});
test("open-ended and suffix ranges", async () => {
  assert.equal(rangeResponse(buf, "bytes=90-", h).headers.get("content-range"), "bytes 90-99/100");
  assert.equal(rangeResponse(buf, "bytes=-5", h).headers.get("content-range"), "bytes 95-99/100");
  assert.equal(rangeResponse(buf, "bytes=50-500", h).headers.get("content-range"), "bytes 50-99/100");
});
test("unsatisfiable or malformed ranges give 416", () => {
  for (const r of ["bytes=100-", "bytes=20-10", "bytes=0-1,5-6", "items=0-1"]) {
    const res = rangeResponse(buf, r, h);
    assert.equal(res.status, 416, r);
    assert.equal(res.headers.get("content-range"), "bytes */100");
  }
});
