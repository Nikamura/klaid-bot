import "./utils/mock-dns.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { isPublicUrl } from "../utils/public-url.ts";

it("allows public hosts and addresses", async () => {
  for (const url of ["https://example.com/v", "http://93.184.215.14/", "http://[2606:4700::1111]/"]) {
    assert.equal(await isPublicUrl(url), true, url);
  }
});

it("refuses this machine and private networks, however they are written", async () => {
  for (const url of [
    "http://127.0.0.1/",
    "http://2130706433/",
    "http://0x7f.1/",
    "http://192.168.2.1/",
    "http://10.0.0.1:8080/",
    "http://172.27.0.3:8081/",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]/",
    "http://[::ffff:192.168.2.1]/",
    "http://[fd00::1]/",
    "https://router.private.test/",
  ]) {
    assert.equal(await isPublicUrl(url), false, url);
  }
});
