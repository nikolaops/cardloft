"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

test("team identity, shared assignments, concurrent writes and member management", { timeout: 15000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cardloft-team-"));
  const key = "test-proxy-key-with-more-than-thirty-two-characters";
  const keyPath = path.join(directory, "proxy.key");
  fs.writeFileSync(keyPath, key + "\n", { mode: 0o600 });
  let child;
  let port;

  async function start() {
    child = spawn(process.execPath, [path.join(__dirname, "../server.js")], {
      env: { ...process.env, PORT: "0", CARDLOFT_DATA_DIR: directory,
        CARDLOFT_PROXY_KEY_FILE: keyPath, CARDLOFT_TEAM_ADMINS: "alice" },
      stdio: ["ignore", "pipe", "inherit"]
    });
    const result = await Promise.race([
      once(child.stdout, "data").then(([line]) => String(line).match(/port (\d+)/)?.[1]),
      once(child, "exit").then(([code]) => { throw new Error(`Team test process exited with ${code}.`); })
    ]);
    assert.ok(result, "server printed its listening port");
    port = result;
  }

  async function stop() {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  }

  function request(user, route = "/api/team", method = "GET", body, extraHeaders = {}) {
    const id = `id-${user}`;
    return fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: {
        ...(user ? { "X-Cardloft-Proxy-Key": key, "X-Cardloft-User-Id": id, "X-Cardloft-Username": user } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json", "X-Cardloft-Request": "1", "X-Cardloft-Editing-User": id }),
        ...extraHeaders
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  }

  async function get(user) {
    const response = await request(user);
    assert.equal(response.status, 200);
    return response.json();
  }

  try {
    await start();
    assert.equal((await request(null, "/")).status, 403);
    assert.equal((await request("alice", "/api/team", "GET", undefined, { "X-Cardloft-Proxy-Key": "spoofed" })).status, 403);
    assert.match(await (await request("alice", "/")).text(), /<meta name="cardloft-mode" content="team">/);
    const first = await get("alice");
    const second = await get("bob");
    assert.equal(first.me.admin, true);
    assert.equal(second.me.admin, false);
    assert.deepEqual(second.members.map(member => member.username), ["alice", "bob"]);

    const date = new Date().toISOString();
    const workspace = second.workspace;
    const project = workspace.projects[0];
    project.nextTicketNumber = 2;
    project.tickets.push({
      id: "ticket", number: 1, title: "Shared work", description: "", notes: "",
      columnId: "todo", sprintId: null, labelIds: [], priority: "medium", assigneeId: second.me.id,
      createdAt: date, updatedAt: date, comments: [{ id: "comment", body: "This is Alice", createdAt: date, authorId: second.me.id }]
    });
    const put = (user, revision, value, headers) =>
      request(user, "/api/team/workspace", "PUT", { revision, workspace: value }, headers);
    const saved = await put("alice", first.revision, workspace);
    assert.equal(saved.status, 200);
    const shared = await get("bob");
    assert.equal(shared.workspace.projects[0].tickets[0].assigneeId, second.me.id);
    assert.equal(shared.workspace.projects[0].tickets[0].comments[0].authorId, first.me.id);
    assert.equal((await put("bob", first.revision, workspace)).status, 409);
    assert.equal((await put("bob", shared.revision, shared.workspace, { "X-Cardloft-Editing-User": "id-alice" })).status, 403);

    const invalid = structuredClone(shared.workspace);
    invalid.projects[0].color = '"><script>';
    assert.equal((await put("bob", shared.revision, invalid)).status, 422);
    invalid.projects[0].color = "#3b82f6";
    invalid.projects[0].tickets[0].assigneeId = "non-member";
    assert.equal((await put("bob", shared.revision, invalid)).status, 422);

    const edit = structuredClone(shared.workspace);
    edit.projects[0].tickets[0].title = "Edited by Bob";
    assert.equal((await put("bob", shared.revision, edit)).status, 200);

    const membership = (user, target, active) =>
      request(user, `/api/team/members/${target}`, "PATCH", { active });
    assert.equal((await membership("bob", second.me.id, false)).status, 403);
    assert.equal((await membership("alice", first.me.id, false)).status, 422);
    assert.equal((await membership("alice", second.me.id, false)).status, 200);
    assert.equal((await request("bob")).status, 403);
    await stop();
    await start();
    const afterRestart = await get("alice");
    assert.equal(afterRestart.workspace.projects[0].tickets[0].title, "Edited by Bob");
    assert.equal((await request("bob")).status, 403);
    assert.equal((await membership("alice", second.me.id, true)).status, 200);
    assert.equal((await request("bob")).status, 200);
  } finally {
    await stop();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
