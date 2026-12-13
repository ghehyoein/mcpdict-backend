import { Elysia, t } from "elysia";
import { dbClient } from "../database";
import radicals from "../utils/radical-forms.json";
import t2s from "tongwen-dict/dist/t2s-char.json";
import s2t from "tongwen-dict/dist/s2t-char.json";

const books = ["說文", "集韻", "康熙", "匯纂", "漢大"];
const fields = ["異體字", "字形變體", "字形描述", "部件檢索", "兩分", "總筆畫數", "部首餘筆", "五筆畫",
  "五筆86", "五筆98", "五筆06", "倉頡三代", "倉頡五代", "倉頡六代", "山人"];
const convert = (text: string, table: Record<string, string>) => Array.from(text, c => table[c] ?? c).join("");

export const referenceRoutes = new Elysia().post("/words/reference", ({ body }) => {
  const { field, text, point, offset = 0 } = body;
  const terms = text.trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return { entries: [], nextCursor: null };
  const limit = 50;
  if (field === "讀音候選") {
    if (!point) throw new Error("请选择读音候选的语言点");
    const forms = Array.from(new Set([...text, ...convert(text, t2s), ...convert(text, s2t)]));
    const match = forms.filter(c => /\p{Script=Han}/u.test(c)).map(c => `"${c}"`).join(" OR ");
    if (!match) return { entries: [], nextCursor: null };
    const rows = dbClient.query(`SELECT DISTINCT 字組 AS head, 讀音 AS ipa, 語言 AS point
      FROM langs WHERE langs MATCH ? ORDER BY head, ipa LIMIT ? OFFSET ?`)
      .all(`字組 : (${match}) AND 語言 : "${point.replace(/"/g, '""')}"`, limit + 1, offset);
    return { entries: rows.slice(0, limit), nextCursor: rows.length > limit ? offset + limit : null };
  }
  const selected = field === "全部辭典" ? books : [field];
  const params: string[] = [];
  const queries = selected.map(key => {
    if (![...books, ...fields].includes(key)) throw new Error("未知的辞典项目");
    let where: string;
    if (books.includes(key)) {
      where = terms.map(term => {
        const forms = [...new Set([term, convert(term, t2s), convert(term, s2t)])];
        params.push(...forms);
        return "(" + forms.map(() => "instr(value, ?) > 0").join(" OR ") + ")";
      }).join(" AND ");
    } else if (key === "部件檢索" || key === "字形描述") {
      const parts = [...new Set(convert(terms.join(""), radicals))];
      params.push(...parts);
      where = parts.map(() => "instr(value, ?) > 0").join(" AND ");
    } else {
      const prefix = /^(倉頡|五筆\d|山人)/.test(key);
      params.push(...terms.map(v => " " + (key === "部首餘筆" ? v.replaceAll("-", "f") : v).toLowerCase() + (prefix ? "" : " ")));
      where = terms.map(() => "instr(' ' || lower(value) || ' ', ?) > 0").join(" OR ");
    }
    const column = books.includes(key) ? `replace("${key}", ' ', '')` : `replace("${key}", char(9), ' ')`;
    return `SELECT head, '${key}' AS field, value AS note FROM
      (SELECT 漢字 AS head, ${column} AS value FROM mcpdict) WHERE ${where}`;
  });
  const rows = dbClient.query(queries.join(" UNION ALL ") + " ORDER BY head, field LIMIT ? OFFSET ?")
    .all(...params, limit + 1, offset);
  return { entries: rows.slice(0, limit), nextCursor: rows.length > limit ? offset + limit : null };
}, { body: t.Object({ field: t.String(), text: t.String({ maxLength: 200 }), point: t.Optional(t.String()),
  offset: t.Optional(t.Integer({ minimum: 0 })) }) });
