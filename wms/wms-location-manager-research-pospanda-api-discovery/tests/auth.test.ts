import { beforeEach, describe, expect, it } from "vitest";
import { openMemoryDatabase, type SqliteDatabase } from "../src/db/index.js";
import { migrate } from "../src/db/migrate.js";
import { AuthDataPurgeService, AuthService } from "../src/services/auth/index.js";
import { ValidationError } from "../src/db/validation.js";

describe("AuthService", () => {
  let db: SqliteDatabase;
  let auth: AuthService;

  beforeEach(() => {
    AuthService.clearAllSessionsForTests();
    db = openMemoryDatabase({ migrate: false });
    migrate(db);
    auth = new AuthService(db);
  });

  it("seeds default superuser and logs in", () => {
    const result = auth.login("admin", "admin");
    expect(result.user.username).toBe("admin");
    expect(result.user.role).toBe("superuser");
    expect(result.user.mustChangePassword).toBe(true);
  });

  it("rejects invalid credentials", () => {
    expect(() => auth.login("admin", "wrong")).toThrow(ValidationError);
  });

  it("superuser can create operator and list users", () => {
    const session = auth.login("admin", "admin");
    auth.createUser(session.token, {
      username: "op1",
      password: "pass1",
      displayName: "Operator One",
      role: "operator",
    });
    const users = auth.listUsers(session.token);
    expect(users.some((u) => u.username === "op1")).toBe(true);
  });

  it("operator cannot list users", () => {
    const superSession = auth.login("admin", "admin");
    auth.createUser(superSession.token, {
      username: "op2",
      password: "pass2",
      displayName: "Operator Two",
      role: "operator",
    });
    const opSession = auth.login("op2", "pass2");
    expect(() => auth.listUsers(opSession.token)).toThrow(ValidationError);
  });

  it("purge requires superuser", () => {
    const purge = new AuthDataPurgeService(db, auth);
    const superSession = auth.login("admin", "admin");
    const result = purge.purge(superSession.token, ["integration_logs"]);
    expect(result.domains).toEqual(["integration_logs"]);
  });
});
