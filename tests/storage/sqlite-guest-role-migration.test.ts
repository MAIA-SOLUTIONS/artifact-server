import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";

import {afterEach, beforeEach, describe, expect, test} from "vitest";

import {SqliteIdentityRepository} from "../../src/storage/sqlite-identity-repository.js";

const installationId = "local";

describe("guest role on an existing SQLite installation", () => {
  let directory: string;
  let databasePath: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "artifact-guest-role-"));
    databasePath = path.join(directory, "artifact-server.db");
  });

  afterEach(async () => {
    await rm(directory, {force: true, recursive: true});
  });

  test("SHR-008-B SHR-008-F: the role check is widened without losing a member, a binding, or a session", async () => {
    const database = new DatabaseSync(databasePath);
    database.exec(`
      CREATE TABLE installation_members (
        id TEXT PRIMARY KEY,
        installation_id TEXT NOT NULL,
        email TEXT NOT NULL,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('administrator', 'member')),
        status TEXT NOT NULL CHECK (status IN ('active', 'inactive')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (installation_id, email)
      );
      CREATE TABLE external_identities (
        provider TEXT NOT NULL,
        subject TEXT NOT NULL,
        member_id TEXT NOT NULL REFERENCES installation_members(id),
        email TEXT NOT NULL,
        bound_at TEXT NOT NULL,
        PRIMARY KEY (provider, subject),
        UNIQUE (provider, member_id)
      );
      CREATE TABLE application_sessions (
        id TEXT PRIMARY KEY,
        installation_id TEXT NOT NULL,
        member_id TEXT NOT NULL REFERENCES installation_members(id),
        token_digest TEXT NOT NULL UNIQUE,
        csrf_digest TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT
      );
      INSERT INTO installation_members VALUES
        ('member_owner', 'local', 'owner@example.test', 'Owner', 'administrator',
         'active', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
        ('member_old', 'local', 'old@example.test', 'Old', 'member',
         'inactive', '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z');
      INSERT INTO external_identities VALUES
        ('oidc:test', 'subject-owner', 'member_owner', 'owner@example.test',
         '2026-01-01T00:00:00.000Z');
      INSERT INTO application_sessions VALUES
        ('session_1', 'local', 'member_owner', 'digest_1', 'csrf_1',
         '2026-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z', NULL);
      PRAGMA user_version = 13;
    `);
    database.close();

    const repository = new SqliteIdentityRepository(databasePath);
    try {
      const members = await repository.listMembers(installationId);
      expect(members.map(({id, role, status}) => ({id, role, status}))).toEqual([
        {id: "member_owner", role: "administrator", status: "active"},
        {id: "member_old", role: "member", status: "inactive"},
      ]);
      const guest = await repository.admitMember({
        createdAt: "2026-02-01T00:00:00.000Z",
        displayName: "Greg",
        email: "greg@example.test",
        id: "member_greg",
        installationId,
        role: "guest",
      });
      expect(guest.role).toBe("guest");
      const session = await repository.findApplicationSession(
        installationId,
        "digest_1",
        "2026-06-01T00:00:00.000Z",
      );
      expect(session?.member.id).toBe("member_owner");
      expect(await repository.findMemberByExternalIdentity(
        installationId,
        "oidc:test",
        "subject-owner",
      )).toMatchObject({id: "member_owner"});
    } finally {
      repository.close();
    }

    const check = new DatabaseSync(databasePath, {readOnly: true});
    try {
      const foreignKeys = check.prepare("PRAGMA foreign_key_check").all();
      expect(foreignKeys).toEqual([]);
      const reopened = new SqliteIdentityRepository(databasePath);
      try {
        expect((await reopened.listMembers(installationId)).map(({role}) => role))
          .toEqual(["administrator", "member", "guest"]);
      } finally {
        reopened.close();
      }
    } finally {
      check.close();
    }
  });
});
