import { TEMPLATES } from "./access.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import type { DB } from "./db/client.ts";
import { addUser, deleteEmployee, getEmployee, Invalid, updateEmployee, updateUserEmail } from "./admin.ts";
import { emailLogin, login, sessionActor, personSession } from "./auth.ts";
import { callbackUrl, finishGoogle, startGoogle, testSignInAllowed } from "./google.ts";
import { Forbidden, type Actor } from "./access.ts";
import { DEMO } from "./seed.ts";
import { seededDb } from "./test-db.ts";

const P = "demo", NOW = Date.parse("2026-12-12T15:00:00Z");
const manager: Actor = { kind: "user", userId: "user-jordan-kim", propertyId: P, role: "manager" };
const owner: Actor = { kind: "user", userId: "user-alex-morgan", propertyId: P, role: "owner" };
const config = { clientId: "our-client", clientSecret: "secret" };
const good = { iss: "https://accounts.google.com", aud: "our-client", exp: NOW / 1000 + 3600, nonce: "n1", email: "Maria@Gmail.com", email_verified: true };

// Google's token endpoint, answering with these claims.
const google = (claims: object, status = 200) => {
  const id_token = ["h", Buffer.from(JSON.stringify(claims)).toString("base64url"), "s"].join(".");
  return vi.fn(async (...[]: Parameters<typeof fetch>) => Response.json({ id_token }, { status }));
};
const finish = (claims: object, status?: number) =>
  finishGoogle(config, { code: "c", redirectUri: "http://localhost:3030/cb", nonce: "n1", verifier: "v" }, google(claims, status), NOW);

afterEach(() => vi.unstubAllEnvs());

describe("Google's answer", () => {
  it("gives the verified email of a Gmail or work account", async () => {
    expect(await finish(good)).toBe("maria@gmail.com");
    expect(await finish({ ...good, email: "maria@demo.test", hd: "hotel.example" })).toBe("maria@demo.test");
  });

  it.each([
    ["an unverified email", { email_verified: false }],
    ["another app's sign-in", { aud: "someone-else" }],
    ["another browser's sign-in", { nonce: "n2" }],
    ["an expired sign-in", { exp: NOW / 1000 - 1 }],
    ["another issuer", { iss: "https://evil.example" }],
    ["a non-Google mailbox", { email: "maria@yahoo.com" }],
    ["a lookalike domain", { email: "maria@notgmail.com" }],
  ])("refuses %s", async (_, change) => {
    await expect(finish({ ...good, ...change })).rejects.toThrow();
  });

  it("refuses when Google says no", async () => {
    await expect(finish(good, 400)).rejects.toThrow(/refused/);
  });
});

describe("starting a sign-in", () => {
  it("sends state, nonce and a PKCE challenge, and keeps the verifier to ourselves", async () => {
    const { url, flow } = startGoogle("our-client", "http://localhost:3030/cb");
    const q = new URL(url).searchParams;
    expect(Object.fromEntries(q)).toMatchObject({ client_id: "our-client", state: flow.state, nonce: flow.nonce, scope: "openid email",
      code_challenge: createHash("sha256").update(flow.verifier).digest("base64url"), code_challenge_method: "S256" });
    expect(url).not.toContain(flow.verifier);
    expect(new Set(Object.values(flow)).size).toBe(3);
  });

  it("uses only the configured address in production", async () => {
    expect(callbackUrl("localhost:3030")).toBe("http://localhost:3030/api/auth/google/callback");
    vi.stubEnv("NODE_ENV", "production");
    await expect((async () => callbackUrl("evil.example"))()).rejects.toThrow(/APP_URL/);
    vi.stubEnv("APP_URL", "https://clock.example.com/");
    expect(callbackUrl("evil.example")).toBe("https://clock.example.com/api/auth/google/callback");
  });

  it("offers the test sign-in only while developing without a key", async () => {
    expect(testSignInAllowed()).toBe(true);
    vi.stubEnv("GOOGLE_CLIENT_ID", "x"); vi.stubEnv("GOOGLE_CLIENT_SECRET", "y");
    expect(testSignInAllowed()).toBe(false);
    vi.stubEnv("GOOGLE_CLIENT_ID", ""); vi.stubEnv("NODE_ENV", "production");
    expect(testSignInAllowed()).toBe(false);
  });
});

