/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

// The startup endpoint check: a wrong chain is named, a silent endpoint is
// given up on within the deadline, and no URL is printed with its credentials.
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer as createTcpServer, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { assertEndpoints, endpointProblems, redactUrl } from "../src/endpoints.js";

describe("redactUrl", () => {
  it("keeps scheme and host, and hides user, path and query", () => {
    expect(redactUrl("https://api.tokyo.infra.mainnet.somnia.network")).toBe(
      "https://api.tokyo.infra.mainnet.somnia.network",
    );
    expect(redactUrl("wss://rpc.example.com/v2/SECRETKEY")).toBe("wss://rpc.example.com/...");
    expect(redactUrl("https://user:pass@rpc.example.com/")).toBe("https://rpc.example.com/...");
    expect(redactUrl("https://rpc.example.com/?apikey=SECRET")).toBe("https://rpc.example.com/...");
    expect(redactUrl("not a url")).toBe("(not a URL)");
  });
});

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
});

/** A JSON-RPC server over HTTP that answers eth_chainId with `chainId`. */
async function rpcOn(chainId: number): Promise<string> {
  const server: Server = createHttpServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { id } = JSON.parse(body);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result: `0x${chainId.toString(16)}` }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/SECRET`;
}

/** A TCP server that accepts connections and never answers: no HTTP, no WebSocket upgrade. */
async function silent(): Promise<number> {
  const sockets: Socket[] = [];
  const server = createTcpServer((s) => sockets.push(s));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => {
    for (const s of sockets) s.destroy();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

describe("endpointProblems", () => {
  it("gives up on endpoints that accept the connection and never answer, within the deadline", async () => {
    const port = await silent();
    const started = Date.now();
    const problems = await endpointProblems(
      { chainId: 50383, rpcUrl: `http://127.0.0.1:${port}/KEY`, wsRpcUrl: `ws://127.0.0.1:${port}/KEY` },
      400,
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^RPC_URL http:\/\/127\.0\.0\.1:\d+\/\.\.\. did not answer/);
    expect(problems[1]).toMatch(/^WS_RPC_URL ws:\/\/127\.0\.0\.1:\d+\/\.\.\. did not answer: no answer within/);
    expect(problems.join(" ")).not.toContain("KEY");
  });

  it("names an RPC on another chain, without its credentials", async () => {
    const rpcUrl = await rpcOn(50312);
    const port = await silent();
    const problems = await endpointProblems({ chainId: 50383, rpcUrl, wsRpcUrl: `ws://127.0.0.1:${port}` }, 400);
    expect(problems[0]).toMatch(/^RPC_URL http:\/\/127\.0\.0\.1:\d+\/\.\.\. is on chain 50312, not 50383$/);
    expect(problems.join(" ")).not.toContain("SECRET");
  });

  it("makes assertEndpoints refuse with the network spelled out", async () => {
    const rpcUrl = await rpcOn(5031);
    const port = await silent();
    await expect(
      assertEndpoints({ network: "mainnet", chainId: 50321, rpcUrl, wsRpcUrl: `ws://127.0.0.1:${port}` }, 400),
    ).rejects.toThrow(/is on chain 5031, not 50321.*NETWORK=mainnet is chain 50321/);
  });
});
