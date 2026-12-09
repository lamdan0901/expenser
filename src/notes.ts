// Standalone notes: one shared list, independent of any month. Every month
// sheet displays the same rows, so creating, editing, deleting or reordering a
// note from any month changes the list everywhere. Notes never touch balances.
import { dateInYm, nextTopPosition } from "./month-utils";

/** A shared note row; `date` is the note's own day, not a month membership. */
export interface Note {
  kind: "note";
  id: number;
  name: string;
  date: string;
  comment: string;
  position: number;
}

export interface NewNote {
  name: string;
  date: string;
  comment: string;
}

/** Editable note fields; absent fields stay unchanged. */
export interface NotePatch {
  name?: string;
  date?: string;
  comment?: string;
  position?: number;
}

/** All live notes, newest position first. */
export async function listNotes(env: Env): Promise<Note[]> {
  const { results } = await env.DB.prepare(
    `SELECT 'note' AS kind, id, name, date, comment, position
       FROM notes
      WHERE deleted = 0
      ORDER BY position DESC, id DESC`,
  ).all<Note>();

  return results;
}

/** Inserts a note at the top of the shared list. */
export async function createNote(env: Env, input: NewNote): Promise<{ id: number }> {
  const { results: siblings } = await env.DB.prepare(
    "SELECT position FROM notes WHERE deleted = 0",
  ).all<{ position: number }>();

  const { meta } = await env.DB.prepare(
    `INSERT INTO notes (name, date, comment, position)
     VALUES (?, ?, ?, ?)`,
  )
    .bind(input.name, input.date, input.comment, nextTopPosition(siblings))
    .run();

  return { id: meta.last_row_id };
}

/** `POST /api/notes` — creates a note in the shared list. */
export async function handleCreateNote(request: Request, env: Env): Promise<Response> {
  const body = await readJsonObject(request);
  if (body === null) return error("invalid_body");

  const name = readName(body.name);
  if (name === null) return error("invalid_name");

  const date = readDate(body.date);
  if (date === null) return error("invalid_date");

  const comment = readComment(body.comment);
  if (comment === null) return error("invalid_comment");

  return Response.json(await createNote(env, { name, date, comment }), { status: 201 });
}

/** Updates the given fields on a live note; `null` when no row matched. */
export async function patchNote(
  env: Env,
  id: number,
  fields: NotePatch,
): Promise<Note | null> {
  const { meta } = await env.DB.prepare(
    `UPDATE notes
        SET name = COALESCE(?, name),
            date = COALESCE(?, date),
            comment = COALESCE(?, comment),
            position = COALESCE(?, position)
      WHERE id = ? AND deleted = 0`,
  )
    .bind(
      fields.name ?? null,
      fields.date ?? null,
      fields.comment ?? null,
      fields.position ?? null,
      id,
    )
    .run();

  if (meta.changes === 0) return null;

  return findNote(env, id);
}

/** Marks a live note as deleted; `false` when no row matched. */
export async function softDeleteNote(env: Env, id: number): Promise<boolean> {
  const { meta } = await env.DB.prepare(
    "UPDATE notes SET deleted = 1 WHERE id = ? AND deleted = 0",
  )
    .bind(id)
    .run();

  return meta.changes > 0;
}

/**
 * Rewrites positions to `index + 1` in the given id order. The list orders by
 * `position DESC`, so the last id becomes the top note: the frontend sends the
 * whole list bottom-up after a drag. `false` when `ids` is not exactly the set
 * of live notes.
 */
export async function reorderNotes(env: Env, ids: number[]): Promise<boolean> {
  const { results: rows } = await env.DB.prepare(
    "SELECT id FROM notes WHERE deleted = 0",
  ).all<{ id: number }>();

  const live = new Set(rows.map((row) => row.id));
  const unique = new Set(ids);
  if (unique.size !== ids.length || live.size !== ids.length || !ids.every((id) => live.has(id))) {
    return false;
  }

  await env.DB.batch(
    ids.map((id, index) =>
      env.DB.prepare("UPDATE notes SET position = ? WHERE id = ? AND deleted = 0").bind(
        index + 1,
        id,
      ),
    ),
  );

  return true;
}

