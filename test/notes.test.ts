import { SELF, env } from "cloudflare:test";
import { AUTH_COOKIE, signToken } from "../src/auth";
import { getMonth } from "../src/month";

// vitest.config.ts injects this as the PASSCODE binding; tests sign their own
// cookie instead of going through the passcode route.
const TEST_PASSCODE = "test-secret";

async function authedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Cookie", `${AUTH_COOKIE}=${await signToken("owner", TEST_PASSCODE)}`);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");

  return SELF.fetch(`https://example.com${path}`, { ...init, headers });
}

function createNote(body: unknown): Promise<Response> {
  return authedFetch("/api/notes", { method: "POST", body: JSON.stringify(body) });
}

function patchNote(id: number, body: unknown): Promise<Response> {
  return authedFetch(`/api/notes/${id}`, { method: "PATCH", body: JSON.stringify(body) });
}

function deleteNote(id: number): Promise<Response> {
  return authedFetch(`/api/notes/${id}`, { method: "DELETE" });
}

function reorderNotes(body: unknown): Promise<Response> {
  return authedFetch("/api/notes/reorder", { method: "POST", body: JSON.stringify(body) });
}

interface StoredNote {
  id: number;
  name: string;
  date: string;
  comment: string;
  position: number;
}

async function storedNotes(): Promise<StoredNote[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, name, date, comment, position
       FROM notes
      WHERE deleted = 0
      ORDER BY position DESC, id DESC`,
  ).all<StoredNote>();

  return results;
}

async function countRows(table: "months" | "notes"): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS count FROM ${table}`).first<{
    count: number;
  }>();

  return row!.count;
}

beforeEach(async () => {
  // Storage is not isolated per test, so each test starts from empty tables.
  await env.DB.batch([
    env.DB.prepare("DELETE FROM debt_entries"),
    env.DB.prepare("DELETE FROM fixed_rows"),
    env.DB.prepare("DELETE FROM entries"),
    env.DB.prepare("DELETE FROM months"),
    env.DB.prepare("DELETE FROM templates"),
    env.DB.prepare("DELETE FROM settings"),
    env.DB.prepare("DELETE FROM notes"),
  ]);
});

describe("shared notes", () => {
  it("shows one note on every month without materializing either month", async () => {
    const response = await createNote({ name: "Remember", date: "2026-11-02" });
    expect(response.status).toBe(201);
    const created = (await response.json()) as { id: number };
    expect(created).toEqual({ id: expect.any(Number) });

    const nov = await getMonth(env, "2026-11");
    const dec = await getMonth(env, "2026-12");

    expect(nov.notes).toEqual([
      { kind: "note", id: created.id, name: "Remember", date: "2026-11-02", comment: "", position: 1 },
    ]);
    expect(dec.notes).toEqual(nov.notes);
    expect(nov.entries).toEqual([]);
    expect(nov.materialized).toBe(false);
    expect(dec.materialized).toBe(false);
    await expect(countRows("months")).resolves.toBe(0);
  });

  it("patches a note once and every month sees the change", async () => {
    const created = (await (
      await createNote({ name: "Remember", date: "2026-11-02" })
    ).json()) as { id: number };

    const response = await patchNote(created.id, {
      name: "Remember this",
      date: "2026-10-15",
      comment: "updated",
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      kind: "note",
      id: created.id,
      name: "Remember this",
      date: "2026-10-15",
      comment: "updated",
      position: 1,
    });

    const nov = await getMonth(env, "2026-11");
    expect(nov.notes).toEqual([
      { kind: "note", id: created.id, name: "Remember this", date: "2026-10-15", comment: "updated", position: 1 },
    ]);
    expect((await getMonth(env, "2026-12")).notes).toEqual(nov.notes);
  });

  it("deletes a note from every month", async () => {
    const created = (await (
      await createNote({ name: "Remember", date: "2026-11-02" })
    ).json()) as { id: number };

    const response = await deleteNote(created.id);

    expect(response.status).toBe(204);
    expect((await getMonth(env, "2026-11")).notes).toEqual([]);
    expect((await getMonth(env, "2026-12")).notes).toEqual([]);
    await expect(
      env.DB.prepare("SELECT deleted FROM notes WHERE id = ?").bind(created.id).first(),
    ).resolves.toEqual({ deleted: 1 });
  });

  it("reorders the shared list globally", async () => {
    const first = (await (
      await createNote({ name: "First", date: "2026-10-01" })
    ).json()) as { id: number };
    const second = (await (
      await createNote({ name: "Second", date: "2026-10-02" })
    ).json()) as { id: number };

    // Newest on top by default (position DESC).
    expect((await storedNotes()).map((note) => note.id)).toEqual([second.id, first.id]);

    const response = await reorderNotes({ ids: [second.id, first.id] });

    expect(response.status).toBe(204);
    expect((await storedNotes()).map((note) => note.id)).toEqual([first.id, second.id]);
    expect((await getMonth(env, "2026-12")).notes.map((note) => note.id)).toEqual([
      first.id,
      second.id,
    ]);
  });

  it("defaults an omitted date to today, regardless of the month being viewed", async () => {
    const today = new Date().toISOString().slice(0, 10);

    const response = await createNote({ name: "Remember" });

    expect(response.status).toBe(201);
    const view = await getMonth(env, "2020-01");
    expect(view.notes).toEqual([
      { kind: "note", id: expect.any(Number), name: "Remember", date: today, comment: "", position: 1 },
    ]);
  });

  it("rejects invalid note fields", async () => {
    for (const [body, code] of [
      [{}, "invalid_name"],
      [{ name: "  " }, "invalid_name"],
      [{ name: "Remember", date: "2026-02-30" }, "invalid_date"],
      [{ name: "Remember", date: "2026-2-01" }, "invalid_date"],
      [{ name: "Remember", comment: 3 }, "invalid_comment"],
    ] as const) {
      const response = await createNote(body);

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: code });
    }

    await expect(storedNotes()).resolves.toEqual([]);
  });

  it("rejects a reorder that is not exactly the live note set", async () => {
    const note = (await (
      await createNote({ name: "Remember", date: "2026-11-02" })
    ).json()) as { id: number };

    for (const ids of [[], [note.id, note.id], [note.id + 1]]) {
      const response = await reorderNotes({ ids });

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: "invalid_ids" });
    }
  });

  it("requires auth on note routes", async () => {
    const routes: [string, string, unknown][] = [
      ["/api/notes", "POST", { name: "Remember" }],
      ["/api/notes/1", "PATCH", { name: "Nope" }],
      ["/api/notes/1", "DELETE", undefined],
      ["/api/notes/reorder", "POST", { ids: [] }],
    ];

    for (const [path, method, body] of routes) {
      const response = await SELF.fetch(`https://example.com${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toEqual({ error: "unauthorized" });
    }
  });
});
