// OAuth endpoints for the Claude connector. vercel.json maps the public paths here:
//   /.well-known/oauth-authorization-server   -> ?op=as
//   /.well-known/oauth-protected-resource...  -> ?op=pr
//   /oauth/register                           -> ?op=register   (dynamic client registration)
//   /oauth/approve                            -> ?op=approve    (called by /oauth/authorize page)
//   /oauth/token                              -> ?op=token
import { json } from "../lib/core.js";
import { sign, read, allowedRedirect, pkceOk, userFromBoardSession, stillActive, issueCode, issueTokens } from "../lib/auth.js";

const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version", "access-control-allow-methods": "GET, POST, OPTIONS" };
const out = (status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...cors, ...extra } });
const oauthErr = (error, description, status = 400) => out(status, { error, error_description: description });

export function base(request) {
  const u = new URL(request.url);
  const host = request.headers.get("x-forwarded-host") || u.host;
  return `https://${host}`;
}

function metadata(request, op) {
  const b = base(request);
  if (op === "pr") return out(200, { resource: `${b}/mcp`, authorization_servers: [b], bearer_methods_supported: ["header"], scopes_supported: ["board"], resource_name: "Soonest customer success board" });
  return out(200, {
    issuer: b,
    authorization_endpoint: `${b}/oauth/authorize`,
    token_endpoint: `${b}/oauth/token`,
    registration_endpoint: `${b}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["board"]
  });
}

async function body(request) {
  const t = await request.text();
  if ((request.headers.get("content-type") || "").includes("json")) { try { return JSON.parse(t || "{}"); } catch { return {}; } }
  return Object.fromEntries(new URLSearchParams(t));
}

// Client ids are signed records of the allowed redirect URLs, so nothing needs storing.
export function clientFromId(id) { return read("k", id); }

async function register(request) {
  const b = await body(request);
  const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.map(String) : [];
  if (!uris.length) return oauthErr("invalid_redirect_uri", "redirect_uris is required");
  const bad = uris.find(u => !allowedRedirect(u));
  if (bad) return oauthErr("invalid_redirect_uri", `This board only connects to Claude. Not allowed: ${bad}`);
  const name = String(b.client_name || "Claude").slice(0, 80);
  const client_id = sign("k", { r: uris, n: name });
  return out(201, {
    client_id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none"
  });
}

// The authorize page posts the OAuth request plus the teammate's board session.
async function approve(request) {
  const b = await body(request);
  const client = clientFromId(b.client_id);
  if (!client) return out(400, { error: "This connection request isn't valid. Start again from Claude." });
  if (!client.r.includes(b.redirect_uri)) return out(400, { error: "The return address doesn't match. Start again from Claude." });
  if (b.response_type !== "code" || !b.code_challenge || (b.code_challenge_method || "plain") !== "S256")
    return out(400, { error: "Claude's request is missing its security check (PKCE). Start again from Claude." });
  const user = await userFromBoardSession(String(b.session || ""));
  if (!user) return out(403, { error: "Sign in to the board with your Soonest Google account (@getsoonest.com or @soonest.io) first." });
  const back = new URL(b.redirect_uri);
  if (b.deny) {
    back.searchParams.set("error", "access_denied");
  } else {
    back.searchParams.set("code", issueCode({ ...user, cid: b.client_id, ru: b.redirect_uri, cc: b.code_challenge }));
  }
  if (b.state) back.searchParams.set("state", String(b.state));
  return out(200, { redirect: back.toString(), name: user.name, email: user.email });
}

async function token(request) {
  const b = await body(request);
  if (b.grant_type === "authorization_code") {
    const c = read("c", b.code);
    if (!c) return oauthErr("invalid_grant", "The sign-in code is invalid or expired. Try connecting again.");
    if (b.redirect_uri && b.redirect_uri !== c.ru) return oauthErr("invalid_grant", "redirect_uri doesn't match");
    if (b.client_id && b.client_id !== c.cid) return oauthErr("invalid_grant", "client_id doesn't match");
    if (!pkceOk(b.code_verifier, c.cc)) return oauthErr("invalid_grant", "PKCE check failed");
    return out(200, issueTokens(c));
  }
  if (b.grant_type === "refresh_token") {
    const r = read("r", b.refresh_token);
    if (!r) return oauthErr("invalid_grant", "Sign-in expired. Reconnect the board in Claude.");
    const active = await stillActive(r.sub);
    if (active === false) return oauthErr("invalid_grant", "This account no longer has access to the board.");
    if (active === null) return oauthErr("temporarily_unavailable", "Couldn't check access right now. Try again shortly.", 503);
    return out(200, issueTokens(r));
  }
  return oauthErr("unsupported_grant_type", "Use authorization_code or refresh_token");
}

export function OPTIONS() { return new Response(null, { status: 204, headers: cors }); }

export async function GET(request) {
  const op = new URL(request.url).searchParams.get("op");
  if (op === "as" || op === "pr") return metadata(request, op);
  return out(405, { error: "Use POST" });
}

export async function POST(request) {
  if (!process.env.SUPABASE_SECRET_KEY && !process.env.MCP_TOKEN_SECRET) return out(500, { error: "The connector isn't configured yet (SUPABASE_SECRET_KEY missing)." });
  const op = new URL(request.url).searchParams.get("op");
  if (op === "register") return register(request);
  if (op === "approve") return approve(request);
  if (op === "token") return token(request);
  return out(404, { error: "Not found" });
}
