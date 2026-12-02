"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID, timingSafeEqual } = require("node:crypto");
const { createLocalAuth } = require("./local-auth");
const { createOidc } = require("./oidc");
const { initialWorkspace, cleanWorkspace, idPattern } = require("./workspace");

const mode = process.env.CARDLOFT_AUTH_MODE || "proxy";
if (!["proxy", "local"].includes(mode)) throw new Error("CARDLOFT_AUTH_MODE must be proxy or local.");
const admins = new Set((process.env.CARDLOFT_TEAM_ADMINS || "").split(",").map(name => name.trim()).filter(Boolean));
const digest = value => createHash("sha256").update(value).digest();
let expected;
if (mode === "proxy") {
  const filename = process.env.CARDLOFT_PROXY_KEY_FILE;
  const secret = filename ? fs.readFileSync(filename, "utf8").trim() : process.env.CARDLOFT_PROXY_KEY || "";
  if (secret.length < 32) throw new Error("CARDLOFT_PROXY_KEY must be at least 32 characters.");
  expected = digest(secret);
}
const dataDir = process.env.CARDLOFT_DATA_DIR || "/var/lib/cardloft";
const dataPath = path.join(dataDir, "team.json");
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
let store;
try {
  store = JSON.parse(fs.readFileSync(dataPath, "utf8"));
  if ((store.mode || "proxy") !== mode) {
    throw new Error("The existing Cardloft volume belongs to another authentication mode.");
  }
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  store = { mode, revision: 0, workspace: initialWorkspace(), members: [] };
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

const local = mode === "local" ? createLocalAuth(() => store, commit) : null;
const oidc = local && createOidc(local.signInWithSso);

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

function isAdmin(member) {
  return local ? local.isAdmin(member) : admins.has(member.username);
}

function memberView(member, includeMapping = false) {
  const mapping = local?.mappingFor(member);
  return {
    ...member, admin: isAdmin(member),
    ...(local ? { pending: local.pending(member) && !mapping?.subject } : {}),
    ...(includeMapping && local ? {
      email: mapping?.email || "", expectedSsoUsername: mapping?.username || "",
      ssoUsername: mapping?.observedUsername || "", ssoLinked: Boolean(mapping?.subject)
    } : {})
  };
}

function answer(response, status, body, type = "application/json; charset=utf-8") {
  response.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(type.startsWith("application/json") ? JSON.stringify(body) : body);
}

function snapshot(response, member, extra = {}) {
  answer(response, 200, {
    me: memberView(member, true),
    members: store.members.map(entry => memberView(entry, isAdmin(member) || entry.id === member.id)),
    workspace: store.workspace,
    revision: store.revision,
    ...extra
  });
}

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function bodyOf(request, max = 2 * 1024 * 1024) {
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
  .replace("<head>", `<head>\n  <meta name="cardloft-mode" content="team">\n  <meta name="cardloft-auth" content="${mode}">${oidc ? '\n  <meta name="cardloft-sso" content="enabled">' : ""}`);
const assets = new Map([
  ["/", [index, "text/html; charset=utf-8"]],
  ["/index.html", [index, "text/html; charset=utf-8"]],
  ["/app.css", [fs.readFileSync(path.join(__dirname, "web/app.css")), "text/css; charset=utf-8"]],
  ["/app.js", [fs.readFileSync(path.join(__dirname, "web/app.js")), "text/javascript; charset=utf-8"]]
]);

function jsonMutation(request) {
  return request.headers["x-cardloft-request"] === "1" &&
    request.headers["content-type"]?.split(";")[0] === "application/json";
}

const authPaths = new Set(["/api/auth/login", "/api/auth/activate", "/api/auth/logout", "/api/auth/password"]);

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost");
    const reading = request.method === "GET" || request.method === "HEAD";
    const asset = reading && assets.get(url.pathname);
    if (local && asset) return answer(response, 200, asset[0], asset[1]);
    if (oidc && await oidc(request, response, url)) return;

    if (local && request.method === "POST" && authPaths.has(url.pathname)) {
      if (!jsonMutation(request)) return answer(response, 403, { error: "A same-origin request is required." });
      if (url.pathname === "/api/auth/logout") {
        const member = local.currentMember(request);
        if (member && request.headers["x-cardloft-editing-user"] !== member.id) {
          return answer(response, 403, { error: "A matching team session is required." });
        }
        local.logout(request, response);
        return answer(response, 200, {});
      }
      if (url.pathname === "/api/auth/password") {
        const member = local.currentMember(request);
        if (!member || request.headers["x-cardloft-editing-user"] !== member.id) {
          return answer(response, 403, { error: "A matching team session is required." });
        }
        await local.changePassword(request, response, member, await bodyOf(request, 4096));
        return snapshot(response, member);
      }
      const member = await local.verify(response, await bodyOf(request, 4096), url.pathname === "/api/auth/activate");
      return snapshot(response, member);
    }

    const identity = local ? null : getIdentity(request);
    const member = local ? local.currentMember(request) : identity && register(identity);
    if (!member) return answer(response, local ? 401 : 403, { error: "Authenticated team access is required." });

    if (reading) {
      if (url.pathname === "/api/team" && request.method === "GET") return snapshot(response, member);
      if (asset) return answer(response, 200, asset[0], asset[1]);
      return answer(response, 404, { error: "Not found." });
    }

    const editingWorkspace = request.method === "PUT" && url.pathname === "/api/team/workspace";
    const memberPath = request.method === "PATCH" && url.pathname.match(/^\/api\/team\/members\/([\w-]{1,128})$/);
    const creatingMember = local && request.method === "POST" && url.pathname === "/api/team/members";
    const resetPath = local && request.method === "POST" && url.pathname.match(/^\/api\/team\/members\/([\w-]{1,128})\/setup-code$/);
    const mappingPath = oidc && request.method === "PATCH" && url.pathname.match(/^\/api\/team\/members\/([\w-]{1,128})\/sso$/);
    if (!editingWorkspace && !memberPath && !creatingMember && !resetPath && !mappingPath) {
      return answer(response, 404, { error: "Not found." });
    }
    if (!jsonMutation(request) || request.headers["x-cardloft-editing-user"] !== member.id) {
      return answer(response, 403, { error: "A matching team session is required." });
    }
    if (!editingWorkspace && !isAdmin(member)) {
      return answer(response, 403, { error: "A team administrator is required." });
    }

    const body = await bodyOf(request, editingWorkspace ? undefined : 4096);
    if (!getMember(member.id)?.active || (local && local.currentMember(request)?.id !== member.id)) {
      return answer(response, 403, { error: "Your workspace access has ended." });
    }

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

    if (creatingMember) return snapshot(response, member, { setup: local.createMember(oidc ? body : { username: body?.username }) });
    const target = getMember((memberPath || resetPath || mappingPath)[1]);
    if (!target) return answer(response, 404, { error: "Member not found." });
    if (mappingPath) {
      local.mapMember(target, body);
      return snapshot(response, member);
    }
    if (target.id === member.id || isAdmin(target)) {
      return answer(response, 422, { error: "This membership change is not allowed." });
    }
    if (resetPath) return snapshot(response, member, { setup: local.resetMember(target) });
    if (typeof body?.active !== "boolean") {
      return answer(response, 422, { error: "This membership change is not allowed." });
    }
    const members = store.members.map(item => item.id === target.id ? { ...item, active: body.active } : item);
    const auth = local && !body.active ? local.revokeMemberSessions(store, target.id) : store.auth;
    commit({ ...store, members, ...(auth ? { auth } : {}) });
    return snapshot(response, member);
  } catch (error) {
    if (!error.status) console.error(error);
    if (!response.headersSent) answer(response, error.status || 500, { error: error.status ? error.message : "Unable to save workspace." });
  }
});
server.listen(Number(process.env.PORT || 8080), "0.0.0.0", () => {
  console.log(`Cardloft Team listening on port ${server.address().port}`);
});
