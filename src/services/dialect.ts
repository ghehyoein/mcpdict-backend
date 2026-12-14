import { extractHanzi } from "@vearvip/hanzi-utils";
import { dbClient } from "../database";
import {
  YuYan,
  JianCheng,
  LuRuRen,
  LaiYuan,
  WenJianMing,
  BanBen,
  ZiShu,
  WuZhengZiShu,
  YinJieShu,
  BuDaiDiaoYinJieShu,
  JingWeiDu,
  DiTuJiErFenQv,
  DiTuJiErYanSe,
  DiTuJiErPaiXv,
  YinDianFenQv,
  YinDianYanSe,
  YinDianPaiXv,
  ShengDiao,
  Sheng,
  Shi,
  Xian,
  Zhen,
  Cun,
  ZiRanCun,
} from "../utils/constant";

// Synced databases explicitly record their CRS. Unmodified official APKs
// carry no marker, so recognize pre-migration releases by reference points.
function coordinateSystem(rows: any[]) {
  if (dbClient.query("SELECT 1 FROM sqlite_master WHERE name='site_coordinates'").get()) {
    return dbClient.query("SELECT system FROM site_coordinates").get().system;
  }
  const legacy = new Map([
    ["北京", "116.401314,39.892769"],
    ["上海", "121.480236,31.236297"],
    ["廣州", "113.253319,23.144375"],
  ]);
  return rows.some(row => legacy.has(row[JianCheng]) && legacy.get(row[JianCheng]) === row[JingWeiDu])
    ? "BD09" : "WGS84";
}

// 查询方言信息
export const queryDialectInfos = () => {
  const sqlStr = `SELECT * FROM info`;
  const stmt = dbClient.prepare(sqlStr);
  const rows = stmt.all(); // 假设db库支持同步操作

  const system = coordinateSystem(rows);
  const dialectInfos = rows.filter(
    (dialectInfoItem: any) => dialectInfoItem[YinDianYanSe]
  ).map((item: any) => ({ ...item, coordinateSystem: system }));

  const dialectNames = dialectInfos.map(
    (dialectInfoItem: any) => dialectInfoItem[JianCheng]
  );

  const dialectNamesSet = new Set(dialectNames);
  const dialectInfosMap = new Map(
    dialectInfos.map((di) => [di[JianCheng], di])
  );
  return {
    dialectInfos,
    dialectNames,
    dialectNamesSet,
    dialectInfosMap,
  };
};
