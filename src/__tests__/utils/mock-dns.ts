import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";

/** Import this first: tests must not depend on the network. Hosts under "private.test" resolve to a home network. */
dns.lookup = (async (hostname: string) => [
  { address: hostname.endsWith("private.test") ? "192.168.1.1" : "93.184.215.14", family: 4 },
]) as unknown as typeof dns.lookup;
syncBuiltinESMExports();
