"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const { createHash, createPublicKey, sign } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

test("OIDC requires a signed, mapped identity in the configured group", { timeout: 30000 }, async () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "cardloft-oidc-"));
  const certificate = path.join(temporary, "certificate.pem");
  const privateKey = path.join(temporary, "private-key.pem");
  const setupFile = path.join(temporary, "setup.key");
  const setupKey = "test-bootstrap-key-with-thirty-two-characters";
  fs.writeFileSync(setupFile, setupKey);
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=Cardloft OIDC smoke test", "-addext", "subjectAltName=IP:127.0.0.1",
    "-keyout", privateKey, "-out", certificate], { stdio: "ignore" });
  const key = fs.readFileSync(privateKey);
  const jwk = { ...createPublicKey(key).export({ format: "jwk" }), kid: "test-key", use: "sig", alg: "RS256" };
  const clientId = "cardloft";
  const secret = "test-oidc-client-secret";
  const inviteEmail = "alice@example.test";
  const callback = "https://cardloft.example.test/api/auth/sso/callback";
  const codes = new Map();
  let origin;
  let child;

  function jwt(claims, broken) {
    const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url");
    const contents = b64({ typ: "JWT", alg: "RS256", kid: jwk.kid }) + "." + b64(claims);
    const signature = sign("RSA-SHA256", Buffer.from(contents), key);
    if (broken) signature[0] ^= 1;
    return contents + "." + signature.toString("base64url");
  }

  const provider = https.createServer({ key, cert: fs.readFileSync(certificate) }, async (request, response) => {
    const send = (body, status = 200) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.url === "/provider/.well-known/openid-configuration") return send({
      issuer: origin + "/provider/", authorization_endpoint: origin + "/authorize",
      token_endpoint: origin + "/token", jwks_uri: origin + "/jwks",
      response_types_supported: ["code"], subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"], token_endpoint_auth_methods_supported: ["client_secret_basic"],
      code_challenge_methods_supported: ["S256"]
    });
    if (request.url === "/jwks") return send({ keys: [jwk] });
    if (request.url !== "/token" || request.method !== "POST") return send({}, 404);
    let data = "";
    for await (const chunk of request) data += chunk;
    const form = new URLSearchParams(data);
    const grant = codes.get(form.get("code"));
    const hash = createHash("sha256").update(form.get("code_verifier") || "").digest("base64url");
    const authorization = request.headers.authorization || "";
    const basic = authorization.startsWith("Basic ") ? Buffer.from(authorization.slice(6), "base64").toString("utf8") : "";
    const [providedId, providedSecret] = basic.split(":").map(decodeURIComponent);
    if (!grant || hash !== grant.challenge || form.get("redirect_uri") !== callback ||
        providedId !== clientId || providedSecret !== secret) {
      return send({ error: "invalid_grant" }, 400);
    }
    codes.delete(form.get("code"));
    const now = Math.floor(Date.now() / 1000);
    const { broken, ...override } = grant.override;
    return send({
      token_type: "Bearer", access_token: "upstream-access-token",
      id_token: jwt({
        iss: origin + "/provider/", aud: clientId, sub: "trusted-subject", iat: now, exp: now + 60,
        nonce: grant.nonce, preferred_username: "alice.idp", email: inviteEmail, email_verified: true,
        groups: ["cardloft-users"], ...override
      }, broken)
    });
  });

  try {
    provider.listen(0, "127.0.0.1");
    await once(provider, "listening");
    origin = `https://127.0.0.1:${provider.address().port}`;
    child = spawn(process.execPath, [path.join(__dirname, "../server.js")], {
      env: { ...process.env, PORT: "0", NODE_EXTRA_CA_CERTS: certificate, CARDLOFT_DATA_DIR: temporary,
        CARDLOFT_AUTH_MODE: "local", CARDLOFT_LOCAL_ADMIN: "owner", CARDLOFT_SETUP_KEY_FILE: setupFile,
        CARDLOFT_ADMIN_RESET_KEY_FILE: "", CARDLOFT_OIDC_ISSUER: origin + "/provider/",
        CARDLOFT_OIDC_CLIENT_ID: clientId, CARDLOFT_OIDC_CLIENT_SECRET: secret, CARDLOFT_OIDC_CLIENT_SECRET_FILE: "",
        CARDLOFT_OIDC_REDIRECT_URI: callback, CARDLOFT_OIDC_REQUIRED_GROUP: "cardloft-users" },
      stdio: ["ignore", "pipe", "inherit"]
    });
    const port = await Promise.race([
      once(child.stdout, "data").then(([line]) => String(line).match(/port (\d+)/)?.[1]),
      once(child, "exit").then(([code]) => { throw new Error(`Server exited with ${code}.`); })
    ]);
    assert.ok(port);
    const root = `http://127.0.0.1:${port}`;

    function request(route, body, cookie, method = body === undefined ? "GET" : "POST", actor) {
      return fetch(root + route, {
        redirect: "manual", method,
        headers: {
          ...(body === undefined ? {} : { "Content-Type": "application/json", "X-Cardloft-Request": "1" }),
          ...(cookie ? { Cookie: cookie } : {}),
          ...(actor ? { "X-Cardloft-Editing-User": actor } : {})
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    }
    const cookieFor = (response, name) => response.headers.getSetCookie()
      .find(cookie => cookie.startsWith(name + "="))?.split(";")[0];
    let codeId = 0;

    async function sso(override = {}, wrongState = false) {
      const started = await request("/api/auth/sso");
      assert.equal(started.status, 303);
      assert.match(started.headers.get("location"), /^https:\/\//);
      const transaction = cookieFor(started, "__Host-cardloft_oidc");
      assert.ok(transaction);
      assert.match(started.headers.get("set-cookie"), /SameSite=Lax/);
      const params = new URL(started.headers.get("location")).searchParams;
      assert.equal(params.get("code_challenge_method"), "S256");
      const code = "code-" + (++codeId);
      codes.set(code, { challenge: params.get("code_challenge"), nonce: params.get("nonce"), override });
      const state = wrongState ? "wrong-state" : params.get("state");
      const query = new URLSearchParams({ code, state }).toString();
      const route = "/api/auth/sso/callback?" + query;
      return { response: await request(route, undefined, transaction), route, transaction };
    }

    assert.match(await (await request("/")).text(), /name="cardloft-sso" content="enabled"/);
    const authed = await request("/api/auth/activate", { username: "owner", code: setupKey, password: "test owner password" });
    assert.equal(authed.status, 200);
    const ownerCookie = cookieFor(authed, "__Host-cardloft_session");
    const owner = (await authed.json()).me;
    const invited = await request("/api/team/members", {
      username: "alice", email: inviteEmail, ssoUsername: "alice.idp"
    }, ownerCookie, "POST", owner.id);
    assert.equal(invited.status, 200);
    const alice = (await invited.json()).members.find(member => member.username === "alice");

    for (const claims of [{ groups: ["other"] }, { email_verified: false }, { preferred_username: "other" },
      { email: "no-match@example.test" }, { broken: true }, { nonce: "wrong-nonce" }]) {
      const { response } = await sso(claims);
      assert.equal(response.headers.get("location"), "/?sso=failed");
      assert.equal(cookieFor(response, "__Host-cardloft_session"), undefined);
    }
    assert.equal((await sso({}, true)).response.headers.get("location"), "/?sso=failed");

    const valid = await sso();
    assert.equal(valid.response.headers.get("location"), "/");
    const session = cookieFor(valid.response, "__Host-cardloft_session");
    assert.ok(session);
    const workspaceResponse = await request("/api/team", undefined, session);
    assert.equal(workspaceResponse.status, 200);
    const workspace = await workspaceResponse.json();
    assert.equal(workspace.me.id, alice.id);
    assert.equal(workspace.me.ssoUsername, "alice.idp");
    assert.equal(workspace.me.email, inviteEmail);
    assert.equal(workspace.members.find(member => member.admin).email, undefined);
    assert.equal((await request(valid.route, undefined, valid.transaction)).headers.get("location"), "/?sso=failed");
    assert.equal((await sso({ sub: "unrelated-subject" })).response.headers.get("location"), "/?sso=failed");

    let mapping = await request(`/api/team/members/${alice.id}/sso`, { email: "" }, session, "PATCH", alice.id);
    assert.equal(mapping.status, 403);
    mapping = await request(`/api/team/members/${alice.id}/sso`, { email: "" }, ownerCookie, "PATCH", owner.id);
    assert.equal(mapping.status, 200);
    assert.equal((await request("/api/team", undefined, session)).status, 401);
  } finally {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, "exit");
      child.kill();
      await stopped;
    }
    if (provider.listening) await new Promise(resolve => provider.close(resolve));
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});