describe("who gets in", () => {
  let db: DB;
  beforeEach(async () => {
    db = await seededDb();
    await db.update("employees", "emp-maria-lopez", { email: "maria@gmail.com" });
  });

  it("lets a person in as themselves, never as staff", async () => {
    const r = (await emailLogin(db, "Maria@gmail.com", NOW))!;
    expect(r.kind).toBe("person");
    expect(await personSession(db, r.token, NOW)).toEqual({ firstName: "Maria", actor: { kind: "employee", employeeId: "emp-maria-lopez", propertyId: P } });
    expect(await sessionActor(db, r.token, NOW)).toBeNull();
    expect(await personSession(db, r.token, NOW + 13 * 3600_000)).toBeNull(); // expired
  });

  it("lets staff in with their role, never as a person", async () => {
    const r = (await emailLogin(db, DEMO.owner.email, NOW))!;
    expect(r.kind).toBe("staff");
    expect(await sessionActor(db, r.token, NOW)).toMatchObject({ actor: { role: "owner" } });
    expect(await personSession(db, r.token, NOW)).toBeNull();
  });

  it("turns away unknown, empty and deleted people", async () => {
    expect(await emailLogin(db, "stranger@gmail.com", NOW)).toBeNull();
    expect(await emailLogin(db, "", NOW)).toBeNull();
    await db.update("users", "user-jordan-kim", { active: false });
    expect(await emailLogin(db, DEMO.manager.email, NOW)).toBeNull();
  });

  it("signs a person out the moment they're deleted", async () => {
    const { token } = (await emailLogin(db, "maria@gmail.com", NOW))!;
    await deleteEmployee(db, manager, "emp-maria-lopez", NOW);
    expect(await personSession(db, token, NOW)).toBeNull();
    expect(await emailLogin(db, "maria@gmail.com", NOW)).toBeNull();
  });

  it("signs the old account out when a manager changes a person's email", async () => {
    const { token } = (await emailLogin(db, "maria@gmail.com", NOW))!;
    const e = await getEmployee(db, manager, "emp-maria-lopez");
    await updateEmployee(db, manager, e.id, { ...e, phone: "555-0100" });
    expect(await personSession(db, token, NOW)).not.toBeNull(); // other changes don't
    await updateEmployee(db, manager, e.id, { ...e, email: "maria.new@gmail.com" });
    expect(await personSession(db, token, NOW)).toBeNull();
  });

  it("a session belongs to exactly one person", async () => {
    const row = { id: "x", expiresAt: NOW };
    await expect(db.insert("sessions", row)).rejects.toThrow();
    await expect(db.insert("sessions", { ...row, userId: "user-jordan-kim", employeeId: "emp-maria-lopez" })).rejects.toThrow();
  });

  it("managers can be added without a password, for Google only", async () => {
    await addUser(db, owner, { name: "Kai Ito", email: "kai@gmail.com", access: TEMPLATES.Manager, workerTypes: null });
    expect(await emailLogin(db, "kai@gmail.com", NOW)).toMatchObject({ kind: "staff" });
    expect((await login(db, "kai@gmail.com", "", NOW)).ok).toBe(false);
  });

  it("only the owner changes a staff email, and it can't be taken", async () => {
    const { token } = (await emailLogin(db, DEMO.manager.email, NOW))!;
    await expect((async () => updateUserEmail(db, manager, "user-alex-morgan", "me@gmail.com"))()).rejects.toThrow(Forbidden);
    await expect((async () => updateUserEmail(db, owner, "user-jordan-kim", "maria@gmail.com"))()).rejects.toThrow(Invalid);
    await updateUserEmail(db, owner, "user-jordan-kim", "Jordan@gmail.com");
    expect(await sessionActor(db, token, NOW)).toBeNull();
    expect(await emailLogin(db, "jordan@gmail.com", NOW)).toMatchObject({ kind: "staff" });
  });
});
