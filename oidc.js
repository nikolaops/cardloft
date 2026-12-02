"use strict";

const fs = require("node:fs");
const { randomBytes } = require("node:crypto");

const transactionCookie = "__Host-cardloft_oidc";
const duration = 5 * 60;
const authSecret = () => randomBytes(32).toString("base64url");

function httpsUrl(value, setting) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`Invalid ${setting} URL.`); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error(`${setting} must be an HTTPS URL without credentials, query or fragment.`);
  }
  return url;
}

function createOidc(onSignIn) {
  const issuer = process.env.CARDLOFT_OIDC_ISSUER;
  const clientId = process.env.CARDLOFT_OIDC_CLIENT_ID;
  const filename = process.env.CARDLOFT_OIDC_CLIENT_SECRET_FILE;
  const secret = filename ? fs.readFileSync(filename, "utf8").trim() : process.env.CARDLOFT_OIDC_CLIENT_SECRET;
  const redirectUri = process.env.CARDLOFT_OIDC_REDIRECT_URI;
  const requiredGroup = process.env.CARDLOFT_OIDC_REQUIRED_GROUP?.trim();
  if (!issuer && !clientId && !secret && !redirectUri) return null;
  if (!issuer || !clientId || !secret || !redirectUri) throw new Error("OIDC requires an issuer, client ID, client secret and callback URL.");
  const issuerUrl = httpsUrl(issuer, "CARDLOFT_OIDC_ISSUER");
  const callback = httpsUrl(redirectUri, "CARDLOFT_OIDC_REDIRECT_URI");
  if (callback.pathname !== "/api/auth/sso/callback") throw new Error("The OIDC callback path must be /api/auth/sso/callback.");
  const pending = new Map();
  let discovery;

  function provider() {
    if (!discovery) {
      discovery = import("openid-client").then(async oidc => ({
        oidc,
        config: await oidc.discovery(issuerUrl, clientId, {}, oidc.ClientSecretBasic(secret), {
          execute: [oidc.enableNonRepudiationChecks]
        })
      })).catch(error => {
        discovery = null;
        throw error;
      });
    }
    return discovery;
  }

  function setTransactionCookie(response, value, maxAge) {
    response.appendHeader("Set-Cookie",
      `${transactionCookie}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`);
  }

  function redirect(response, location) {
    response.writeHead(303, { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    response.end();
  }

  async function start(response) {
    const now = Date.now();
    for (const [key, attempt] of pending) if (attempt.expires <= now) pending.delete(key);
    if (pending.size >= 1000) return redirect(response, "/?sso=failed");
    const { oidc, config } = await provider();
    const verifier = oidc.randomPKCECodeVerifier();
    const challenge = await oidc.calculatePKCECodeChallenge(verifier);
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    if (pending.size >= 1000) return redirect(response, "/?sso=failed");
    const transaction = authSecret();
    pending.set(transaction, { verifier, state, nonce, expires: Date.now() + duration * 1000 });
    setTransactionCookie(response, transaction, duration);
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: callback.href,
      scope: "openid profile email",
      code_challenge: challenge, code_challenge_method: "S256",
      state, nonce
    });
    redirect(response, url.href);
  }

  async function finish(request, response, url) {
    const value = request.headers.cookie?.split(";").map(part => part.trim())
      .find(part => part.startsWith(transactionCookie + "="))?.slice(transactionCookie.length + 1);
    const transaction = pending.get(value);
    pending.delete(value);
    if (!transaction || transaction.expires <= Date.now()) return redirect(response, "/?sso=failed");
    try {
      const { oidc, config } = await provider();
      const current = new URL(callback);
      current.search = url.search;
      const tokens = await oidc.authorizationCodeGrant(config, current, {
        pkceCodeVerifier: transaction.verifier,
        expectedState: transaction.state,
        expectedNonce: transaction.nonce,
        idTokenExpected: true
      });
      const claims = tokens.claims();
      if (typeof claims?.sub !== "string" || !claims.sub || claims.sub.length > 255) {
        return redirect(response, "/?sso=failed");
      }
      const profile = claims.email && claims.preferred_username && typeof claims.email_verified === "boolean" &&
          (!requiredGroup || Array.isArray(claims.groups))
        ? claims : await oidc.fetchUserInfo(config, tokens.access_token, claims.sub);
      if (requiredGroup && (!Array.isArray(profile.groups) || !profile.groups.includes(requiredGroup))) {
        setTransactionCookie(response, "", 0);
        return redirect(response, "/?sso=failed");
      }
      onSignIn(response, { ...profile, sub: claims.sub, iss: issuerUrl.href });
      setTransactionCookie(response, "", 0);
      return redirect(response, "/");
    } catch {
      setTransactionCookie(response, "", 0);
      return redirect(response, "/?sso=failed");
    }
  }

  return async function handleOidc(request, response, url) {
    if (request.method !== "GET") return false;
    if (url.pathname === "/api/auth/sso/callback") {
      await finish(request, response, url);
    } else if (url.pathname === "/api/auth/sso") {
      try { await start(response); } catch { redirect(response, "/?sso=failed"); }
    } else {
      return false;
    }
    return true;
  };
}

module.exports = { createOidc };