/** `PATCH /api/notes/:id` — body carries only the fields being changed. */
export async function handlePatchNote(
  request: Request,
  env: Env,
  id: number,
): Promise<Response> {
  const body = await readJsonObject(request);
  if (body === null) return error("invalid_body");

  const existing = await findNote(env, id);
  if (existing === null) return error("not_found", 404);

  const fields: NotePatch = {};

  if ("name" in body) {
    const name = readName(body.name);
    if (name === null) return error("invalid_name");
    fields.name = name;
  }

  if ("date" in body) {
    const date = readPatchDate(body.date);
    if (date === null) return error("invalid_date");
    fields.date = date;
  }

  if ("comment" in body) {
    const comment = readComment(body.comment);
    if (comment === null) return error("invalid_comment");
    fields.comment = comment;
  }

  if ("position" in body) {
    const position = readPosition(body.position);
    if (position === null) return error("invalid_position");
    fields.position = position;
  }

  const updated = await patchNote(env, id, fields);
  return updated === null ? error("not_found", 404) : Response.json(updated);
}

/** `DELETE /api/notes/:id` — soft delete; the note leaves every month. */
export async function handleDeleteNote(env: Env, id: number): Promise<Response> {
  const deleted = await softDeleteNote(env, id);

  return deleted ? new Response(null, { status: 204 }) : error("not_found", 404);
}

/** `POST /api/notes/reorder` — body `{ids}`; ids arrive bottom-up. */
export async function handleReorderNotes(request: Request, env: Env): Promise<Response> {
  const body = await readJsonObject(request);
  if (body === null) return error("invalid_body");

  const ids = readIds(body.ids);
  if (ids === null) return error("invalid_ids");

  const reordered = await reorderNotes(env, ids);
  return reordered ? new Response(null, { status: 204 }) : error("invalid_ids");
}

/** A live note, or `null` when missing or deleted. */
async function findNote(env: Env, id: number): Promise<Note | null> {
  return env.DB.prepare(
    `SELECT 'note' AS kind, id, name, date, comment, position
       FROM notes
      WHERE id = ? AND deleted = 0`,
  )
    .bind(id)
    .first<Note>();
}

/** Trims a submitted name; `null` when absent, non-string or blank. */
function readName(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const name = value.trim();
  return name === "" ? null : name;
}

/**
 * An omitted date means today (UTC). A supplied date must be a real ISO day;
 * unlike entries it does not have to fall inside any month.
 */
function readDate(value: unknown): string | null {
  if (value === undefined) return new Date().toISOString().slice(0, 10);

  return readPatchDate(value);
}

/** A supplied date must be a real ISO day, independent of any month. */
function readPatchDate(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;

  return dateInYm(value, value.slice(0, 7)) ? value : null;
}

/** Positions are 1-based integers, matching `nextTopPosition`'s output. */
function readPosition(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** A reorder payload is a list of unique positive integer ids. */
function readIds(value: unknown): number[] | null {
  if (!Array.isArray(value) || !value.every(isId)) return null;

  return new Set(value).size === value.length ? value : null;
}

function isId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** `undefined` means "no comment"; only a string is accepted otherwise. */
function readComment(value: unknown): string | null {
  if (value === undefined) return "";
  return typeof value === "string" ? value : null;
}

function error(code: string, status = 400): Response {
  return Response.json({ error: code }, { status });
}

/** Parses a JSON object body; malformed or non-object bodies yield `null`. */
async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    if (typeof body === "object" && body !== null && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
  } catch {
    // Malformed JSON is a failed request, not a crash.
  }

  return null;
}
