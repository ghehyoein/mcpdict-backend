import { extractHanzi, splitUnicodeStringIgnoreSequence } from "@vearvip/hanzi-utils";
import traditionalToSimplified from "tongwen-dict/dist/t2s-char.json";
import { dbClient } from "../database";
import { DuYin, HanZi, YiTiZi, YuYan, ZhuShi, ZiZu } from "../utils/constant";
import { escapeFTSQuery } from "../utils"; 

export type QueryType = "hanzi" | "duyin" | "zhushi" | "cidian";


// Index every traditional spelling, including characters sharing a simplified form.
const annotationForms = new Map<string, Set<string>>();
for (const [traditional, simplified] of Object.entries(traditionalToSimplified)) {
  const forms = annotationForms.get(simplified) ?? new Set([simplified]);
  forms.add(traditional);
  annotationForms.set(simplified, forms);
}

function annotationMatch(query: string): string {
  const tokens = splitUnicodeStringIgnoreSequence(query).filter(token => token.trim());
  const mapping: Record<string, string> = traditionalToSimplified;
  const groups = tokens.map((token, index) => {
    const forms = annotationForms.get(mapping[token] ?? token) ?? [token];
    const suffix = index === tokens.length - 1 ? "*" : "";
    const terms = Array.from(forms, form => `"${form.replace(/"/g, '""')}"${suffix}`);
    return `(${terms.join(" OR ")})`;
  });
  return `${ZhuShi} : (${groups.join(" AND ") || '""'})`;
}

// 查询多个字符的信息
export function queryChars(
  charList: string[],
  dialectList?: string[],
): any[] {
  const charStr = `${ZiZu} : (${charList.join(" OR ")})`;
  const dialectStr = (dialectList && Array.isArray(dialectList) && dialectList.length > 0) 
    ? `AND ${YuYan} : (${dialectList.join(" OR ")})`   
    : "";

  let sqlStr = `SELECT * FROM langs WHERE langs MATCH '${charStr} ${dialectStr}'`; 

  console.log("输入SQL：", sqlStr);
  const rows = dbClient.query(sqlStr).all();
  console.log("查询结果：", rows);
  return rows;
}

// 查询多个字符的信息
export function queryCharsByType(
  queryStr: string,
  queryType: QueryType,
  dialectList?: string[],
  after?: number,
) {
  queryStr = escapeFTSQuery(queryStr) 
  let searchStr  = "";
  const dialectStr = (dialectList && Array.isArray(dialectList) && dialectList.length > 0) 
    ? `AND ${YuYan} : (${dialectList.join(" OR ")})`   
    : "";

  if (queryType == "duyin") {
    searchStr = `${DuYin} : (${queryStr}*)`;
    // console.log("sqlStr:", sqlStr);
  } else if (queryType == "zhushi") {
    searchStr = annotationMatch(queryStr);
  } else if (queryType == "cidian") { 
    // --
  }


  const match = searchStr + " " + dialectStr;
  const pageSize = 50;
  if (after === undefined) {
    const data = dbClient.query("SELECT * FROM langs WHERE langs MATCH ? LIMIT 50").all(match) as Record<string, string>[];
    const variants = new Set(data.flatMap(row => row[ZiZu].split(" ").filter(Boolean)));
    return { data, variants: [...variants], nextCursor: null };
  }
  if (!Number.isSafeInteger(after) || after < 0) throw new Error("无效的分页游标");

  // Page by distinct display labels in first-match order. A 字組 may contain
  // several labels, and a later dialect row may still belong to this page.
  const seen = new Set<string>();
  const page = new Set<string>();
  const rowIds: number[] = [];
  const matches = dbClient.query<{ id: number; labels: string }, [string]>(
    `SELECT rowid AS id, ${ZiZu} AS labels FROM langs WHERE langs MATCH ? ORDER BY rowid`
  );
  for (const row of matches.iterate(match)) {
    let belongs = false;
    for (const label of row.labels.split(" ")) {
      if (!label) continue;
      if (!seen.has(label)) {
        seen.add(label);
        if (seen.size > after && page.size < pageSize) page.add(label);
      }
      if (page.has(label)) belongs = true;
    }
    if (belongs) rowIds.push(row.id);
  }
  const data = dbClient.query(
    "SELECT rowid AS cursor, * FROM langs WHERE rowid IN (SELECT value FROM json_each(?)) ORDER BY rowid"
  ).all(JSON.stringify(rowIds));
  return { data, variants: [...page], nextCursor: seen.size > after + pageSize ? after + pageSize : null };
}

// 查询多个字符的信息
export function queryCharInfo(char: string, infoKeyList: string[]): any[] {
  let colStr = "*";
  if (Array.isArray(infoKeyList) && infoKeyList.length > 0) {
    colStr = [...infoKeyList, HanZi].map((ele) => `\`${ele}\``)?.join(", ");
  }
  const sqlStr = `SELECT ${colStr}, ${HanZi} FROM mcpdict WHERE ${HanZi} MATCH '${char}'`;
  // console.log(sqlStr)
  const rows = dbClient.query(sqlStr).all();
  return rows;
}

// 查询多个字符的变体 - 失效
export function queryVariantsOld(charList: string[]): string[] {
  const hanziCharList = extractHanzi(charList.join("")); // 提取字符串中的汉字
  const placeholders = hanziCharList.join(" OR ");
  const sqlStr = `SELECT ${HanZi}, ${YiTiZi} FROM mcpdict WHERE ${HanZi} MATCH '${placeholders}'`;
  const rows = dbClient.query(sqlStr).all();

  // 初始化变体数组
  const variants: string[] = [];

  // 遍历查询结果，将每个字符及其变体添加到变体数组中
  rows.forEach((row: any) => {
    variants.push(row[HanZi]); // 添加当前字符
    if (typeof row[YiTiZi] === "string") {
      variants.push(...row[YiTiZi].split(" ")); // 添加变体
    }
  });

  return variants.filter(ele => !!ele);
}

// 查询多个字符的变体
export function queryVariants(charList: string[]): string[] {
  const hanziCharList = extractHanzi(charList.join("")); // 提取字符串中的汉字
  
  // 初始化变体数组
  const variants: string[] = [];
  
  // 对每个字符，查询哪些字的异体字字段包含它
  hanziCharList.forEach(char => {
    variants.push(char); // 添加当前字符本身
    const sqlStr = `SELECT ${HanZi} FROM mcpdict WHERE ${YiTiZi} MATCH '${char}'`;
    const rows = dbClient.query(sqlStr).all();
    
    rows.forEach((row: any) => {
      variants.push(row[HanZi]); // 添加找到的字（这些字的异体字包含原字符）
    });
  });

  return variants.filter(ele => !!ele);
}