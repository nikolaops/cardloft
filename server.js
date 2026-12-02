"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID, timingSafeEqual } = require("node:crypto");
const { initialWorkspace, cleanWorkspace, idPattern } = require("./workspace");

const secret = process.env.CARDLOFT_PROXY_KEY_FILE
  ? fs.readFileSync(process.env.CARDLOFT_PROXY_KEY_FILE, "utf8").trim()
  : process.env.CARDLOFT_PROXY_KEY || "";
if (secret.length < 32) throw new Error("CARDLOFT_PROXY_KEY must be at least 32 characters.");

const admins = new Set((process.env.CARDLOFT_TEAM_ADMINS || "").split(",").map(name => name.trim()).filter(Boolean));
const digest = value => createHash("sha256").update(value).digest();
const expected = digest(secret);
const dataDir = process.env.CARDLOFT_DATA_DIR || "/var/lib/cardloft";
const dataPath = path.join(dataDir, "team.json");
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
let store;
try {
  store = JSON.parse(fs.readFileSync(dataPath, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  store = { revision: 0, workspace: initialWorkspace(), members: [] };
}

function commit(next) {
  const temporaryPath = path.join(dataDir, `.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(next), { flag: "wx", mode: 0o600, flush: true });
    fs.renameSync(temporaryPath, dataPath);
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  }
  store = next;
}

function getMember(id) {
  return store.members.find(member => member.id === id);
}

function getIdentity(request) {
  if (!timingSafeEqual(digest(request.headers["x-cardloft-proxy-key"] || ""), expected)) return null;
  const id = request.headers["x-cardloft-user-id"];
  const username = request.headers["x-cardloft-username"];
  if (typeof id !== "string" || !idPattern.test(id) || typeof username !== "string" ||
      !/^[^\s\x00-\x1f\x7f,]{1,150}$/u.test(username)) return null;
  return { id, username };
}

function register(identity) {
  const existing = getMember(identity.id);
  if (existing && !existing.active) return null;
  if (existing?.username === identity.username) return existing;
  const member = { ...identity, active: true };
  const members = store.members.filter(item => item.id !== member.id).concat(member);
  commit({ ...store, members });
  return member;
}

function memberView(member) {
  return { ...member, admin: admins.has(member.username) };
}

function answer(response, status, body, type = "application/json; charset=utf-8") {
  response.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(type.startsWith("application/json") ? JSON.stringify(body) : body);
}

function snapshot(response, member) {
  answer(response, 200, {
    me: memberView(member),
    members: store.members.map(memberView),
    workspace: store.workspace,
    revision: store.revision
  });
}

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function bodyOf(request) {
  const max = 2 * 1024 * 1024;
  if (Number(request.headers["content-length"]) > max) {
    throw new RequestError(413, "Workspace is too large.");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > max) {
      request.resume();
      throw new RequestError(413, "Workspace is too large.");
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RequestError(400, "Invalid JSON.");
  }
}

const index = fs.readFileSync(path.join(__dirname, "web/index.html"), "utf8")
  .replace("<head>", '<head>\n  <meta name="cardloft-mode" content="team">');
const assets = new Map([
  ["/", [index, "text/html; charset=utf-8"]],
  ["/index.html", [index, "text/html; charset=utf-8"]],
  ["/app.css", [fs.readFileSync(path.join(__dirname, "web/app.css")), "text/css; charset=utf-8"]],
  ["/app.js", [fs.readFileSync(path.join(__dirname, "web/app.js")), "text/javascript; charset=utf-8"]]
]);

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost");
    const identity = getIdentity(request);
    const member = identity && register(identity);
    if (!member) return answer(response, 403, { error: "Authenticated team access is required." });

    if (request.method === "GET" || request.method === "HEAD") {
      if (url.pathname === "/api/team" && request.method === "GET") return snapshot(response, member);
      const asset = assets.get(url.pathname);
      if (asset) return answer(response, 200, asset[0], asset[1]);
      return answer(response, 404, { error: "Not found." });
    }

    const editingWorkspace = request.method === "PUT" && url.pathname === "/api/team/workspace";
    const memberPath = request.method === "PATCH" && url.pathname.match(/^\/api\/team\/members\/([\w-]{1,128})$/);
    if (!editingWorkspace && !memberPath) return answer(response, 404, { error: "Not found." });
    if (request.headers["x-cardloft-request"] !== "1" ||
        request.headers["x-cardloft-editing-user"] !== member.id ||
        request.headers["content-type"]?.split(";")[0] !== "application/json") {
      return answer(response, 403, { error: "A matching team session is required." });
    }

    const body = await bodyOf(request);
    if (!getMember(member.id)?.active) return answer(response, 403, { error: "Your workspace access is suspended." });

    if (editingWorkspace) {
      if (body?.revision !== store.revision) {
        return answer(response, 409, { error: "The shared workspace has changed." });
      }
      let workspace;
      try {
        workspace = cleanWorkspace(body.workspace, store.workspace, member, store.members);
      } catch (error) {
        throw new RequestError(422, error.message);
      }
      commit({ ...store, workspace, revision: store.revision + 1 });
      return snapshot(response, member);
    }

    if (!admins.has(member.username)) return answer(response, 403, { error: "A team administrator is required." });
    const target = getMember(memberPath[1]);
    if (!target) return answer(response, 404, { error: "Member not found." });
    if (target.id === member.id || admins.has(target.username) || typeof body?.active !== "boolean") {
      return answer(response, 422, { error: "This membership change is not allowed." });
    }
    const members = store.members.map(item => item.id === target.id ? { ...item, active: body.active } : item);
    commit({ ...store, members });
    return snapshot(response, member);
  } catch (error) {
    if (!error.status) console.error(error);
    if (!response.headersSent) answer(response, error.status || 500, { error: error.status ? error.message : "Unable to save workspace." });
  }
});
server.listen(Number(process.env.PORT || 8080), "0.0.0.0", () => {
  console.log(`Cardloft Team listening on port ${server.address().port}`);
});
