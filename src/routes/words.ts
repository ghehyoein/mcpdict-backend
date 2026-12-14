import { Database } from "bun:sqlite";
import { Elysia, t } from "elysia";
import { existsSync } from "node:fs";
import traditionalToSimplified from "tongwen-dict/dist/t2s-char.json";

const simplified: Record<string, string> = traditionalToSimplified;
// Filter archives before merging entries from overlapping language points.
const visibleArchives = process.env.SHOW_ATLAS_WORDS === "true"
  ? "archives"
  : "(SELECT * FROM archives WHERE source <> '方音圖鑑')";
let db: Database;
function localWords() {
  if (!db) {
    const path = existsSync("wordlists.sqlite") ? "wordlists.sqlite" : "src/database/wordlists.sqlite";
    db = new Database(path, { readonly: true });
  }
  return db;
}

export const wordRoutes = new Elysia({ prefix: "/words" })
  .get("/tables", () => localWords().query(`SELECT point, source, count, metadata FROM ${visibleArchives} ORDER BY point, source`).all()
    .map(row => ({ ...row, metadata: JSON.parse(String(row.metadata)) })))
  .post("/search", ({ body }) => {
    const terms = body.text.trim().split(/\s+/).filter(Boolean);
    const clauses = terms.map(() => "instr(w.searchable, ?) > 0");
    const args = terms.map(term => Array.from(term, c => simplified[c] ?? c).join("").toLowerCase());
    if (body.points) {
      clauses.push("a.point IN (SELECT value FROM json_each(?))");
      args.push(JSON.stringify(body.points));
    }
    const order = body.byLanguage ? "point, head" : "head, point";
    const offset = body.offset ?? 0;
    const limit = 50;
    const rows = localWords().query(`
      SELECT a.point, w.head, w.ipa, w.note, w.spelling, group_concat(DISTINCT a.source) AS sources
      FROM words w JOIN ${visibleArchives} a ON a.id=w.archive
      ${clauses.length ? "WHERE " + clauses.join(" AND ") : ""}
      GROUP BY a.point, w.head, w.ipa, w.note, w.spelling
      ORDER BY ${order}, ipa, note, spelling LIMIT ? OFFSET ?
    `).all(...args, limit + 1, offset);
    return { entries: rows.slice(0, limit), nextCursor: rows.length > limit ? offset + limit : null };
  }, { body: t.Object({ text: t.String({ maxLength: 500 }), points: t.Optional(t.Array(t.String())),
    byLanguage: t.Optional(t.Boolean()), offset: t.Optional(t.Integer({ minimum: 0 })) }) });
