// SPDX-License-Identifier: GPL-3.0-or-later
import { setTimeout, clearTimeout } from "node:timers";
// Test-only HTTPS socket for the existing signed, paired A2A handler.
import { createServer, request } from "node:https";
import { isIP } from "node:net";
import { once } from "node:events";
import { X509Certificate } from "node:crypto";
import { Buffer } from "node:buffer";
import assert from "node:assert/strict";

function check(pin, cert) {
  assert.ok(isIP(pin.host));
  assert.equal(
    cert.fingerprint256,
    pin.fingerprint256,
    "exact disposable peer",
  );
  assert.equal(
    new X509Certificate(cert.raw).checkIP(pin.host),
    pin.host,
    "exact IP SAN",
  );
}
export function attachTrial(t, local, peer, credentials, attended = false) {
  return async (server) => {
    assert.ok(isIP(local.host));
    const listener = createServer(
      {
        ...credentials,
        minVersion: "TLSv1.3",
        requestCert: true,
        rejectUnauthorized: true,
      },
      (req, res) => {
        try {
          assert.equal(req.method, "POST");
          assert.equal(req.url, "/");
          assert.equal(req.socket.authorized, true);
          assert.equal(req.socket.remoteAddress, peer.host);
          check(peer, req.socket.getPeerCertificate());
        } catch {
          req.destroy();
          return;
        }
        server.emit("request", req, res);
      },
    );
    listener.requestTimeout = 12000;
    listener.listen(local.port, local.host);
    await once(listener, "listening");
    const close = () => {
      listener.close();
      listener.closeAllConnections();
    };
    const deadline = setTimeout(close, attended ? 1020000 : 60000);
    deadline.unref();
    t.after(() => {
      clearTimeout(deadline);
      close();
    });
  };
}
export function pairedExchange(peer, credentials) {
  return (body, headers, signal) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          ...credentials,
          method: "POST",
          path: "/",
          headers,
          hostname: peer.host,
          port: peer.port,
          signal,
          agent: false,
          minVersion: "TLSv1.3",
          rejectUnauthorized: true,
          checkServerIdentity: (_, cert) => {
            try {
              check(peer, cert);
            } catch (error) {
              return error;
            }
          },
        },
        async (res) => {
          try {
            assert.equal(res.statusCode, 200);
            const chunks = [];
            let bytes = 0;
            for await (const chunk of res) {
              bytes += chunk.length;
              assert.ok(bytes <= 256 * 1024);
              chunks.push(chunk);
            }
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch (error) {
            reject(error);
          }
        },
      );
      req.on("error", reject);
      req.end(body);
    });
}
