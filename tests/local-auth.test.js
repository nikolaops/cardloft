"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

test("local team accounts require activation and never trust identity headers", { timeout: 30000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cardloft-local-"));
  const setupKey = "temporary-test-setup-key-longer-than-32-characters";
  const setupFile = path.join(directory, "setup.key");
  fs.writeFileSync(setupFile, setupKey, { mode: 0o600 });
  const child = spawn(process.execPath, [path.join(__dirname, "../server.js")], {
    env: { ...process.env, PORT: "0", CARDLOFT_DATA_DIR: directory, CARDLOFT_AUTH_MODE: "local",
      CARDLOFT_LOCAL_ADMIN: "owner", CARDLOFT_SETUP_KEY_FILE: setupFile, CARDLOFT_ADMIN_RESET_KEY_FILE: "" },
    stdio: ["ignore", "pipe", "inherit"]
  });
  const started = once(child.stdout, "data").then(([line]) => String(line).match(/port (\d+)/)?.[1]);
  const stopped = once(child, "exit");
  let port;

  function request(route, body, session, method = body === undefined ? "GET" : "POST", headers = {}) {
    return fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json", "X-Cardloft-Request": "1" }),
        ...(session ? { Cookie: session.cookie, "X-Cardloft-Editing-User": session.id } : {}),
        ...headers
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  }

  async function session(response) {
    assert.equal(response.status, 200);
    const cookie = response.headers.get("set-cookie");
    assert.match(cookie, /^__Host-cardloft_session=/);
    assert.match(cookie, /; HttpOnly; Secure; SameSite=Strict$/);
    const data = await response.json();
    return { cookie: cookie.split(";")[0], id: data.me.id, info: data };
  }

  const activate = (username, code, password) => request("/api/auth/activate", { username, code, password });
  const login = (username, password) => request("/api/auth/login", { username, password });
  const password = "Correct horse battery staple";
  const replacement = "Fresh horse changed the stable";
  const selfChanged = "The member picked a new password";

  try {
    port = await Promise.race([started, stopped.then(([code]) => { throw new Error(`Server exited with ${code}.`); })]);
    assert.ok(port);
    assert.match(await (await request("/")).text(), /name="cardloft-auth" content="local"/);
    assert.equal((await request("/api/team", undefined, null, "GET", {
      "X-Cardloft-Proxy-Key": setupKey, "X-Cardloft-User-Id": "owner", "X-Cardloft-Username": "owner"
    })).status, 401);
    assert.equal((await request("/api/auth/activate", { username: "owner", code: setupKey, password }, null, "POST", {
      "X-Cardloft-Request": "0"
    })).status, 403);
    const owner = await session(await activate("owner", setupKey, password));
    assert.equal(owner.info.me.admin, true);
    assert.equal((await activate("owner", setupKey, password)).status, 401);

    const result = await request("/api/team/members", { username: "member" }, owner);
    assert.equal(result.status, 200);
    const invited = await result.json();
    assert.equal(invited.members.find(member => member.username === "member").pending, true);
    const member = await session(await activate("member", invited.setup.code, password));
    assert.equal(member.info.me.admin, false);
    assert.equal((await request("/api/team/members", { username: "other" }, member)).status, 403);
    assert.equal((await request("/api/team", undefined, member)).status, 200);

    const reset = await request(`/api/team/members/${member.id}/setup-code`, {}, owner);
    assert.equal(reset.status, 200);
    const resetCode = (await reset.json()).setup.code;
    assert.equal((await request("/api/team", undefined, member)).status, 401);
    assert.equal((await login("member", password)).status, 401);
    const renewed = await session(await activate("member", resetCode, replacement));
    assert.equal(renewed.id, member.id);
    const changed = await session(await request("/api/auth/password", { current: replacement, password: selfChanged }, renewed));
    assert.equal((await request("/api/team", undefined, renewed)).status, 401);
    assert.equal((await request("/api/auth/logout", {}, changed)).status, 200);
    assert.equal((await request("/api/team", undefined, changed)).status, 401);

    const next = await session(await login("member", selfChanged));
    assert.equal((await request(`/api/team/members/${member.id}`, { active: false }, owner, "PATCH")).status, 200);
    assert.equal((await request("/api/team", undefined, next)).status, 401);
    assert.equal((await login("member", selfChanged)).status, 401);
    const file = fs.readFileSync(path.join(directory, "team.json"), "utf8");
    for (const sensitive of [setupKey, invited.setup.code, resetCode, password, replacement, selfChanged]) {
      assert.ok(!file.includes(sensitive));
    }
  } finally {
    child.kill();
    await stopped;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
