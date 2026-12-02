"use strict";

const fs = require("node:fs");
const { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } = require("node:crypto");
const { promisify } = require("node:util");

const derive = promisify(scrypt);
const work = { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 };
const sessionLifetime = 24 * 60 * 60 * 1000;
const setupLifetime = 24 * 60 * 60 * 1000;
const minPasswordLength = 12;
const cookieName = "__Host-cardloft_session";
const usernamePattern = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const randomKey = () => randomBytes(32).toString("base64url");
const hexHash = value => createHash("sha256").update(value).digest("hex");
const matches = (a, b) => timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
const emailOf = value => typeof value === "string" && value.length <= 254 ? value.trim().toLowerCase() : "";
const emailPattern = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const usernameOf = value => typeof value === "string" && value.length <= 80 ? value.trim().toLowerCase() : "";
const validPassword = value => typeof value === "string" && value.length <= 128;
const validKey = value => typeof value === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(value);
const cookie = (value, maxAge) =>
  `${cookieName}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;

class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readKey(filename) {
  if (!filename) return null;
  const key = fs.readFileSync(filename, "utf8").trim();
  if (!validKey(key)) throw new Error("A setup key file must contain one random key of at least 32 characters.");
  return key;
}

async function hashPassword(password, salt = randomBytes(16).toString("hex")) {
  const hash = await derive(password, Buffer.from(salt, "hex"), 32, work);
  return { salt, hash: hash.toString("hex") };
}

function createLocalAuth(getStore, commit) {
  const adminUsername = usernameOf(process.env.CARDLOFT_LOCAL_ADMIN || "admin");
  if (!usernamePattern.test(adminUsername)) throw new Error("Invalid CARDLOFT_LOCAL_ADMIN username.");
  let store = getStore();
  if (!store.auth) {
    const initialKey = readKey(process.env.CARDLOFT_SETUP_KEY_FILE);
    if (!initialKey) throw new Error("Set CARDLOFT_SETUP_KEY_FILE to activate the first Cardloft administrator.");
    const admin = { id: randomUUID(), username: adminUsername, active: true };
    const account = { id: admin.id, password: null, setup: setupRecord(initialKey) };
    commit({
      ...store, mode: "local", members: [admin],
      auth: { adminId: admin.id, accounts: [account], sessions: [], lastAdminReset: null }
    });
    store = getStore();
  }

  const resetKey = readKey(process.env.CARDLOFT_ADMIN_RESET_KEY_FILE);
  if (resetKey && hexHash(resetKey) !== store.auth.lastAdminReset) {
    const setup = setupRecord(resetKey);
    const auth = replaceCredentials(store.auth, store.auth.adminId, null, setup);
    commit({ ...store, auth: { ...auth, lastAdminReset: setup.hash } });
  }

  const attempts = new Map();
  const attemptWindow = 5 * 60 * 1000;
  let activeHashes = 0;

  function checkAttempts(username) {
    const now = Date.now();
    if (attempts.size >= 1000) {
      for (const [key, attempt] of attempts) if (attempt.until <= now) attempts.delete(key);
    }
    const key = attempts.size < 1000 || attempts.has(username) ? username : "";
    let attempt = attempts.get(key);
    if (!attempt || attempt.until <= now) {
      attempt = { until: now + attemptWindow, count: 0 };
      attempts.set(key, attempt);
    }
    if (attempt.count >= 8 || activeHashes >= 2) {
      throw new AuthError(429, "Too many sign-in attempts. Try again shortly.");
    }
    attempt.count += 1;
  }

  function isAdmin(member) {
    return member.id === getStore().auth.adminId;
  }

  function pending(member) {
    return !getStore().auth.accounts.find(account => account.id === member.id)?.password;
  }

  function setupRecord(key) {
    return { hash: hexHash(key), expires: Date.now() + setupLifetime };
  }

  function replaceCredentials(auth, id, password, setup) {
    return {
      ...auth,
      accounts: auth.accounts.map(account => account.id === id ? { ...account, password, setup } : account),
      sessions: auth.sessions.filter(session => session.id !== id)
    };
  }

  function sessionKey(request) {
    const value = request.headers.cookie?.split(";").map(part => part.trim())
      .find(part => part.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
    return validKey(value) ? hexHash(value) : null;
  }

  function currentMember(request) {
    const state = getStore();
    const key = sessionKey(request);
    if (!key) return null;
    const match = state.auth.sessions.find(session => session.key === key && session.expires > Date.now());
    return match ? state.members.find(member => member.id === match.id && member.active) || null : null;
  }

  function addSession(response, state, member, via = "password") {
    const key = randomKey();
    const now = Date.now();
    const remaining = state.auth.sessions.filter(session => session.expires > now);
    const oldest = remaining.filter(session => session.id === member.id).slice(0, -4);
    const sessions = remaining.filter(session => !oldest.includes(session));
    sessions.push({ key: hexHash(key), id: member.id, via, expires: now + sessionLifetime });
    commit({ ...state, auth: { ...state.auth, sessions } });
    response.setHeader("Set-Cookie", cookie(key, sessionLifetime / 1000));
    return member;
  }

  function credentials(body, activating) {
    const username = usernameOf(body?.username);
    if (!validPassword(body?.password) || (activating && body.password.length < minPasswordLength)) {
      throw new AuthError(400, "Enter a password between 12 and 128 characters.");
    }
    checkAttempts(username);
    const state = getStore();
    const member = state.members.find(entry => entry.username === username && entry.active);
    return { member, account: state.auth.accounts.find(entry => entry.id === member?.id) };
  }

  async function verify(response, body, activating) {
    const { member, account } = credentials(body, activating);
    const denied = activating ? "The username or setup code is invalid or expired." : "The username or password is incorrect.";
    if (activating && (!account?.setup || !validKey(body?.code) ||
        account.setup.expires <= Date.now() || !matches(hexHash(body.code), account.setup.hash))) {
      throw new AuthError(401, denied);
    }

    activeHashes += 1;
    let derived;
    try {
      const salt = activating ? undefined : (account?.password?.salt || "00000000000000000000000000000000");
      derived = await hashPassword(body.password, salt);
    } finally {
      activeHashes -= 1;
    }

    const state = getStore();
    if (!member || !state.members.some(entry => entry.id === member.id && entry.active) ||
        !state.auth.accounts.includes(account) ||
        (activating && account.setup.expires <= Date.now()) ||
        (!activating && (!account.password || !matches(derived.hash, account.password.hash)))) {
      throw new AuthError(401, denied);
    }

    attempts.delete(member.username);
    if (!activating) return addSession(response, state, member);
    const auth = replaceCredentials(state.auth, member.id, derived, null);
    return addSession(response, { ...state, auth }, member);
  }

  async function changePassword(request, response, member, body) {
    if (!validPassword(body?.current) || !validPassword(body?.password) || body.password.length < minPasswordLength) {
      throw new AuthError(400, "Enter your current password and a new password of 12–128 characters.");
    }
    checkAttempts(member.username);
    const account = getStore().auth.accounts.find(entry => entry.id === member.id);
    if (!account?.password || currentMember(request)?.id !== member.id) {
      throw new AuthError(403, "Your workspace access has ended.");
    }
    activeHashes += 1;
    let password;
    try {
      const derived = await hashPassword(body.current, account.password.salt);
      if (!matches(derived.hash, account.password.hash)) throw new AuthError(401, "The current password is incorrect.");
      password = await hashPassword(body.password);
    } finally {
      activeHashes -= 1;
    }

    const state = getStore();
    if (currentMember(request)?.id !== member.id || !state.auth.accounts.includes(account)) {
      throw new AuthError(403, "Your workspace access has ended.");
    }
    attempts.delete(member.username);
    const auth = replaceCredentials(state.auth, member.id, password, null);
    return addSession(response, { ...state, auth }, member);
  }

  function logout(request, response) {
    const state = getStore();
    const sessions = state.auth.sessions.filter(session => session.key !== sessionKey(request));
    if (sessions.length !== state.auth.sessions.length) commit({ ...state, auth: { ...state.auth, sessions } });
    response.setHeader("Set-Cookie", cookie("", 0));
  }

  function mappingFrom(body, state, memberId) {
    const email = emailOf(body?.email);
    const username = typeof body?.ssoUsername === "string" ? body.ssoUsername.trim() : "";
    if (!body?.email && !username) return null;
    if (!emailPattern.test(email) || username.length > 150) {
      throw new AuthError(422, "Enter a valid email for the SSO mapping.");
    }
    if (state.auth.accounts.some(account => account.id !== memberId && account.sso?.email === email)) {
      throw new AuthError(409, "That email is already mapped to a Cardloft account.");
    }
    return { email, username };
  }

  function mappingFor(member) {
    const account = getStore().auth.accounts.find(entry => entry.id === member.id);
    return account?.sso || null;
  }

  function mapMember(member, body) {
    const state = getStore();
    const account = state.auth.accounts.find(entry => entry.id === member.id);
    const sso = mappingFrom(body, state, member.id);
    if (account.sso?.email === sso?.email && account.sso?.username === sso?.username) return;
    const accounts = state.auth.accounts.map(entry => entry.id === member.id ? { ...entry, sso } : entry);
    const sessions = state.auth.sessions.filter(session => session.id !== member.id || session.via !== "sso");
    commit({ ...state, auth: { ...state.auth, accounts, sessions } });
  }

  function signInWithSso(response, profile) {
    const email = emailOf(profile.email);
    const username = typeof profile.preferred_username === "string" ? profile.preferred_username : "";
    if (profile.email_verified !== true || !emailPattern.test(email) || !username || username.length > 150) {
      throw new AuthError(403, "A verified SSO identity is required.");
    }
    const state = getStore();
    const account = state.auth.accounts.find(entry => entry.sso?.email === email);
    const member = state.members.find(entry => entry.id === account?.id && entry.active);
    const elsewhere = state.auth.accounts.some(entry => entry.id !== account?.id && entry.sso?.subject === profile.sub && entry.sso?.issuer === profile.iss);
    if (!member || elsewhere || (account.sso.username && account.sso.username !== username) ||
        (account.sso.subject && (account.sso.subject !== profile.sub || account.sso.issuer !== profile.iss))) {
      throw new AuthError(403, "This SSO identity is not mapped to an active Cardloft user.");
    }
    const sso = { ...account.sso, subject: profile.sub, issuer: profile.iss, observedUsername: username };
    const accounts = state.auth.accounts.map(entry => entry.id === member.id ? { ...entry, sso } : entry);
    return addSession(response, { ...state, auth: { ...state.auth, accounts } }, member, "sso");
  }

  function createMember(body) {
    const username = usernameOf(body?.username);
    if (!usernamePattern.test(username)) {
      throw new AuthError(422, "Use 1–80 letters, digits, periods, hyphens or underscores for the username.");
    }
    const state = getStore();
    if (state.members.some(member => member.username === username)) {
      throw new AuthError(409, "This username already exists.");
    }

    const member = { id: randomUUID(), username, active: true };
    const code = randomKey();
    const setup = setupRecord(code);
    const sso = mappingFrom(body, state, member.id);
    const accounts = state.auth.accounts.concat({ id: member.id, password: null, setup, sso });
    commit({ ...state, members: state.members.concat(member), auth: { ...state.auth, accounts } });
    return { username, code, expires: setup.expires };
  }

  function resetMember(member) {
    const state = getStore();
    if (!member.active) throw new AuthError(422, "Restore access before issuing a setup code.");
    const code = randomKey();
    const setup = setupRecord(code);
    commit({ ...state, auth: replaceCredentials(state.auth, member.id, null, setup) });
    return { username: member.username, code, expires: setup.expires };
  }

  function revokeMemberSessions(state, id) {
    return { ...state.auth, sessions: state.auth.sessions.filter(session => session.id !== id) };
  }

  return {
    isAdmin, pending, currentMember, verify, changePassword, logout, createMember, resetMember,
    revokeMemberSessions, mappingFor, mapMember, signInWithSso
  };
}

module.exports = { createLocalAuth };
